import { randomBytes } from "node:crypto";

export function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  // A short random suffix keeps slugs unique without a read-then-write race.
  return `${base || "org"}-${randomBytes(3).toString("hex")}`;
}
