import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { sessions, users } from "../src/db/schema.js";
import { sha256 } from "../src/lib/crypto.js";
import { Client, createTestEnv, uniqueEmail, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env.close();
});

const PASSWORD = "correct-horse-battery";

describe("health and security headers", () => {
  it("reports health with database and billing mode", async () => {
    const res = await env.app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, database: "pglite", billing: "mock" });
  });

  it("sends security headers and a request id", async () => {
    const res = await env.app.inject({ method: "GET", url: "/api/health" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(res.headers["x-request-id"]).toBeTruthy();
  });
});

describe("signup", () => {
  it("creates the user, a personal org and an httpOnly SameSite=Lax session cookie", async () => {
    const c = new Client(env.app);
    const email = uniqueEmail("signup");
    const res = await c.signup(email);
    expect(res.json().user).toMatchObject({ email, isAdmin: false });

    const cookie = (res.cookies as Array<{ name: string; httpOnly?: boolean; sameSite?: string; secure?: boolean }>).find(
      (x) => x.name === "lk_session",
    )!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe("Lax");
    expect(cookie.secure).toBeFalsy(); // not production

    const me = await c.me();
    expect(me.statusCode).toBe(200);
    expect(me.json().orgs).toHaveLength(1);
    expect(me.json().orgs[0]).toMatchObject({ personal: true, role: "owner", plan: "free" });
  });

  it("stores only a hash of the session token and an argon2 hash of the password", async () => {
    const c = new Client(env.app);
    const email = uniqueEmail("hash");
    await c.signup(email);
    const token = c.cookies.get("lk_session")!;
    const [row] = await env.ctx.db.select().from(sessions).where(eq(sessions.id, sha256(token)));
    expect(row).toBeDefined();
    const all = await env.ctx.db.select({ id: sessions.id }).from(sessions);
    expect(all.some((s) => s.id === token)).toBe(false);
    const [user] = await env.ctx.db.select().from(users).where(eq(users.email, email));
    expect(user!.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it("rejects duplicate emails case-insensitively", async () => {
    const email = uniqueEmail("dupe");
    await new Client(env.app).signup(email);
    const res = await new Client(env.app).post("/api/auth/signup", { email: email.toUpperCase(), password: PASSWORD, name: "X" });
    expect(res.statusCode).toBe(409);
  });

  it("validates input with clear messages", async () => {
    const c = new Client(env.app);
    const short = await c.post("/api/auth/signup", { email: uniqueEmail(), password: "short", name: "X" });
    expect(short.statusCode).toBe(400);
    expect(short.json().error).toMatch(/at least 10/);
    const bad = await c.post("/api/auth/signup", { email: "not-an-email", password: PASSWORD, name: "X" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/email/i);
  });
});

describe("login and logout", () => {
  it("rejects a wrong password and an unknown email with the same message", async () => {
    const email = uniqueEmail("login");
    await new Client(env.app).signup(email);
    const wrong = await new Client(env.app).login(email, "wrong-password-123");
    const unknown = await new Client(env.app).login(uniqueEmail("nobody"), PASSWORD);
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error).toBe(unknown.json().error);
  });

  it("logs in with the right password and logs out", async () => {
    const email = uniqueEmail("inout");
    await new Client(env.app).signup(email);
    const c = new Client(env.app);
    expect((await c.login(email, PASSWORD)).statusCode).toBe(200);
    expect((await c.me()).statusCode).toBe(200);
    const stolen = c.cookies.get("lk_session")!;

    expect((await c.post("/api/auth/logout")).statusCode).toBe(200);
    expect((await c.me()).statusCode).toBe(401);
    // Replaying the old cookie after logout must not work: the server-side session is gone.
    const replay = await env.app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: `lk_session=${stolen}` } });
    expect(replay.statusCode).toBe(401);
  });

  it("issues a new session id on every login (no session fixation)", async () => {
    const email = uniqueEmail("fixation");
    const c = new Client(env.app);
    await c.signup(email);
    const first = c.cookies.get("lk_session");
    await c.login(email, PASSWORD);
    expect(c.cookies.get("lk_session")).not.toBe(first);
    const replay = await env.app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: `lk_session=${first}` } });
    expect(replay.statusCode).toBe(401);
  });

  it("requires a session for protected routes", async () => {
    const res = await new Client(env.app).get("/api/orgs");
    expect(res.statusCode).toBe(401);
  });
});

describe("session expiry", () => {
  it("rejects and deletes an expired session", async () => {
    const c = new Client(env.app);
    await c.signup(uniqueEmail("expiry"));
    const id = sha256(c.cookies.get("lk_session")!);
    await env.ctx.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.id, id));
    expect((await c.me()).statusCode).toBe(401);
    expect(await env.ctx.db.select().from(sessions).where(eq(sessions.id, id))).toHaveLength(0);
  });

  it("slides the expiry forward when less than half the lifetime remains", async () => {
    const c = new Client(env.app);
    await c.signup(uniqueEmail("sliding"));
    const id = sha256(c.cookies.get("lk_session")!);
    const soon = new Date(Date.now() + 3600_000);
    await env.ctx.db.update(sessions).set({ expiresAt: soon }).where(eq(sessions.id, id));
    expect((await c.me()).statusCode).toBe(200);
    const [row] = await env.ctx.db.select().from(sessions).where(eq(sessions.id, id));
    expect(row!.expiresAt.getTime()).toBeGreaterThan(soon.getTime() + 24 * 3600_000);
  });
});

describe("CSRF protection", () => {
  it("rejects state-changing requests without a CSRF token", async () => {
    const c = new Client(env.app);
    await c.signup(uniqueEmail("csrf"));
    const res = await c.request("POST", "/api/orgs", { name: "No token" }, { csrf: false });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("csrf");
  });

  it("rejects a forged or foreign CSRF token", async () => {
    const a = new Client(env.app);
    const b = new Client(env.app);
    await a.signup(uniqueEmail("csrfa"));
    await b.signup(uniqueEmail("csrfb"));
    const forged = await a.request("POST", "/api/orgs", { name: "x" }, { csrf: "forged-token" });
    expect(forged.statusCode).toBe(403);
    // B's valid token is useless with A's session: tokens are bound to the session.
    const foreign = await a.request("POST", "/api/orgs", { name: "x" }, { csrf: b.csrf! });
    expect(foreign.statusCode).toBe(403);
    const ok = await a.post("/api/orgs", { name: "With token" });
    expect(ok.statusCode).toBe(201);
  });

  it("protects the login form too (pre-session token) and rotates the token on login", async () => {
    const email = uniqueEmail("logincsrf");
    await new Client(env.app).signup(email);
    const c = new Client(env.app);
    const noToken = await c.request("POST", "/api/auth/login", { email, password: PASSWORD }, { csrf: false });
    expect(noToken.statusCode).toBe(403);

    await c.refreshCsrf();
    const anonToken = c.csrf!;
    expect((await c.login(email, PASSWORD)).statusCode).toBe(200);
    expect(c.csrf).not.toBe(anonToken);
    const stale = await c.request("POST", "/api/orgs", { name: "x" }, { csrf: anonToken });
    expect(stale.statusCode).toBe(403);
  });

  it("does not require a token for safe methods", async () => {
    const c = new Client(env.app);
    await c.signup(uniqueEmail("safe"));
    const res = await c.request("GET", "/api/orgs", undefined, { csrf: false });
    expect(res.statusCode).toBe(200);
  });
});

describe("rate limiting", () => {
  it("returns 429 after too many login attempts from one IP", async () => {
    const limited = await createTestEnv({ AUTH_RATE_LIMIT_MAX: "3" });
    try {
      const c = new Client(limited.app, "10.0.0.7");
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) {
        codes.push((await c.login("someone@example.com", "wrong-password-123")).statusCode);
      }
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      expect(codes[3]).toBe(429);
      // A different client IP is unaffected.
      const other = new Client(limited.app, "10.0.0.8");
      expect((await other.login("someone@example.com", "wrong-password-123")).statusCode).toBe(401);
    } finally {
      await limited.close();
    }
  });
});

describe("production cookie settings", () => {
  it("marks the session cookie Secure in production", async () => {
    const prod = await createTestEnv({ NODE_ENV: "production", SESSION_SECRET: "x".repeat(40) });
    try {
      const c = new Client(prod.app);
      const res = await c.signup(uniqueEmail("prod"));
      const cookie = (res.cookies as Array<{ name: string; secure?: boolean }>).find((x) => x.name === "lk_session")!;
      expect(cookie.secure).toBe(true);
      // The dev outbox is off in production.
      expect((await c.get("/api/dev/outbox")).statusCode).toBe(404);
    } finally {
      await prod.close();
    }
  });

  it("refuses to start in production with the default session secret", () => {
    expect(() => loadConfig({ NODE_ENV: "production" })).toThrow(/SESSION_SECRET/);
  });

  it("refuses half-configured Stripe", () => {
    expect(() => loadConfig({ STRIPE_SECRET_KEY: "sk_test_123" })).toThrow(/STRIPE_WEBHOOK_SECRET/);
  });
});

describe("account", () => {
  it("changes the password and signs out other devices", async () => {
    const email = uniqueEmail("pw");
    const laptop = new Client(env.app);
    await laptop.signup(email);
    const phone = new Client(env.app);
    await phone.login(email, PASSWORD);

    const wrong = await laptop.post("/api/account/password", { currentPassword: "nope-nope-nope", newPassword: "another-good-pass" });
    expect(wrong.statusCode).toBe(400);
    const ok = await laptop.post("/api/account/password", { currentPassword: PASSWORD, newPassword: "another-good-pass" });
    expect(ok.statusCode).toBe(200);
    expect((await laptop.me()).statusCode).toBe(200);
    expect((await phone.me()).statusCode).toBe(401);
    expect((await new Client(env.app).login(email, "another-good-pass")).statusCode).toBe(200);
  });
});
