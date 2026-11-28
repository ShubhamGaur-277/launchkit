import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Alert, Field, Logo } from "../components/ui";
import { api, ApiError, safeNext } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useAction } from "../lib/useApi";

function AuthCard({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="auth-page">
      <Logo />
      <main className="card auth-card">
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
        {children}
      </main>
      {footer && <p className="auth-footer">{footer}</p>}
    </div>
  );
}

function fieldErrorFor(error: string | null, field: string): string | null {
  return error && error.toLowerCase().startsWith(`${field}:`) ? error.slice(field.length + 1).trim() : null;
}

export function Login() {
  const { refresh, startDemo } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const { busy, error, run } = useAction();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api("/api/auth/login", { method: "POST", body: { email, password } });
      await refresh();
      navigate(next);
    });
  };

  return (
    <AuthCard
      title="Welcome back"
      subtitle="Sign in to your LaunchKit account."
      footer={
        <>
          New here? <Link to={`/signup${params.get("next") ? `?next=${encodeURIComponent(next)}` : ""}`}>Create an account</Link>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate>
        {error && <Alert>{error}</Alert>}
        <Field label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <div className="row-between">
          <Link to="/forgot-password" className="small">Forgot password?</Link>
        </div>
        <button className="btn btn-primary btn-block" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      <div className="divider"><span>or</span></div>
      <button
        className="btn btn-secondary btn-block"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await startDemo();
            navigate("/app");
          })
        }
      >
        Try the demo account
      </button>
    </AuthCard>
  );
}

export function Signup() {
  const { refresh } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const { busy, error, run } = useAction();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api("/api/auth/signup", { method: "POST", body: form });
      await refresh();
      navigate(next);
    });
  };

  const generic = error && !["name", "email", "password"].some((f) => fieldErrorFor(error, f)) ? error : null;
  return (
    <AuthCard
      title="Create your account"
      subtitle="Free forever for small teams. No credit card needed."
      footer={
        <>
          Already have an account? <Link to={`/login${params.get("next") ? `?next=${encodeURIComponent(next)}` : ""}`}>Sign in</Link>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate>
        {generic && <Alert>{generic}</Alert>}
        <Field label="Full name" autoComplete="name" required value={form.name} onChange={set("name")} error={fieldErrorFor(error, "name")} />
        <Field label="Work email" type="email" autoComplete="email" required value={form.email} onChange={set("email")} error={fieldErrorFor(error, "email")} />
        <Field
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          hint="At least 10 characters. A passphrase works great."
          value={form.password}
          onChange={set("password")}
          error={fieldErrorFor(error, "password")}
        />
        <button className="btn btn-primary btn-block" disabled={busy}>
          {busy ? "Creating account…" : "Create account"}
        </button>
      </form>
    </AuthCard>
  );
}

export function ForgotPassword() {
  const { busy, error, run } = useAction();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<string | null>(null);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await api<{ message: string }>("/api/auth/forgot-password", { method: "POST", body: { email } });
      setSent(res.message);
    });
  };

  return (
    <AuthCard title="Reset your password" subtitle="We'll email you a link to choose a new one." footer={<Link to="/login">Back to sign in</Link>}>
      {sent ? (
        <Alert kind="success">
          {sent} In local development, open the <Link to="/dev/outbox">dev outbox</Link> to see the email.
        </Alert>
      ) : (
        <form onSubmit={onSubmit} noValidate>
          {error && <Alert>{error}</Alert>}
          <Field label="Email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <button className="btn btn-primary btn-block" disabled={busy}>
            {busy ? "Sending…" : "Send reset link"}
          </button>
        </form>
      )}
    </AuthCard>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const { busy, error, setError, run } = useAction();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [done, setDone] = useState(false);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      setError("Passwords don't match.");
      return;
    }
    void run(async () => {
      try {
        await api("/api/auth/reset-password", { method: "POST", body: { token, password } });
        setDone(true);
      } catch (err) {
        if (err instanceof ApiError && err.code === "invalid_token") throw new Error("This link is invalid or expired. Request a new one.");
        throw err;
      }
    });
  };

  if (!token) {
    return (
      <AuthCard title="Reset link missing">
        <Alert>Open the link from your email, or <Link to="/forgot-password">request a new one</Link>.</Alert>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose a new password" footer={<Link to="/login">Back to sign in</Link>}>
      {done ? (
        <Alert kind="success">
          Password updated and all devices signed out. <Link to="/login">Sign in with your new password</Link>.
        </Alert>
      ) : (
        <form onSubmit={onSubmit} noValidate>
          {error && <Alert>{error.replace(/^password:\s*/, "")}</Alert>}
          <Field label="New password" type="password" autoComplete="new-password" minLength={10} required hint="At least 10 characters." value={password} onChange={(e) => setPassword(e.target.value)} />
          <Field label="Confirm new password" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <button className="btn btn-primary btn-block" disabled={busy}>
            {busy ? "Saving…" : "Update password"}
          </button>
        </form>
      )}
    </AuthCard>
  );
}
