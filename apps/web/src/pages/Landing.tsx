import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert, Logo } from "../components/ui";
import { formatMoney, type Plan } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useApi } from "../lib/useApi";

const FEATURES = [
  { title: "Secure auth", body: "Argon2id passwords, hashed server-side sessions in httpOnly cookies, CSRF tokens, rate limiting and password reset." },
  { title: "Teams & roles", body: "Personal and team workspaces, email invites, owner / admin / member roles enforced on the server." },
  { title: "Stripe billing", body: "Checkout, signed and idempotent webhooks, customer portal and plan limits. Runs offline in mock mode." },
  { title: "Admin dashboard", body: "Users, organizations, subscriptions and MRR at a glance for the platform admin." },
  { title: "Postgres + Drizzle", body: "Typed schema and migrations. Embedded PGlite for zero-setup dev, any Postgres in production." },
  { title: "Ready to ship", body: "Docker image, docker-compose, GitHub Actions CI, structured logs, health checks, security headers." },
];

const FALLBACK_PLANS: Plan[] = [
  { id: "free", name: "Free", priceCents: 0, maxMembers: 2, maxProjects: 3, features: ["2 team members", "3 projects", "Community support"] },
  { id: "pro", name: "Pro", priceCents: 1900, maxMembers: 10, maxProjects: 50, features: ["10 team members", "50 projects", "Email support"] },
  { id: "team", name: "Team", priceCents: 4900, maxMembers: 50, maxProjects: null, features: ["50 team members", "Unlimited projects", "Priority support", "Admin roles"] },
];

export function Landing() {
  const { me, startDemo } = useAuth();
  const navigate = useNavigate();
  const { data } = useApi<{ plans: Plan[] }>("/api/plans");
  const plans = data?.plans ?? FALLBACK_PLANS;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tryDemo = async () => {
    setBusy(true);
    setError(null);
    try {
      await startDemo();
      navigate("/app");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="landing">
      <header className="topbar">
        <Logo />
        <nav aria-label="Main">
          <a href="#features">Features</a>
          <a href="#pricing">Pricing</a>
          {me ? (
            <Link className="btn btn-primary btn-sm" to="/app">Open app</Link>
          ) : (
            <>
              <Link to="/login">Sign in</Link>
              <Link className="btn btn-primary btn-sm" to="/signup">Get started</Link>
            </>
          )}
        </nav>
      </header>

      <main>
        <section className="hero">
          <p className="eyebrow">SaaS starter · PostgreSQL · Fastify · React · Node</p>
          <h1>Launch your SaaS with the boring parts already done.</h1>
          <p className="lead">
            Authentication, teams, subscriptions, an admin dashboard and CI, built the way production apps are built.
            Click around the live demo: no sign-up needed.
          </p>
          <div className="hero-actions">
            <button className="btn btn-primary btn-lg" onClick={() => void tryDemo()} disabled={busy}>
              {busy ? "Opening demo…" : "Try the demo"}
            </button>
            <Link className="btn btn-secondary btn-lg" to="/signup">Create an account</Link>
          </div>
          {error && <Alert>{error}</Alert>}
          <p className="hint">The demo is a shared sandbox that resets regularly. Payments are simulated.</p>
        </section>

        <section id="features" className="section">
          <h2>Everything a B2B SaaS needs on day one</h2>
          <div className="grid-3">
            {FEATURES.map((f) => (
              <article key={f.title} className="card feature">
                <h3>{f.title}</h3>
                <p className="muted">{f.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="pricing" className="section">
          <h2>Simple pricing</h2>
          <p className="muted center">Plans are enforced by the API: try inviting a third member on Free.</p>
          <div className="grid-3 pricing">
            {plans.map((p) => (
              <article key={p.id} className={`card plan${p.id === "pro" ? " featured" : ""}`}>
                {p.id === "pro" && <span className="plan-flag">Most popular</span>}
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
                <Link className={`btn ${p.id === "pro" ? "btn-primary" : "btn-secondary"}`} to="/signup">
                  {p.priceCents === 0 ? "Start free" : `Choose ${p.name}`}
                </Link>
              </article>
            ))}
          </div>
        </section>
      </main>

      <footer className="footer">
        <span>LaunchKit · portfolio project</span>
        <span className="muted">Node 22 · Fastify 5 · Drizzle · PostgreSQL · React 19 · Stripe</span>
      </footer>
    </div>
  );
}
