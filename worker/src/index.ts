import { createClient } from "@libsql/client/web";
import { createApi, type Db } from "./api";

/**
 * Cloudflare Worker entry.
 *
 * Static assets (the built web app) are served by Workers Assets before this
 * code runs; only `/api/*` reaches `fetch` (see `run_worker_first` in
 * wrangler.toml). The database is Turso, reached over HTTP -- the same
 * database the Android app will sync against later.
 */

export interface Env {
  TURSO_DATABASE_URL: string;
  TURSO_AUTH_TOKEN?: string;
  /** "off" disables sign-up/login throttling (local development only). */
  RATE_LIMITS?: string;
  /** Comma-separated usernames allowed to sign up. Unset: anyone can. */
  ALLOWED_USERNAMES?: string;
  ASSETS: { fetch(request: Request): Promise<Response> };
}

let cached: { url: string; db: Db } | null = null;

function dbFor(env: Env): Db {
  if (!cached || cached.url !== env.TURSO_DATABASE_URL) {
    cached = {
      url: env.TURSO_DATABASE_URL,
      db: createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN || undefined }),
    };
  }
  return cached.db;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (!env.TURSO_DATABASE_URL) {
        return new Response(JSON.stringify({ error: "TURSO_DATABASE_URL is not configured." }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      const allowedUsernames = env.ALLOWED_USERNAMES?.split(",").map((u) => u.trim().toLowerCase()).filter(Boolean) ?? null;
      return createApi(() => dbFor(env), { rateLimits: env.RATE_LIMITS !== "off", allowedUsernames })(request);
    }
    return env.ASSETS.fetch(request);
  },
};
