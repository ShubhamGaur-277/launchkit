import { useSearchParams } from "react-router";
import { Alert, Badge, Meter, PageHeader, PlanBadge, Spinner } from "../../components/ui";
import { api, formatDate, formatMoney, type Plan, type Subscription, type Usage } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useAction, useApi } from "../../lib/useApi";
import { useOrg } from "./useOrg";

interface BillingResponse {
  mode: "mock" | "stripe";
  subscription: Subscription;
  limits: Plan;
  usage: Usage;
  plans: Plan[];
  canManage: boolean;
  portalAvailable: boolean;
}

const STATUS_TONE = { active: "success", trialing: "accent", past_due: "warn", canceled: "danger", incomplete: "warn", none: "neutral" } as const;

export function Billing() {
  const { orgId } = useOrg();
  const { refresh } = useAuth();
  const [params] = useSearchParams();
  const { data, error, loading, reload } = useApi<BillingResponse>(`/api/orgs/${orgId}/billing`);
  const action = useAction();

  const checkout = (plan: string) =>
    void action.run(async () => {
      const { url } = await api<{ url: string }>(`/api/orgs/${orgId}/billing/checkout`, { method: "POST", body: { plan } });
      window.location.assign(url);
    });

  const portal = () =>
    void action.run(async () => {
      const { url } = await api<{ url: string }>(`/api/orgs/${orgId}/billing/portal`, { method: "POST" });
      window.location.assign(url);
    });

  const cancelMock = () => {
    if (!window.confirm("Cancel the subscription? The organization moves to the Free plan immediately.")) return;
    void action.run(async () => {
      await api(`/api/orgs/${orgId}/billing/mock/cancel`, { method: "POST" });
      reload();
      await refresh();
    });
  };

  if (loading && !data) return <div className="content"><Spinner /></div>;
  if (error) return <div className="content"><Alert>{error}</Alert></div>;
  if (!data) return null;

  const { subscription: sub, limits, usage } = data;
  const status = params.get("checkout");

  return (
    <div className="content">
      <PageHeader
        title="Billing"
        subtitle={
          data.mode === "mock" ? (
            <>Payments are simulated (mock mode). Set Stripe test keys to use real Stripe Checkout.</>
          ) : (
            <>Payments are processed by Stripe.</>
          )
        }
      />
      {status === "success" && <Alert kind="success">Payment received. Your plan is updated as soon as Stripe confirms it.</Alert>}
      {status === "canceled" && <Alert kind="info">Checkout canceled. You have not been charged.</Alert>}
      {action.error && <Alert>{action.error}</Alert>}

      <div className="layout-2">
        <section className="card">
          <h2 className="card-title">Current plan</h2>
          <div className="current-plan">
            <PlanBadge plan={sub.plan} />
            <span className="price-inline">{formatMoney(limits.priceCents)}/month</span>
            {sub.status !== "none" && <Badge tone={STATUS_TONE[sub.status]}>{sub.status.replace("_", " ")}</Badge>}
          </div>
          {sub.currentPeriodEnd && sub.status !== "canceled" && (
            <p className="muted small">Renews {formatDate(sub.currentPeriodEnd)}</p>
          )}
          {sub.status === "past_due" && <Alert kind="info">The last payment failed. Update your card to keep your plan.</Alert>}
          <Meter label="Members" used={usage.members + usage.pendingInvites} max={limits.maxMembers} />
          <Meter label="Projects" used={usage.projects} max={limits.maxProjects} />
          {data.canManage && (
            <div className="row">
              {data.portalAvailable && <button className="btn btn-secondary" onClick={portal} disabled={action.busy}>Manage in Stripe portal</button>}
              {data.mode === "mock" && sub.plan !== "free" && (
                <button className="btn btn-ghost" onClick={cancelMock} disabled={action.busy}>Cancel subscription</button>
              )}
            </div>
          )}
        </section>

        <aside className="card">
          <h2 className="card-title">How billing works</h2>
          <ol className="small muted steps">
            <li>Upgrade opens Stripe Checkout (or the simulated checkout in mock mode).</li>
            <li>Stripe sends a signed webhook; the API verifies the signature and records the event id so retries are no-ops.</li>
            <li>The subscription row updates and plan limits apply immediately.</li>
          </ol>
        </aside>
      </div>

      <h2 className="section-title">Plans</h2>
      {!data.canManage && <p className="muted">Only owners and admins can change the plan.</p>}
      <div className="grid-3 pricing">
        {data.plans.map((p) => {
          const current = p.id === sub.plan;
          return (
            <article key={p.id} className={`card plan${current ? " featured" : ""}`}>
              <h3>{p.name}</h3>
              <p className="price">
                {formatMoney(p.priceCents)}
                <span>/month</span>
              </p>
              <ul>
                {p.features.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
              {current ? (
                <button className="btn btn-secondary" disabled>Current plan</button>
              ) : p.id === "free" ? (
                <button className="btn btn-ghost" disabled title="Cancel your subscription to move to Free">
                  {data.mode === "mock" ? "Cancel above to downgrade" : "Downgrade in the portal"}
                </button>
              ) : (
                <button className="btn btn-primary" disabled={!data.canManage || action.busy} onClick={() => checkout(p.id)}>
                  {sub.plan === "free" ? "Upgrade" : "Switch"} to {p.name}
                </button>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
