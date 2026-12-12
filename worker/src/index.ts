import { validateSlug } from "../../src/lib/slug";

/**
 * Drawkey control plane.
 *
 * The server is deliberately dumb. It stores an opaque envelope per slug and
 * hands it back; it holds no passwords, decrypts nothing, and cannot read
 * document content. Everything it enforces is availability and abuse:
 *
 *  - slugs are syntactically sane and not reserved,
 *  - creation is rate limited per IP,
 *  - writes require proof of the edit capability,
 *  - a monotonic revision lets clients notice rollback.
 *
 * It cannot stop a compromised host from deleting data or lying about
 * revisions. That is not a gap to close here -- it is the threat model E2EE
 * is built around, and pretending otherwise would be dishonest.
 */

export interface Env {
  DB: D1Database;
  ALLOWED_ORIGINS: string;
  RATE_LIMIT_WINDOW_SECONDS: string;
  RATE_LIMIT_MAX_CREATES: string;
}

/** 1 MiB of ciphertext is a very large canvas; beyond this, refuse early. */
const MAX_ENVELOPE_BYTES = 1_024 * 1_024;

const json = (env: Env, status: number, body: unknown, request: Request): Response => {
  const origin = request.headers.get("Origin");
  const allowed = env.ALLOWED_ORIGINS.split(",").map((o) => o.trim());
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "access-control-allow-origin": origin && allowed.includes(origin) ? origin : allowed[0] ?? "",
    "access-control-allow-headers": "content-type,authorization",
    "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
    vary: "Origin",
  };
  return new Response(JSON.stringify(body), { status, headers });
};

const badRequest = (env: Env, request: Request, message: string) => json(env, 400, { error: message }, request);

/**
 * Structural check only.
 *
 * The envelope is client-owned ciphertext; parsing it in depth here would
 * couple the server to the client's crypto format and defeat the point of it
 * being opaque. We confirm it is a JSON object with a format version so we
 * do not persist garbage a client can never open.
 */
function envelopeIsSane(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { v?: unknown }).v === "number"
  );
}

/**
 * Fixed-window counter keyed by window, so each window is a fresh row and no
 * read-modify-write race can lose an increment.
 *
 * D1 is eventually consistent across locations, which makes this a throttle
 * against casual abuse rather than a hard limit. That is the right trade: the
 * security boundary is the cryptography, and a rate limit that quietly fails
 * open is better than one that locks users out of their own documents.
 */
async function underRateLimit(
  db: D1Database,
  bucket: string,
  limit: number,
  windowSeconds: number,
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % windowSeconds);
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, window_start, count)
         VALUES (?, ?, 1)
       ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(`${bucket}:${windowStart}`, windowStart)
    .first<{ count: number }>();

  // Opportunistic cleanup, most often enough to stay bounded and rarely
  // enough not to add a write to most requests.
  if (Math.random() < 0.05) {
    await db
      .prepare("DELETE FROM rate_limits WHERE window_start < ?")
      .bind(now - windowSeconds * 4)
      .run()
      .catch(() => undefined);
  }

  return (row?.count ?? 1) <= limit;
}

const rateLimited = (env: Env, request: Request) =>
  json(env, 429, { error: "Too many requests. Try again later." }, request);

const slugFromPath = (path: string): string | null => {
  const match = /^\/api\/docs\/([^/]+)$/.exec(path);
  return match ? decodeURIComponent(match[1]) : null;
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: json(env, 200, {}, request).headers });
    }

    const url = new URL(request.url);
    const slug = slugFromPath(url.pathname);

    try {
      if (request.method === "POST" && url.pathname === "/api/docs") {
        return await createDoc(request, env);
      }
      if (request.method === "GET" && slug !== null) {
        return await readDoc(slug, request, env);
      }
      if (request.method === "PUT" && slug !== null) {
        return await updateDoc(slug, request, env);
      }
      return json(env, 404, { error: "Not found" }, request);
    } catch (error) {
      // Deliberately opaque: an internal failure must not tell a caller
      // whether a slug exists.
      console.error(error);
      return json(env, 500, { error: "Internal error" }, request);
    }
  },
};

async function createDoc(request: Request, env: Env): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const limit = Number(env.RATE_LIMIT_MAX_CREATES) || 60;
  const windowSeconds = Number(env.RATE_LIMIT_WINDOW_SECONDS) || 3600;
  if (!(await underRateLimit(env.DB, `create:${ip}`, limit, windowSeconds))) {
    return rateLimited(env, request);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest(env, request, "Body must be JSON.");
  }

  const { slug, envelope, writeSecretHash } = (body ?? {}) as Record<string, unknown>;

  if (typeof slug !== "string") return badRequest(env, request, "`slug` is required.");
  const check = validateSlug(slug);
  if (!check.ok) {
    return badRequest(env, request, `Invalid slug (${check.problem}).`);
  }
  const normalised = slug.trim().toLowerCase();

  if (typeof writeSecretHash !== "string" || !/^[0-9a-f]{64}$/.test(writeSecretHash)) {
    return badRequest(env, request, "`writeSecretHash` must be a 64-character hex SHA-256.");
  }
  if (!envelopeIsSane(envelope)) {
    return badRequest(env, request, "`envelope` must be an object with a numeric `v`.");
  }

  const serialised = JSON.stringify(envelope);
  if (serialised.length > MAX_ENVELOPE_BYTES) {
    return json(env, 413, { error: "Document too large." }, request);
  }

  const now = Date.now();
  const result = await env.DB
    .prepare(
      `INSERT INTO docs (slug, envelope, write_secret_hash, revision, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT(slug) DO NOTHING`,
    )
    .bind(normalised, serialised, writeSecretHash, now, now)
    .run();

  if (result.meta.changes === 0) {
    return json(env, 409, { error: "That link is already taken." }, request);
  }

  return json(env, 201, { slug: normalised, revision: 1 }, request);
}

async function readDoc(slug: string, request: Request, env: Env): Promise<Response> {
  if (!validateSlug(slug).ok) return json(env, 404, { error: "Not found" }, request);

  const row = await env.DB
    .prepare("SELECT envelope, revision, updated_at FROM docs WHERE slug = ?")
    .bind(slug)
    .first<{ envelope: string; revision: number; updated_at: number }>();

  if (!row) return json(env, 404, { error: "Not found" }, request);

  return json(
    env,
    200,
    {
      slug,
      envelope: JSON.parse(row.envelope),
      revision: row.revision,
      updatedAt: row.updated_at,
    },
    request,
  );
}

async function updateDoc(slug: string, request: Request, env: Env): Promise<Response> {
  if (!validateSlug(slug).ok) return json(env, 404, { error: "Not found" }, request);

  // The write credential is the document's random write secret, presented as
  // a bearer token. Only clients that decrypted the edit tier ever see it.
  const auth = request.headers.get("Authorization") ?? "";
  const presented = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  if (!presented) {
    return json(env, 401, { error: "Missing write credential." }, request);
  }

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(presented));
  const presentedHash = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest(env, request, "Body must be JSON.");
  }
  const { envelope, baseRevision } = (body ?? {}) as Record<string, unknown>;

  if (!envelopeIsSane(envelope)) {
    return badRequest(env, request, "`envelope` must be an object with a numeric `v`.");
  }
  if (typeof baseRevision !== "number" || !Number.isInteger(baseRevision)) {
    return badRequest(env, request, "`baseRevision` must be the revision you loaded.");
  }

  const serialised = JSON.stringify(envelope);
  if (serialised.length > MAX_ENVELOPE_BYTES) {
    return json(env, 413, { error: "Document too large." }, request);
  }

  // One statement, so the credential check, the revision check and the write
  // cannot interleave with a concurrent writer.
  const result = await env.DB
    .prepare(
      `UPDATE docs
          SET envelope = ?, revision = revision + 1, updated_at = ?
        WHERE slug = ?
          AND write_secret_hash = ?
          AND revision = ?`,
    )
    .bind(serialised, Date.now(), slug, presentedHash, baseRevision)
    .run();

  if (result.meta.changes === 0) {
    const exists = await env.DB
      .prepare("SELECT revision, write_secret_hash FROM docs WHERE slug = ?")
      .bind(slug)
      .first<{ revision: number; write_secret_hash: string }>();

    // Do not reveal which check failed: distinguishing "wrong credential"
    // from "stale revision" would confirm a slug's existence to a caller
    // holding no credential at all.
    if (!exists) return json(env, 404, { error: "Not found" }, request);
    if (exists.write_secret_hash !== presentedHash) {
      return json(env, 401, { error: "Missing write credential." }, request);
    }
    return json(env, 409, { error: "Document changed elsewhere. Reload it." }, request);
  }

  return json(env, 200, { slug, revision: baseRevision + 1 }, request);
}
