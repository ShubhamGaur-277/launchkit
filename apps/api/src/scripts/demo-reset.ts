import { loadConfig } from "../config.js";
import { createDatabase } from "../db/client.js";
import { resetDemo } from "../services/seed.js";

const config = loadConfig();
const database = createDatabase({ databaseUrl: config.DATABASE_URL, pgliteDataDir: config.PGLITE_DATA_DIR });
await database.migrate();
await resetDemo(database.db);
console.log("Demo workspace reset.");
await database.close();
