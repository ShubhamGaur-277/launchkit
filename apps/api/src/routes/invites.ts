import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app.js";
import { invites, memberships, organizations, users } from "../db/schema.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { badRequest, conflict, forbidden, notFound, parse } from "../lib/errors.js";
import { emailSchema } from "../lib/validation.js";
import { forbidDemo, requireUser } from "../plugins/auth.js";
import { assertSeatAvailable, lockOrg } from "../services/billing/service.js";
import { isUuid, requireMembership } from "../services/orgs.js";

const inviteBody = z.object({ email: emailSchema, role: z.enum(["admin", "member"]).default("member") });
const tokenParam = z.object({ token: z.string().min(20).max(200) });
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;

export function registerInviteRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, config } = ctx;

  async function findValidInvite(token: string) {
    const [row] = await db
      .select({
        id: invites.id,
        orgId: invites.orgId,
        email: invites.email,
        role: invites.role,
        expiresAt: invites.expiresAt,
        orgName: organizations.name,
        inviterName: users.name,
      })
      .from(invites)
      .innerJoin(organizations, eq(organizations.id, invites.orgId))
      .leftJoin(users, eq(users.id, invites.invitedById))
      .where(and(eq(invites.tokenHash, sha256(token)), isNull(invites.acceptedAt), gt(invites.expiresAt, new Date())));
    return row;
  }

  app.post<{ Params: { orgId: string } }>("/api/orgs/:orgId/invites", async (req, reply) => {
    const user = requireUser(req);
    forbidDemo(user);
    const { orgId } = req.params;
    await requireMembership(db, user.id, orgId, "admin");
    const body = parse(inviteBody, req.body);

    const token = randomToken();
    const invite = await db.transaction(async (tx) => {
      await lockOrg(tx, orgId);
      const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
      if (org!.personal) throw badRequest("Personal workspaces are just for you. Create a team organization to invite people.");

      const [existingMember] = await tx
        .select({ id: users.id })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.orgId, orgId), eq(users.email, body.email)));
      if (existingMember) throw conflict(`${body.email} is already a member.`, "already_member");

      // Re-inviting the same address replaces the old invite (acts as "resend").
      await tx.delete(invites).where(and(eq(invites.orgId, orgId), eq(invites.email, body.email), isNull(invites.acceptedAt)));
      await assertSeatAvailable(tx, orgId, { countPendingInvites: true });

      const [created] = await tx
        .insert(invites)
        .values({
          orgId,
          email: body.email,
          role: body.role,
          tokenHash: sha256(token),
          invitedById: user.id,
          expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        })
        .returning({ id: invites.id, email: invites.email, role: invites.role, expiresAt: invites.expiresAt });
      return { ...created!, orgName: org!.name };
    });

    const link = `${config.APP_URL}/invite/${encodeURIComponent(token)}`;
    await ctx.mailer.send({
      to: invite.email,
      subject: `${user.name} invited you to ${invite.orgName} on LaunchKit`,
      text: `${user.name} (${user.email}) invited you to join ${invite.orgName} as ${invite.role === "admin" ? "an admin" : "a member"}.\n\nAccept the invite (expires in 7 days):\n\n${link}`,
    });
    const { orgName: _orgName, ...publicInvite } = invite;
    return reply.code(201).send({ invite: publicInvite });
  });

  app.delete<{ Params: { orgId: string; inviteId: string } }>("/api/orgs/:orgId/invites/:inviteId", async (req) => {
    const user = requireUser(req);
    forbidDemo(user);
    await requireMembership(db, user.id, req.params.orgId, "admin");
    if (!isUuid(req.params.inviteId)) throw notFound("Invite not found.");
    const deleted = await db
      .delete(invites)
      .where(and(eq(invites.id, req.params.inviteId), eq(invites.orgId, req.params.orgId)))
      .returning({ id: invites.id });
    if (deleted.length === 0) throw notFound("Invite not found.");
    return { ok: true };
  });

  /** Public preview so the invite page can say who invited you before you sign in. */
  app.get<{ Params: { token: string } }>("/api/invites/:token", async (req) => {
    const { token } = parse(tokenParam, req.params);
    const invite = await findValidInvite(token);
    if (!invite) throw notFound("This invite is invalid, expired or already used.");
    return {
      invite: { orgName: invite.orgName, email: invite.email, role: invite.role, inviterName: invite.inviterName, expiresAt: invite.expiresAt },
    };
  });

  app.post<{ Params: { token: string } }>("/api/invites/:token/accept", async (req) => {
    const user = requireUser(req);
    const { token } = parse(tokenParam, req.params);
    const invite = await findValidInvite(token);
    if (!invite) throw notFound("This invite is invalid, expired or already used.");
    // Invite links are bearer tokens, but we still require the matching account so a
    // forwarded or leaked link cannot be used by someone else.
    if (invite.email !== user.email) {
      throw forbidden(`This invite was sent to ${invite.email}. Sign in with that email to accept it.`, "wrong_account");
    }

    await db.transaction(async (tx) => {
      await lockOrg(tx, invite.orgId);
      const [already] = await tx
        .select()
        .from(memberships)
        .where(and(eq(memberships.orgId, invite.orgId), eq(memberships.userId, user.id)));
      if (!already) {
        await assertSeatAvailable(tx, invite.orgId, { countPendingInvites: false });
        await tx.insert(memberships).values({ orgId: invite.orgId, userId: user.id, role: invite.role });
      }
      await tx.update(invites).set({ acceptedAt: new Date() }).where(eq(invites.id, invite.id));
    });
    req.log.info({ orgId: invite.orgId, userId: user.id }, "invite accepted");
    return { ok: true, orgId: invite.orgId };
  });
}
