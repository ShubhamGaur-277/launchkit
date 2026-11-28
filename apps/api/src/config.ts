import { z } from "zod";

/** Env vars are strings; z.coerce.boolean() would turn "false" into true, so parse explicitly. */
const bool = (fallback: boolean) =>
  z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === "true" || v === "1"));

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  PORT: z.coerce.number().int().default(3003),
  /** 127.0.0.1 for local dev; set 0.0.0.0 inside a container. */
  HOST: z.string().default("127.0.0.1"),
  /** Public URL of the web app, used to build links in emails and Stripe redirect URLs. */
  APP_URL: z.url().default("http://localhost:5175"),
  /** Set to true behind a load balancer (ALB, App Runner) so rate limits see the real client IP. */
  TRUST_PROXY: bool(false),
  /** Serve the built React app from this folder (single-container deploys). Empty = API only. */
  WEB_DIST_DIR: z.string().optional(),

  /** Empty = embedded PGlite (Postgres in WASM). Set a postgres:// URL to use a real server. */
  DATABASE_URL: z.string().optional(),
  /** PGlite data directory. "memory://" keeps everything in RAM (tests). */
  PGLITE_DATA_DIR: z.string().default("data/pglite"),

  /** Signs the CSRF cookie. Must be a long random string in production. */
  SESSION_SECRET: z.string().min(32).default("dev-only-insecure-session-secret-change-me"),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(24 * 7),
  /** Defaults to true in production. Browsers only send Secure cookies over HTTPS. */
  COOKIE_SECURE: z.enum(["true", "false"]).optional(),

  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),

  /** Both set = real Stripe (test mode recommended). Either missing = offline mock billing. */
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PRICE_PRO: z.string().optional(),
  STRIPE_PRICE_TEAM: z.string().optional(),
  /** Signs simulated webhook events in mock mode so they go through the same verification path. */
  MOCK_WEBHOOK_SECRET: z.string().default("whsec_launchkit_local_mock_secret"),

  DEMO_ENABLED: bool(true),
  /** Bearer token for POST /api/demo/reset (call it from a nightly cron / EventBridge rule). */
  DEMO_RESET_TOKEN: z.string().min(16).optional(),
  /** In-process demo reset interval. 0 disables (use the endpoint + an external scheduler instead). */
  DEMO_RESET_INTERVAL_HOURS: z.coerce.number().min(0).default(24),

  ADMIN_EMAIL: z.email().default("admin@launchkit.dev"),
  /** Required in production to seed the admin account. Dev default is documented in the README. */
  ADMIN_PASSWORD: z.string().min(10).optional(),
  SEED_ON_START: bool(true),

  /** Dev-only email outbox viewer. Never enable on a public deployment: it exposes reset links. */
  DEV_OUTBOX_ENABLED: z.enum(["true", "false"]).optional(),
});

type Raw = z.infer<typeof schema>;

export interface Config extends Omit<Raw, "COOKIE_SECURE" | "DEV_OUTBOX_ENABLED" | "ADMIN_PASSWORD"> {
  cookieSecure: boolean;
  devOutboxEnabled: boolean;
  billingMode: "mock" | "stripe";
  database: "pglite" | "postgres";
  ADMIN_PASSWORD: string | undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const raw = parsed.data;
  const prod = raw.NODE_ENV === "production";

  if (prod && raw.SESSION_SECRET.startsWith("dev-only")) {
    throw new Error("SESSION_SECRET must be set to a long random value in production");
  }
  if (Boolean(raw.STRIPE_SECRET_KEY) !== Boolean(raw.STRIPE_WEBHOOK_SECRET)) {
    throw new Error("Set both STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET (or neither, for mock billing)");
  }

  const { COOKIE_SECURE, DEV_OUTBOX_ENABLED, ADMIN_PASSWORD, ...rest } = raw;
  return {
    ...rest,
    ADMIN_PASSWORD: ADMIN_PASSWORD ?? (prod ? undefined : "admin-password-123"),
    cookieSecure: COOKIE_SECURE ? COOKIE_SECURE === "true" : prod,
    devOutboxEnabled: DEV_OUTBOX_ENABLED ? DEV_OUTBOX_ENABLED === "true" : !prod,
    billingMode: raw.STRIPE_SECRET_KEY ? "stripe" : "mock",
    database: raw.DATABASE_URL ? "postgres" : "pglite",
  };
}
