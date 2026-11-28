import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert, EmptyState, Field, Meter, PageHeader, Spinner } from "../../components/ui";
import { api, ApiError, formatDate, type Project } from "../../lib/api";
import { useAction, useApi } from "../../lib/useApi";
import { useOrg } from "./useOrg";

export function Projects() {
  const org = useOrg();
  const { orgId } = org;
  const list = useApi<{ projects: Project[] }>(`/api/orgs/${orgId}/projects`);
  const create = useAction();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [limitHit, setLimitHit] = useState(false);

  const onCreate = (e: FormEvent) => {
    e.preventDefault();
    setLimitHit(false);
    void create.run(async () => {
      try {
        await api(`/api/orgs/${orgId}/projects`, { method: "POST", body: { name, description } });
        setName("");
        setDescription("");
        list.reload();
        org.reload();
      } catch (err) {
        if (err instanceof ApiError && err.code === "plan_limit") setLimitHit(true);
        throw err;
      }
    });
  };

  if (org.error) return <div className="content"><Alert>{org.error}</Alert></div>;

  return (
    <div className="content">
      <PageHeader title="Projects" subtitle={org.data ? `${org.data.org.name}` : undefined} />

      <div className="layout-2">
        <section aria-labelledby="projects-heading">
          <h2 id="projects-heading" className="sr-only">All projects</h2>
          {list.loading && !list.data && <Spinner />}
          {list.error && <Alert>{list.error}</Alert>}
          {list.data && list.data.projects.length === 0 && (
            <EmptyState title="No projects yet">
              <p className="muted">Create your first project to start tracking tasks.</p>
            </EmptyState>
          )}
          <div className="grid-2">
            {list.data?.projects.map((p) => {
              const pct = p.taskCount ? Math.round(((p.doneCount ?? 0) / p.taskCount) * 100) : 0;
              return (
                <Link key={p.id} to={`/app/${orgId}/projects/${p.id}`} className="card project-card">
                  <h3>{p.name}</h3>
                  {p.description && <p className="muted clamp-2">{p.description}</p>}
                  <div className="progress" aria-label={`${pct}% done`}>
                    <div style={{ width: `${pct}%` }} />
                  </div>
                  <p className="small muted">
                    {p.doneCount ?? 0}/{p.taskCount ?? 0} tasks done · created {formatDate(p.createdAt)}
                  </p>
                </Link>
              );
            })}
          </div>
        </section>

        <aside className="stack">
          <form className="card" onSubmit={onCreate} noValidate>
            <h2 className="card-title">New project</h2>
            {create.error && (
              <Alert>
                {create.error.replace(/^name:\s*/, "Name: ")}{" "}
                {limitHit && <Link to={`/app/${orgId}/billing`}>See plans</Link>}
              </Alert>
            )}
            <Field label="Name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
            <Field label="Description" hint="Optional" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
            <button className="btn btn-primary btn-block" disabled={create.busy || !name.trim()}>
              {create.busy ? "Creating…" : "Create project"}
            </button>
          </form>
          {org.data && (
            <div className="card">
              <h2 className="card-title">Plan usage</h2>
              <Meter label="Projects" used={org.data.usage.projects} max={org.data.limits.maxProjects} />
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
