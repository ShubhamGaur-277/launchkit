export type Role = "owner" | "admin" | "member";
export type PlanId = "free" | "pro" | "team";

export interface User {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  isDemo: boolean;
}

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  personal: boolean;
  role: Role;
  plan: PlanId;
}

export interface Plan {
  id: PlanId;
  name: string;
  priceCents: number;
  maxMembers: number;
  maxProjects: number | null;
  features: string[];
}

export interface Subscription {
  plan: PlanId;
  status: "active" | "trialing" | "past_due" | "canceled" | "incomplete" | "none";
  currentPeriodEnd: string | null;
  provider: string | null;
}

export interface Usage {
  members: number;
  pendingInvites: number;
  projects: number;
}

export interface OrgDetail {
  org: { id: string; name: string; slug: string; personal: boolean; createdAt: string };
  role: Role;
  subscription: Subscription;
  limits: Plan;
  usage: Usage;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  taskCount?: number;
  doneCount?: number;
}

export interface Task {
  id: string;
  title: string;
  done: boolean;
  position: number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
  }
}

let csrfToken: string | null = null;

async function getCsrf(): Promise<string> {
  if (!csrfToken) {
    const res = await fetch("/api/auth/csrf", { credentials: "same-origin" });
    csrfToken = ((await res.json()) as { csrfToken: string }).csrfToken;
  }
  return csrfToken;
}

/** Forget the cached CSRF token (it is bound to the session, so it changes on login/logout). */
export function resetCsrf() {
  csrfToken = null;
}

async function send(method: string, path: string, body: unknown): Promise<Response> {
  const init: RequestInit = { method, credentials: "same-origin", headers: {} };
  if (method !== "GET") {
    init.headers = { "content-type": "application/json", "x-csrf-token": await getCsrf() };
    init.body = JSON.stringify(body ?? {});
  }
  return fetch(path, init);
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = opts.method ?? "GET";
  let res = await send(method, path, opts.body);
  if (res.status === 403 && method !== "GET") {
    const peek = (await res.clone().json().catch(() => null)) as { code?: string } | null;
    if (peek?.code === "csrf") {
      resetCsrf();
      res = await send(method, path, opts.body);
    }
  }
  const data = (await res.json().catch(() => null)) as (Record<string, unknown> & { error?: string; code?: string }) | null;
  if (!res.ok) throw new ApiError(data?.error ?? `Request failed (${res.status})`, res.status, data?.code);
  if (data && typeof data.csrfToken === "string") csrfToken = data.csrfToken;
  return data as T;
}

export const formatMoney = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);

export const formatDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "-";

/** Only allow same-site relative redirects (prevents open redirects via ?next=). */
export function safeNext(next: string | null, fallback = "/app"): string {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : fallback;
}
