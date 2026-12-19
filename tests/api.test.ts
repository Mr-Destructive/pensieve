import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type Client } from "@libsql/client";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApi } from "../worker/src/api";
import { createVaultKey, decryptItem, deriveAccountKeys, encryptItem, unwrapVaultKey } from "../src/crypto/vault";

/**
 * The real API handler against a real libSQL database (a temp SQLite file):
 * the interesting failures are in SQL -- conditional writes, sequence
 * numbers, transactions -- which a mock would not exercise.
 */

let dir: string;
let db: Client;
let handle: (r: Request) => Promise<Response>;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "pensieve-api-"));
  db = createClient({ url: `file:${join(dir, "test.db")}` });
  handle = createApi(() => db, { rateLimits: false });
});
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (
  method: string,
  path: string,
  body?: unknown,
  token?: string,
  extra: Record<string, string> = {},
): Promise<{ status: number; body: any }> => {
  const res = await handle(
    new Request(`http://x${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json() };
};

const FAST = 1_000;

async function register(username: string, password: string) {
  const keys = await deriveAccountKeys(username, password, FAST);
  const created = await createVaultKey(keys.wrapKey);
  const res = await call("POST", "/api/auth/register", { username, authKey: keys.authKey, wrappedVaultKey: created.wrapped });
  return { ...res, keys, ...created };
}

describe("accounts", () => {
  it("registers, rejects duplicates, and signs in with the same derived key", async () => {
    const reg = await register("alice", "alice master pw");
    expect(reg.status).toBe(201);
    expect(reg.body.token).toBeTruthy();

    const dup = await call("POST", "/api/auth/register", { username: "ALICE", authKey: reg.keys.authKey, wrappedVaultKey: reg.wrapped });
    expect(dup.status).toBe(409);

    const again = await deriveAccountKeys("Alice", "alice master pw", FAST);
    const login = await call("POST", "/api/auth/login", { username: "Alice", authKey: again.authKey });
    expect(login.status).toBe(200);
    expect(login.body.wrappedVaultKey).toEqual(reg.wrapped);
    await expect(unwrapVaultKey(again.wrapKey, login.body.wrappedVaultKey)).resolves.toBeTruthy();

    const me = await call("GET", "/api/me", undefined, login.body.token);
    expect(me.body.username).toBe("alice");
  });

  it("gives the same answer for a wrong password and an unknown user", async () => {
    const wrong = await deriveAccountKeys("alice", "not it", FAST);
    const a = await call("POST", "/api/auth/login", { username: "alice", authKey: wrong.authKey });
    const b = await call("POST", "/api/auth/login", { username: "nobody-here", authKey: wrong.authKey });
    expect(a).toEqual(b);
    expect(a.status).toBe(401);
  });

  it("revokes a session on logout", async () => {
    const { body } = await register("bob", "bob pw");
    expect((await call("POST", "/api/auth/logout", {}, body.token)).status).toBe(200);
    expect((await call("GET", "/api/sync?since=0", undefined, body.token)).status).toBe(401);
  });

  it("validates input", async () => {
    expect((await call("POST", "/api/auth/login", { username: "x", authKey: "short" })).status).toBe(400);
    expect((await call("GET", "/api/sync")).status).toBe(401);
  });
});

describe("sync", () => {
  let token: string;
  let other: string;
  let vaultKey: CryptoKey;

  beforeAll(async () => {
    const carol = await register("carol", "carol pw");
    token = carol.body.token;
    vaultKey = carol.vaultKey;
    other = (await register("dave", "dave pw")).body.token;
  });

  it("pushes new items, then pulls them in order with a cursor", async () => {
    const items = await Promise.all(
      ["a", "b", "c"].map(async (id) => ({ id, kind: "note", blob: await encryptItem(vaultKey, id, "note", { title: id }), deleted: false, baseSeq: 0 })),
    );
    const push = await call("POST", "/api/sync/push", { items }, token);
    expect(push.body.results.map((r: { id: string; status: string; seq: number }) => [r.id, r.status, r.seq])).toEqual([
      ["a", "ok", 1],
      ["b", "ok", 2],
      ["c", "ok", 3],
    ]);

    const pull = await call("GET", "/api/sync?since=1", undefined, token);
    expect(pull.body.items.map((i: { id: string }) => i.id)).toEqual(["b", "c"]);
    expect(pull.body.cursor).toBe(3);
    expect(await decryptItem(vaultKey, "b", "note", pull.body.items[0].blob)).toEqual({ title: "b" });
  });

  it("rejects a stale write and returns the current version", async () => {
    const v2 = await encryptItem(vaultKey, "a", "note", { title: "a2" });
    const ok = await call("POST", "/api/sync/push", { items: [{ id: "a", kind: "note", blob: v2, deleted: false, baseSeq: 1 }] }, token);
    expect(ok.body.results[0]).toMatchObject({ status: "ok", seq: 4 });

    const stale = await encryptItem(vaultKey, "a", "note", { title: "stale" });
    const res = await call("POST", "/api/sync/push", { items: [{ id: "a", kind: "note", blob: stale, deleted: false, baseSeq: 1 }] }, token);
    expect(res.body.results[0].status).toBe("conflict");
    expect(res.body.results[0].current.seq).toBe(4);
    expect(await decryptItem(vaultKey, "a", "note", res.body.results[0].current.blob)).toEqual({ title: "a2" });
  });

  it("treats creating an existing id as a conflict, not an overwrite", async () => {
    const blob = await encryptItem(vaultKey, "b", "note", { title: "dupe" });
    const res = await call("POST", "/api/sync/push", { items: [{ id: "b", kind: "note", blob, deleted: false, baseSeq: 0 }] }, token);
    expect(res.body.results[0].status).toBe("conflict");
  });

  it("isolates users from each other", async () => {
    const pull = await call("GET", "/api/sync?since=0", undefined, other);
    expect(pull.body.items).toEqual([]);
    const blob = await encryptItem(vaultKey, "a", "note", { title: "hijack" });
    const res = await call("POST", "/api/sync/push", { items: [{ id: "a", kind: "note", blob, deleted: false, baseSeq: 4 }] }, other);
    expect(res.body.results[0]).toMatchObject({ status: "conflict", current: null });
    const mine = await call("GET", "/api/sync?since=0", undefined, token);
    expect(mine.body.items.find((i: { id: string }) => i.id === "a").seq).toBe(4);
  });

  it("syncs deletions as tombstones", async () => {
    const blob = await encryptItem(vaultKey, "c", "note", { title: "c", deleted: true });
    await call("POST", "/api/sync/push", { items: [{ id: "c", kind: "note", blob, deleted: true, baseSeq: 3 }] }, token);
    const pull = await call("GET", "/api/sync?since=4", undefined, token);
    expect(pull.body.items).toEqual([expect.objectContaining({ id: "c", deleted: true })]);
  });

  it("rejects malformed items", async () => {
    const res = await call("POST", "/api/sync/push", { items: [{ id: "../x", kind: "note", blob: "", baseSeq: 0 }] }, token);
    expect(res.status).toBe(400);
    const kind = await call("POST", "/api/sync/push", { items: [{ id: "ok", kind: "secret", blob: "", baseSeq: 0 }] }, token);
    expect(kind.status).toBe(400);
  });
});

describe("shares", () => {
  const sealed = { iv: "aXYtaXYtaXYtaXY", data: "Y2lwaGVydGV4dA" };
  const id = "AAAAAAAAAAAAAAAAAAAAAA";
  const manage = (key: string) => ({ "x-share-manage": key });
  const KEY_A = "manage-key-for-device-a-0123456789abcdef";
  const KEY_B = "manage-key-for-device-b-0123456789abcdef";

  it("anyone can publish a share with no account, and only its manage key changes it", async () => {
    const id = "ANON-share-id-0000000001";
    const created = await call("PUT", `/api/shares/${id}`, { data: sealed, kdf: null }, undefined, manage(KEY_A));
    expect(created.status).toBe(200);

    // The same key updates it, a different key cannot.
    expect((await call("PUT", `/api/shares/${id}`, { data: sealed, kdf: null }, undefined, manage(KEY_A))).status).toBe(200);
    expect((await call("PUT", `/api/shares/${id}`, { data: sealed, kdf: null }, undefined, manage(KEY_B))).status).toBe(403);
    // No key and no account is refused.
    expect((await call("PUT", `/api/shares/${id}`, { data: sealed, kdf: null })).status).toBe(401);

    const kdf = { salt: "c2FsdHNhbHRzYWx0", iterations: 310000 };
    expect((await call("PUT", `/api/shares/${id}`, { data: sealed, kdf }, undefined, manage(KEY_A))).status).toBe(200);
    const read = await call("GET", `/api/shares/${id}`);
    expect(read.body).toMatchObject({ data: sealed, kdf });

    expect((await call("DELETE", `/api/shares/${id}`, undefined, undefined, manage(KEY_B))).status).toBe(403);
    expect((await call("GET", `/api/shares/${id}`)).status).toBe(200);
    expect((await call("DELETE", `/api/shares/${id}`, undefined, undefined, manage(KEY_A))).status).toBe(200);
    expect((await call("GET", `/api/shares/${id}`)).status).toBe(404);
    // Stopping twice is harmless.
    expect((await call("DELETE", `/api/shares/${id}`, undefined, undefined, manage(KEY_A))).status).toBe(200);
  });

  it("an anonymous share cannot be taken over by a signed-in account", async () => {
    const anon = "ANON-share-id-0000000002";
    await call("PUT", `/api/shares/${anon}`, { data: sealed, kdf: null }, undefined, manage(KEY_A));
    const mallory = await register("mallory", "mallory master pw");
    expect((await call("PUT", `/api/shares/${anon}`, { data: sealed, kdf: null }, mallory.body.token)).status).toBe(403);
    expect((await call("DELETE", `/api/shares/${anon}`, undefined, mallory.body.token)).status).toBe(403);
  });

  it("account shares answer to their owner, not to anyone else", async () => {
    const owner = await register("sharer", "sharer master pw");
    const other = await register("intruder", "intruder master pw");
    const own = "ACCT-share-id-00000000001";

    expect((await call("PUT", `/api/shares/${own}`, { data: sealed, kdf: null }, owner.body.token)).status).toBe(200);
    expect((await call("PUT", `/api/shares/${own}`, { data: sealed, kdf: null }, other.body.token)).status).toBe(403);
    // A manage key does not work on an account share either.
    expect((await call("PUT", `/api/shares/${own}`, { data: sealed, kdf: null }, undefined, manage(KEY_A))).status).toBe(403);

    expect((await call("DELETE", `/api/shares/${own}`, undefined, other.body.token)).status).toBe(403);
    expect((await call("DELETE", `/api/shares/${own}`, undefined, owner.body.token)).status).toBe(200);
    expect((await call("GET", `/api/shares/${own}`)).status).toBe(404);
  });

  it("anyone can read the ciphertext, and malformed ids or keys are refused", async () => {
    expect((await call("GET", "/api/shares/short")).status).toBe(400);
    expect((await call("PUT", `/api/shares/${id}`, { data: sealed, kdf: null }, undefined, manage("short"))).status).toBe(400);
  });

  it("throttles how fast anonymous shares can be created, not how often they are edited", async () => {
    const throttled = createApi(() => db, { rateLimits: true });
    const send = (path: string, key: string) =>
      throttled(
        new Request(`http://x${path}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", "x-share-manage": key },
          body: JSON.stringify({ data: sealed, kdf: null }),
        }),
      );
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await send(`/api/shares/THROTTLE-share-${String(i).padStart(4, "0")}`, KEY_A)).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
    // Editing a share that already exists still goes through.
    expect((await send("/api/shares/THROTTLE-share-0000", KEY_A)).status).toBe(200);
  });
});

describe("shares table from before anonymous sharing", () => {
  it("is rebuilt in place, keeping existing shares", async () => {
    const legacyDir = mkdtempSync(join(tmpdir(), "pensieve-legacy-"));
    const legacy = createClient({ url: `file:${join(legacyDir, "legacy.db")}` });
    try {
      await legacy.batch(
        [
          "CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, auth_salt TEXT NOT NULL, auth_hash TEXT NOT NULL, wrapped_vault_key TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)",
          "INSERT INTO users (id, username, auth_salt, auth_hash, wrapped_vault_key, seq, created_at) VALUES ('u1', 'olduser', 's', 'h', '{}', 0, 0)",
          "CREATE TABLE shares (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, blob TEXT NOT NULL, kdf TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
          "CREATE INDEX shares_user ON shares (user_id)",
          "INSERT INTO shares (id, user_id, blob, kdf, created_at, updated_at) VALUES ('LEGACY-share-id-000001', 'u1', '{\"iv\":\"aXYtaXYtaXYtaXY\",\"data\":\"Y2lwaGVydGV4dA\"}', NULL, 1, 1)",
        ],
        "write",
      );
      const upgraded = createApi(() => legacy, { rateLimits: false });
      const read = await upgraded(new Request("http://x/api/shares/LEGACY-share-id-000001"));
      expect(read.status).toBe(200);
      expect((await read.json()).data).toMatchObject({ iv: "aXYtaXYtaXYtaXY" });

      const cols = (await legacy.execute("PRAGMA table_info(shares)")).rows.map((r) => r.name);
      expect(cols).toContain("manage_hash");
      const row = (await legacy.execute("SELECT user_id, manage_hash FROM shares WHERE id = 'LEGACY-share-id-000001'")).rows[0];
      expect(row.user_id).toBe("u1");
      expect(row.manage_hash).toBeNull();

      // Old account shares stay account-owned: an anonymous key cannot take them over.
      const hijack = await upgraded(
        new Request("http://x/api/shares/LEGACY-share-id-000001", {
          method: "PUT",
          headers: { "content-type": "application/json", "x-share-manage": "manage-key-for-hijack-0123456789abcdef" },
          body: JSON.stringify({ data: { iv: "aXYtaXYtaXYtaXY", data: "Y2lwaGVydGV4dA" }, kdf: null }),
        }),
      );
      expect(hijack.status).toBe(403);
    } finally {
      legacy.close();
      rmSync(legacyDir, { recursive: true, force: true });
    }
  });
});

describe("private servers", () => {
  it("only lets listed usernames sign up", async () => {
    const closed = createApi(() => db, { rateLimits: false, allowedUsernames: ["owner"] });
    const keys = await deriveAccountKeys("stranger", "pw pw pw pw", FAST);
    const created = await createVaultKey(keys.wrapKey);
    const res = await closed(
      new Request("http://x/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "stranger", authKey: keys.authKey, wrappedVaultKey: created.wrapped }),
      }),
    );
    expect(res.status).toBe(403);
    const mine = await deriveAccountKeys("owner", "pw pw pw pw", FAST);
    const ok = await closed(
      new Request("http://x/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "Owner", authKey: mine.authKey, wrappedVaultKey: (await createVaultKey(mine.wrapKey)).wrapped }),
      }),
    );
    expect(ok.status).toBe(201);
  });
});
