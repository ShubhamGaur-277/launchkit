import Stripe from "stripe";
import type { Config } from "../../config.js";
import { randomToken } from "../../lib/crypto.js";
import type { PaidPlan } from "./plans.js";

/**
 * The subset of a Stripe webhook event this app reads. Mock mode produces events of exactly
 * this shape, signed the same way Stripe signs them, so both modes share one code path.
 */
export interface BillingEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

export interface CheckoutRequest {
  orgId: string;
  plan: PaidPlan;
  customerEmail: string;
  stripeCustomerId: string | null;
}

export interface BillingProvider {
  mode: "mock" | "stripe";
  createCheckout(req: CheckoutRequest): Promise<{ url: string }>;
  createPortal(stripeCustomerId: string): Promise<{ url: string }>;
  /** Verifies the Stripe-Signature header and returns the parsed event. Throws on a bad signature. */
  verifyWebhook(rawBody: Buffer, signature: string | undefined): BillingEvent;
  /** Mock mode only: builds and signs an event as if Stripe had sent it. */
  signMockEvent?(event: BillingEvent): { payload: string; signature: string };
}

export class WebhookSignatureError extends Error {}

function verify(rawBody: Buffer, signature: string | undefined, secret: string): BillingEvent {
  if (!signature) throw new WebhookSignatureError("Missing Stripe-Signature header");
  try {
    return Stripe.webhooks.constructEvent(rawBody, signature, secret) as unknown as BillingEvent;
  } catch (err) {
    throw new WebhookSignatureError((err as Error).message);
  }
}

/** Offline billing: no network calls, simulated checkout page, locally signed webhook events. */
export function createMockBilling(config: Pick<Config, "APP_URL" | "MOCK_WEBHOOK_SECRET">): BillingProvider {
  return {
    mode: "mock",
    async createCheckout({ orgId, plan }) {
      const url = new URL(`/app/${orgId}/billing/mock-checkout`, config.APP_URL);
      url.searchParams.set("plan", plan);
      return { url: url.toString() };
    },
    async createPortal() {
      throw new Error("The customer portal is only available with real Stripe");
    },
    verifyWebhook: (rawBody, signature) => verify(rawBody, signature, config.MOCK_WEBHOOK_SECRET),
    signMockEvent(event) {
      const payload = JSON.stringify({ object: "event", ...event });
      const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: config.MOCK_WEBHOOK_SECRET });
      return { payload, signature };
    },
  };
}

export function createStripeBilling(config: Config): BillingProvider {
  const stripe = new Stripe(config.STRIPE_SECRET_KEY!);
  const priceFor = (plan: PaidPlan) => {
    const price = plan === "pro" ? config.STRIPE_PRICE_PRO : config.STRIPE_PRICE_TEAM;
    if (!price) throw new Error(`Set STRIPE_PRICE_${plan.toUpperCase()} to a Stripe price id`);
    return price;
  };
  return {
    mode: "stripe",
    async createCheckout({ orgId, plan, customerEmail, stripeCustomerId }) {
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        line_items: [{ price: priceFor(plan), quantity: 1 }],
        ...(stripeCustomerId ? { customer: stripeCustomerId } : { customer_email: customerEmail }),
        client_reference_id: orgId,
        metadata: { orgId, plan },
        subscription_data: { metadata: { orgId, plan } },
        success_url: `${config.APP_URL}/app/${orgId}/billing?checkout=success`,
        cancel_url: `${config.APP_URL}/app/${orgId}/billing?checkout=canceled`,
      });
      if (!session.url) throw new Error("Stripe did not return a checkout URL");
      return { url: session.url };
    },
    async createPortal(stripeCustomerId) {
      const portal = await stripe.billingPortal.sessions.create({
        customer: stripeCustomerId,
        return_url: `${config.APP_URL}/app`,
      });
      return { url: portal.url };
    },
    verifyWebhook: (rawBody, signature) => verify(rawBody, signature, config.STRIPE_WEBHOOK_SECRET!),
  };
}

export function createBillingProvider(config: Config): BillingProvider {
  return config.billingMode === "stripe" ? createStripeBilling(config) : createMockBilling(config);
}

export const mockId = (prefix: string) => `${prefix}_mock_${randomToken(12)}`;
