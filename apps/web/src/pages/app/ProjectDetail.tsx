import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Alert, EmptyState, PageHeader, Spinner } from "../../components/ui";
import { api, type Project, type Task } from "../../lib/api";
import { useAction, useApi } from "../../lib/useApi";
import { canAdmin, useOrg } from "./useOrg";

export function ProjectDetail() {
  const { orgId, data: org } = useOrg();
  const { projectId = "" } = useParams();
  const navigate = useNavigate();
  const base = `/api/orgs/${orgId}/projects/${projectId}`;
  const { data, error, loading, reload } = useApi<{ project: Project; tasks: Task[] }>(base);
  const action = useAction();
  const [title, setTitle] = useState("");
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState("");

  const addTask = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await api(`${base}/tasks`, { method: "POST", body: { title } });
      setTitle("");
      reload();
    });
  };

  const toggle = (t: Task) => void action.run(async () => {
    await api(`${base}/tasks/${t.id}`, { method: "PATCH", body: { done: !t.done } });
    reload();
  });

  const remove = (t: Task) => void action.run(async () => {
    await api(`${base}/tasks/${t.id}`, { method: "DELETE" });
    reload();
  });

  const rename = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await api(base, { method: "PATCH", body: { name: draftName } });
      setEditing(false);
      reload();
    });
  };

  const deleteProject = () => {
    if (!window.confirm(`Delete "${data?.project.name}" and all its tasks? This can't be undone.`)) return;
    void action.run(async () => {
      await api(base, { method: "DELETE" });
      navigate(`/app/${orgId}/projects`);
    });
  };

  if (loading && !data) return <div className="content"><Spinner /></div>;
  if (error) return <div className="content"><Alert>{error}</Alert><Link to={`/app/${orgId}/projects`}>Back to projects</Link></div>;
  if (!data) return null;

  const done = data.tasks.filter((t) => t.done).length;
  return (
    <div className="content">
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to={`/app/${orgId}/projects`}>Projects</Link> <span aria-hidden="true">/</span> <span>{data.project.name}</span>
      </nav>
      {editing ? (
        <form className="inline-form" onSubmit={rename}>
          <label htmlFor="project-name" className="sr-only">Project name</label>
          <input id="project-name" value={draftName} onChange={(e) => setDraftName(e.target.value)} maxLength={120} autoFocus />
          <button className="btn btn-primary btn-sm" disabled={!draftName.trim()}>Save</button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>Cancel</button>
        </form>
      ) : (
        <PageHeader
          title={data.project.name}
          subtitle={data.project.description || `${done} of ${data.tasks.length} tasks done`}
          actions={
            <>
              <button className="btn btn-secondary btn-sm" onClick={() => { setDraftName(data.project.name); setEditing(true); }}>Rename</button>
              {canAdmin(org?.role) && <button className="btn btn-danger btn-sm" onClick={deleteProject}>Delete</button>}
            </>
          }
        />
      )}

      {action.error && <Alert>{action.error}</Alert>}

      <section className="card">
        <form className="inline-form" onSubmit={addTask}>
          <label htmlFor="new-task" className="sr-only">New task</label>
          <input id="new-task" placeholder="Add a task and press Enter" value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} />
          <button className="btn btn-primary" disabled={!title.trim() || action.busy}>Add</button>
        </form>

        {data.tasks.length === 0 ? (
          <EmptyState title="No tasks yet" />
        ) : (
          <ul className="tasks">
            {data.tasks.map((t) => (
              <li key={t.id} className={t.done ? "done" : undefined}>
                <label>
                  <input type="checkbox" checked={t.done} onChange={() => toggle(t)} />
                  <span>{t.title}</span>
                </label>
                <button className="icon-btn" onClick={() => remove(t)} aria-label={`Delete task ${t.title}`}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
