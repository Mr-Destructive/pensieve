// Apply the schema to a Turso database. The Worker also applies it lazily on
// first request, so this is optional -- useful for checking credentials.
//   TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... npm run db:migrate
import { createClient } from "@libsql/client";
import { readFileSync } from "node:fs";

const url = process.env.TURSO_DATABASE_URL ?? "http://127.0.0.1:8091";
const source = readFileSync(new URL("../worker/src/schema.ts", import.meta.url), "utf8");
const sql = source.slice(source.indexOf("`") + 1, source.lastIndexOf("`"));
const statements = sql.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);

const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined });
await db.batch(statements, "write");
const tables = await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
console.log(`Schema applied to ${url}: ${tables.rows.map((r) => r.name).join(", ")}`);
