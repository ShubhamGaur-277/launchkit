import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useMatch, useNavigate } from "react-router";
import { useAuth } from "../lib/auth";
import { Logo, PlanBadge } from "./ui";

const LAST_ORG_KEY = "launchkit:lastOrg";

export function rememberOrg(orgId: string) {
  try {
    localStorage.setItem(LAST_ORG_KEY, orgId);
  } catch {
    /* storage may be unavailable (private mode) */
  }
}

export function lastOrg(): string | null {
  try {
    return localStorage.getItem(LAST_ORG_KEY);
  } catch {
    return null;
  }
}

export function AppShell() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();
  const match = useMatch("/app/:orgId/*");
  const [menuOpen, setMenuOpen] = useState(false);
  const orgs = me?.orgs ?? [];
  const current = orgs.find((o) => o.id === match?.params.orgId) ?? orgs.find((o) => o.id === lastOrg()) ?? orgs.find((o) => !o.personal) ?? orgs[0];

  useEffect(() => {
    if (current) rememberOrg(current.id);
  }, [current]);

  if (!me) return null;

  const onSwitch = (id: string) => {
    if (id === "__new") navigate("/app/orgs/new");
    else navigate(`/app/${id}/projects`);
    setMenuOpen(false);
  };

  const onLogout = async () => {
    await logout();
    navigate("/");
  };

  return (
    <div className="shell">
      <aside className={`sidebar${menuOpen ? " open" : ""}`}>
        <div className="sidebar-top">
          <Logo to="/app" />
          <button className="icon-btn menu-toggle" aria-expanded={menuOpen} aria-controls="app-nav" onClick={() => setMenuOpen((v) => !v)}>
            <span aria-hidden="true">☰</span>
            <span className="sr-only">Menu</span>
          </button>
        </div>

        <div id="app-nav" className="sidebar-body">
          <div className="field compact">
            <label htmlFor="org-switcher">Organization</label>
            <select id="org-switcher" value={current?.id ?? ""} onChange={(e) => onSwitch(e.target.value)}>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                  {o.personal ? " (personal)" : ""}
                </option>
              ))}
              <option value="__new">+ New organization…</option>
            </select>
          </div>
          {current && (
            <div className="org-meta">
              <PlanBadge plan={current.plan} />
              <span className="muted">{current.role}</span>
            </div>
          )}

          {current && (
            <nav aria-label="Workspace">
              <NavLink to={`/app/${current.id}/projects`} onClick={() => setMenuOpen(false)}>Projects</NavLink>
              <NavLink to={`/app/${current.id}/members`} onClick={() => setMenuOpen(false)}>Members</NavLink>
              <NavLink to={`/app/${current.id}/billing`} onClick={() => setMenuOpen(false)}>Billing</NavLink>
              <NavLink to={`/app/${current.id}/settings`} onClick={() => setMenuOpen(false)}>Settings</NavLink>
            </nav>
          )}

          <nav aria-label="Account" className="nav-secondary">
            <NavLink to="/app/account" onClick={() => setMenuOpen(false)}>Account</NavLink>
            {me.user.isAdmin && <NavLink to="/app/admin" onClick={() => setMenuOpen(false)}>Admin dashboard</NavLink>}
          </nav>

          <div className="sidebar-user">
            <div>
              <strong>{me.user.name}</strong>
              <span className="muted">{me.user.email}</span>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => void onLogout()}>
              Sign out
            </button>
          </div>
        </div>
      </aside>

      <main className="main" id="main">
        {me.user.isDemo && (
          <div className="demo-banner" role="note">
            You're exploring the demo workspace. Changes are reset regularly and some actions are disabled.{" "}
            <Link to="/signup" onClick={() => void logout()}>Create your own account</Link>
          </div>
        )}
        <Outlet />
      </main>
    </div>
  );
}
