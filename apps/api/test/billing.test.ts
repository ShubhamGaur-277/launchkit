import Stripe from "stripe";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { subscriptions, webhookEvents } from "../src/db/schema.js";
import { Client, createTestEnv, uniqueEmail, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env.close();
});

let eventCounter = 0;
const evtId = () => `evt_test_${++eventCounter}_${Date.now()}`;

/** Sign a payload exactly like Stripe does, with the configured (mock) webhook secret. */
function signed(event: object, secret = env.ctx.config.MOCK_WEBHOOK_SECRET) {
  const payload = JSON.stringify({ object: "event", ...event });
  return {
    payload,
    headers: { "content-type": "application/json", "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload, secret }) },
  };
}

function postWebhook(event: object, secret?: string) {
  const { payload, headers } = signed(event, secret);
  return env.app.inject({ method: "POST", url: "/api/billing/webhook", payload, headers });
}

const checkoutCompleted = (orgId: string, plan: string, id = evtId(), subId = `sub_${id}`) => ({
  id,
  type: "checkout.session.completed",
  data: { object: { id: `cs_${id}`, customer: `cus_${orgId.slice(0, 8)}`, subscription: subId, metadata: { orgId, plan } } },
});

async function newOrg() {
  const c = new Client(env.app);
  await c.signup(uniqueEmail("billing"));
  return { c, orgId: await c.createOrg("Billing Co") };
}

const planOf = async (c: Client, orgId: string) => (await c.get(`/api/orgs/${orgId}/billing`)).json().subscription.plan;

describe("webhook signature verification", () => {
  it("rejects a missing signature", async () => {
    const res = await env.app.inject({
      method: "POST",
      url: "/api/billing/webhook",
      payload: JSON.stringify({ id: evtId(), type: "checkout.session.completed" }),
      headers: { "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects a payload signed with the wrong secret", async () => {
    const { orgId, c } = await newOrg();
    const res = await postWebhook(checkoutCompleted(orgId, "pro"), "whsec_attacker");
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("bad_signature");
    expect(await planOf(c, orgId)).toBe("free");
  });

  it("rejects a tampered payload", async () => {
    const { orgId, c } = await newOrg();
    const { payload, headers } = signed(checkoutCompleted(orgId, "pro"));
    const tampered = payload.replace('"pro"', '"team"');
    const res = await env.app.inject({ method: "POST", url: "/api/billing/webhook", payload: tampered, headers });
    expect(res.statusCode).toBe(400);
    expect(await planOf(c, orgId)).toBe("free");
  });

  it("does not require a CSRF token (the signature is the auth)", async () => {
    const { orgId, c } = await newOrg();
    const res = await postWebhook(checkoutCompleted(orgId, "pro"));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ received: true, result: "processed" });
    expect(await planOf(c, orgId)).toBe("pro");
  });
});

describe("webhook idempotency and state changes", () => {
  it("processes each event id once, even when Stripe retries out of order", async () => {
    const { orgId, c } = await newOrg();
    const upgrade = checkoutCompleted(orgId, "pro");
    expect((await postWebhook(upgrade)).json().result).toBe("processed");

    const cancel = {
      id: evtId(),
      type: "customer.subscription.deleted",
      data: { object: { id: upgrade.data.object.subscription, status: "canceled", metadata: { orgId } } },
    };
    expect((await postWebhook(cancel)).json().result).toBe("processed");
    expect(await planOf(c, orgId)).toBe("free");

    // A late retry of the original upgrade must not resurrect the subscription.
    const retry = await postWebhook(upgrade);
    expect(retry.statusCode).toBe(200);
    expect(retry.json().result).toBe("duplicate");
    expect(await planOf(c, orgId)).toBe("free");

    const recorded = await env.ctx.db.select().from(webhookEvents).where(eq(webhookEvents.id, upgrade.id));
    expect(recorded).toHaveLength(1);
  });

  it("applies subscription updates (plan change, past_due grace, cancel)", async () => {
    const { orgId, c } = await newOrg();
    const start = checkoutCompleted(orgId, "pro");
    await postWebhook(start);
    const subId = start.data.object.subscription;
    const update = (status: string, plan: string) => ({
      id: evtId(),
      type: "customer.subscription.updated",
      data: {
        object: {
          id: subId,
          status,
          metadata: { orgId, plan },
          items: { data: [{ price: { id: "price_unknown" }, current_period_end: Math.floor(Date.now() / 1000) + 86400 * 30 }] },
        },
      },
    });

    await postWebhook(update("active", "team"));
    expect(await planOf(c, orgId)).toBe("team");
    await postWebhook(update("past_due", "team"));
    expect(await planOf(c, orgId)).toBe("team"); // grace period while Stripe retries the card
    await postWebhook(update("unpaid", "team"));
    expect(await planOf(c, orgId)).toBe("team"); // unpaid maps to past_due
    await postWebhook(update("incomplete_expired", "team"));
    expect(await planOf(c, orgId)).toBe("free");

    const [sub] = await env.ctx.db.select().from(subscriptions).where(eq(subscriptions.orgId, orgId));
    expect(sub!.currentPeriodEnd).toBeInstanceOf(Date);
  });

  it("ignores unknown event types and events for unknown orgs", async () => {
    expect((await postWebhook({ id: evtId(), type: "invoice.paid", data: { object: {} } })).json().result).toBe("ignored");
    const ghost = checkoutCompleted("00000000-0000-4000-8000-000000000000", "pro");
    expect((await postWebhook(ghost)).json().result).toBe("ignored");
    const junk = checkoutCompleted("not-a-uuid", "pro");
    expect((await postWebhook(junk)).json().result).toBe("ignored");
    const badPlan = checkoutCompleted((await newOrg()).orgId, "enterprise");
    expect((await postWebhook(badPlan)).json().result).toBe("ignored");
  });
});

describe("mock checkout flow", () => {
  it("checkout returns the simulated checkout page, completing it upgrades the plan", async () => {
    const { orgId, c } = await newOrg();
    const checkout = await c.post(`/api/orgs/${orgId}/billing/checkout`, { plan: "pro" });
    expect(checkout.statusCode).toBe(200);
    expect(checkout.json().url).toBe(`http://localhost:5175/app/${orgId}/billing/mock-checkout?plan=pro`);

    const done = await c.post(`/api/orgs/${orgId}/billing/mock/complete`, { plan: "pro" });
    expect(done.statusCode).toBe(200);
    expect(done.json().subscription).toMatchObject({ plan: "pro", status: "active", provider: "mock" });

    const billing = (await c.get(`/api/orgs/${orgId}/billing`)).json();
    expect(billing).toMatchObject({ mode: "mock", canManage: true, portalAvailable: false });
    expect(billing.limits.maxMembers).toBe(10);

    expect((await c.post(`/api/orgs/${orgId}/billing/checkout`, { plan: "pro" })).statusCode).toBe(409);
    expect((await c.post(`/api/orgs/${orgId}/billing/checkout`, { plan: "enterprise" })).statusCode).toBe(400);
    expect((await c.post(`/api/orgs/${orgId}/billing/portal`)).statusCode).toBe(400);

    expect((await c.post(`/api/orgs/${orgId}/billing/mock/cancel`)).statusCode).toBe(200);
    expect(await planOf(c, orgId)).toBe("free");
    expect((await c.post(`/api/orgs/${orgId}/billing/mock/cancel`)).statusCode).toBe(400);
  });

  it("publishes the plan catalogue", async () => {
    const res = await env.app.inject({ method: "GET", url: "/api/plans" });
    expect(res.json().plans.map((p: { id: string }) => p.id)).toEqual(["free", "pro", "team"]);
  });
});

describe("plan limits on projects", () => {
  it("Free allows 3 projects; upgrading lifts the limit", async () => {
    const { orgId, c } = await newOrg();
    for (let i = 1; i <= 3; i++) {
      expect((await c.post(`/api/orgs/${orgId}/projects`, { name: `P${i}` })).statusCode).toBe(201);
    }
    const blocked = await c.post(`/api/orgs/${orgId}/projects`, { name: "P4" });
    expect(blocked.statusCode).toBe(402);
    expect(blocked.json().error).toMatch(/Free plan allows 3 projects/);

    await c.post(`/api/orgs/${orgId}/billing/mock/complete`, { plan: "pro" });
    expect((await c.post(`/api/orgs/${orgId}/projects`, { name: "P4" })).statusCode).toBe(201);
  });

  it("concurrent creates cannot overshoot the limit", async () => {
    const { orgId, c } = await newOrg();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => c.post(`/api/orgs/${orgId}/projects`, { name: `Race ${i}` })),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(3);
    expect((await c.get(`/api/orgs/${orgId}/projects`)).json().projects).toHaveLength(3);
  });
});
