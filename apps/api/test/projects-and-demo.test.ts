import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_EMAIL, DEMO_PASSWORD } from "../src/services/seed.js";
import { Client, createTestEnv, uniqueEmail, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv({ DEMO_RESET_TOKEN: "test-reset-token-1234567890" }, { seed: true });
});
afterAll(async () => {
  await env.close();
});

describe("projects and tasks", () => {
  it("supports full CRUD with task counts", async () => {
    const c = new Client(env.app);
    await c.signup(uniqueEmail("crud"));
    const orgId = await c.personalOrgId();

    const created = await c.post(`/api/orgs/${orgId}/projects`, { name: "  Launch  ", description: "Ship it" });
    expect(created.statusCode).toBe(201);
    const project = created.json().project;
    expect(project.name).toBe("Launch"); // trimmed by zod
    const base = `/api/orgs/${orgId}/projects/${project.id}`;

    const t1 = (await c.post(`${base}/tasks`, { title: "Write tests" })).json().task;
    const t2 = (await c.post(`${base}/tasks`, { title: "Deploy" })).json().task;
    expect(t2.position).toBe(t1.position + 1);
    expect((await c.patch(`${base}/tasks/${t1.id}`, { done: true })).json().task.done).toBe(true);

    const list = (await c.get(`/api/orgs/${orgId}/projects`)).json().projects;
    expect(list[0]).toMatchObject({ name: "Launch", taskCount: 2, doneCount: 1 });

    expect((await c.patch(base, { name: "Launch v2" })).json().project.name).toBe("Launch v2");
    expect((await c.patch(base, {})).statusCode).toBe(400);
    expect((await c.post(`${base}/tasks`, { title: "" })).statusCode).toBe(400);
    expect((await c.del(`${base}/tasks/${t2.id}`)).statusCode).toBe(200);
    expect((await c.get(base)).json().tasks).toHaveLength(1);
    expect((await c.del(base)).statusCode).toBe(200);
    expect((await c.get(base)).statusCode).toBe(404);
  });
});

describe("demo account", () => {
  it("logs in with one click and sees a populated workspace", async () => {
    const demo = new Client(env.app);
    const res = await demo.post("/api/auth/demo");
    expect(res.statusCode).toBe(200);
    expect(res.json().user).toMatchObject({ email: DEMO_EMAIL, isDemo: true });
    const orgs = (await demo.me()).json().orgs;
    const northwind = orgs.find((o: { name: string }) => o.name === "Northwind Studio");
    expect(northwind).toMatchObject({ plan: "pro", role: "owner" });
    const projects = (await demo.get(`/api/orgs/${northwind.id}/projects`)).json().projects;
    expect(projects.length).toBeGreaterThanOrEqual(3);
  });

  it("is read-mostly: account, invites and destructive org actions are blocked", async () => {
    const demo = new Client(env.app);
    await demo.post("/api/auth/demo");
    const orgId = (await demo.me()).json().orgs.find((o: { personal: boolean }) => !o.personal).id;
    const blocked = [
      await demo.post("/api/account/password", { currentPassword: DEMO_PASSWORD, newPassword: "hijacked-password" }),
      await demo.patch("/api/account", { name: "Hacker" }),
      await demo.post(`/api/orgs/${orgId}/invites`, { email: uniqueEmail() }),
      await demo.del(`/api/orgs/${orgId}`),
    ];
    for (const res of blocked) {
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe("demo");
    }
    // Password reset emails are never sent for the demo account.
    expect((await demo.post("/api/auth/forgot-password", { email: DEMO_EMAIL })).statusCode).toBe(202);
  });

  it("reset wipes visitor changes and restores the demo data", async () => {
    const demo = new Client(env.app);
    await demo.post("/api/auth/demo");
    const orgId = (await demo.me()).json().orgs.find((o: { personal: boolean }) => !o.personal).id;
    await demo.post(`/api/orgs/${orgId}/projects`, { name: "Visitor scribble" });
    await demo.createOrg("Visitor org");

    const admin = new Client(env.app);
    await admin.login(env.ctx.config.ADMIN_EMAIL, env.ctx.config.ADMIN_PASSWORD!);
    expect((await admin.post("/api/admin/demo/reset")).statusCode).toBe(200);

    expect((await demo.me()).statusCode).toBe(401); // old demo sessions are gone
    const fresh = new Client(env.app);
    await fresh.post("/api/auth/demo");
    const orgs = (await fresh.me()).json().orgs;
    expect(orgs.map((o: { name: string }) => o.name).sort()).toEqual(["Demo's workspace", "Northwind Studio"]);
    const nw = orgs.find((o: { name: string }) => o.name === "Northwind Studio");
    const names = (await fresh.get(`/api/orgs/${nw.id}/projects`)).json().projects.map((p: { name: string }) => p.name);
    expect(names).not.toContain("Visitor scribble");
  });

  it("can be reset by a scheduler with the bearer token only", async () => {
    const url = "/api/demo/reset";
    expect((await env.app.inject({ method: "POST", url })).statusCode).toBe(401);
    expect((await env.app.inject({ method: "POST", url, headers: { authorization: "Bearer wrong" } })).statusCode).toBe(401);
    const ok = await env.app.inject({ method: "POST", url, headers: { authorization: "Bearer test-reset-token-1234567890" } });
    expect(ok.statusCode).toBe(200);
  });

  it("can be turned off", async () => {
    const off = await createTestEnv({ DEMO_ENABLED: "false" });
    try {
      expect((await new Client(off.app).post("/api/auth/demo")).statusCode).toBe(404);
    } finally {
      await off.close();
    }
  });
});

describe("dev outbox", () => {
  it("lists emails in development", async () => {
    const c = new Client(env.app);
    const email = uniqueEmail("outbox");
    await c.signup(email);
    await c.post("/api/auth/forgot-password", { email });
    const emails = (await c.get("/api/dev/outbox")).json().emails;
    expect(emails.some((e: { to: string }) => e.to === email)).toBe(true);
  });
});
