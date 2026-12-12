import { randomBytes, type Bytes } from "./bytes";

/**
 * Password -> key derivation.
 *
 * PBKDF2-SHA256 via WebCrypto: native in browsers, Workers and Node, with no
 * WASM to ship. The honest trade-off is that PBKDF2 is GPU-friendly, so a
 * weak password is crackable far faster than it would be under Argon2id.
 * Mitigations: a high iteration count by default, and every parameter is
 * recorded in the envelope so we can migrate existing docs to Argon2id later
 * without invalidating them.
 */

export const KDF_ALGO = "PBKDF2-SHA256" as const;

/**
 * OWASP's 2023 floor for PBKDF2-HMAC-SHA256. Costs roughly half a second on
 * a laptop; worth it, because a stolen database is exactly the threat the
 * password is defending against.
 */
export const DEFAULT_ITERATIONS = 600_000;

export const SALT_BYTES = 16;

export const AES_KEY_BYTES = 32;

export const newSalt = (): Bytes => randomBytes(SALT_BYTES);

/**
 * Derive an AES-GCM wrapping key from a password.
 *
 * The key is deliberately non-extractable: nothing outside WebCrypto ever
 * sees the derived bytes, so a script-level bug cannot leak them.
 */
export async function deriveKey(
  password: string,
  salt: Bytes,
  iterations: number,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );

  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: AES_KEY_BYTES * 8 },
    false, // extractable
    ["encrypt", "decrypt"],
  );
}
