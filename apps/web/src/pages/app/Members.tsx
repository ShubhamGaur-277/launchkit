import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { Alert, Badge, Field, Meter, PageHeader, Spinner } from "../../components/ui";
import { api, formatDate, type Role } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useAction, useApi } from "../../lib/useApi";
import { canAdmin, useOrg } from "./useOrg";

interface MembersResponse {
  members: Array<{ userId: string; name: string; email: string; role: Role; joinedAt: string }>;
  invites: Array<{ id: string; email: string; role: Role; expiresAt: string }>;
  role: Role;
}

export function Members() {
  const org = useOrg();
  const { orgId } = org;
  const { me, refresh } = useAuth();
  const navigate = useNavigate();
  const list = useApi<MembersResponse>(`/api/orgs/${orgId}/members`);
  const action = useAction();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [notice, setNotice] = useState<string | null>(null);

  const reloadAll = () => {
    list.reload();
    org.reload();
  };

  const invite = (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    void action.run(async () => {
      await api(`/api/orgs/${orgId}/invites`, { method: "POST", body: { email, role } });
      setNotice(`Invite sent to ${email}.`);
      setEmail("");
      reloadAll();
    });
  };

  const changeRole = (userId: string, newRole: Role) =>
    void action.run(async () => {
      await api(`/api/orgs/${orgId}/members/${userId}`, { method: "PATCH", body: { role: newRole } });
      reloadAll();
    });

  const removeMember = (userId: string, name: string) => {
    const self = userId === me?.user.id;
    if (!window.confirm(self ? "Leave this organization?" : `Remove ${name} from the organization?`)) return;
    void action.run(async () => {
      await api(`/api/orgs/${orgId}/members/${userId}`, { method: "DELETE" });
      if (self) {
        await refresh();
        navigate("/app");
      } else reloadAll();
    });
  };

  const revoke = (id: string) =>
    void action.run(async () => {
      await api(`/api/orgs/${orgId}/invites/${id}`, { method: "DELETE" });
      reloadAll();
    });

  if (org.error) return <div className="content"><Alert>{org.error}</Alert></div>;
  if (!org.data || !list.data) return <div className="content"><Spinner /></div>;

  const myRole = list.data.role;
  // The demo account can look but not change membership (the API enforces this too).
  const demo = Boolean(me?.user.isDemo);
  const isOwner = myRole === "owner" && !demo;
  const personal = org.data.org.personal;

  return (
    <div className="content">
      <PageHeader title="Members" subtitle={`People with access to ${org.data.org.name}.`} />
      {action.error && <Alert>{action.error}</Alert>}
      {notice && <Alert kind="success">{notice} In development, see the <Link to="/dev/outbox">dev outbox</Link>.</Alert>}

      <div className="layout-2">
        <section className="card table-card" aria-labelledby="members-heading">
          <h2 id="members-heading" className="card-title">Team</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Role</th>
                  <th scope="col">Joined</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {list.data.members.map((m) => {
                  const self = m.userId === me?.user.id;
                  const canRemove = demo
                    ? false
                    : self
                      ? !personal
                      : (isOwner && m.role !== "owner") || (myRole === "admin" && m.role === "member");
                  return (
                    <tr key={m.userId}>
                      <td>
                        <strong>{m.name}</strong>
                        {self && <Badge>you</Badge>}
                        <div className="muted small">{m.email}</div>
                      </td>
                      <td>
                        {isOwner && !self ? (
                          <>
                            <label htmlFor={`role-${m.userId}`} className="sr-only">Role for {m.name}</label>
                            <select id={`role-${m.userId}`} value={m.role} onChange={(e) => changeRole(m.userId, e.target.value as Role)}>
                              <option value="owner">Owner</option>
                              <option value="admin">Admin</option>
                              <option value="member">Member</option>
                            </select>
                          </>
                        ) : (
                          <span className="capitalize">{m.role}</span>
                        )}
                      </td>
                      <td className="muted small">{formatDate(m.joinedAt)}</td>
                      <td className="right">
                        {canRemove && (
                          <button className="btn btn-ghost btn-sm" onClick={() => removeMember(m.userId, m.name)}>
                            {self ? "Leave" : "Remove"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {list.data.invites.length > 0 && (
            <>
              <h3 className="subheading">Pending invites</h3>
              <ul className="list">
                {list.data.invites.map((i) => (
                  <li key={i.id}>
                    <div>
                      <strong>{i.email}</strong>
                      <div className="muted small">
                        {i.role} · expires {formatDate(i.expiresAt)}
                      </div>
                    </div>
                    {!demo && <button className="btn btn-ghost btn-sm" onClick={() => revoke(i.id)}>Revoke</button>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <aside className="stack">
          {personal ? (
            <div className="card">
              <h2 className="card-title">Invite teammates</h2>
              <p className="muted">This is your personal workspace. <Link to="/app/orgs/new">Create a team organization</Link> to invite people.</p>
            </div>
          ) : demo ? (
            <div className="card">
              <h2 className="card-title">Invite teammates</h2>
              <p className="muted">Invites are disabled in the demo. <Link to="/signup">Create an account</Link> to invite real teammates.</p>
            </div>
          ) : canAdmin(myRole) ? (
            <form className="card" onSubmit={invite} noValidate>
              <h2 className="card-title">Invite a teammate</h2>
              <Field label="Email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              <div className="field">
                <label htmlFor="invite-role">Role</label>
                <select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as "member" | "admin")}>
                  <option value="member">Member: can manage projects and tasks</option>
                  <option value="admin">Admin: can also invite people and manage billing</option>
                </select>
              </div>
              <button className="btn btn-primary btn-block" disabled={action.busy || !email}>
                Send invite
              </button>
            </form>
          ) : (
            <div className="card">
              <p className="muted">Only admins and owners can invite people.</p>
            </div>
          )}
          <div className="card">
            <h2 className="card-title">Seats</h2>
            <Meter label="Members + pending invites" used={org.data.usage.members + org.data.usage.pendingInvites} max={org.data.limits.maxMembers} />
            <p className="small muted">
              {org.data.limits.name} plan. <Link to={`/app/${orgId}/billing`}>Change plan</Link>
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
