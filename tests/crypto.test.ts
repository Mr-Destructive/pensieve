import { describe, expect, it } from "vitest";
import {
  concatBytes,
  fromBase64,
  timingSafeEqual,
  toBase64,
} from "../src/crypto/bytes";
import {
  DEFAULT_ITERATIONS,
  KDF_ALGO,
  deriveKey,
  newSalt,
} from "../src/crypto/kdf";
import {
  computeWriteSecretHash,
  createEnvelope,
  decodePayload,
  DocumentCorruptError,
  encodePayload,
  openEnvelope,
  resealPayload,
  WrongPasswordError,
  type Envelope,
} from "../src/crypto/envelope";

/**
 * Iterations are dropped hard on purpose: at the production default each
 * case would burn ~0.5s, and PBKDF2's parameters are not what these tests
 * are exercising. One case below pins the production default instead.
 */
const FAST = { iterations: 1_000 };

const PAYLOAD = {
  v: 1,
  elements: [
    { id: "a", type: "rectangle", x: 10, y: 20, customData: { kind: "richtext", doc: { type: "doc" } } },
  ],
};

const secretText = (bytes: Uint8Array | null): string => (bytes ? toBase64(bytes) : "none");

describe("bytes", () => {
  it("round-trips a large array through base64 without blowing the stack", () => {
    const big = new Uint8Array(70_000).map((_, i) => (i * 7) % 256);
    expect(fromBase64(toBase64(big))).toEqual(big);
  });

  it("concatenates", () => {
    expect(concatBytes(new Uint8Array([1, 2]), new Uint8Array([3]))).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("compares in constant time and rejects mismatched lengths", () => {
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(timingSafeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(timingSafeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
  });
});

describe("kdf", () => {
  it("produces a distinct key for a different salt", async () => {
    const a = await deriveKey("correct horse", newSalt(), FAST.iterations);
    const b = await deriveKey("correct horse", newSalt(), FAST.iterations);
    expect(a).not.toBe(b);
  });

  it("ships a production default iteration count", () => {
    expect(KDF_ALGO).toBe("PBKDF2-SHA256");
    expect(DEFAULT_ITERATIONS).toBeGreaterThanOrEqual(310_000);
  });
});

describe("envelope", () => {
  it("round-trips with the edit password and reports edit capability", async () => {
    const { envelope, writeSecret } = await createEnvelope(encodePayload(PAYLOAD), {
      viewPassword: "viewpass",
      editPassword: "editpass",
      ...FAST,
    });

    const opened = await openEnvelope(envelope, "editpass");
    expect(opened.capability).toBe("edit");
    expect(decodePayload(opened.plaintext)).toEqual(PAYLOAD);
    expect(secretText(opened.writeSecret)).toBe(secretText(writeSecret));
  });

  it("gives view-only rights for the view password", async () => {
    const { envelope, writeSecret } = await createEnvelope(encodePayload(PAYLOAD), {
      viewPassword: "viewpass",
      editPassword: "editpass",
      ...FAST,
    });

    const opened = await openEnvelope(envelope, "viewpass");
    expect(opened.capability).toBe("view");
    expect(decodePayload(opened.plaintext)).toEqual(PAYLOAD);
    // The whole point: a viewer cannot write.
    expect(opened.writeSecret).toBeNull();
    expect(writeSecret).not.toBeNull();
  });

  it("supports documents shared only with editors", async () => {
    const { envelope, writeSecret } = await createEnvelope(encodePayload(PAYLOAD), {
      editPassword: "editpass",
      ...FAST,
    });

    // The creator always gets write capability -- a read-only link is a
    // sharing mode, never a way to start a document you cannot save.
    expect(writeSecret).not.toBeNull();
    expect(envelope.kdf.viewSalt).toBeNull();
    expect(envelope.wrapped.view).toBeUndefined();
    expect(envelope.wrapped.edit).toBeDefined();
    expect(envelope.wrapped.write).toBeDefined();

    const opened = await openEnvelope(envelope, "editpass");
    expect(opened.capability).toBe("edit");
    expect(decodePayload(opened.plaintext)).toEqual(PAYLOAD);
  });

  it("rejects a wrong password", async () => {
    const { envelope } = await createEnvelope(encodePayload(PAYLOAD), {
      viewPassword: "viewpass",
      editPassword: "editpass",
      ...FAST,
    });
    await expect(openEnvelope(envelope, "nope")).rejects.toThrow(WrongPasswordError);
  });

  it("prefers edit when both passwords are identical", async () => {
    const { envelope } = await createEnvelope(encodePayload(PAYLOAD), {
      viewPassword: "same",
      editPassword: "same",
      ...FAST,
    });
    expect((await openEnvelope(envelope, "same")).capability).toBe("edit");
  });

  it("never leaks plaintext into the stored envelope", async () => {
    const marker = "uniquely-identifiable-plaintext-marker";
    const { envelope } = await createEnvelope(encodePayload({ marker }), {
      viewPassword: "viewpass",
      editPassword: "editpass",
      ...FAST,
    });
    expect(JSON.stringify(envelope)).not.toContain(marker);
  });

  it("does not reuse salts or IVs across documents", async () => {
    const first = await createEnvelope(encodePayload(PAYLOAD), {
      viewPassword: "same-password",
      editPassword: "same-password",
      ...FAST,
    });
    const second = await createEnvelope(encodePayload(PAYLOAD), {
      viewPassword: "same-password",
      editPassword: "same-password",
      ...FAST,
    });

    expect(first.envelope.kdf.viewSalt).not.toBe(second.envelope.kdf.viewSalt);
    expect(first.envelope.kdf.editSalt).not.toBe(second.envelope.kdf.editSalt);
    expect(first.envelope.payload.iv).not.toBe(second.envelope.payload.iv);
    // Same plaintext, same passwords: the ciphertext must still differ.
    expect(first.envelope.payload.data).not.toBe(second.envelope.payload.data);
  });

  it("fails closed when the ciphertext is tampered with", async () => {
    const { envelope } = await createEnvelope(encodePayload(PAYLOAD), {
      viewPassword: "viewpass",
      editPassword: "editpass",
      ...FAST,
    });

    const flipped: Envelope = JSON.parse(JSON.stringify(envelope));
    const bytes = fromBase64(flipped.payload.data);
    bytes[0] ^= 0xff;
    flipped.payload.data = toBase64(bytes);

    await expect(openEnvelope(flipped, "editpass")).rejects.toThrow(DocumentCorruptError);
  });

  it("reports a tampered wrapped key as a wrong password, not corruption", async () => {
    const { envelope } = await createEnvelope(encodePayload(PAYLOAD), {
      editPassword: "editpass",
      viewPassword: "viewpass",
      ...FAST,
    });

    const flipped: Envelope = JSON.parse(JSON.stringify(envelope));
    const bytes = fromBase64(flipped.wrapped.view!.data);
    bytes[bytes.length - 1] ^= 0xff;
    flipped.wrapped.view!.data = toBase64(bytes);

    await expect(openEnvelope(flipped, "viewpass")).rejects.toThrow(WrongPasswordError);
  });

  it("stores a write-secret hash that is stable and reveals nothing", async () => {
    const { writeSecret } = await createEnvelope(encodePayload(PAYLOAD), {
      viewPassword: "viewpass",
      editPassword: "editpass",
      ...FAST,
    });
    expect(writeSecret).not.toBeNull();

    const hash = await computeWriteSecretHash(writeSecret!);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await computeWriteSecretHash(writeSecret!)).toBe(hash);
    expect(hash).not.toContain(toBase64(writeSecret!));
    expect(hash).not.toContain("viewpass");
  });

  it("produces different write secrets per document", async () => {
    const a = await createEnvelope(encodePayload(PAYLOAD), { viewPassword: "v", editPassword: "e", ...FAST });
    const b = await createEnvelope(encodePayload(PAYLOAD), { viewPassword: "v", editPassword: "e", ...FAST });
    expect(secretText(a.writeSecret)).not.toBe(secretText(b.writeSecret));
  });

  it("records its parameters so docs stay openable after a default change", async () => {
    const { envelope } = await createEnvelope(encodePayload(PAYLOAD), {
      editPassword: "editpass",
      iterations: 1_234,
    });
    expect(envelope.kdf.iterations).toBe(1_234);
    expect(envelope.kdf.algo).toBe(KDF_ALGO);
    expect(envelope.v).toBe(1);
  });

  it("reseals under the existing key without touching the wrapping", async () => {
    const { envelope, writeSecret } = await createEnvelope(encodePayload(PAYLOAD), {
      viewPassword: "viewpass",
      editPassword: "editpass",
      ...FAST,
    });
    const opened = await openEnvelope(envelope, "editpass");

    const next = { v: 2, note: "changed" };
    const resealed = await resealPayload(envelope, opened.contentKey, encodePayload(next));

    // Only the payload may move. The wrapped keys and parameters are what
    // make the document openable, so re-saving must never disturb them.
    expect(resealed.wrapped).toEqual(envelope.wrapped);
    expect(resealed.kdf).toEqual(envelope.kdf);
    expect(resealed.payload.data).not.toBe(envelope.payload.data);

    const reopened = await openEnvelope(resealed, "editpass");
    expect(decodePayload(reopened.plaintext)).toEqual(next);
    expect(secretText(reopened.writeSecret)).toBe(secretText(writeSecret));
  });

  it("hands back the content key so a session can save without re-deriving", async () => {
    const { envelope } = await createEnvelope(encodePayload(PAYLOAD), {
      editPassword: "editpass",
      viewPassword: "viewpass",
      ...FAST,
    });
    const opened = await openEnvelope(envelope, "editpass");
    expect(opened.contentKey).toBeInstanceOf(Uint8Array);
    expect(opened.contentKey.length).toBe(32);
  });
});
