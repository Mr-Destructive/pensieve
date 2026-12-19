import type { Client, InStatement } from "@libsql/client";
import { schemaStatements } from "./schema";
import { UnfurlError, checkTarget, fetchImage, unfurl, withEdgeCache } from "./unfurl";

/**
 * Pensieve API: accounts, encrypted sync, and link previews.
 *
 * Pure Request -> Response over a libSQL client, so the same code runs in the
 * Cloudflare Worker (against Turso over HTTP) and in tests (against a local
 * SQLite file). The server never sees a password or any plaintext.
 */

export type Db = Pick<Client, "execute" | "batch">;

const USERNAME = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const AUTH_KEY = /^[A-Za-z0-9+/]{43}=$/; // base64 of exactly 32 bytes
const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/;
const KINDS = new Set(["folder", "note", "template", "settings"]);
const MAX_ITEM_BYTES = 4 * 1024 * 1024;
const MAX_PUSH_ITEMS = 100;
const PULL_LIMIT = 500;
const SESSION_TOUCH_MS = 24 * 60 * 60 * 1000;
/** Sliding: a device used at least once a year never has to sign in again. */
const SESSION_IDLE_MS = 365 * 24 * 60 * 60 * 1000;

const schemaReady = new WeakMap<object, Promise<void>>();

/**
 * Shares used to require an owning user (NOT NULL user_id, no manage key).
 * SQLite can't relax a column in place, so a database created before anonymous
 * sharing is rebuilt once: same rows, same ids, the new columns added.
 */
async function migrateShares(db: Db): Promise<void> {
  const cols = (await db.execute("PRAGMA table_info(shares)")).rows;
  if (cols.some((c) => c.name === "manage_hash")) return;
  const create = schemaStatements().find((s) => s.startsWith("CREATE TABLE IF NOT EXISTS shares "));
  if (!create) throw new Error("shares table definition missing");
  await db.batch(
    [
      "DROP INDEX IF EXISTS shares_user",
      "ALTER TABLE shares RENAME TO shares_old",
      create.replace("CREATE TABLE IF NOT EXISTS shares", "CREATE TABLE shares"),
      "INSERT INTO shares (id, user_id, blob, kdf, created_at, updated_at) SELECT id, user_id, blob, kdf, created_at, updated_at FROM shares_old",
      "DROP TABLE shares_old",
      "CREATE INDEX IF NOT EXISTS shares_user ON shares (user_id)",
    ],
    "write",
  );
}

async function ensureSchema(db: Db): Promise<void> {
  let ready = schemaReady.get(db);
  if (!ready) {
    ready = db
      .batch(schemaStatements(), "write")
      .then(() => migrateShares(db))
      .then(() => undefined);
    ready.catch(() => schemaReady.delete(db));
    schemaReady.set(db, ready);
  }
  return ready;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

const sha256Hex = async (text: string): Promise<string> =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

const randomToken = (bytes = 32): string => {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...buf)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new HttpError(400, "Body must be a JSON object.");
}

function isSealed(value: unknown): value is { iv: string; data: string } {
  const v = value as { iv?: unknown; data?: unknown } | null;
  return !!v && typeof v.iv === "string" && typeof v.data === "string" && v.iv.length < 64 && v.data.length < 512;
}

/** Fixed window per key. Fails open on error: never lock someone out of their notes. */
async function underLimit(db: Db, key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - (now % windowSeconds);
  try {
    const result = await db.execute({
      sql: `INSERT INTO rate_limits (bucket_key, window_start, count) VALUES (?, ?, 1)
            ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1
            RETURNING count`,
      args: [`${key}:${windowStart}`, windowStart],
    });
    if (Math.random() < 0.02) {
      await db.execute({ sql: "DELETE FROM rate_limits WHERE window_start < ?", args: [now - 86_400] });
    }
    return Number(result.rows[0]?.count ?? 1) <= limit;
  } catch {
    return true;
  }
}

export type ApiOptions = {
  /** Lets tests disable throttling. */
  rateLimits?: boolean;
  /** When set, only these usernames may create accounts ("just me" servers). */
  allowedUsernames?: string[] | null;
};

const SHARE_ID = /^[A-Za-z0-9_-]{16,40}$/;
const MANAGE_KEY = /^[A-Za-z0-9_-]{32,64}$/;
const MANAGE_HEADER = "x-share-manage";
const MAX_SHARE_BYTES = 8_000_000;
const MAX_NEW_SHARES_PER_HOUR = 30;

export function createApi(getDb: () => Db, options: ApiOptions = {}) {
  const limits = options.rateLimits ?? true;

  async function authenticate(db: Db, request: Request): Promise<{ userId: string; tokenHash: string }> {
    const header = request.headers.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) throw new HttpError(401, "Sign in required.");
    const tokenHash = await sha256Hex(token);
    const row = (
      await db.execute({ sql: "SELECT user_id, last_seen FROM sessions WHERE token_hash = ?", args: [tokenHash] })
    ).rows[0];
    const now = Date.now();
    if (!row || now - Number(row.last_seen) > SESSION_IDLE_MS) throw new HttpError(401, "Session expired. Sign in again.");
    if (now - Number(row.last_seen) > SESSION_TOUCH_MS) {
      await db.execute({ sql: "UPDATE sessions SET last_seen = ? WHERE token_hash = ?", args: [now, tokenHash] });
    }
    return { userId: String(row.user_id), tokenHash };
  }

  async function newSession(db: Db, userId: string, device: unknown): Promise<string> {
    const token = randomToken();
    const now = Date.now();
    await db.execute({
      sql: "INSERT INTO sessions (token_hash, user_id, device, created_at, last_seen) VALUES (?, ?, ?, ?, ?)",
      args: [await sha256Hex(token), userId, typeof device === "string" ? device.slice(0, 80) : null, now, now],
    });
    return token;
  }

  function parseCredentials(body: Record<string, unknown>): { username: string; authKey: string } {
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    if (!USERNAME.test(username)) {
      throw new HttpError(400, "Usernames are 3–32 characters: letters, numbers, dot, dash or underscore.");
    }
    if (typeof body.authKey !== "string" || !AUTH_KEY.test(body.authKey)) {
      throw new HttpError(400, "Malformed credentials.");
    }
    return { username, authKey: body.authKey };
  }

  async function register(db: Db, request: Request, ip: string): Promise<Response> {
    if (limits && !(await underLimit(db, `register:${ip}`, 10, 3600))) {
      throw new HttpError(429, "Too many sign-ups from this network. Try again later.");
    }
    const body = await readJson(request);
    const { username, authKey } = parseCredentials(body);
    if (options.allowedUsernames?.length && !options.allowedUsernames.includes(username)) {
      throw new HttpError(403, "This is a private Pensieve server: sign-ups are closed.");
    }
    if (!isSealed(body.wrappedVaultKey)) throw new HttpError(400, "Missing vault key.");

    const userId = crypto.randomUUID();
    const salt = randomToken(16);
    const result = await db.execute({
      sql: `INSERT INTO users (id, username, auth_salt, auth_hash, wrapped_vault_key, seq, created_at)
            VALUES (?, ?, ?, ?, ?, 0, ?) ON CONFLICT(username) DO NOTHING`,
      args: [userId, username, salt, await sha256Hex(salt + authKey), JSON.stringify(body.wrappedVaultKey), Date.now()],
    });
    if (result.rowsAffected === 0) throw new HttpError(409, "That username is taken.");

    const token = await newSession(db, userId, body.device);
    return json(201, { token, username });
  }

  async function login(db: Db, request: Request, ip: string): Promise<Response> {
    const body = await readJson(request);
    const { username, authKey } = parseCredentials(body);
    if (
      limits &&
      (!(await underLimit(db, `login-ip:${ip}`, 40, 900)) || !(await underLimit(db, `login-user:${username}`, 20, 900)))
    ) {
      throw new HttpError(429, "Too many attempts. Wait a few minutes and try again.");
    }

    const row = (
      await db.execute({
        sql: "SELECT id, auth_salt, auth_hash, wrapped_vault_key FROM users WHERE username = ?",
        args: [username],
      })
    ).rows[0];

    // Hash even for an unknown user so response time does not reveal which
    // usernames exist.
    const salt = row ? String(row.auth_salt) : "no-such-user-salt";
    const presented = await sha256Hex(salt + authKey);
    if (!row || !safeEqual(presented, String(row.auth_hash))) {
      throw new HttpError(401, "That username and master password do not match.");
    }

    const token = await newSession(db, String(row.id), body.device);
    return json(200, { token, username, wrappedVaultKey: JSON.parse(String(row.wrapped_vault_key)) });
  }

  async function logout(db: Db, request: Request): Promise<Response> {
    const { tokenHash } = await authenticate(db, request);
    await db.execute({ sql: "DELETE FROM sessions WHERE token_hash = ?", args: [tokenHash] });
    return json(200, { ok: true });
  }

  async function me(db: Db, request: Request): Promise<Response> {
    const { userId } = await authenticate(db, request);
    const row = (await db.execute({ sql: "SELECT username, seq FROM users WHERE id = ?", args: [userId] })).rows[0];
    if (!row) throw new HttpError(401, "Account no longer exists.");
    return json(200, { username: String(row.username), seq: Number(row.seq) });
  }

  async function pull(db: Db, request: Request, url: URL): Promise<Response> {
    const { userId } = await authenticate(db, request);
    const since = Math.max(0, Number(url.searchParams.get("since") ?? 0) || 0);
    const result = await db.execute({
      sql: `SELECT id, kind, blob, deleted, seq, updated_at FROM items
            WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
      args: [userId, since, PULL_LIMIT + 1],
    });
    const rows = result.rows.slice(0, PULL_LIMIT);
    const items = rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      blob: String(r.blob),
      deleted: Number(r.deleted) === 1,
      seq: Number(r.seq),
      updatedAt: Number(r.updated_at),
    }));
    return json(200, {
      items,
      cursor: items.length ? items[items.length - 1].seq : since,
      more: result.rows.length > PULL_LIMIT,
    });
  }

  /**
   * Optimistic concurrency per item: a write lands only if the device saw the
   * latest version (`baseSeq`). Otherwise the current server copy comes back
   * as a conflict and the device decides -- for notes it keeps both, so a
   * conflict can never silently drop someone's writing.
   */
  async function push(db: Db, request: Request): Promise<Response> {
    const { userId } = await authenticate(db, request);
    const body = await readJson(request);
    if (!Array.isArray(body.items)) throw new HttpError(400, "`items` must be an array.");
    if (body.items.length > MAX_PUSH_ITEMS) throw new HttpError(413, `Push at most ${MAX_PUSH_ITEMS} items at once.`);

    type Incoming = { id: string; kind: string; blob: string; deleted: boolean; baseSeq: number };
    const incoming: Incoming[] = body.items.map((raw: unknown) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      if (typeof item.id !== "string" || !ITEM_ID.test(item.id)) throw new HttpError(400, "Bad item id.");
      if (typeof item.kind !== "string" || !KINDS.has(item.kind)) throw new HttpError(400, "Bad item kind.");
      if (typeof item.blob !== "string") throw new HttpError(400, "Item blob must be a string.");
      if (item.blob.length > MAX_ITEM_BYTES) throw new HttpError(413, "An item is too large to sync (4 MB max).");
      const baseSeq = typeof item.baseSeq === "number" && Number.isInteger(item.baseSeq) ? item.baseSeq : 0;
      return { id: item.id, kind: item.kind, blob: item.blob, deleted: item.deleted === true, baseSeq };
    });

    const now = Date.now();
    const statements: InStatement[] = [];
    for (const item of incoming) {
      statements.push({ sql: "UPDATE users SET seq = seq + 1 WHERE id = ?", args: [userId] });
      // Each write is conditional, and runs in the same transaction as the
      // counter bump: a new item lands only if the id is unused, an update
      // only if the device saw the latest version.
      statements.push(
        item.baseSeq === 0
          ? {
              sql: `INSERT INTO items (user_id, id, kind, blob, deleted, seq, updated_at)
                    SELECT ?, ?, ?, ?, ?, seq, ? FROM users WHERE id = ?
                    ON CONFLICT(user_id, id) DO NOTHING`,
              args: [userId, item.id, item.kind, item.blob, item.deleted ? 1 : 0, now, userId],
            }
          : {
              sql: `UPDATE items SET kind = ?, blob = ?, deleted = ?, updated_at = ?,
                      seq = (SELECT seq FROM users WHERE id = ?)
                    WHERE user_id = ? AND id = ? AND seq = ?`,
              args: [item.kind, item.blob, item.deleted ? 1 : 0, now, userId, userId, item.id, item.baseSeq],
            },
      );
      statements.push({ sql: "SELECT seq, blob, deleted, kind FROM items WHERE user_id = ? AND id = ?", args: [userId, item.id] });
    }

    const results = await db.batch(statements, "write");
    const out = incoming.map((item, i) => {
      const written = results[i * 3 + 1].rowsAffected > 0;
      const row = results[i * 3 + 2].rows[0];
      if (written && row) return { id: item.id, status: "ok" as const, seq: Number(row.seq) };
      return {
        id: item.id,
        status: "conflict" as const,
        current: row
          ? { seq: Number(row.seq), blob: String(row.blob), deleted: Number(row.deleted) === 1, kind: String(row.kind) }
          : null,
      };
    });
    return json(200, { results: out });
  }

  /* ---------------------------------------------------------------- shares */

  /**
   * Who may change a share. Anyone holding its manage key (sent in the
   * x-share-manage header) may, with no account. Shares made by an account
   * before anonymous sharing still answer to that account's session.
   */
  async function shareWriter(db: Db, request: Request): Promise<{ userId: string | null; manageHash: string | null }> {
    const manage = request.headers.get(MANAGE_HEADER)?.trim() ?? "";
    if (manage) {
      if (!MANAGE_KEY.test(manage)) throw new HttpError(400, "Malformed share key.");
      return { userId: null, manageHash: await sha256Hex(manage) };
    }
    const { userId } = await authenticate(db, request);
    return { userId, manageHash: null };
  }

  async function putShare(db: Db, request: Request, id: string, ip: string): Promise<Response> {
    const writer = await shareWriter(db, request);
    const text = await request.text();
    if (text.length > MAX_SHARE_BYTES) throw new HttpError(413, "That note is too large to share (images make it big).");
    let body: { data?: unknown; kdf?: unknown };
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, "Malformed share.");
    }
    const data = body.data as { iv?: unknown; data?: unknown } | undefined;
    if (!data || typeof data.iv !== "string" || typeof data.data !== "string" || data.iv.length > 64) throw new HttpError(400, "Malformed share.");
    const kdf = body.kdf as { salt?: unknown; iterations?: unknown } | null | undefined;
    if (kdf && (typeof kdf.salt !== "string" || kdf.salt.length > 64 || typeof kdf.iterations !== "number" || kdf.iterations < 100_000 || kdf.iterations > 5_000_000)) {
      throw new HttpError(400, "Malformed share password settings.");
    }
    const now = Date.now();
    if (writer.manageHash && limits) {
      // Creating a share anonymously is the only thing that can grow the table
      // without an account, so it is throttled per network. Edits are not.
      const exists = (await db.execute({ sql: "SELECT 1 FROM shares WHERE id = ?", args: [id] })).rows.length > 0;
      if (!exists && !(await underLimit(db, `share-new:${ip}`, MAX_NEW_SHARES_PER_HOUR, 3600))) {
        throw new HttpError(429, "Too many new links from this network. Try again later.");
      }
    }
    // Insert, or update only when this writer holds the share: by manage key
    // for anonymous shares, by owner for account shares. Never by one for the other.
    const result = await db.execute({
      sql: `INSERT INTO shares (id, user_id, manage_hash, blob, kdf, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET blob = excluded.blob, kdf = excluded.kdf, updated_at = excluded.updated_at
            WHERE (shares.manage_hash IS NOT NULL AND shares.manage_hash = excluded.manage_hash)
               OR (shares.manage_hash IS NULL AND shares.user_id IS ?)`,
      args: [
        id,
        writer.userId,
        writer.manageHash,
        JSON.stringify({ iv: data.iv, data: data.data }),
        kdf ? JSON.stringify({ salt: kdf.salt, iterations: kdf.iterations }) : null,
        now,
        now,
        writer.userId,
      ],
    });
    if (result.rowsAffected === 0) throw new HttpError(403, "You can't change this share from here.");
    return json(200, { ok: true, updatedAt: now });
  }

  async function deleteShare(db: Db, request: Request, id: string): Promise<Response> {
    const writer = await shareWriter(db, request);
    const result = await db.execute({
      sql: `DELETE FROM shares WHERE id = ? AND ((manage_hash IS NOT NULL AND manage_hash = ?) OR (manage_hash IS NULL AND user_id IS ?))`,
      args: [id, writer.manageHash, writer.userId],
    });
    if (result.rowsAffected === 0) {
      // Gone already is fine. Still there means the key was wrong: say so,
      // so the device doesn't forget a link that is still live.
      const exists = (await db.execute({ sql: "SELECT 1 FROM shares WHERE id = ?", args: [id] })).rows.length > 0;
      if (exists) throw new HttpError(403, "You can't stop this share from here.");
    }
    return json(200, { ok: true });
  }

  async function getShare(db: Db, id: string, ip: string): Promise<Response> {
    if (limits && !(await underLimit(db, `share:${ip}`, 600, 3600))) throw new HttpError(429, "Too many requests. Try again later.");
    const row = (await db.execute({ sql: "SELECT blob, kdf, updated_at FROM shares WHERE id = ?", args: [id] })).rows[0];
    if (!row) throw new HttpError(404, "This link doesn't exist or sharing was turned off.");
    return json(200, { data: JSON.parse(String(row.blob)), kdf: row.kdf ? JSON.parse(String(row.kdf)) : null, updatedAt: Number(row.updated_at) });
  }

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const ip = request.headers.get("cf-connecting-ip") ?? "local";
    const route = `${request.method} ${url.pathname}`;
    try {
      if (route === "GET /api/health") return json(200, { ok: true });
      const db = getDb();
      await ensureSchema(db);
      const share = url.pathname.match(/^\/api\/shares\/([^/]+)$/);
      if (share) {
        const id = share[1];
        if (!SHARE_ID.test(id)) throw new HttpError(400, "Malformed share id.");
        if (request.method === "GET") return await getShare(db, id, ip);
        if (request.method === "PUT") return await putShare(db, request, id, ip);
        if (request.method === "DELETE") return await deleteShare(db, request, id);
        throw new HttpError(405, "Method not allowed.");
      }
      switch (route) {
        case "POST /api/auth/register":
          return await register(db, request, ip);
        case "POST /api/auth/login":
          return await login(db, request, ip);
        case "POST /api/auth/logout":
          return await logout(db, request);
        case "GET /api/me":
          return await me(db, request);
        case "GET /api/sync":
          return await pull(db, request, url);
        case "POST /api/sync/push":
          return await push(db, request);
        case "GET /api/unfurl":
        case "GET /api/unfurl/image": {
          if (limits && !(await underLimit(db, `unfurl:${ip}`, 400, 3600))) throw new HttpError(429, "Too many link previews. Try again later.");
          const target = checkTarget(url.searchParams.get("url"));
          return await withEdgeCache(request, async () =>
            url.pathname.endsWith("/image")
              ? fetchImage(target)
              : new Response(JSON.stringify(await unfurl(target)), { headers: { "content-type": "application/json", "cache-control": "private, max-age=3600" } }),
          );
        }
        default:
          return json(404, { error: "Not found." });
      }
    } catch (error) {
      if (error instanceof HttpError) return json(error.status, { error: error.message });
      if (error instanceof UnfurlError) return json(error.status, { error: error.message });
      console.error(error);
      return json(500, { error: "Internal error." });
    }
  };
}
