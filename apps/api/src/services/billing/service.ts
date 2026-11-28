import { and, count, eq, gt, isNull } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { invites, memberships, organizations, projects, subscriptions, webhookEvents } from "../../db/schema.js";
import type { Plan } from "../../db/schema.js";
import { planLimit } from "../../lib/errors.js";
import { type BillingEvent } from "./provider.js";
import { isPaidPlan, PLANS } from "./plans.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

const ENTITLED_STATUSES = new Set(["active", "trialing", "past_due"]);
type SubStatus = "active" | "trialing" | "past_due" | "canceled" | "incomplete";

function mapStatus(stripeStatus: unknown): SubStatus {
  switch (stripeStatus) {
    case "active":
    case "trialing":
    case "past_due":
    case "canceled":
    case "incomplete":
      return stripeStatus;
    case "unpaid":
      return "past_due";
    default:
      return "canceled"; // incomplete_expired, paused, anything new: not entitled
  }
}

export interface OrgPlan {
  plan: Plan;
  status: SubStatus | "none";
  currentPeriodEnd: Date | null;
  provider: string | null;
}

/** The plan an org is entitled to right now (a canceled or missing subscription means Free). */
export async function getOrgPlan(db: Executor, orgId: string): Promise<OrgPlan> {
  const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.orgId, orgId));
  if (!sub) return { plan: "free", status: "none", currentPeriodEnd: null, provider: null };
  return {
    plan: ENTITLED_STATUSES.has(sub.status) ? sub.plan : "free",
    status: sub.status,
    currentPeriodEnd: sub.currentPeriodEnd,
    provider: sub.provider,
  };
}

export async function getUsage(db: Executor, orgId: string) {
  const [[m], [i], [p]] = await Promise.all([
    db.select({ n: count() }).from(memberships).where(eq(memberships.orgId, orgId)),
    db
      .select({ n: count() })
      .from(invites)
      .where(and(eq(invites.orgId, orgId), isNull(invites.acceptedAt), gt(invites.expiresAt, new Date()))),
    db.select({ n: count() }).from(projects).where(eq(projects.orgId, orgId)),
  ]);
  return { members: m?.n ?? 0, pendingInvites: i?.n ?? 0, projects: p?.n ?? 0 };
}

/**
 * Lock the org row for the rest of the transaction so two concurrent requests cannot both
 * pass a limit check and then both insert (check-then-act race).
 */
export async function lockOrg(tx: Tx, orgId: string) {
  await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, orgId)).for("update");
}

/** Seats count members plus pending invites, so you cannot over-invite and accept later. */
export async function assertSeatAvailable(db: Executor, orgId: string, opts: { countPendingInvites: boolean }) {
  const [{ plan }, usage] = await Promise.all([getOrgPlan(db, orgId), getUsage(db, orgId)]);
  const used = usage.members + (opts.countPendingInvites ? usage.pendingInvites : 0);
  const max = PLANS[plan].maxMembers;
  if (used >= max) {
    throw planLimit(`The ${PLANS[plan].name} plan allows ${max} members (including pending invites). Upgrade to add more.`);
  }
}

export async function assertProjectAvailable(db: Executor, orgId: string) {
  const [{ plan }, usage] = await Promise.all([getOrgPlan(db, orgId), getUsage(db, orgId)]);
  const max = PLANS[plan].maxProjects;
  if (max !== null && usage.projects >= max) {
    throw planLimit(`The ${PLANS[plan].name} plan allows ${max} projects. Upgrade to add more.`);
  }
}

export interface PriceMap {
  pro?: string;
  team?: string;
}

function planFromSubscriptionObject(obj: Record<string, unknown>, prices: PriceMap): Plan | null {
  const items = (obj.items as { data?: Array<{ price?: { id?: string } }> } | undefined)?.data ?? [];
  const priceId = items[0]?.price?.id;
  if (priceId && priceId === prices.pro) return "pro";
  if (priceId && priceId === prices.team) return "team";
  const metaPlan = (obj.metadata as Record<string, string> | undefined)?.plan;
  return metaPlan && isPaidPlan(metaPlan) ? metaPlan : null;
}

function periodEnd(obj: Record<string, unknown>): Date | null {
  // Newer Stripe API versions put current_period_end on the subscription item.
  const items = (obj.items as { data?: Array<{ current_period_end?: number }> } | undefined)?.data ?? [];
  const ts = (obj.current_period_end as number | undefined) ?? items[0]?.current_period_end;
  return typeof ts === "number" ? new Date(ts * 1000) : null;
}

const asString = (v: unknown) => (typeof v === "string" ? v : typeof v === "object" && v && "id" in v ? String(v.id) : null);

const isUuid = (v: string | null | undefined): v is string =>
  !!v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export type WebhookResult = "processed" | "duplicate" | "ignored";

/**
 * Apply a verified billing event. Idempotent: the event id is recorded in the same transaction
 * as its effects, so a retried delivery is a no-op and a failed one can safely be retried.
 */
export async function processBillingEvent(
  db: Db,
  event: BillingEvent,
  opts: { provider: "mock" | "stripe"; prices: PriceMap },
): Promise<WebhookResult> {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(webhookEvents)
      .values({ id: event.id, type: event.type })
      .onConflictDoNothing()
      .returning({ id: webhookEvents.id });
    if (inserted.length === 0) return "duplicate";

    const obj = event.data.object;
    const metadata = (obj.metadata as Record<string, string> | undefined) ?? {};

    switch (event.type) {
      case "checkout.session.completed": {
        const orgId = metadata.orgId ?? asString(obj.client_reference_id);
        const plan = metadata.plan;
        if (!isUuid(orgId) || !plan || !isPaidPlan(plan)) return "ignored";
        const [org] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, orgId));
        if (!org) return "ignored";
        const customerId = asString(obj.customer);
        if (customerId) {
          await tx.update(organizations).set({ stripeCustomerId: customerId }).where(eq(organizations.id, orgId));
        }
        const values = {
          plan,
          status: "active" as const,
          provider: opts.provider,
          stripeSubscriptionId: asString(obj.subscription),
          currentPeriodEnd:
            opts.provider === "mock" ? new Date(Date.now() + 30 * 24 * 3600 * 1000) : null,
          updatedAt: new Date(),
        };
        await tx
          .insert(subscriptions)
          .values({ orgId, ...values })
          .onConflictDoUpdate({ target: subscriptions.orgId, set: values });
        return "processed";
      }

      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const subId = asString(obj.id);
        if (!subId) return "ignored";
        const [existing] = await tx.select().from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, subId));
        const orgId = existing?.orgId ?? metadata.orgId;
        if (!isUuid(orgId)) return "ignored";
        if (!existing) {
          const [org] = await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, orgId));
          if (!org) return "ignored";
        }
        const plan = planFromSubscriptionObject(obj, opts.prices) ?? existing?.plan;
        if (!plan) return "ignored";
        const status = event.type === "customer.subscription.deleted" ? "canceled" : mapStatus(obj.status);
        const values = {
          plan,
          status,
          provider: opts.provider,
          stripeSubscriptionId: subId,
          currentPeriodEnd: periodEnd(obj) ?? existing?.currentPeriodEnd ?? null,
          updatedAt: new Date(),
        };
        await tx
          .insert(subscriptions)
          .values({ orgId, ...values })
          .onConflictDoUpdate({ target: subscriptions.orgId, set: values });
        return "processed";
      }

      default:
        return "ignored";
    }
  });
}
