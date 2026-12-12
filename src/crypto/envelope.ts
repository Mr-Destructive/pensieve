import { fromBase64, randomBytes, toBase64, utf8, type Bytes } from "./bytes";
import { AES_KEY_BYTES, DEFAULT_ITERATIONS, KDF_ALGO, deriveKey } from "./kdf";

/**
 * The envelope is the unit of storage. The server sees it and nothing else:
 * every field is ciphertext or public parameters, so a server compromise
 * yields ciphertext and nonces, never content.
 *
 * The access model falls out of how the per-document content key is wrapped:
 *
 *   editPassword --PBKDF2--> editKey --wrap--> contentKey
 *                                     --wrap--> writeSecret
 *   viewPassword --PBKDF2--> viewKey --wrap--> contentKey   (optional)
 *
 * Two independent passwords, not one. With a single password "view" and
 * "edit" would be indistinguishable, because the holder can always derive
 * both -- the server's say-so would be the only thing separating them, and
 * the server is exactly what E2EE is defending against.
 *
 * The edit password is the one that is *required*, because the creator needs
 * it to save. A read-only link is something you hand to someone else, never a
 * way to start a document you cannot write back to.
 *
 * `writeSecret` is random rather than password-derived, and the server stores
 * only its SHA-256. That matters: a server holding a password-derived token
 * could brute-force weak passwords offline, and a cracked *view* password is
 * a content breach. A 256-bit random value has no such shortcut, so write
 * verification costs the server nothing to check and nothing to steal.
 */

export const IV_BYTES = 12;
export const SALT_BYTES = 16;

export type Wrapped = { iv: string; data: string };

export type Envelope = {
  /** Format version. Bump on any change to the shape below. */
  v: 1;
  kdf: {
    algo: typeof KDF_ALGO;
    iterations: number;
    /** Absent for documents shared only with editors. */
    viewSalt: string | null;
    editSalt: string;
  };
  wrapped: {
    /** Absent for documents shared only with editors. */
    view?: Wrapped;
    /** contentKey under editKey. Always present: the creator must be able to save. */
    edit: Wrapped;
    /** writeSecret under editKey. Always present, for the same reason. */
    write: Wrapped;
  };
  payload: Wrapped;
};

export type Capability = "view" | "edit";

export type Opened = {
  plaintext: Bytes;
  capability: Capability;
  /** Present only when the caller supplied the edit password. */
  writeSecret: Bytes | null;
  /**
   * The document key, kept for the session so re-saving is a single AES
   * operation instead of another PBKDF2 derivation. Raw bytes rather than a
   * CryptoKey because the realtime layer will need to HKDF a room key from
   * them. Holding key material in memory is the standard trade here, and the
   * threat it accepts -- script running in this origin -- is the one E2EE
   * cannot defend against by design.
   */
  contentKey: Bytes;
};

export class WrongPasswordError extends Error {
  constructor() {
    super("That password does not open this document.");
    this.name = "WrongPasswordError";
  }
}

/**
 * Distinct from a wrong password on purpose. Both fail to produce plaintext,
 * but only one is fixable by retyping: a payload whose authentication tag no
 * longer verifies means the stored bytes are corrupt or were tampered with,
 * and telling the user "wrong password" would send them retyping something
 * that will never work.
 */
export class DocumentCorruptError extends Error {
  constructor() {
    super("This document could not be opened: its stored data is damaged or was tampered with.");
    this.name = "DocumentCorruptError";
  }
}

const importAes = (raw: Bytes, usages: KeyUsage[]): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, usages);

async function seal(key: CryptoKey, plaintext: Bytes): Promise<Wrapped> {
  const iv = randomBytes(IV_BYTES);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

/**
 * Returns null rather than throwing. A wrong password reaching here is
 * routine -- we try both tiers on every unlock -- so the caller turns
 * "nothing unwrapped" into a single user-facing error.
 */
async function unseal(key: CryptoKey, wrapped: Wrapped): Promise<Bytes | null> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(wrapped.iv) },
      key,
      fromBase64(wrapped.data),
    );
    return new Uint8Array(plain);
  } catch {
    // AES-GCM authenticates: a failure here means wrong key or tampering,
    // and it must not be distinguishable which.
    return null;
  }
}

/**
 * The hash the server stores, for verifying writes.
 *
 * The credential travels as base64 in an Authorization header, and the
 * server hashes that exact string -- so the hash must be computed over the
 * same bytes that go on the wire. Hashing the raw secret here instead would
 * silently mismatch, and the only symptom would be an unexplained 401.
 */
export async function computeWriteSecretHash(secret: Bytes): Promise<string> {
  const token = toBase64(secret);
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type CreateOptions = {
  /**
   * Required, not optional. The creator holds this key, and without it they
   * could open their own document but never save to it -- a read-only link is
   * a sharing mode, not a way to start a document.
   */
  editPassword: string;
  /** Adds a second, read-only password. Omit to share only with editors. */
  viewPassword?: string;
  /** Lower only for tests; production must use the default. */
  iterations?: number;
};

export async function createEnvelope(
  plaintext: Bytes,
  options: CreateOptions,
): Promise<{ envelope: Envelope; writeSecret: Bytes | null; contentKey: Bytes }> {
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  const editSalt = randomBytes(SALT_BYTES);

  const contentKeyRaw = randomBytes(AES_KEY_BYTES);
  const contentKey = await importAes(contentKeyRaw, ["encrypt"]);

  const editKey = await deriveKey(options.editPassword, editSalt, iterations);
  const writeSecret = randomBytes(AES_KEY_BYTES);

  const wrapped: Envelope["wrapped"] = {
    edit: await seal(editKey, contentKeyRaw),
    write: await seal(editKey, writeSecret),
  };

  let viewSalt: string | null = null;
  if (options.viewPassword) {
    const salt = randomBytes(SALT_BYTES);
    const viewKey = await deriveKey(options.viewPassword, salt, iterations);
    wrapped.view = await seal(viewKey, contentKeyRaw);
    viewSalt = toBase64(salt);
  }

  return {
    envelope: {
      v: 1,
      kdf: { algo: KDF_ALGO, iterations, viewSalt, editSalt: toBase64(editSalt) },
      wrapped,
      payload: await seal(contentKey, plaintext),
    },
    writeSecret,
    contentKey: contentKeyRaw,
  };
}

/**
 * Try the edit tier first, so a caller holding the edit password gets edit
 * rights even when both passwords happen to be identical.
 *
 * Both derivations always run. Deriving only the matching one would leak
 * which tier a password belongs to through response time.
 */
export async function openEnvelope(envelope: Envelope, password: string): Promise<Opened> {
  const { iterations, viewSalt, editSalt } = envelope.kdf;

  const [editKey, viewKey] = await Promise.all([
    deriveKey(password, fromBase64(editSalt), iterations),
    viewSalt ? deriveKey(password, fromBase64(viewSalt), iterations) : Promise.resolve(null),
  ]);

  const contentKey = await unseal(editKey, envelope.wrapped.edit);
  if (contentKey) {
    const secret = await unseal(editKey, envelope.wrapped.write);
    return {
      plaintext: await openPayload(envelope, contentKey),
      capability: "edit",
      writeSecret: secret,
      contentKey,
    };
  }

  if (viewKey && envelope.wrapped.view) {
    const shared = await unseal(viewKey, envelope.wrapped.view);
    if (shared) {
      return {
        plaintext: await openPayload(envelope, shared),
        capability: "view",
        writeSecret: null,
        contentKey: shared,
      };
    }
  }

  throw new WrongPasswordError();
}

/**
 * Re-encrypt a document under the key it already has.
 *
 * Saves happen constantly -- every committed edit -- so they must not repeat
 * key derivation, which is the expensive part by three or four orders of
 * magnitude. The wrapping keys, salts and format version are untouched; only
 * the payload moves, under a freshly random IV.
 */
export async function resealPayload(
  envelope: Envelope,
  contentKeyRaw: Bytes,
  plaintext: Bytes,
): Promise<Envelope> {
  const key = await importAes(contentKeyRaw, ["encrypt"]);
  return { ...envelope, payload: await seal(key, plaintext) };
}

async function openPayload(envelope: Envelope, contentKeyRaw: Bytes): Promise<Bytes> {
  const key = await importAes(contentKeyRaw, ["decrypt"]);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(envelope.payload.iv) },
      key,
      fromBase64(envelope.payload.data),
    );
    return new Uint8Array(plain);
  } catch {
    // The content key unwrapped fine, so this is not a password problem.
    throw new DocumentCorruptError();
  }
}

export const encodePayload = (value: unknown): Bytes => utf8(JSON.stringify(value));

export const decodePayload = <T>(bytes: Bytes): T => JSON.parse(new TextDecoder().decode(bytes)) as T;
