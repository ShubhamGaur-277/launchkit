import { useEffect, useState, type FormEvent } from "react";
import { Alert, Field, PageHeader } from "../../components/ui";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useAction } from "../../lib/useApi";

export function Account() {
  const { me, refresh } = useAuth();
  const profile = useAction();
  const password = useAction();
  const [name, setName] = useState(me?.user.name ?? "");
  const [pw, setPw] = useState({ currentPassword: "", newPassword: "" });
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (me) setName(me.user.name);
  }, [me]);

  if (!me) return null;
  const demo = me.user.isDemo;

  const saveProfile = (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    void profile.run(async () => {
      await api("/api/account", { method: "PATCH", body: { name } });
      await refresh();
      setNotice("Profile saved.");
    });
  };

  const changePassword = (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    void password.run(async () => {
      await api("/api/account/password", { method: "POST", body: pw });
      setPw({ currentPassword: "", newPassword: "" });
      setNotice("Password changed. Other devices were signed out.");
    });
  };

  return (
    <div className="content narrow">
      <PageHeader title="Account" subtitle={me.user.email} />
      {demo && <Alert kind="info">Account settings are read-only in the demo.</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}

      <form className="card" onSubmit={saveProfile}>
        <h2 className="card-title">Profile</h2>
        {profile.error && <Alert>{profile.error}</Alert>}
        <Field label="Name" autoComplete="name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} disabled={demo} />
        <Field label="Email" value={me.user.email} readOnly hint="Contact support to change your email." />
        <button className="btn btn-primary" disabled={demo || profile.busy || !name.trim()}>Save profile</button>
      </form>

      <form className="card" onSubmit={changePassword}>
        <h2 className="card-title">Password</h2>
        {password.error && <Alert>{password.error.replace(/^newPassword:\s*/, "")}</Alert>}
        <Field label="Current password" type="password" autoComplete="current-password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} disabled={demo} />
        <Field label="New password" type="password" autoComplete="new-password" hint="At least 10 characters." value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} disabled={demo} />
        <button className="btn btn-primary" disabled={demo || password.busy || !pw.currentPassword || !pw.newPassword}>Change password</button>
      </form>
    </div>
  );
}
