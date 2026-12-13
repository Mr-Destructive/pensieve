// Full local stack: `turso dev` (libSQL on :8091) + `wrangler dev` (API on
// :8790) + Vite (app on :5173, proxying /api). Ctrl+C stops all three.
import { spawn } from "node:child_process";
import { existsSync, copyFileSync, mkdirSync } from "node:fs";

if (!existsSync(".dev.vars")) copyFileSync(".dev.vars.example", ".dev.vars");
mkdirSync(".data", { recursive: true });
// wrangler serves ./dist as assets; it must exist even though Vite serves the app in dev.
mkdirSync("dist", { recursive: true });

const procs = [
  ["db ", "turso", ["dev", "--db-file", ".data/dev.db", "--port", "8091"]],
  ["api", "npx", ["wrangler", "dev", "--port", "8790"]],
  ["web", "npx", ["vite"]],
].map(([tag, cmd, args]) => {
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
  const out = (chunk) => process.stdout.write(chunk.toString().replace(/^(?=.)/gm, `[${tag}] `));
  child.stdout.on("data", out);
  child.stderr.on("data", out);
  child.on("exit", (code) => console.log(`[${tag}] exited (${code})`));
  return child;
});

const stop = () => {
  for (const p of procs) p.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
