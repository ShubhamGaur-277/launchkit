import { and, asc, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { memberships, organizations, subscriptions, type Role } from "../db/schema.js";
import { forbidden, notFound } from "../lib/errors.js";
import { slugify } from "../lib/slug.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const RANK: Record<Role, number> = { member: 1, admin: 2, owner: 3 };

export const hasRole = (role: Role, min: Role) => RANK[role] >= RANK[min];

export const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/**
 * Server-side authorization for everything under /api/orgs/:orgId.
 * Non-members get 404 (not 403) so org ids cannot be probed for existence.
 */
export async function requireMembership(db: Db | Tx, userId: string, orgId: string, min: Role = "member"): Promise<Role> {
  if (!isUuid(orgId)) throw notFound("Organization not found.");
  const [m] = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
  if (!m) throw notFound("Organization not found.");
  if (!hasRole(m.role, min)) throw forbidden(`This action requires the ${min} role.`);
  return m.role;
}

export async function createOrganization(
  tx: Db | Tx,
  input: { name: string; ownerId: string; personal?: boolean; isDemo?: boolean },
) {
  const [org] = await tx
    .insert(organizations)
    .values({ name: input.name, slug: slugify(input.name), personal: input.personal ?? false, isDemo: input.isDemo ?? false })
    .returning();
  await tx.insert(memberships).values({ orgId: org!.id, userId: input.ownerId, role: "owner" });
  return org!;
}

const ENTITLED = new Set(["active", "trialing", "past_due"]);

export async function listUserOrgs(db: Db, userId: string) {
  const rows = await db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      personal: organizations.personal,
      role: memberships.role,
      subPlan: subscriptions.plan,
      subStatus: subscriptions.status,
    })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.orgId))
    .leftJoin(subscriptions, eq(subscriptions.orgId, organizations.id))
    .where(eq(memberships.userId, userId))
    .orderBy(desc(organizations.personal), asc(organizations.createdAt));
  return rows.map(({ subPlan, subStatus, ...org }) => ({
    ...org,
    plan: subPlan && subStatus && ENTITLED.has(subStatus) ? subPlan : ("free" as const),
  }));
}
