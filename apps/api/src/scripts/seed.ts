import { loadConfig } from "../config.js";
import { createDatabase } from "../db/client.js";
import { seedDatabase } from "../services/seed.js";

const config = loadConfig();
const database = createDatabase({ databaseUrl: config.DATABASE_URL, pgliteDataDir: config.PGLITE_DATA_DIR });
await database.migrate();
await seedDatabase(database.db, { adminEmail: config.ADMIN_EMAIL, adminPassword: config.ADMIN_PASSWORD, demo: config.DEMO_ENABLED });
console.log(`Seed complete (${database.kind}).`);
await database.close();
