import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestEnv, extractLinkToken, latestEmail, uniqueEmail, type TestEnv } from "./helpers.js";

let env: TestEnv;
let alice: Client; // owner of org A
let bob: Client; // owner of org B
let orgA: string;
let orgB: string;
let projectB: string;

beforeAll(async () => {
  env = await createTestEnv({}, { seed: true });
  alice = new Client(env.app);
  bob = new Client(env.app);
  await alice.signup(uniqueEmail("alice"), undefined, "Alice");
  await bob.signup(uniqueEmail("bob"), undefined, "Bob");
  orgA = await alice.createOrg("Alpha Inc");
  orgB = await bob.createOrg("Bravo LLC");
  const p = await bob.post(`/api/orgs/${orgB}/projects`, { name: "Bravo secret plan" });
  projectB = p.json().project.id;
});
afterAll(async () => {
  await env.close();
});

/** Invite `email` to `orgId` as `role` and accept it with a fresh client. */
async function addMember(owner: Client, orgId: string, role: "admin" | "member") {
  const email = uniqueEmail(role);
  expect((await owner.post(`/api/orgs/${orgId}/invites`, { email, role })).statusCode).toBe(201);
  const token = extractLinkToken((await latestEmail(env, email))!.text, "invite/");
  const c = new Client(env.app);
  await c.signup(email);
  expect((await c.post(`/api/invites/${token}/accept`)).statusCode).toBe(200);
  return c;
}

describe("org isolation", () => {
  it("user A cannot read anything in org B (404, not 403, so ids can't be probed)", async () => {
    for (const path of ["", "/members", "/projects", "/billing", `/projects/${projectB}`]) {
      const res = await alice.get(`/api/orgs/${orgB}${path}`);
      expect(res.statusCode, path).toBe(404);
    }
  });

  it("user A cannot write to org B", async () => {
    expect((await alice.post(`/api/orgs/${orgB}/projects`, { name: "Injected" })).statusCode).toBe(404);
    expect((await alice.patch(`/api/orgs/${orgB}`, { name: "Pwned" })).statusCode).toBe(404);
    expect((await alice.del(`/api/orgs/${orgB}`)).statusCode).toBe(404);
    expect((await alice.post(`/api/orgs/${orgB}/invites`, { email: uniqueEmail() })).statusCode).toBe(404);
    expect((await alice.post(`/api/orgs/${orgB}/billing/mock/complete`, { plan: "team" })).statusCode).toBe(404);
  });

  it("cannot reach org B's project through org A's URL", async () => {
    expect((await alice.get(`/api/orgs/${orgA}/projects/${projectB}`)).statusCode).toBe(404);
    expect((await alice.patch(`/api/orgs/${orgA}/projects/${projectB}`, { name: "x" })).statusCode).toBe(404);
    expect((await alice.post(`/api/orgs/${orgA}/projects/${projectB}/tasks`, { title: "x" })).statusCode).toBe(404);
    expect((await alice.del(`/api/orgs/${orgA}/projects/${projectB}`)).statusCode).toBe(404);
    // Bob's project is untouched.
    const res = await bob.get(`/api/orgs/${orgB}/projects/${projectB}`);
    expect(res.json().project.name).toBe("Bravo secret plan");
  });

  it("only lists the user's own orgs", async () => {
    const ids = (await alice.get("/api/orgs")).json().orgs.map((o: { id: string }) => o.id);
    expect(ids).toContain(orgA);
    expect(ids).not.toContain(orgB);
  });

  it("returns 404 for malformed ids instead of a database error", async () => {
    expect((await alice.get("/api/orgs/not-a-uuid/projects")).statusCode).toBe(404);
    expect((await alice.get(`/api/orgs/${orgA}/projects/123`)).statusCode).toBe(404);
  });
});

describe("roles", () => {
  let member: Client;
  let admin: Client;

  beforeAll(async () => {
    // Org A needs seats for an owner + admin + member, so upgrade it (mock billing).
    expect((await alice.post(`/api/orgs/${orgA}/billing/mock/complete`, { plan: "pro" })).statusCode).toBe(200);
    member = await addMember(alice, orgA, "member");
    admin = await addMember(alice, orgA, "admin");
  });

  it("members can work with projects but not manage the org", async () => {
    const p = await member.post(`/api/orgs/${orgA}/projects`, { name: "Member project" });
    expect(p.statusCode).toBe(201);
    const id = p.json().project.id;
    expect((await member.del(`/api/orgs/${orgA}/projects/${id}`)).statusCode).toBe(403);
    expect((await member.patch(`/api/orgs/${orgA}`, { name: "Renamed" })).statusCode).toBe(403);
    expect((await member.post(`/api/orgs/${orgA}/invites`, { email: uniqueEmail() })).statusCode).toBe(403);
    expect((await member.post(`/api/orgs/${orgA}/billing/checkout`, { plan: "team" })).statusCode).toBe(403);
    expect((await member.del(`/api/orgs/${orgA}/members/${admin.user!.id}`)).statusCode).toBe(403);
    // Members don't see pending invites (they contain other people's emails).
    expect((await member.get(`/api/orgs/${orgA}/members`)).json().invites).toEqual([]);
  });

  it("admins can invite and delete projects but cannot change roles or delete the org", async () => {
    expect((await admin.post(`/api/orgs/${orgA}/invites`, { email: uniqueEmail() })).statusCode).toBe(201);
    const p = await admin.post(`/api/orgs/${orgA}/projects`, { name: "Temp" });
    expect((await admin.del(`/api/orgs/${orgA}/projects/${p.json().project.id}`)).statusCode).toBe(200);
    expect((await admin.patch(`/api/orgs/${orgA}/members/${member.user!.id}`, { role: "admin" })).statusCode).toBe(403);
    expect((await admin.del(`/api/orgs/${orgA}`)).statusCode).toBe(403);
    expect((await admin.del(`/api/orgs/${orgA}/members/${alice.user!.id}`)).statusCode).toBe(403);
  });

  it("owners can change roles, but not their own", async () => {
    expect((await alice.patch(`/api/orgs/${orgA}/members/${member.user!.id}`, { role: "admin" })).statusCode).toBe(200);
    expect((await alice.patch(`/api/orgs/${orgA}/members/${member.user!.id}`, { role: "member" })).statusCode).toBe(200);
    expect((await alice.patch(`/api/orgs/${orgA}/members/${alice.user!.id}`, { role: "member" })).statusCode).toBe(400);
  });

  it("the last owner cannot leave, and the personal workspace cannot be deleted", async () => {
    const leave = await alice.del(`/api/orgs/${orgA}/members/${alice.user!.id}`);
    expect(leave.statusCode).toBe(409);
    expect((await alice.del(`/api/orgs/${await alice.personalOrgId()}`)).statusCode).toBe(400);
  });

  it("a member can leave on their own", async () => {
    const extra = await addMember(alice, orgA, "member");
    expect((await extra.del(`/api/orgs/${orgA}/members/${extra.user!.id}`)).statusCode).toBe(200);
    expect((await extra.get(`/api/orgs/${orgA}`)).statusCode).toBe(404);
  });
});

describe("platform admin", () => {
  it("blocks the admin API for regular users and anonymous visitors", async () => {
    expect((await alice.get("/api/admin/stats")).statusCode).toBe(403);
    expect((await alice.post("/api/admin/demo/reset")).statusCode).toBe(403);
    expect((await new Client(env.app).get("/api/admin/users")).statusCode).toBe(401);
  });

  it("lets the seeded admin see users, orgs, subscriptions and MRR", async () => {
    const admin = new Client(env.app);
    expect((await admin.login(env.ctx.config.ADMIN_EMAIL, env.ctx.config.ADMIN_PASSWORD!)).statusCode).toBe(200);
    const stats = (await admin.get("/api/admin/stats")).json();
    expect(stats.users).toBeGreaterThan(5);
    expect(stats.mrrCents).toBeGreaterThan(0);
    expect(stats.activeSubscriptions).toBeGreaterThan(0);
    expect((await admin.get("/api/admin/users")).json().users.length).toBe(stats.users);
    const orgs = (await admin.get("/api/admin/orgs")).json().orgs;
    expect(orgs.find((o: { id: string }) => o.id === orgA)).toMatchObject({ plan: "pro" });
    const subs = (await admin.get("/api/admin/subscriptions")).json().subscriptions;
    expect(subs.reduce((s: number, x: { mrrCents: number }) => s + x.mrrCents, 0)).toBe(stats.mrrCents);
  });
});
