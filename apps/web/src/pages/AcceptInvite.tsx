import { Link, useNavigate, useParams } from "react-router";
import { Alert, Logo, Spinner } from "../components/ui";
import { api, formatDate } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useAction, useApi } from "../lib/useApi";

interface InvitePreview {
  invite: { orgName: string; email: string; role: string; inviterName: string | null; expiresAt: string };
}

export function AcceptInvite() {
  const { token = "" } = useParams();
  const { me, refresh } = useAuth();
  const navigate = useNavigate();
  const { data, error, loading } = useApi<InvitePreview>(`/api/invites/${encodeURIComponent(token)}`);
  const action = useAction();
  const next = encodeURIComponent(`/invite/${token}`);

  const accept = () =>
    void action.run(async () => {
      const res = await api<{ orgId: string }>(`/api/invites/${encodeURIComponent(token)}/accept`, { method: "POST" });
      await refresh();
      navigate(`/app/${res.orgId}/projects`);
    });

  return (
    <div className="auth-page">
      <Logo />
      <main className="card auth-card">
        {loading && <Spinner />}
        {error && (
          <>
            <h1>Invite unavailable</h1>
            <Alert>{error}</Alert>
            <Link to="/">Go to the home page</Link>
          </>
        )}
        {data && (
          <>
            <h1>Join {data.invite.orgName}</h1>
            <p className="muted">
              {data.invite.inviterName ?? "Someone"} invited <strong>{data.invite.email}</strong> to join as {data.invite.role === "admin" ? "an admin" : "a member"}.
              Expires {formatDate(data.invite.expiresAt)}.
            </p>
            {action.error && <Alert>{action.error}</Alert>}
            {me ? (
              <>
                {me.user.email !== data.invite.email && (
                  <Alert kind="info">
                    You're signed in as {me.user.email}. This invite is for {data.invite.email}.
                  </Alert>
                )}
                <button className="btn btn-primary btn-block" onClick={accept} disabled={action.busy}>
                  {action.busy ? "Joining…" : `Accept and join ${data.invite.orgName}`}
                </button>
              </>
            ) : (
              <div className="stack">
                <Link className="btn btn-primary btn-block" to={`/signup?next=${next}`}>Create an account to accept</Link>
                <Link className="btn btn-secondary btn-block" to={`/login?next=${next}`}>I already have an account</Link>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
