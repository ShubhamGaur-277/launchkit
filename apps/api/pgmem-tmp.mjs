import { PGlite } from "@electric-sql/pglite";
const mb = () => Math.round(process.memoryUsage().rss / 1048576);
console.log("start", mb());
const db = new PGlite(process.argv[2]);
await db.waitReady; console.log("ready", mb());
await db.query("select 1"); console.log("query", mb());
global.gc?.(); await new Promise(r=>setTimeout(r,500)); console.log("settled", mb());
