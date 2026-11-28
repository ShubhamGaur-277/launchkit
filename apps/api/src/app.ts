import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { HttpError } from "./lib/errors.js";
import { registerAuthHooks } from "./plugins/auth.js";
import { registerAccountRoutes } from "./routes/account.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerBillingRoutes, billingWebhookPlugin } from "./routes/billing.js";
import { registerDevRoutes } from "./routes/dev.js";
import { registerInviteRoutes } from "./routes/invites.js";
import { registerOrgRoutes } from "./routes/orgs.js";
import { registerProjectRoutes } from "./routes/projects.js";
import type { BillingProvider } from "./services/billing/provider.js";
import type { Mailer } from "./services/mailer.js";

export interface AppContext {
  config: Config;
  db: Db;
  dbKind: "pglite" | "postgres";
  billing: BillingProvider;
  mailer: Mailer;
}

export interface BuildOptions {
  logger?: FastifyServerOptions["logger"];
}

export async function buildApp(ctx: AppContext, opts: BuildOptions = {}): Promise<FastifyInstance> {
  const { config } = ctx;
  const app = Fastify({
    logger: opts.logger ?? {
      level: config.LOG_LEVEL,
      // Structured JSON logs; never log credentials.
      redact: ["req.headers.cookie", "req.headers.authorization", 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]'],
    },
    bodyLimit: 256 * 1024,
    trustProxy: config.TRUST_PROXY,
    requestIdHeader: "x-request-id",
    genReqId: () => randomUUID(),
  });

  app.addHook("onSend", async (req, reply) => {
    reply.header("x-request-id", req.id);
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        // Only ask browsers to upgrade to HTTPS when we are actually served over HTTPS.
        upgradeInsecureRequests: config.cookieSecure ? [] : null,
      },
    },
    // HSTS only makes sense once you are actually on HTTPS.
    hsts: config.NODE_ENV === "production",
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_req, ctx) =>
      new HttpError(429, `Too many attempts. Try again in ${ctx.after}.`, "rate_limited"),
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: err.message, code: err.code });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: (err as Error).message });
    }
    req.log.error(err, "unhandled error");
    return reply.code(500).send({ error: "Something went wrong. Please try again." });
  });

  registerAuthHooks(app, ctx);

  app.get("/api/health", async () => {
    const started = Date.now();
    await ctx.db.execute("select 1");
    return {
      ok: true,
      database: ctx.dbKind,
      billing: ctx.billing.mode,
      demo: config.DEMO_ENABLED,
      dbLatencyMs: Date.now() - started,
    };
  });

  registerAuthRoutes(app, ctx);
  registerAccountRoutes(app, ctx);
  registerOrgRoutes(app, ctx);
  registerInviteRoutes(app, ctx);
  registerProjectRoutes(app, ctx);
  registerBillingRoutes(app, ctx);
  await app.register(billingWebhookPlugin, ctx);
  registerAdminRoutes(app, ctx);
  if (config.devOutboxEnabled) registerDevRoutes(app, ctx);

  // Single-container deploys: serve the built React app and fall back to index.html for SPA routes.
  const webDir = config.WEB_DIST_DIR ? resolve(config.WEB_DIST_DIR) : null;
  if (webDir && existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.code(404).send({ error: "Not found." });
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "Not found." }));
  }

  return app;
}
