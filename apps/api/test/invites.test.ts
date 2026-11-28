import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { invites } from "../src/db/schema.js";
import { sha256 } from "../src/lib/crypto.js";
import { Client, createTestEnv, extractLinkToken, latestEmail, uniqueEmail, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env.close();
});

async function ownerWithOrg(name = "Team") {
  const owner = new Client(env.app);
  await owner.signup(uniqueEmail("owner"), undefined, "Olivia Owner");
  return { owner, orgId: await owner.createOrg(name) };
}

async function invite(owner: Client, orgId: string, email: string, role: "admin" | "member" = "member") {
  const res = await owner.post(`/api/orgs/${orgId}/invites`, { email, role });
  return { res, token: res.statusCode === 201 ? extractLinkToken((await latestEmail(env, email))!.text, "invite/") : null };
}

describe("invites", () => {
  it("emails an invite link that a new user can preview and accept", async () => {
    const { owner, orgId } = await ownerWithOrg("Acme Rockets");
    const email = uniqueEmail("invitee");
    const { res, token } = await invite(owner, orgId, email, "admin");
    expect(res.statusCode).toBe(201);
    expect(res.json().invite).toMatchObject({ email, role: "admin" });

    const mail = await latestEmail(env, email);
    expect(mail!.subject).toContain("Acme Rockets");
    // Token is stored hashed.
    const [row] = await env.ctx.db.select().from(invites).where(eq(invites.tokenHash, sha256(token!)));
    expect(row).toBeDefined();

    const visitor = new Client(env.app);
    const preview = await visitor.get(`/api/invites/${token}`);
    expect(preview.statusCode).toBe(200);
    expect(preview.json().invite).toMatchObject({ orgName: "Acme Rockets", email, role: "admin", inviterName: "Olivia Owner" });

    expect((await visitor.post(`/api/invites/${token}/accept`)).statusCode).toBe(401);
    await visitor.signup(email);
    const accept = await visitor.post(`/api/invites/${token}/accept`);
    expect(accept.statusCode).toBe(200);
    expect(accept.json().orgId).toBe(orgId);

    const orgs = (await visitor.me()).json().orgs;
    expect(orgs.find((o: { id: string }) => o.id === orgId)).toMatchObject({ role: "admin" });
    // Used links are dead.
    expect((await visitor.get(`/api/invites/${token}`)).statusCode).toBe(404);
  });

  it("only the invited email can accept (a leaked link is useless to others)", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const { token } = await invite(owner, orgId, uniqueEmail("intended"));
    const intruder = new Client(env.app);
    await intruder.signup(uniqueEmail("intruder"));
    const res = await intruder.post(`/api/invites/${token}/accept`);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("wrong_account");
    expect((await intruder.get(`/api/orgs/${orgId}`)).statusCode).toBe(404);
  });

  it("enforces the Free plan seat limit (2 members, counting pending invites)", async () => {
    const { owner, orgId } = await ownerWithOrg();
    expect((await invite(owner, orgId, uniqueEmail("seat1"))).res.statusCode).toBe(201);
    const over = (await invite(owner, orgId, uniqueEmail("seat2"))).res;
    expect(over.statusCode).toBe(402);
    expect(over.json().code).toBe("plan_limit");

    // Upgrading to Pro lifts the limit to 10.
    expect((await owner.post(`/api/orgs/${orgId}/billing/mock/complete`, { plan: "pro" })).statusCode).toBe(200);
    expect((await invite(owner, orgId, uniqueEmail("seat2"))).res.statusCode).toBe(201);
  });

  it("re-checks the limit on accept if the plan was downgraded", async () => {
    const { owner, orgId } = await ownerWithOrg();
    await owner.post(`/api/orgs/${orgId}/billing/mock/complete`, { plan: "pro" });
    const e1 = uniqueEmail("a");
    const e2 = uniqueEmail("b");
    const i1 = await invite(owner, orgId, e1);
    const i2 = await invite(owner, orgId, e2);
    await owner.post(`/api/orgs/${orgId}/billing/mock/cancel`);

    const u1 = new Client(env.app);
    await u1.signup(e1);
    expect((await u1.post(`/api/invites/${i1.token}/accept`)).statusCode).toBe(200); // 2 of 2 seats
    const u2 = new Client(env.app);
    await u2.signup(e2);
    expect((await u2.post(`/api/invites/${i2.token}/accept`)).statusCode).toBe(402);
  });

  it("rejects inviting existing members and inviting into a personal workspace", async () => {
    const { owner, orgId } = await ownerWithOrg();
    expect((await invite(owner, orgId, owner.user!.email)).res.statusCode).toBe(409);
    expect((await invite(owner, await owner.personalOrgId(), uniqueEmail())).res.statusCode).toBe(400);
  });

  it("re-inviting the same email replaces the old link", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const email = uniqueEmail("resend");
    const first = await invite(owner, orgId, email);
    const second = await invite(owner, orgId, email);
    expect(second.res.statusCode).toBe(201);
    expect((await new Client(env.app).get(`/api/invites/${first.token}`)).statusCode).toBe(404);
    expect((await new Client(env.app).get(`/api/invites/${second.token}`)).statusCode).toBe(200);
    expect((await owner.get(`/api/orgs/${orgId}/members`)).json().invites).toHaveLength(1);
  });

  it("revoked and expired invites cannot be used", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const revoked = await invite(owner, orgId, uniqueEmail("revoked"));
    const inviteId = revoked.res.json().invite.id;
    expect((await owner.del(`/api/orgs/${orgId}/invites/${inviteId}`)).statusCode).toBe(200);
    expect((await new Client(env.app).get(`/api/invites/${revoked.token}`)).statusCode).toBe(404);

    await owner.post(`/api/orgs/${orgId}/billing/mock/complete`, { plan: "pro" });
    const expired = await invite(owner, orgId, uniqueEmail("expired"));
    await env.ctx.db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.tokenHash, sha256(expired.token!)));
    expect((await new Client(env.app).get(`/api/invites/${expired.token}`)).statusCode).toBe(404);
  });
});
