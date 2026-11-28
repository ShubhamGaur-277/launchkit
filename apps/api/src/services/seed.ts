import { eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { invites, memberships, organizations, projects, subscriptions, tasks, users, type Plan, type Role } from "../db/schema.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { hashPassword } from "../lib/password.js";
import { createOrganization } from "./orgs.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const DEMO_EMAIL = "demo@launchkit.dev";
/** Fake credentials for the public demo account (also reachable via the "Try the demo" button). */
export const DEMO_PASSWORD = "launchkit-demo";

const DAY = 24 * 3600 * 1000;

async function upsertUser(
  tx: Tx,
  u: { email: string; name: string; password?: string; isAdmin?: boolean; isDemo?: boolean; createdAt?: Date },
) {
  const [existing] = await tx.select().from(users).where(eq(users.email, u.email));
  if (existing) return { user: existing, created: false };
  const [user] = await tx
    .insert(users)
    .values({
      email: u.email,
      name: u.name,
      // Seed-only accounts without a password get an unguessable one: they exist for the admin stats.
      passwordHash: await hashPassword(u.password ?? randomToken()),
      isAdmin: u.isAdmin ?? false,
      isDemo: u.isDemo ?? false,
      createdAt: u.createdAt,
    })
    .returning();
  return { user: user!, created: true };
}

async function addSubscription(tx: Tx, orgId: string, plan: Plan, status: "active" | "canceled", daysAgo: number) {
  await tx.insert(subscriptions).values({
    orgId,
    plan,
    status,
    provider: "mock",
    stripeSubscriptionId: `sub_seed_${randomToken(8)}`,
    currentPeriodEnd: new Date(Date.now() + (30 - (daysAgo % 30)) * DAY),
    createdAt: new Date(Date.now() - daysAgo * DAY),
  });
}

/** The demo workspace: recreated from scratch by resetDemo(). */
async function createDemoData(tx: Tx) {
  const { user: demo } = await upsertUser(tx, { email: DEMO_EMAIL, name: "Demo User", password: DEMO_PASSWORD, isDemo: true });
  await createOrganization(tx, { name: "Demo's workspace", ownerId: demo.id, personal: true, isDemo: true });

  const org = await createOrganization(tx, { name: "Northwind Studio", ownerId: demo.id, isDemo: true });
  await addSubscription(tx, org.id, "pro", "active", 12);

  const teammates: Array<[string, string, Role]> = [
    ["priya@demo.launchkit.dev", "Priya Shah", "admin"],
    ["marco@demo.launchkit.dev", "Marco Rossi", "member"],
  ];
  for (const [email, name, role] of teammates) {
    const { user } = await upsertUser(tx, { email, name, isDemo: true });
    await tx.insert(memberships).values({ orgId: org.id, userId: user.id, role });
  }
  await tx.insert(invites).values({
    orgId: org.id,
    email: "sam@demo.launchkit.dev",
    role: "member",
    tokenHash: sha256(randomToken()),
    invitedById: demo.id,
    expiresAt: new Date(Date.now() + 7 * DAY),
  });

  const demoProjects: Array<[string, string, Array<[string, boolean]>]> = [
    ["Website relaunch", "New marketing site with pricing and docs.", [
      ["Wireframe the pricing page", true],
      ["Write copy for the landing hero", true],
      ["Hook up the signup flow", false],
      ["Lighthouse score above 95", false],
    ]],
    ["Mobile app MVP", "iOS and Android companion app.", [
      ["Pick React Native vs native", true],
      ["Design the onboarding screens", false],
      ["Push notification spike", false],
    ]],
    ["Q1 customer interviews", "Talk to 10 customers about the reporting feature.", [
      ["Draft the interview script", true],
      ["Book the first five calls", false],
    ]],
  ];
  for (const [name, description, items] of demoProjects) {
    const [p] = await tx.insert(projects).values({ orgId: org.id, name, description, createdById: demo.id }).returning();
    await tx.insert(tasks).values(items.map(([title, done], position) => ({ projectId: p!.id, title, done, position })));
  }
  return demo;
}

/** Sample customers so the admin dashboard has subscriptions and MRR to show. Never reset. */
async function createSampleCustomers(tx: Tx) {
  const customers: Array<{ email: string; name: string; org: string; plan: Plan | null; status?: "active" | "canceled"; daysAgo: number }> = [
    { email: "olivia@acme.example.com", name: "Olivia Chen", org: "Acme Corp", plan: "team", daysAgo: 64 },
    { email: "james@globex.example.com", name: "James Okafor", org: "Globex", plan: "pro", daysAgo: 41 },
    { email: "sofia@initech.example.com", name: "Sofia Garcia", org: "Initech", plan: "pro", daysAgo: 23 },
    { email: "liam@umbrella.example.com", name: "Liam Novak", org: "Umbrella Labs", plan: null, daysAgo: 9 },
    { email: "ava@hooli.example.com", name: "Ava Patel", org: "Hooli", plan: "pro", status: "canceled", daysAgo: 80 },
  ];
  for (const c of customers) {
    const { user, created } = await upsertUser(tx, { email: c.email, name: c.name, createdAt: new Date(Date.now() - c.daysAgo * DAY) });
    if (!created) continue;
    await createOrganization(tx, { name: `${c.name.split(" ")[0]}'s workspace`, ownerId: user.id, personal: true });
    const org = await createOrganization(tx, { name: c.org, ownerId: user.id });
    if (c.plan) await addSubscription(tx, org.id, c.plan, c.status ?? "active", c.daysAgo);
  }
}

export interface SeedOptions {
  adminEmail: string;
  adminPassword?: string;
  demo: boolean;
}

/** Idempotent: safe to run on every start. Only creates what is missing. */
export async function seedDatabase(db: Db, opts: SeedOptions) {
  await db.transaction(async (tx) => {
    if (opts.adminPassword) {
      const { user, created } = await upsertUser(tx, {
        email: opts.adminEmail.toLowerCase(),
        name: "Platform Admin",
        password: opts.adminPassword,
        isAdmin: true,
      });
      if (created) await createOrganization(tx, { name: "Admin's workspace", ownerId: user.id, personal: true });
    }
    await createSampleCustomers(tx);
    if (opts.demo) {
      const [demo] = await tx.select({ id: users.id }).from(users).where(eq(users.email, DEMO_EMAIL));
      if (!demo) await createDemoData(tx);
    }
  });
}

/** Wipe everything the demo account touched and recreate the pristine demo workspace. */
export async function resetDemo(db: Db) {
  await db.transaction(async (tx) => {
    await tx.delete(organizations).where(eq(organizations.isDemo, true));
    const demoUsers = await tx.select({ id: users.id }).from(users).where(eq(users.isDemo, true));
    if (demoUsers.length) await tx.delete(users).where(inArray(users.id, demoUsers.map((u) => u.id)));
    await createDemoData(tx);
  });
}
