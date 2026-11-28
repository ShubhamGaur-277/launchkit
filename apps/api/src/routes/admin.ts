import { count, desc, eq, gte, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app.js";
import { memberships, organizations, projects, subscriptions, users } from "../db/schema.js";
import { safeEqual } from "../lib/crypto.js";
import { notFound, unauthorized } from "../lib/errors.js";
import { requireAdmin } from "../plugins/auth.js";
import { PLANS } from "../services/billing/plans.js";
import { resetDemo } from "../services/seed.js";

const ENTITLED = ["active", "trialing", "past_due"] as const;

export function registerAdminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config } = ctx;

  app.get("/api/admin/stats", async (req) => {
    requireAdmin(req);
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const [[u], [o], [recent], subs] = await Promise.all([
      db.select({ n: count() }).from(users),
      db.select({ n: count() }).from(organizations),
      db.select({ n: count() }).from(users).where(gte(users.createdAt, since)),
      db.select({ plan: subscriptions.plan, status: subscriptions.status }).from(subscriptions),
    ]);
    const active = subs.filter((s) => (ENTITLED as readonly string[]).includes(s.status));
    const byPlan = { free: (o?.n ?? 0) - active.length, pro: 0, team: 0 };
    for (const s of active) byPlan[s.plan] += 1;
    const mrrCents = active.reduce((sum, s) => sum + PLANS[s.plan].priceCents, 0);
    return {
      users: u?.n ?? 0,
      organizations: o?.n ?? 0,
      signupsLast30Days: recent?.n ?? 0,
      activeSubscriptions: active.length,
      canceledSubscriptions: subs.filter((s) => s.status === "canceled").length,
      orgsByPlan: byPlan,
      mrrCents,
      arrCents: mrrCents * 12,
    };
  });

  app.get("/api/admin/users", async (req) => {
    requireAdmin(req);
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        isAdmin: users.isAdmin,
        isDemo: users.isDemo,
        createdAt: users.createdAt,
        orgCount: count(memberships.orgId),
      })
      .from(users)
      .leftJoin(memberships, eq(memberships.userId, users.id))
      .groupBy(users.id)
      .orderBy(desc(users.createdAt))
      .limit(200);
    return { users: rows };
  });

  app.get("/api/admin/orgs", async (req) => {
    requireAdmin(req);
    const rows = await db
      .select({
        id: organizations.id,
        name: organizations.name,
        personal: organizations.personal,
        isDemo: organizations.isDemo,
        createdAt: organizations.createdAt,
        plan: subscriptions.plan,
        status: subscriptions.status,
        members: sql<number>`(select count(*) from ${memberships} where ${memberships.orgId} = ${organizations.id})`.mapWith(Number),
        projects: sql<number>`(select count(*) from ${projects} where ${projects.orgId} = ${organizations.id})`.mapWith(Number),
      })
      .from(organizations)
      .leftJoin(subscriptions, eq(subscriptions.orgId, organizations.id))
      .orderBy(desc(organizations.createdAt))
      .limit(200);
    return {
      orgs: rows.map((r) => ({
        ...r,
        plan: r.plan && r.status && (ENTITLED as readonly string[]).includes(r.status) ? r.plan : "free",
      })),
    };
  });

  app.get("/api/admin/subscriptions", async (req) => {
    requireAdmin(req);
    const rows = await db
      .select({
        id: subscriptions.id,
        orgId: subscriptions.orgId,
        orgName: organizations.name,
        plan: subscriptions.plan,
        status: subscriptions.status,
        provider: subscriptions.provider,
        currentPeriodEnd: subscriptions.currentPeriodEnd,
        createdAt: subscriptions.createdAt,
      })
      .from(subscriptions)
      .innerJoin(organizations, eq(organizations.id, subscriptions.orgId))
      .orderBy(desc(subscriptions.createdAt));
    return {
      subscriptions: rows.map((r) => ({
        ...r,
        mrrCents: (ENTITLED as readonly string[]).includes(r.status) ? PLANS[r.plan].priceCents : 0,
      })),
    };
  });

  app.post("/api/admin/demo/reset", async (req) => {
    const admin = requireAdmin(req);
    await resetDemo(db);
    req.log.info({ adminId: admin.id }, "demo reset by admin");
    return { ok: true };
  });

  /** Machine endpoint for a nightly scheduler (cron, EventBridge Scheduler). Bearer token, no cookies. */
  app.post("/api/demo/reset", { config: { csrf: false } }, async (req) => {
    if (!config.DEMO_RESET_TOKEN) throw notFound();
    const auth = req.headers.authorization ?? "";
    if (!safeEqual(auth, `Bearer ${config.DEMO_RESET_TOKEN}`)) throw unauthorized("Invalid reset token.");
    await resetDemo(db);
    req.log.info("demo reset via token");
    return { ok: true };
  });
}
