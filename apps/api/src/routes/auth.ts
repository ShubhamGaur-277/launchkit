import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app.js";
import { passwordResetTokens, users } from "../db/schema.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { badRequest, conflict, notFound, parse, unauthorized } from "../lib/errors.js";
import { hashPassword, verifyAgainstDummy, verifyPassword } from "../lib/password.js";
import { emailSchema, nameSchema, passwordSchema } from "../lib/validation.js";
import { clearSessionCookie, issueCsrfToken, requireUser, setSessionCookie } from "../plugins/auth.js";
import { createOrganization, listUserOrgs } from "../services/orgs.js";
import { DEMO_EMAIL, resetDemo } from "../services/seed.js";
import { createSession, deleteSession, deleteUserSessions } from "../services/sessions.js";

const signupBody = z.object({ name: nameSchema, email: emailSchema, password: passwordSchema });
const loginBody = z.object({ email: emailSchema, password: z.string().min(1, "Required").max(200) });
const forgotBody = z.object({ email: emailSchema });
const resetBody = z.object({ token: z.string().min(20).max(200), password: passwordSchema });

const RESET_TTL_MS = 60 * 60 * 1000;

const publicUser = (u: { id: string; email: string; name: string; isAdmin: boolean; isDemo: boolean }) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  isAdmin: u.isAdmin,
  isDemo: u.isDemo,
});

function isUniqueViolation(err: unknown) {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config } = ctx;
  const rateLimit = { max: config.AUTH_RATE_LIMIT_MAX, timeWindow: config.AUTH_RATE_LIMIT_WINDOW_MS };

  /** Start a fresh session (always a new id: prevents session fixation) and return the new CSRF token. */
  async function signIn(req: Parameters<typeof issueCsrfToken>[0], reply: Parameters<typeof issueCsrfToken>[1], userId: string) {
    if (req.sessionId) await deleteSession(db, req.sessionId);
    const session = await createSession(db, userId, config.SESSION_TTL_HOURS, req.headers["user-agent"]);
    setSessionCookie(reply, ctx, session.token, session.expiresAt);
    return issueCsrfToken(req, reply, ctx, session.id);
  }

  app.get("/api/auth/csrf", async (req, reply) => ({ csrfToken: issueCsrfToken(req, reply, ctx) }));

  app.post("/api/auth/signup", { config: { rateLimit } }, async (req, reply) => {
    const body = parse(signupBody, req.body);
    const passwordHash = await hashPassword(body.password);
    let user;
    try {
      user = await db.transaction(async (tx) => {
        const [u] = await tx.insert(users).values({ email: body.email, name: body.name, passwordHash }).returning();
        await createOrganization(tx, { name: `${body.name.split(" ")[0]}'s workspace`, ownerId: u!.id, personal: true });
        return u!;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict("An account with this email already exists. Try signing in.", "email_taken");
      throw err;
    }
    const csrfToken = await signIn(req, reply, user.id);
    req.log.info({ userId: user.id }, "user signed up");
    return reply.code(201).send({ user: publicUser(user), csrfToken });
  });

  app.post("/api/auth/login", { config: { rateLimit } }, async (req, reply) => {
    const body = parse(loginBody, req.body);
    const [user] = await db.select().from(users).where(eq(users.email, body.email));
    const ok = user ? await verifyPassword(user.passwordHash, body.password) : await verifyAgainstDummy(body.password);
    if (!user || !ok) {
      req.log.warn({ email: body.email }, "failed login");
      throw unauthorized("Incorrect email or password.");
    }
    const csrfToken = await signIn(req, reply, user.id);
    return { user: publicUser(user), csrfToken };
  });

  app.post("/api/auth/demo", { config: { rateLimit } }, async (req, reply) => {
    if (!config.DEMO_ENABLED) throw notFound("The demo is disabled.");
    let [demo] = await db.select().from(users).where(eq(users.email, DEMO_EMAIL));
    if (!demo) {
      await resetDemo(db);
      [demo] = await db.select().from(users).where(eq(users.email, DEMO_EMAIL));
    }
    const csrfToken = await signIn(req, reply, demo!.id);
    return { user: publicUser(demo!), csrfToken };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    if (req.sessionId) await deleteSession(db, req.sessionId);
    clearSessionCookie(reply, ctx);
    return { ok: true };
  });

  app.get("/api/auth/me", async (req, reply) => {
    const user = requireUser(req);
    const [full] = await db.select().from(users).where(eq(users.id, user.id));
    return { user: publicUser(full!), orgs: await listUserOrgs(db, user.id), csrfToken: issueCsrfToken(req, reply, ctx) };
  });

  app.post("/api/auth/forgot-password", { config: { rateLimit } }, async (req, reply) => {
    const { email } = parse(forgotBody, req.body);
    const [user] = await db.select().from(users).where(eq(users.email, email));
    // Same response whether or not the account exists, so this endpoint cannot enumerate emails.
    if (user && !user.isDemo) {
      const token = randomToken();
      await db.insert(passwordResetTokens).values({
        userId: user.id,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + RESET_TTL_MS),
      });
      const link = `${config.APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
      await ctx.mailer.send({
        to: user.email,
        subject: "Reset your LaunchKit password",
        text: `Hi ${user.name},\n\nSomeone (hopefully you) asked to reset your password. This link works once and expires in 1 hour:\n\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
      });
    }
    return reply.code(202).send({ ok: true, message: "If an account exists for that email, a reset link is on its way." });
  });

  app.post("/api/auth/reset-password", { config: { rateLimit } }, async (req) => {
    const body = parse(resetBody, req.body);
    const [row] = await db
      .select()
      .from(passwordResetTokens)
      .where(
        and(
          eq(passwordResetTokens.tokenHash, sha256(body.token)),
          isNull(passwordResetTokens.usedAt),
          gt(passwordResetTokens.expiresAt, new Date()),
        ),
      );
    if (!row) throw badRequest("This reset link is invalid or has expired. Request a new one.", "invalid_token");

    const passwordHash = await hashPassword(body.password);
    await db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, row.userId));
      // Burn this token and any other outstanding ones for the same user.
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokens.userId, row.userId), isNull(passwordResetTokens.usedAt)));
    });
    // A reset means the old password may be compromised: sign out every device.
    await deleteUserSessions(db, row.userId);
    req.log.info({ userId: row.userId }, "password reset");
    return { ok: true };
  });
}
