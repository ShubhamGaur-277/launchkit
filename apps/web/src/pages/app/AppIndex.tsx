import { Navigate, useParams } from "react-router";
import { lastOrg } from "../../components/AppShell";
import { EmptyState } from "../../components/ui";
import { useAuth } from "../../lib/auth";

/** /app and /app/:orgId land on the projects page of the right org. */
export function AppIndex() {
  const { me } = useAuth();
  const { orgId } = useParams();
  const orgs = me?.orgs ?? [];
  const target = orgs.find((o) => o.id === orgId) ?? orgs.find((o) => o.id === lastOrg()) ?? orgs.find((o) => !o.personal) ?? orgs[0];
  if (!target) return <EmptyState title="No organizations yet" />;
  return <Navigate to={`/app/${target.id}/projects`} replace />;
}
