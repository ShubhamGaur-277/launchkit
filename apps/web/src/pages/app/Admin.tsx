import { Alert, Badge, PageHeader, PlanBadge, Spinner } from "../../components/ui";
import { api, formatDate, formatMoney } from "../../lib/api";
import { useAction, useApi } from "../../lib/useApi";

interface Stats {
  users: number;
  organizations: number;
  signupsLast30Days: number;
  activeSubscriptions: number;
  canceledSubscriptions: number;
  orgsByPlan: { free: number; pro: number; team: number };
  mrrCents: number;
  arrCents: number;
}

interface AdminUser { id: string; email: string; name: string; isAdmin: boolean; isDemo: boolean; createdAt: string; orgCount: number }
interface AdminOrg { id: string; name: string; personal: boolean; isDemo: boolean; plan: string; members: number; projects: number; createdAt: string }
interface AdminSub { id: string; orgName: string; plan: string; status: string; provider: string; currentPeriodEnd: string | null; mrrCents: number }

export function Admin() {
  const stats = useApi<Stats>("/api/admin/stats");
  const users = useApi<{ users: AdminUser[] }>("/api/admin/users");
  const orgs = useApi<{ orgs: AdminOrg[] }>("/api/admin/orgs");
  const subs = useApi<{ subscriptions: AdminSub[] }>("/api/admin/subscriptions");
  const action = useAction();

  const resetDemo = () => {
    if (!window.confirm("Reset the demo workspace? Visitors' changes are wiped and demo sessions end.")) return;
    void action.run(async () => {
      await api("/api/admin/demo/reset", { method: "POST" });
      stats.reload();
      users.reload();
      orgs.reload();
      subs.reload();
    });
  };

  const s = stats.data;
  const totalOrgs = s ? Math.max(1, s.organizations) : 1;

  return (
    <div className="content wide">
      <PageHeader
        title="Admin dashboard"
        subtitle="Platform-wide metrics. Only visible to platform admins (enforced by the API)."
        actions={<button className="btn btn-secondary btn-sm" onClick={resetDemo} disabled={action.busy}>Reset demo data</button>}
      />
      {action.error && <Alert>{action.error}</Alert>}
      {stats.error && <Alert>{stats.error}</Alert>}
      {!s && stats.loading && <Spinner />}

      {s && (
        <>
          <div className="stats">
            <div className="card stat"><span className="muted small">MRR</span><strong>{formatMoney(s.mrrCents)}</strong><span className="small muted">ARR {formatMoney(s.arrCents)}</span></div>
            <div className="card stat"><span className="muted small">Active subscriptions</span><strong>{s.activeSubscriptions}</strong><span className="small muted">{s.canceledSubscriptions} canceled</span></div>
            <div className="card stat"><span className="muted small">Users</span><strong>{s.users}</strong><span className="small muted">+{s.signupsLast30Days} in 30 days</span></div>
            <div className="card stat"><span className="muted small">Organizations</span><strong>{s.organizations}</strong><span className="small muted">incl. personal workspaces</span></div>
          </div>

          <section className="card">
            <h2 className="card-title">Organizations by plan</h2>
            <div className="planbar" role="img" aria-label={`Free ${s.orgsByPlan.free}, Pro ${s.orgsByPlan.pro}, Team ${s.orgsByPlan.team}`}>
              <div className="seg free" style={{ flexGrow: s.orgsByPlan.free / totalOrgs }} />
              <div className="seg pro" style={{ flexGrow: s.orgsByPlan.pro / totalOrgs }} />
              <div className="seg team" style={{ flexGrow: s.orgsByPlan.team / totalOrgs }} />
            </div>
            <div className="legend small">
              <span><i className="dot free" /> Free {s.orgsByPlan.free}</span>
              <span><i className="dot pro" /> Pro {s.orgsByPlan.pro}</span>
              <span><i className="dot team" /> Team {s.orgsByPlan.team}</span>
            </div>
          </section>
        </>
      )}

      <section className="card table-card">
        <h2 className="card-title">Subscriptions</h2>
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">Organization</th><th scope="col">Plan</th><th scope="col">Status</th><th scope="col">Provider</th><th scope="col">Renews</th><th scope="col" className="right">MRR</th></tr></thead>
            <tbody>
              {subs.data?.subscriptions.map((x) => (
                <tr key={x.id}>
                  <td>{x.orgName}</td>
                  <td><PlanBadge plan={x.plan} /></td>
                  <td><Badge tone={x.status === "active" ? "success" : x.status === "canceled" ? "danger" : "warn"}>{x.status}</Badge></td>
                  <td className="muted">{x.provider}</td>
                  <td className="muted small">{x.status === "canceled" ? "-" : formatDate(x.currentPeriodEnd)}</td>
                  <td className="right">{formatMoney(x.mrrCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="layout-even">
        <section className="card table-card">
          <h2 className="card-title">Organizations</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">Name</th><th scope="col">Plan</th><th scope="col" className="right">Members</th><th scope="col" className="right">Projects</th></tr></thead>
              <tbody>
                {orgs.data?.orgs.map((o) => (
                  <tr key={o.id}>
                    <td>{o.name} {o.personal && <Badge>personal</Badge>} {o.isDemo && <Badge tone="warn">demo</Badge>}</td>
                    <td><PlanBadge plan={o.plan} /></td>
                    <td className="right">{o.members}</td>
                    <td className="right">{o.projects}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card table-card">
          <h2 className="card-title">Recent users</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">User</th><th scope="col">Joined</th><th scope="col" className="right">Orgs</th></tr></thead>
              <tbody>
                {users.data?.users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <strong>{u.name}</strong> {u.isAdmin && <Badge tone="accent">admin</Badge>} {u.isDemo && <Badge tone="warn">demo</Badge>}
                      <div className="muted small">{u.email}</div>
                    </td>
                    <td className="muted small">{formatDate(u.createdAt)}</td>
                    <td className="right">{u.orgCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
