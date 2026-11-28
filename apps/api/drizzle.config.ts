import { defineConfig } from "drizzle-kit";

// Only used by `npm run db:generate` (drizzle-kit reads the schema, no DB connection needed).
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
