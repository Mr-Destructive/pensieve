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
const call = async (method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; body: any }> => {
  const res = await handle(
    new Request(`http://x${path}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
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
  it("only the owner can publish, update or delete; anyone can read the ciphertext", async () => {
    const owner = await register("sharer", "sharer master pw");
    const other = await register("intruder", "intruder master pw");
    const id = "AAAAAAAAAAAAAAAAAAAAAA";

    expect((await call("PUT", `/api/shares/${id}`, { data: sealed, kdf: null })).status).toBe(401);
    expect((await call("PUT", `/api/shares/${id}`, { data: sealed, kdf: null }, owner.body.token)).status).toBe(200);
    expect((await call("PUT", `/api/shares/${id}`, { data: sealed, kdf: null }, other.body.token)).status).toBe(403);

    const read = await call("GET", `/api/shares/${id}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ data: sealed, kdf: null });

    const kdf = { salt: "c2FsdHNhbHRzYWx0", iterations: 310000 };
    await call("PUT", `/api/shares/${id}`, { data: sealed, kdf }, owner.body.token);
    expect((await call("GET", `/api/shares/${id}`)).body.kdf).toEqual(kdf);

    await call("DELETE", `/api/shares/${id}`, undefined, other.body.token);
    expect((await call("GET", `/api/shares/${id}`)).status).toBe(200);
    await call("DELETE", `/api/shares/${id}`, undefined, owner.body.token);
    expect((await call("GET", `/api/shares/${id}`)).status).toBe(404);
    expect((await call("GET", "/api/shares/short")).status).toBe(400);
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
