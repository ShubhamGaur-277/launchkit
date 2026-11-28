import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emailOutbox, passwordResetTokens } from "../src/db/schema.js";
import { sha256 } from "../src/lib/crypto.js";
import { Client, createTestEnv, extractLinkToken, latestEmail, uniqueEmail, type TestEnv } from "./helpers.js";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env.close();
});

const PASSWORD = "correct-horse-battery";
const NEW_PASSWORD = "brand-new-password-42";

async function requestReset(email: string) {
  const res = await new Client(env.app).post("/api/auth/forgot-password", { email });
  expect(res.statusCode).toBe(202);
  const mail = await latestEmail(env, email);
  return mail ? extractLinkToken(mail.text, "reset-password?token=") : null;
}

describe("password reset", () => {
  it("answers the same way for unknown emails and sends nothing", async () => {
    const email = uniqueEmail("ghost");
    const res = await new Client(env.app).post("/api/auth/forgot-password", { email });
    expect(res.statusCode).toBe(202);
    expect(await env.ctx.db.select().from(emailOutbox).where(eq(emailOutbox.to, email))).toHaveLength(0);
  });

  it("emails a link, resets the password and signs out every session", async () => {
    const email = uniqueEmail("reset");
    const victim = new Client(env.app);
    await victim.signup(email);

    const token = await requestReset(email);
    expect(token).toBeTruthy();
    // Only the hash is stored.
    const [row] = await env.ctx.db.select().from(passwordResetTokens).where(eq(passwordResetTokens.tokenHash, sha256(token!)));
    expect(row).toBeDefined();
    expect(row!.tokenHash).not.toBe(token);

    const res = await new Client(env.app).post("/api/auth/reset-password", { token, password: NEW_PASSWORD });
    expect(res.statusCode).toBe(200);

    expect((await victim.me()).statusCode).toBe(401);
    expect((await new Client(env.app).login(email, PASSWORD)).statusCode).toBe(401);
    expect((await new Client(env.app).login(email, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it("is single use", async () => {
    const email = uniqueEmail("once");
    await new Client(env.app).signup(email);
    const token = await requestReset(email);
    const c = new Client(env.app);
    expect((await c.post("/api/auth/reset-password", { token, password: NEW_PASSWORD })).statusCode).toBe(200);
    const again = await c.post("/api/auth/reset-password", { token, password: "yet-another-password" });
    expect(again.statusCode).toBe(400);
    expect(again.json().code).toBe("invalid_token");
  });

  it("invalidates older outstanding links once one is used", async () => {
    const email = uniqueEmail("older");
    await new Client(env.app).signup(email);
    const first = await requestReset(email);
    const second = await requestReset(email);
    expect(first).not.toBe(second);
    const c = new Client(env.app);
    expect((await c.post("/api/auth/reset-password", { token: second, password: NEW_PASSWORD })).statusCode).toBe(200);
    expect((await c.post("/api/auth/reset-password", { token: first, password: NEW_PASSWORD })).statusCode).toBe(400);
  });

  it("rejects expired links", async () => {
    const email = uniqueEmail("expired");
    await new Client(env.app).signup(email);
    const token = await requestReset(email);
    await env.ctx.db
      .update(passwordResetTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(passwordResetTokens.tokenHash, sha256(token!)));
    const res = await new Client(env.app).post("/api/auth/reset-password", { token, password: NEW_PASSWORD });
    expect(res.statusCode).toBe(400);
  });

  it("enforces the password policy on the new password", async () => {
    const email = uniqueEmail("weak");
    await new Client(env.app).signup(email);
    const token = await requestReset(email);
    const res = await new Client(env.app).post("/api/auth/reset-password", { token, password: "short" });
    expect(res.statusCode).toBe(400);
  });

  it("rejects made-up tokens", async () => {
    const res = await new Client(env.app).post("/api/auth/reset-password", { token: "x".repeat(43), password: NEW_PASSWORD });
    expect(res.statusCode).toBe(400);
  });
});
