import { loadConfig } from "../config.js";
import { createDatabase } from "../db/client.js";

const config = loadConfig();
const database = createDatabase({ databaseUrl: config.DATABASE_URL, pgliteDataDir: config.PGLITE_DATA_DIR });
await database.migrate();
console.log(`Migrations applied (${database.kind}).`);
await database.close();
