import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp, type AppContext } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createDatabase, type Database } from "../src/db/client.js";
import { emailOutbox } from "../src/db/schema.js";
import { createMockBilling } from "../src/services/billing/provider.js";
import { createOutboxMailer } from "../src/services/mailer.js";
import { seedDatabase } from "../src/services/seed.js";
import { desc } from "drizzle-orm";

export interface TestEnv {
  app: FastifyInstance;
  ctx: AppContext;
  database: Database;
  close(): Promise<void>;
}

/** A fresh app on an in-memory PGlite database, migrated (and optionally seeded). */
export async function createTestEnv(env: Record<string, string> = {}, opts: { seed?: boolean } = {}): Promise<TestEnv> {
  const config = loadConfig({ NODE_ENV: "test", APP_URL: "http://localhost:5175", AUTH_RATE_LIMIT_MAX: "1000", ...env });
  const database = createDatabase({ pgliteDataDir: "memory://" });
  await database.migrate();
  if (opts.seed) {
    await seedDatabase(database.db, { adminEmail: config.ADMIN_EMAIL, adminPassword: config.ADMIN_PASSWORD, demo: true });
  }
  const ctx: AppContext = {
    config,
    db: database.db,
    dbKind: database.kind,
    billing: createMockBilling(config),
    mailer: createOutboxMailer(database.db),
  };
  const app = await buildApp(ctx, { logger: false });
  return {
    app,
    ctx,
    database,
    async close() {
      await app.close();
      await database.close();
    },
  };
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/** A browser-like client: keeps a cookie jar and sends the CSRF header on mutating requests. */
export class Client {
  cookies = new Map<string, string>();
  csrf: string | undefined;
  user: { id: string; email: string; name: string } | undefined;

  constructor(private readonly app: FastifyInstance, private readonly ip = "127.0.0.1") {}

  async request(
    method: Method,
    url: string,
    body?: unknown,
    opts: { csrf?: boolean | string; headers?: Record<string, string> } = {},
  ): Promise<LightMyRequestResponse> {
    const headers: Record<string, string> = { ...opts.headers };
    const sendCsrf = opts.csrf ?? method !== "GET";
    if (typeof sendCsrf === "string") headers["x-csrf-token"] = sendCsrf;
    else if (sendCsrf && method !== "GET") {
      if (!this.csrf) await this.refreshCsrf();
      headers["x-csrf-token"] = this.csrf!;
    }
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await this.app.inject({ method, url, payload: body as object | undefined, headers, remoteAddress: this.ip });
    for (const c of res.cookies as Array<{ name: string; value: string; expires?: Date }>) {
      if (!c.value || (c.expires && c.expires.getTime() < Date.now())) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
    const json = safeJson(res);
    if (json && typeof json.csrfToken === "string") this.csrf = json.csrfToken;
    return res;
  }

  async refreshCsrf() {
    const res = await this.request("GET", "/api/auth/csrf");
    this.csrf = res.json().csrfToken;
  }

  get = (url: string) => this.request("GET", url);
  post = (url: string, body?: unknown) => this.request("POST", url, body ?? {});
  patch = (url: string, body?: unknown) => this.request("PATCH", url, body ?? {});
  del = (url: string) => this.request("DELETE", url);

  async signup(email: string, password = "correct-horse-battery", name = "Test User") {
    const res = await this.post("/api/auth/signup", { email, password, name });
    if (res.statusCode !== 201) throw new Error(`signup failed: ${res.statusCode} ${res.body}`);
    this.user = res.json().user;
    return res;
  }

  async login(email: string, password: string) {
    const res = await this.post("/api/auth/login", { email, password });
    if (res.statusCode === 200) this.user = res.json().user;
    return res;
  }

  async me() {
    return this.get("/api/auth/me");
  }

  /** Id of the user's personal workspace. */
  async personalOrgId(): Promise<string> {
    const orgs = (await this.me()).json().orgs as Array<{ id: string; personal: boolean }>;
    return orgs.find((o) => o.personal)!.id;
  }

  async createOrg(name: string): Promise<string> {
    const res = await this.post("/api/orgs", { name });
    if (res.statusCode !== 201) throw new Error(`create org failed: ${res.statusCode} ${res.body}`);
    return res.json().org.id;
  }
}

function safeJson(res: LightMyRequestResponse): Record<string, unknown> | null {
  try {
    return res.json();
  } catch {
    return null;
  }
}

export async function latestEmail(env: TestEnv, to?: string) {
  const rows = await env.ctx.db.select().from(emailOutbox).orderBy(desc(emailOutbox.createdAt));
  return rows.find((r) => !to || r.to === to);
}

export function extractLinkToken(text: string, path: "reset-password?token=" | "invite/"): string {
  const re = path === "invite/" ? /\/invite\/([A-Za-z0-9_\-%]+)/ : /reset-password\?token=([A-Za-z0-9_\-%]+)/;
  const m = text.match(re);
  if (!m) throw new Error(`no ${path} link in email`);
  return decodeURIComponent(m[1]!);
}

let counter = 0;
export const uniqueEmail = (prefix = "user") => `${prefix}${++counter}-${Date.now()}@example.com`;
