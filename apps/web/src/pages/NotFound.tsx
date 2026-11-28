import { Link } from "react-router";

export function NotFound({ inApp = false }: { inApp?: boolean }) {
  return (
    <div className={inApp ? "content" : "auth-page"}>
      <div className="empty">
        <h1>Page not found</h1>
        <p className="muted">The page you're looking for doesn't exist or you don't have access to it.</p>
        <Link className="btn btn-primary" to={inApp ? "/app" : "/"}>
          Go back home
        </Link>
      </div>
    </div>
  );
}
