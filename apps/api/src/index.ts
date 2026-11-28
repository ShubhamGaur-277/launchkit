import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./db/client.js";
import { createBillingProvider } from "./services/billing/provider.js";
import { createOutboxMailer } from "./services/mailer.js";
import { resetDemo, seedDatabase } from "./services/seed.js";
import { purgeExpiredSessions } from "./services/sessions.js";

const config = loadConfig();
const database = createDatabase({ databaseUrl: config.DATABASE_URL, pgliteDataDir: config.PGLITE_DATA_DIR });
await database.migrate();
if (config.SEED_ON_START) {
  await seedDatabase(database.db, {
    adminEmail: config.ADMIN_EMAIL,
    adminPassword: config.ADMIN_PASSWORD,
    demo: config.DEMO_ENABLED,
  });
}

const billing = createBillingProvider(config);
const app = await buildApp({ config, db: database.db, dbKind: database.kind, billing, mailer: createOutboxMailer(database.db) });

const timers: NodeJS.Timeout[] = [];
if (config.DEMO_ENABLED && config.DEMO_RESET_INTERVAL_HOURS > 0) {
  timers.push(
    setInterval(() => {
      resetDemo(database.db).then(
        () => app.log.info("scheduled demo reset done"),
        (err) => app.log.error(err, "scheduled demo reset failed"),
      );
    }, config.DEMO_RESET_INTERVAL_HOURS * 3600_000).unref(),
  );
}
timers.push(
  setInterval(() => {
    purgeExpiredSessions(database.db).catch((err) => app.log.error(err, "session purge failed"));
  }, 3600_000).unref(),
);

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "shutting down");
  timers.forEach(clearInterval);
  await app.close();
  await database.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ port: config.PORT, host: config.HOST });
app.log.info(`database: ${database.kind}, billing: ${billing.mode}, demo: ${config.DEMO_ENABLED}`);
