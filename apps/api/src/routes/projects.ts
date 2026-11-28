import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppContext } from "../app.js";
import { projects, tasks } from "../db/schema.js";
import { badRequest, notFound, parse } from "../lib/errors.js";
import { requireUser } from "../plugins/auth.js";
import { assertProjectAvailable, lockOrg } from "../services/billing/service.js";
import { isUuid, requireMembership } from "../services/orgs.js";

const projectBody = z.object({
  name: z.string().trim().min(1, "Required").max(120),
  description: z.string().trim().max(2000).default(""),
});
const projectPatch = z
  .object({ name: z.string().trim().min(1, "Required").max(120).optional(), description: z.string().trim().max(2000).optional() })
  .refine((b) => b.name !== undefined || b.description !== undefined, "Nothing to update");
const taskBody = z.object({ title: z.string().trim().min(1, "Required").max(300) });
const taskPatch = z
  .object({ title: z.string().trim().min(1).max(300).optional(), done: z.boolean().optional() })
  .refine((b) => b.title !== undefined || b.done !== undefined, "Nothing to update");

const MAX_TASKS_PER_PROJECT = 500;

type ProjectParams = { orgId: string; projectId: string };
type TaskParams = ProjectParams & { taskId: string };

export function registerProjectRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  /** Every project lookup is scoped by org id: a project id from another org is simply "not found". */
  async function loadProject(orgId: string, projectId: string) {
    if (!isUuid(projectId)) throw notFound("Project not found.");
    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)));
    if (!project) throw notFound("Project not found.");
    return project;
  }

  app.get<{ Params: { orgId: string } }>("/api/orgs/:orgId/projects", async (req) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId);
    const rows = await db
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        createdAt: projects.createdAt,
        taskCount: count(tasks.id),
        doneCount: sql<number>`count(*) filter (where ${tasks.done})`.mapWith(Number),
      })
      .from(projects)
      .leftJoin(tasks, eq(tasks.projectId, projects.id))
      .where(eq(projects.orgId, req.params.orgId))
      .groupBy(projects.id)
      .orderBy(desc(projects.createdAt));
    return { projects: rows };
  });

  app.post<{ Params: { orgId: string } }>("/api/orgs/:orgId/projects", async (req, reply) => {
    const user = requireUser(req);
    const { orgId } = req.params;
    await requireMembership(db, user.id, orgId);
    const body = parse(projectBody, req.body);
    const project = await db.transaction(async (tx) => {
      await lockOrg(tx, orgId);
      await assertProjectAvailable(tx, orgId);
      const [p] = await tx.insert(projects).values({ orgId, ...body, createdById: user.id }).returning();
      return p!;
    });
    return reply.code(201).send({ project });
  });

  app.get<{ Params: ProjectParams }>("/api/orgs/:orgId/projects/:projectId", async (req) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId);
    const project = await loadProject(req.params.orgId, req.params.projectId);
    const items = await db
      .select()
      .from(tasks)
      .where(eq(tasks.projectId, project.id))
      .orderBy(asc(tasks.position), asc(tasks.createdAt));
    return { project, tasks: items };
  });

  app.patch<{ Params: ProjectParams }>("/api/orgs/:orgId/projects/:projectId", async (req) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId);
    const project = await loadProject(req.params.orgId, req.params.projectId);
    const body = parse(projectPatch, req.body);
    const [updated] = await db.update(projects).set(body).where(eq(projects.id, project.id)).returning();
    return { project: updated };
  });

  app.delete<{ Params: ProjectParams }>("/api/orgs/:orgId/projects/:projectId", async (req) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId, "admin");
    const project = await loadProject(req.params.orgId, req.params.projectId);
    await db.delete(projects).where(eq(projects.id, project.id));
    return { ok: true };
  });

  app.post<{ Params: ProjectParams }>("/api/orgs/:orgId/projects/:projectId/tasks", async (req, reply) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId);
    const project = await loadProject(req.params.orgId, req.params.projectId);
    const { title } = parse(taskBody, req.body);
    const [stats] = await db
      .select({ n: count(), max: sql<number>`coalesce(max(${tasks.position}), -1)`.mapWith(Number) })
      .from(tasks)
      .where(eq(tasks.projectId, project.id));
    if ((stats?.n ?? 0) >= MAX_TASKS_PER_PROJECT) throw badRequest(`A project can have at most ${MAX_TASKS_PER_PROJECT} tasks.`);
    const [task] = await db
      .insert(tasks)
      .values({ projectId: project.id, title, position: (stats?.max ?? -1) + 1 })
      .returning();
    return reply.code(201).send({ task });
  });

  async function loadTask(params: TaskParams) {
    const project = await loadProject(params.orgId, params.projectId);
    if (!isUuid(params.taskId)) throw notFound("Task not found.");
    const [task] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, params.taskId), eq(tasks.projectId, project.id)));
    if (!task) throw notFound("Task not found.");
    return task;
  }

  app.patch<{ Params: TaskParams }>("/api/orgs/:orgId/projects/:projectId/tasks/:taskId", async (req) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId);
    const task = await loadTask(req.params);
    const body = parse(taskPatch, req.body);
    const [updated] = await db.update(tasks).set(body).where(eq(tasks.id, task.id)).returning();
    return { task: updated };
  });

  app.delete<{ Params: TaskParams }>("/api/orgs/:orgId/projects/:projectId/tasks/:taskId", async (req) => {
    const user = requireUser(req);
    await requireMembership(db, user.id, req.params.orgId);
    const task = await loadTask(req.params);
    await db.delete(tasks).where(eq(tasks.id, task.id));
    return { ok: true };
  });
}
