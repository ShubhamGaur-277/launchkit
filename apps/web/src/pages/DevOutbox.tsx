import { Fragment } from "react";
import { Link } from "react-router";
import { Alert, EmptyState, Logo, PageHeader, Spinner } from "../components/ui";
import { api } from "../lib/api";
import { useApi } from "../lib/useApi";

interface Email {
  id: string;
  to: string;
  subject: string;
  text: string;
  createdAt: string;
}

/** Turns absolute links to this app into in-app links, leaves the rest as text. */
function Linkified({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return (
    <>
      {parts.map((part, i) => {
        if (!/^https?:\/\//.test(part)) return <Fragment key={i}>{part}</Fragment>;
        const url = new URL(part);
        return url.origin === window.location.origin ? (
          <Link key={i} to={url.pathname + url.search}>{part}</Link>
        ) : (
          <a key={i} href={part} rel="noreferrer">{part}</a>
        );
      })}
    </>
  );
}

export function DevOutbox() {
  const { data, error, loading, reload } = useApi<{ emails: Email[] }>("/api/dev/outbox");

  const clear = () => {
    void api("/api/dev/outbox", { method: "DELETE" }).then(reload);
  };

  return (
    <div className="page-narrow">
      <Logo />
      <PageHeader
        title="Dev email outbox"
        subtitle="Development only: emails the app would have sent (password resets, invites). Disabled in production."
        actions={
          <>
            <button className="btn btn-secondary btn-sm" onClick={reload}>Refresh</button>
            <button className="btn btn-ghost btn-sm" onClick={clear}>Clear</button>
          </>
        }
      />
      {loading && <Spinner />}
      {error && <Alert>{error}</Alert>}
      {data && data.emails.length === 0 && <EmptyState title="No emails yet">Request a password reset or invite a teammate.</EmptyState>}
      <div className="stack">
        {data?.emails.map((m) => (
          <article key={m.id} className="card email">
            <header>
              <strong>{m.subject}</strong>
              <span className="muted small">
                to {m.to} · {new Date(m.createdAt).toLocaleString()}
              </span>
            </header>
            <pre>
              <Linkified text={m.text} />
            </pre>
          </article>
        ))}
      </div>
    </div>
  );
}
