import { describe, expect, it } from "vitest";
import { toBase64 } from "../src/crypto/bytes";
import {
  computeWriteSecretHash,
  createEnvelope,
  decodePayload,
  encodePayload,
  openEnvelope,
  type Envelope,
} from "../src/crypto/envelope";

/**
 * Integration tests against a real Worker + D1.
 *
 * Requires `npm run worker:dev` on :8787 (and `wrangler d1 execute drawkey
 * --local --file=worker/schema.sql` once). Kept as integration tests rather
 * than mocked units on purpose: the interesting failures here are in D1's
 * change counts, ON CONFLICT behaviour and the atomic UPDATE guard, none of
 * which a mock would exercise.
 */

const BASE = process.env.DRAWKEY_API ?? "http://127.0.0.1:8787";
const FAST = { iterations: 1_000 };

/** Unique per run so repeated local runs never collide on a slug. */
const runId = Date.now().toString(36);

/**
 * Skips cleanly rather than failing when no Worker is running, so `npm test`
 * stays useful on a fresh checkout. Run these with `npm run test:worker`
 * against `npm run worker:dev`.
 */
const serverUp = await fetch(`${BASE}/api/docs/__probe__`, {
  headers: { "CF-Connecting-IP": "10.0.0.1" },
})
  .then((r) => r.ok || r.status === 404)
  .catch(() => false);

if (!serverUp) {
  console.warn(`\nworker.test.ts: no Worker on ${BASE}, skipping. Start it with \`npm run worker:dev\`.\n`);
}

const describeWorker = serverUp ? describe : describe.skip;

/**
 * Miniflare honours an incoming CF-Connecting-IP, so each group gets its own
 * rate-limit bucket. Every bucket is namespaced by run: the limiter uses a
 * fixed hourly window, so reusing an IP across runs would exhaust the quota
 * and make the second run fail for reasons that have nothing to do with the
 * code under test.
 */
const api = (label: string, extra: Record<string, string> = {}) => ({
  "content-type": "application/json",
  "CF-Connecting-IP": `${label}-${runId}`,
  ...extra,
});

const post = (ip: string, body: unknown) =>
  fetch(`${BASE}/api/docs`, { method: "POST", headers: api(ip), body: JSON.stringify(body) });

const get = (ip: string, slug: string) => fetch(`${BASE}/api/docs/${slug}`, { headers: api(ip) });

const put = (ip: string, slug: string, body: unknown, token: string) =>
  fetch(`${BASE}/api/docs/${slug}`, {
    method: "PUT",
    headers: api(ip, { authorization: `Bearer ${token}` }),
    body: JSON.stringify(body),
  });

/** A structurally valid envelope. The server must treat it as an opaque blob. */
const fakeEnvelope = (): Record<string, unknown> => ({
  v: 1,
  kdf: { algo: "PBKDF2-SHA256", iterations: 1000, viewSalt: "c2FsdA==", editSalt: null },
  wrapped: { view: { iv: "aXZpdml2", data: "Y2lwaGVydGV4dA==" } },
  payload: { iv: "aXZpdml2", data: "Y2lwaGVydGV4dA==" },
});

describeWorker("worker: slugs", () => {
  it("rejects a reserved slug so app routes stay unambiguous", async () => {
    const res = await post("10.0.0.10", {
      slug: "api",
      envelope: fakeEnvelope(),
      writeSecretHash: "a".repeat(64),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("reserved");
  });

  it("rejects malformed slugs before touching storage", async () => {
    for (const slug of ["a", "has space", "../etc/passwd", "double--hyphen", "-lead"]) {
      const res = await post("10.0.0.11", {
        slug,
        envelope: fakeEnvelope(),
        writeSecretHash: "a".repeat(64),
      });
      expect(res.status, `slug=${JSON.stringify(slug)}`).toBe(400);
    }
  });

  it("rejects a write secret hash that is not a SHA-256", async () => {
    const res = await post("10.0.0.12", {
      slug: `bad-hash-${runId}`,
      envelope: fakeEnvelope(),
      writeSecretHash: "not-a-hash",
    });
    expect(res.status).toBe(400);
  });

  it("rejects an envelope that is not a versioned object", async () => {
    for (const envelope of ["a string", 42, [], { noVersion: true }]) {
      const res = await post("10.0.0.13", {
        slug: `bad-env-${runId}-${Math.random().toString(36).slice(2, 6)}`,
        envelope,
        writeSecretHash: "a".repeat(64),
      });
      expect(res.status, JSON.stringify(envelope)).toBe(400);
    }
  });
});

describeWorker("worker: create and read", () => {
  it("creates, reads back the envelope verbatim, and refuses duplicates", async () => {
    const slug = `round-trip-${runId}`;
    const envelope = fakeEnvelope();

    const created = await post("10.0.0.20", { slug, envelope, writeSecretHash: "b".repeat(64) });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ slug, revision: 1 });

    const read = await get("10.0.0.20", slug);
    expect(read.status).toBe(200);
    const body = await read.json();
    // Opaque means opaque: the server must hand back byte-identical ciphertext.
    expect(body.envelope).toEqual(envelope);
    expect(body.revision).toBe(1);
    expect(typeof body.updatedAt).toBe("number");

    const again = await post("10.0.0.20", { slug, envelope, writeSecretHash: "b".repeat(64) });
    expect(again.status).toBe(409);
  });

  it("404s for an unknown slug and for reserved paths", async () => {
    expect((await get("10.0.0.21", `missing-${runId}`)).status).toBe(404);
    expect((await get("10.0.0.21", "login")).status).toBe(404);
  });
});

describeWorker("worker: write protection", () => {
  it("lets the write-secret holder update and bumps the revision", async () => {
    const slug = `write-ok-${runId}`;
    const { writeSecret } = await createEnvelope(encodePayload({ n: 1 }), {
      viewPassword: "v",
      editPassword: "e",
      ...FAST,
    });
    const hash = await computeWriteSecretHash(writeSecret!);

    expect((await post("10.0.0.30", { slug, envelope: fakeEnvelope(), writeSecretHash: hash })).status).toBe(201);

    const next = { v: 1, payload: { iv: "aXppdg==", data: "bmV3" } };
    const updated = await put("10.0.0.30", slug, { envelope: next, baseRevision: 1 }, toBase64(writeSecret!));
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ revision: 2 });

    const read = await get("10.0.0.30", slug);
    expect((await read.json()).revision).toBe(2);
  });

  it("refuses a caller without the write secret", async () => {
    const slug = `write-no-${runId}`;
    expect(
      (await post("10.0.0.31", { slug, envelope: fakeEnvelope(), writeSecretHash: "c".repeat(64) })).status,
    ).toBe(201);

    // A viewer holds the link and the view password, but never the secret.
    const res = await put("10.0.0.31", slug, { envelope: fakeEnvelope(), baseRevision: 1 }, "guessed-token");
    expect(res.status).toBe(401);

    const noAuth = await fetch(`${BASE}/api/docs/${slug}`, {
      method: "PUT",
      headers: api("10.0.0.31"),
      body: JSON.stringify({ envelope: fakeEnvelope(), baseRevision: 1 }),
    });
    expect(noAuth.status).toBe(401);

    // And the document is untouched.
    expect((await (await get("10.0.0.31", slug)).json()).revision).toBe(1);
  });

  it("tells an authenticated editor their revision is stale", async () => {
    const slug = `write-stale-${runId}`;
    const { writeSecret } = await createEnvelope(encodePayload({ n: 1 }), {
      viewPassword: "v",
      editPassword: "e",
      ...FAST,
    });
    const token = toBase64(writeSecret!);
    const hash = await computeWriteSecretHash(writeSecret!);

    await post("10.0.0.32", { slug, envelope: fakeEnvelope(), writeSecretHash: hash });
    const ok = await put("10.0.0.32", slug, { envelope: fakeEnvelope(), baseRevision: 1 }, token);
    expect(ok.status).toBe(200);

    // Holding the credential and losing a race is a normal, recoverable
    // event, so it deserves a specific answer: reload and retry.
    const stale = await put("10.0.0.32", slug, { envelope: fakeEnvelope(), baseRevision: 1 }, token);
    expect(stale.status).toBe(409);

    // A missing slug must not be distinguishable from one they may not write.
    const missing = await put(
      "10.0.0.32",
      `ghost-${runId}`,
      { envelope: fakeEnvelope(), baseRevision: 1 },
      token,
    );
    expect(missing.status).toBe(404);
  });
});

describeWorker("worker: end to end through real crypto", () => {
  it("saves a document and reopens it with either password", async () => {
    const slug = `e2e-${runId}`;
    const payload = { v: 1, elements: [{ id: "x", type: "rectangle", customData: { doc: { type: "doc" } } }] };

    const { envelope, writeSecret } = await createEnvelope(encodePayload(payload), {
      viewPassword: "view me",
      editPassword: "edit me",
      ...FAST,
    });

    const created = await post("10.0.0.40", {
      slug,
      envelope,
      writeSecretHash: await computeWriteSecretHash(writeSecret!),
    });
    expect(created.status).toBe(201);

    const stored = (await (await get("10.0.0.40", slug)).json()).envelope as Envelope;

    const viewer = await openEnvelope(stored, "view me");
    expect(viewer.capability).toBe("view");
    expect(decodePayload(viewer.plaintext)).toEqual(payload);
    expect(viewer.writeSecret).toBeNull();

    const editor = await openEnvelope(stored, "edit me");
    expect(editor.capability).toBe("edit");
    expect(decodePayload(editor.plaintext)).toEqual(payload);
    expect(editor.writeSecret).not.toBeNull();

    // The editor can write back; the viewer could not have.
    const { envelope: nextEnvelope } = await createEnvelope(encodePayload({ ...payload, n: 2 }), {
      viewPassword: "view me",
      editPassword: "edit me",
      ...FAST,
    });
    const saved = await put(
      "10.0.0.40",
      slug,
      { envelope: nextEnvelope, baseRevision: 1 },
      toBase64(editor.writeSecret!),
    );
    expect(saved.status).toBe(200);

    const reopened = await openEnvelope(
      (await (await get("10.0.0.40", slug)).json()).envelope as Envelope,
      "view me",
    );
    expect(decodePayload(reopened.plaintext)).toEqual({ ...payload, n: 2 });
  });

  it("keeps the content and the write credential out of what the server stores", async () => {
    const slug = `opaque-${runId}`;
    const viewPassword = "distinctive-view-password-marker";
    const { envelope, writeSecret } = await createEnvelope(encodePayload({ secret: "content-marker" }), {
      viewPassword,
      editPassword: "e",
      ...FAST,
    });
    await post("10.0.0.41", {
      slug,
      envelope,
      writeSecretHash: await computeWriteSecretHash(writeSecret!),
    });

    const body = await (await get("10.0.0.41", slug)).text();

    // Field names like "viewSalt" are public structure, not leakage; what
    // must never appear is plaintext content, a password, or the credential.
    expect(body).not.toContain("content-marker");
    expect(body).not.toContain(toBase64(writeSecret!));
    expect(body).not.toContain(viewPassword);
  });
});

describeWorker("worker: rate limiting", () => {
  it("throttles creation from a single origin", async () => {
    // Uses a dedicated IP bucket so this cannot poison the other groups.
    const ip = "10.0.0.99";
    let sawTooMany = false;
    let accepted = 0;

    for (let i = 0; i < 70 && !sawTooMany; i++) {
      const res = await post(ip, {
        slug: `rl-${runId}-${i}`,
        envelope: fakeEnvelope(),
        writeSecretHash: "a".repeat(64),
      });
      if (res.status === 429) sawTooMany = true;
      else if (res.status === 201) accepted++;
    }

    expect(sawTooMany).toBe(true);
    // Quota must be generous enough that a real user is never the one hit.
    expect(accepted).toBeGreaterThanOrEqual(50);
  });
});
