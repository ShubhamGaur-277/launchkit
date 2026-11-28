import { Link, useNavigate, useSearchParams } from "react-router";
import { Alert, PageHeader } from "../../components/ui";
import { api, formatMoney, type Plan } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useAction, useApi } from "../../lib/useApi";
import { useOrg } from "./useOrg";

/** Stand-in for Stripe Checkout when running without Stripe keys. No card data is collected. */
export function MockCheckout() {
  const { orgId, data: org } = useOrg();
  const [params] = useSearchParams();
  const planId = params.get("plan");
  const navigate = useNavigate();
  const { refresh } = useAuth();
  const plans = useApi<{ plans: Plan[] }>("/api/plans");
  const plan = plans.data?.plans.find((p) => p.id === planId);
  const action = useAction();

  const pay = () =>
    void action.run(async () => {
      await api(`/api/orgs/${orgId}/billing/mock/complete`, { method: "POST", body: { plan: planId } });
      await refresh();
      navigate(`/app/${orgId}/billing?checkout=success`);
    });

  return (
    <div className="content narrow">
      <PageHeader title="Checkout" subtitle="Simulated Stripe Checkout (mock billing mode)" />
      {plans.data && !plan && <Alert>Unknown plan.</Alert>}
      {plan && (
        <section className="card checkout">
          <div className="checkout-line">
            <div>
              <strong>LaunchKit {plan.name}</strong>
              <div className="muted small">for {org?.org.name ?? "your organization"} · billed monthly</div>
            </div>
            <strong>{formatMoney(plan.priceCents)}</strong>
          </div>
          <div className="fake-card" aria-label="Test card (not a real payment method)">
            <span className="muted small">Test card</span>
            <span className="mono">4242 4242 4242 4242</span>
            <span className="muted small">No real payment is made in mock mode.</span>
          </div>
          {action.error && <Alert>{action.error}</Alert>}
          <button className="btn btn-primary btn-block btn-lg" onClick={pay} disabled={action.busy}>
            {action.busy ? "Processing…" : `Pay ${formatMoney(plan.priceCents)} (simulated)`}
          </button>
          <p className="small muted center">
            This sends a signed <code>checkout.session.completed</code> webhook through the same handler real Stripe uses.
          </p>
          <Link className="small center-block" to={`/app/${orgId}/billing?checkout=canceled`}>Cancel and go back</Link>
        </section>
      )}
    </div>
  );
}
