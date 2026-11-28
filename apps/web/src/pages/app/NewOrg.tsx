import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { Alert, Field, PageHeader } from "../../components/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useAction } from "../../lib/useApi";

export function NewOrg() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const action = useAction();
  const [name, setName] = useState("");

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const { org } = await api<{ org: { id: string } }>("/api/orgs", { method: "POST", body: { name } });
      await refresh();
      navigate(`/app/${org.id}/members`);
    });
  };

  return (
    <div className="content narrow">
      <PageHeader title="New organization" subtitle="Organizations have their own projects, members and subscription." />
      <form className="card" onSubmit={onSubmit} noValidate>
        {action.error && <Alert>{action.error}</Alert>}
        <Field label="Organization name" placeholder="Acme Inc." required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <button className="btn btn-primary" disabled={action.busy || !name.trim()}>
          {action.busy ? "Creating…" : "Create organization"}
        </button>
      </form>
    </div>
  );
}
