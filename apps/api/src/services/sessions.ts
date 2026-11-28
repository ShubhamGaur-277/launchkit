import { createHmac } from "node:crypto";
import { and, eq, lt, ne } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { sessions, users } from "../db/schema.js";
import { randomToken, sha256 } from "../lib/crypto.js";

export const SESSION_COOKIE = "lk_session";
export const ANON_CSRF_COOKIE = "lk_csrf";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  isDemo: boolean;
}

export async function createSession(db: Db, userId: string, ttlHours: number, userAgent?: string) {
  const token = randomToken();
  const id = sha256(token);
  const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
  await db.insert(sessions).values({ id, userId, expiresAt, userAgent: userAgent?.slice(0, 255) });
  return { token, id, expiresAt };
}

/**
 * Look up the session for a cookie token. Expired sessions are deleted. Sessions slide:
 * once less than half the lifetime remains, the expiry is pushed out (returned as `renewedUntil`).
 */
export async function resolveSession(db: Db, token: string, ttlHours: number) {
  const id = sha256(token);
  const [row] = await db
    .select({
      expiresAt: sessions.expiresAt,
      user: { id: users.id, email: users.email, name: users.name, isAdmin: users.isAdmin, isDemo: users.isDemo },
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, id));
  if (!row) return null;

  const now = Date.now();
  if (row.expiresAt.getTime() <= now) {
    await db.delete(sessions).where(eq(sessions.id, id));
    return null;
  }
  let renewedUntil: Date | null = null;
  const ttlMs = ttlHours * 3600_000;
  if (row.expiresAt.getTime() - now < ttlMs / 2) {
    renewedUntil = new Date(now + ttlMs);
    await db.update(sessions).set({ expiresAt: renewedUntil }).where(eq(sessions.id, id));
  }
  return { id, user: row.user satisfies SessionUser, renewedUntil };
}

export async function deleteSession(db: Db, id: string) {
  await db.delete(sessions).where(eq(sessions.id, id));
}

/** Sign out everywhere (optionally keeping the current session), e.g. after a password change. */
export async function deleteUserSessions(db: Db, userId: string, keepSessionId?: string) {
  await db
    .delete(sessions)
    .where(keepSessionId ? and(eq(sessions.userId, userId), ne(sessions.id, keepSessionId)) : eq(sessions.userId, userId));
}

export async function purgeExpiredSessions(db: Db) {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

/**
 * CSRF tokens are HMACs, so they cannot be forged without the server secret.
 * Signed-in: bound to the session id. Signed-out (login/signup forms): bound to a random
 * pre-session cookie. Either way the browser must echo it in the X-CSRF-Token header,
 * which a cross-site form or image tag cannot do.
 */
export function csrfToken(secret: string, binding: { sessionId: string } | { anonId: string }): string {
  const material = "sessionId" in binding ? `s:${binding.sessionId}` : `a:${binding.anonId}`;
  return createHmac("sha256", secret).update(material).digest("base64url");
}
