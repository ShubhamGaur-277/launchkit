import { useParams } from "react-router";
import type { OrgDetail } from "../../lib/api";
import { useApi } from "../../lib/useApi";

/** Current org from the URL plus its detail (role, plan, limits, usage). */
export function useOrg() {
  const { orgId = "" } = useParams();
  const detail = useApi<OrgDetail>(`/api/orgs/${orgId}`);
  return { orgId, ...detail };
}

export const canAdmin = (role: string | undefined) => role === "owner" || role === "admin";
