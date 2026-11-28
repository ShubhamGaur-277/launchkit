import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { Alert, Field, PageHeader, Spinner } from "../../components/ui";
import { api, formatDate } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useAction } from "../../lib/useApi";
import { canAdmin, useOrg } from "./useOrg";

export function OrgSettings() {
  const org = useOrg();
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const action = useAction();
  const [name, setName] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (org.data) setName(org.data.org.name);
  }, [org.data]);

  if (org.error) return <div className="content"><Alert>{org.error}</Alert></div>;
  if (!org.data) return <div className="content"><Spinner /></div>;
  const { role } = org.data;
  const o = org.data.org;

  const save = (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    void action.run(async () => {
      await api(`/api/orgs/${o.id}`, { method: "PATCH", body: { name } });
      await refresh();
      org.reload();
      setSaved(true);
    });
  };

  const destroy = () => {
    if (window.prompt(`This permanently deletes ${o.name}, its projects and its subscription record. Type the organization name to confirm.`) !== o.name) return;
    void action.run(async () => {
      await api(`/api/orgs/${o.id}`, { method: "DELETE" });
      await refresh();
      navigate("/app");
    });
  };

  return (
    <div className="content narrow">
      <PageHeader title="Organization settings" subtitle={`Created ${formatDate(o.createdAt)} · your role: ${role}`} />
      {action.error && <Alert>{action.error}</Alert>}
      {saved && <Alert kind="success">Saved.</Alert>}

      <form className="card" onSubmit={save}>
        <h2 className="card-title">General</h2>
        <Field label="Organization name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} disabled={!canAdmin(role)} />
        <Field label="Slug" value={o.slug} readOnly hint="Used in URLs and integrations." />
        {canAdmin(role) && (
          <button className="btn btn-primary" disabled={action.busy || !name.trim() || name === o.name}>
            Save changes
          </button>
        )}
      </form>

      {role === "owner" && !o.personal && (
        <section className="card danger-zone">
          <h2 className="card-title">Danger zone</h2>
          <p className="muted">Deleting an organization removes all its projects, tasks, members and invites.</p>
          <button className="btn btn-danger" onClick={destroy} disabled={action.busy}>
            Delete organization
          </button>
        </section>
      )}
    </div>
  );
}
