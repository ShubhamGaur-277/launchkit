import type { Plan } from "../../db/schema.js";

export interface PlanDefinition {
  id: Plan;
  name: string;
  /** Monthly price in US cents. */
  priceCents: number;
  maxMembers: number;
  /** null = unlimited. */
  maxProjects: number | null;
  features: string[];
}

export const PLANS: Record<Plan, PlanDefinition> = {
  free: {
    id: "free",
    name: "Free",
    priceCents: 0,
    maxMembers: 2,
    maxProjects: 3,
    features: ["2 team members", "3 projects", "Community support"],
  },
  pro: {
    id: "pro",
    name: "Pro",
    priceCents: 1900,
    maxMembers: 10,
    maxProjects: 50,
    features: ["10 team members", "50 projects", "Email support"],
  },
  team: {
    id: "team",
    name: "Team",
    priceCents: 4900,
    maxMembers: 50,
    maxProjects: null,
    features: ["50 team members", "Unlimited projects", "Priority support", "Admin roles"],
  },
};

export const PAID_PLANS = ["pro", "team"] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];

export function isPaidPlan(plan: string): plan is PaidPlan {
  return (PAID_PLANS as readonly string[]).includes(plan);
}
