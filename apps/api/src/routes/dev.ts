import { desc } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app.js";
import { emailOutbox } from "../db/schema.js";

/**
 * Development-only email outbox. Disabled by default in production (DEV_OUTBOX_ENABLED):
 * it shows password reset and invite links for every account.
 */
export function registerDevRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get("/api/dev/outbox", async () => ({
    emails: await ctx.db.select().from(emailOutbox).orderBy(desc(emailOutbox.createdAt)).limit(50),
  }));

  app.delete("/api/dev/outbox", async () => {
    await ctx.db.delete(emailOutbox);
    return { ok: true };
  });
}
