import { and, count, eq, gt, isNull, ne } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app.js";
import { invites, memberships, organizations, users } from "../db/schema.js";
import { badRequest, conflict, forbidden, notFound, parse } from "../lib/errors.js";
import { nameSchema } from "../lib/validation.js";
import { forbidDemo, requireUser } from "../plugins/auth.js";
import { PLANS } from "../services/billing/plans.js";
import { getOrgPlan, getUsage } from "../services/billing/service.js";
import { createOrganization, hasRole, isUuid, listUserOrgs, requireMembership } from "../services/orgs.js";

const orgBody = z.object({ name: nameSchema });
const roleBody = z.object({ role: z.enum(["owner", "admin", "member"]) });
const MAX_OWNED_ORGS = 20;

type OrgParams = { orgId: string };
type MemberParams = { orgId: string; userId: string };

export function registerOrgRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  app.get("/api/orgs", async (req) => {
    const user = requireUser(req);
    return { orgs: await listUserOrgs(db, user.id) };
  });

  app.post("/api/orgs", async (req, reply) => {
    const user = requireUser(req);
    const { name } = parse(orgBody, req.body);
    const [owned] = await db
      .select({ n: count() })
      .from(memberships)
      .where(and(eq(memberships.userId, user.id), eq(memberships.role, "owner")));
    if ((owned?.n ?? 0) >= MAX_OWNED_ORGS) throw badRequest(`You can own at most ${MAX_OWNED_ORGS} organizations.`);
    const org = await db.transaction((tx) => createOrganization(tx, { name, ownerId: user.id, isDemo: user.isDemo }));
    return reply.code(201).send({ org: { ...org, role: "owner", plan: "free" } });
  });

  app.get<{ Params: OrgParams }>("/api/orgs/:orgId", async (req) => {
    const user = requireUser(req);
    const role = await requireMembership(db, user.id, req.params.orgId);
    const [org] = await db.select().from(organizations).where(eq(organizations.id, req.params.orgId));
    const [plan, usage] = await Promise.all([getOrgPlan(db, org!.id), getUsage(db, org!.id)]);
    return {
      org: { id: org!.id, name: org!.name, slug: org!.slug, personal: org!.personal, createdAt: org!.createdAt },
      role,
      subscription: plan,
      limits: PLANS[plan.plan],
      usage,
    };
  });

  app.patch<{ Params: OrgParams }>("/api/orgs/:orgId", async (req) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId, "admin");
    const { name } = parse(orgBody, req.body);
    await db.update(organizations).set({ name }).where(eq(organizations.id, req.params.orgId));
    return { ok: true };
  });

  app.delete<{ Params: OrgParams }>("/api/orgs/:orgId", async (req) => {
    const user = requireUser(req);
    forbidDemo(user);
    await requireMembership(db, user.id, req.params.orgId, "owner");
    const [org] = await db.select().from(organizations).where(eq(organizations.id, req.params.orgId));
    if (org!.personal) throw badRequest("Your personal workspace cannot be deleted.");
    await db.delete(organizations).where(eq(organizations.id, org!.id));
    req.log.info({ orgId: org!.id, userId: user.id }, "organization deleted");
    return { ok: true };
  });

  app.get<{ Params: OrgParams }>("/api/orgs/:orgId/members", async (req) => {
    const user = requireUser(req);
    const role = await requireMembership(db, user.id, req.params.orgId);
    const members = await db
      .select({ userId: users.id, name: users.name, email: users.email, role: memberships.role, joinedAt: memberships.createdAt })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, req.params.orgId))
      .orderBy(memberships.createdAt);
    // Only admins see pending invites (they contain other people's email addresses).
    const pending = hasRole(role, "admin")
      ? await db
          .select({ id: invites.id, email: invites.email, role: invites.role, expiresAt: invites.expiresAt, createdAt: invites.createdAt })
          .from(invites)
          .where(and(eq(invites.orgId, req.params.orgId), isNull(invites.acceptedAt), gt(invites.expiresAt, new Date())))
      : [];
    return {
      members,
      invites: pending,
      role,
    };
  });

  app.patch<{ Params: MemberParams }>("/api/orgs/:orgId/members/:userId", async (req) => {
    const user = requireUser(req);
    forbidDemo(user);
    const { orgId, userId } = req.params;
    await requireMembership(db, user.id, orgId, "owner");
    if (!isUuid(userId)) throw notFound("Member not found.");
    if (userId === user.id) throw badRequest("You can't change your own role. Ask another owner.");
    const { role } = parse(roleBody, req.body);
    const updated = await db
      .update(memberships)
      .set({ role })
      .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)))
      .returning();
    if (updated.length === 0) throw notFound("Member not found.");
    return { ok: true };
  });

  app.delete<{ Params: MemberParams }>("/api/orgs/:orgId/members/:userId", async (req) => {
    const user = requireUser(req);
    forbidDemo(user);
    const { orgId, userId } = req.params;
    const myRole = await requireMembership(db, user.id, orgId);
    if (!isUuid(userId)) throw notFound("Member not found.");
    const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
    const [target] = await db
      .select()
      .from(memberships)
      .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
    if (!target) throw notFound("Member not found.");

    if (userId === user.id) {
      if (org!.personal) throw badRequest("You can't leave your personal workspace.");
      if (target.role === "owner") {
        const [others] = await db
          .select({ n: count() })
          .from(memberships)
          .where(and(eq(memberships.orgId, orgId), eq(memberships.role, "owner"), ne(memberships.userId, user.id)));
        if ((others?.n ?? 0) === 0) throw conflict("Make someone else an owner before you leave.", "last_owner");
      }
    } else {
      // Owners can remove admins and members; admins can remove members only.
      if (!hasRole(myRole, "admin")) throw forbidden("Only admins can remove members.");
      if (target.role === "owner") throw forbidden("Owners can't be removed. Change their role first.");
      if (target.role === "admin" && myRole !== "owner") throw forbidden("Only owners can remove admins.");
    }
    await db.delete(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
    return { ok: true };
  });
}
