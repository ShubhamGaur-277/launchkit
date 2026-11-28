import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app.js";
import { users } from "../db/schema.js";
import { badRequest, parse } from "../lib/errors.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { nameSchema, passwordSchema } from "../lib/validation.js";
import { forbidDemo, requireUser } from "../plugins/auth.js";
import { deleteUserSessions } from "../services/sessions.js";

const profileBody = z.object({ name: nameSchema });
const passwordBody = z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema });

export function registerAccountRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config } = ctx;

  app.patch("/api/account", async (req) => {
    const user = requireUser(req);
    forbidDemo(user);
    const { name } = parse(profileBody, req.body);
    await db.update(users).set({ name }).where(eq(users.id, user.id));
    return { ok: true };
  });

  app.post(
    "/api/account/password",
    { config: { rateLimit: { max: config.AUTH_RATE_LIMIT_MAX, timeWindow: config.AUTH_RATE_LIMIT_WINDOW_MS } } },
    async (req) => {
      const user = requireUser(req);
      forbidDemo(user);
      const body = parse(passwordBody, req.body);
      const [row] = await db.select().from(users).where(eq(users.id, user.id));
      if (!row || !(await verifyPassword(row.passwordHash, body.currentPassword))) {
        throw badRequest("Your current password is incorrect.", "wrong_password");
      }
      await db.update(users).set({ passwordHash: await hashPassword(body.newPassword) }).where(eq(users.id, user.id));
      // Keep this device signed in, sign out every other one.
      await deleteUserSessions(db, user.id, req.sessionId ?? undefined);
      return { ok: true };
    },
  );
}
