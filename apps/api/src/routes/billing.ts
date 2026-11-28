import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app.js";
import { organizations, subscriptions } from "../db/schema.js";
import { badRequest, conflict, HttpError, notFound, parse } from "../lib/errors.js";
import { forbidDemo, requireUser } from "../plugins/auth.js";
import { PLANS } from "../services/billing/plans.js";
import { mockId, WebhookSignatureError, type BillingEvent } from "../services/billing/provider.js";
import { getOrgPlan, getUsage, processBillingEvent } from "../services/billing/service.js";
import { hasRole, requireMembership } from "../services/orgs.js";

const checkoutBody = z.object({ plan: z.enum(["pro", "team"]) });

export function registerBillingRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, billing, config } = ctx;
  const prices = { pro: config.STRIPE_PRICE_PRO, team: config.STRIPE_PRICE_TEAM };

  app.get("/api/plans", async () => ({ plans: Object.values(PLANS), billingMode: billing.mode }));

  app.get<{ Params: { orgId: string } }>("/api/orgs/:orgId/billing", async (req) => {
    const user = requireUser(req);
    const role = await requireMembership(db, user.id, req.params.orgId);
    const [org] = await db.select().from(organizations).where(eq(organizations.id, req.params.orgId));
    const [subscription, usage] = await Promise.all([getOrgPlan(db, req.params.orgId), getUsage(db, req.params.orgId)]);
    return {
      mode: billing.mode,
      subscription,
      limits: PLANS[subscription.plan],
      usage,
      plans: Object.values(PLANS),
      canManage: hasRole(role, "admin"),
      portalAvailable: billing.mode === "stripe" && Boolean(org!.stripeCustomerId),
    };
  });

  app.post<{ Params: { orgId: string } }>("/api/orgs/:orgId/billing/checkout", async (req) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId, "admin");
    if (billing.mode === "stripe") forbidDemo(user);
    const { plan } = parse(checkoutBody, req.body);
    const current = await getOrgPlan(db, req.params.orgId);
    if (current.plan === plan) throw conflict(`You're already on the ${PLANS[plan].name} plan.`, "same_plan");
    const [org] = await db.select().from(organizations).where(eq(organizations.id, req.params.orgId));
    return billing.createCheckout({
      orgId: org!.id,
      plan,
      customerEmail: user.email,
      stripeCustomerId: org!.stripeCustomerId,
    });
  });

  app.post<{ Params: { orgId: string } }>("/api/orgs/:orgId/billing/portal", async (req) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId, "admin");
    if (billing.mode !== "stripe") throw badRequest("The customer portal needs real Stripe. In mock mode, cancel from the billing page.");
    forbidDemo(user);
    const [org] = await db.select().from(organizations).where(eq(organizations.id, req.params.orgId));
    if (!org!.stripeCustomerId) throw badRequest("This organization has no Stripe customer yet. Upgrade first.");
    return billing.createPortal(org!.stripeCustomerId);
  });

  /**
   * Mock mode only. Simulates Stripe: builds the webhook event Stripe would send, signs it with
   * the mock secret, then feeds it through the same verify-and-process path as a real webhook.
   */
  async function deliverMockEvent(event: BillingEvent) {
    const { payload, signature } = billing.signMockEvent!(event);
    const verified = billing.verifyWebhook(Buffer.from(payload), signature);
    return processBillingEvent(db, verified, { provider: "mock", prices });
  }

  app.post<{ Params: { orgId: string } }>("/api/orgs/:orgId/billing/mock/complete", async (req) => {
    if (billing.mode !== "mock") throw notFound();
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId, "admin");
    const { plan } = parse(checkoutBody, req.body);
    const [org] = await db.select().from(organizations).where(eq(organizations.id, req.params.orgId));
    const result = await deliverMockEvent({
      id: mockId("evt"),
      type: "checkout.session.completed",
      data: {
        object: {
          id: mockId("cs"),
          object: "checkout.session",
          customer: org!.stripeCustomerId ?? mockId("cus"),
          subscription: mockId("sub"),
          client_reference_id: org!.id,
          metadata: { orgId: org!.id, plan },
        },
      },
    });
    req.log.info({ orgId: org!.id, plan, result }, "mock checkout completed");
    return { ok: true, result, subscription: await getOrgPlan(db, org!.id) };
  });

  app.post<{ Params: { orgId: string } }>("/api/orgs/:orgId/billing/mock/cancel", async (req) => {
    if (billing.mode !== "mock") throw notFound();
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId, "admin");
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.orgId, req.params.orgId));
    if (!sub?.stripeSubscriptionId || sub.status === "canceled") throw badRequest("There is no active subscription to cancel.");
    const result = await deliverMockEvent({
      id: mockId("evt"),
      type: "customer.subscription.deleted",
      data: { object: { id: sub.stripeSubscriptionId, object: "subscription", status: "canceled", metadata: { orgId: sub.orgId, plan: sub.plan } } },
    });
    return { ok: true, result, subscription: await getOrgPlan(db, req.params.orgId) };
  });
}

/**
 * Stripe webhooks need the exact raw bytes to verify the signature, so this route lives in
 * its own encapsulated plugin with a Buffer body parser. Auth is the signature, not a cookie.
 */
export const billingWebhookPlugin: FastifyPluginAsync<AppContext> = async (app, ctx) => {
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

  app.post("/api/billing/webhook", { config: { csrf: false } }, async (req) => {
    const raw = req.body;
    if (!Buffer.isBuffer(raw)) throw badRequest("Expected a JSON body.");
    const signature = req.headers["stripe-signature"];
    let event: BillingEvent;
    try {
      event = ctx.billing.verifyWebhook(raw, typeof signature === "string" ? signature : undefined);
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        req.log.warn({ err: err.message }, "rejected webhook with bad signature");
        throw new HttpError(400, "Invalid webhook signature.", "bad_signature");
      }
      throw err;
    }
    const result = await processBillingEvent(ctx.db, event, {
      provider: ctx.billing.mode,
      prices: { pro: ctx.config.STRIPE_PRICE_PRO, team: ctx.config.STRIPE_PRICE_TEAM },
    });
    req.log.info({ eventId: event.id, type: event.type, result }, "webhook handled");
    return { received: true, result };
  });
};
