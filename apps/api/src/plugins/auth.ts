import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppContext } from "../app.js";
import { randomToken, safeEqual } from "../lib/crypto.js";
import { forbidden, unauthorized } from "../lib/errors.js";
import {
  ANON_CSRF_COOKIE,
  csrfToken,
  resolveSession,
  SESSION_COOKIE,
  type SessionUser,
} from "../services/sessions.js";

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
    /** SHA-256 id of the current session row (never the raw cookie token). */
    sessionId: string | null;
  }
  interface FastifyContextConfig {
    /** Set false on routes authenticated by other means (Stripe signature, bearer token). */
    csrf?: boolean;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function sessionCookieOptions(ctx: AppContext, expires: Date) {
  return {
    path: "/",
    httpOnly: true,
    secure: ctx.config.cookieSecure,
    sameSite: "lax" as const,
    expires,
  };
}

export function setSessionCookie(reply: FastifyReply, ctx: AppContext, token: string, expires: Date) {
  reply.setCookie(SESSION_COOKIE, token, sessionCookieOptions(ctx, expires));
}

export function clearSessionCookie(reply: FastifyReply, ctx: AppContext) {
  reply.clearCookie(SESSION_COOKIE, { path: "/", httpOnly: true, secure: ctx.config.cookieSecure, sameSite: "lax" });
}

/** Returns the CSRF token for this request's session, creating the pre-session cookie if needed. */
export function issueCsrfToken(req: FastifyRequest, reply: FastifyReply, ctx: AppContext, sessionId = req.sessionId): string {
  if (sessionId) return csrfToken(ctx.config.SESSION_SECRET, { sessionId });
  let anonId = req.cookies[ANON_CSRF_COOKIE];
  if (!anonId) {
    anonId = randomToken(18);
    reply.setCookie(ANON_CSRF_COOKIE, anonId, {
      path: "/",
      httpOnly: true,
      secure: ctx.config.cookieSecure,
      sameSite: "lax",
    });
  }
  return csrfToken(ctx.config.SESSION_SECRET, { anonId });
}

function expectedCsrf(req: FastifyRequest, ctx: AppContext): string | null {
  if (req.sessionId) return csrfToken(ctx.config.SESSION_SECRET, { sessionId: req.sessionId });
  const anonId = req.cookies[ANON_CSRF_COOKIE];
  return anonId ? csrfToken(ctx.config.SESSION_SECRET, { anonId }) : null;
}

export function registerAuthHooks(app: FastifyInstance, ctx: AppContext) {
  app.decorateRequest("user", null);
  app.decorateRequest("sessionId", null);

  // Resolve the session cookie on every request.
  app.addHook("onRequest", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const session = await resolveSession(ctx.db, token, ctx.config.SESSION_TTL_HOURS);
    if (!session) {
      clearSessionCookie(reply, ctx);
      return;
    }
    req.user = session.user;
    req.sessionId = session.id;
    if (session.renewedUntil) setSessionCookie(reply, ctx, token, session.renewedUntil);
  });

  // CSRF: every state-changing request must carry a valid X-CSRF-Token header.
  app.addHook("preHandler", async (req) => {
    if (SAFE_METHODS.has(req.method) || req.routeOptions.config?.csrf === false) return;
    const header = req.headers["x-csrf-token"];
    const expected = expectedCsrf(req, ctx);
    if (typeof header !== "string" || !expected || !safeEqual(header, expected)) {
      throw forbidden("Invalid or missing CSRF token. Refresh the page and try again.", "csrf");
    }
  });
}

export function requireUser(req: FastifyRequest): SessionUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

export function requireAdmin(req: FastifyRequest): SessionUser {
  const user = requireUser(req);
  if (!user.isAdmin) throw forbidden("Admins only.");
  return user;
}

/** The public demo account is read-mostly: account, membership and destructive org actions are off. */
export function forbidDemo(user: SessionUser) {
  if (user.isDemo) throw forbidden("This action is disabled in the demo account. Sign up for your own account to try it.", "demo");
}
