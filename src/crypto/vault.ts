import { fromBase64, randomBytes, toBase64, utf8, fromUtf8, type Bytes } from "./bytes";

/**
 * Account keys, LessPass style.
 *
 * LessPass's core idea is that nothing secret needs to be stored: the same
 * inputs (who you are + your master password) always derive the same keys,
 * on any device. We use that idea for sign-in, with two departures from
 * LessPass itself, which is a password *generator*, not an auth system:
 *
 *   masterPassword + username --PBKDF2 600k--> masterSecret
 *   masterSecret --HKDF "auth"--> authKey     (sent to the server, hashed there)
 *   masterSecret --HKDF "enc" --> wrapKey     (never leaves the device)
 *   wrapKey --AES-GCM--> vaultKey             (random; the server stores it wrapped)
 *   vaultKey --AES-GCM--> every note, folder and setting
 *
 * The server can verify you (authKey) but cannot read anything (wrapKey never
 * leaves the browser). The vault key is random rather than derived, so a
 * future password change only re-wraps one key instead of re-encrypting
 * every note.
 *
 * The honest cost of this design: there is no "forgot password". Nobody,
 * including the server, can recover a vault whose master password is lost.
 */

export const KDF_ITERATIONS = 600_000;
// Part of every derived key: renaming the app must not change it, or
// existing accounts could no longer unlock.
const KDF_VERSION = "drawkey/v1";

export const normaliseUsername = (username: string): string => username.trim().toLowerCase();

export type AccountKeys = {
  /** Base64, presented to the server as proof of the password. */
  authKey: string;
  /** Unwraps the vault key. Non-extractable. */
  wrapKey: CryptoKey;
};

export async function deriveAccountKeys(
  username: string,
  masterPassword: string,
  iterations = KDF_ITERATIONS,
): Promise<AccountKeys> {
  // Username as salt, exactly like LessPass (and Bitwarden with e-mail): it
  // makes the derivation stateless, so login needs no round trip for a salt.
  const salt = utf8(`${KDF_VERSION}:${normaliseUsername(username)}`);
  const material = await crypto.subtle.importKey("raw", utf8(masterPassword), "PBKDF2", false, [
    "deriveBits",
  ]);
  const masterBits = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, material, 256),
  );

  const hkdf = await crypto.subtle.importKey("raw", masterBits, "HKDF", false, ["deriveBits", "deriveKey"]);
  masterBits.fill(0);

  const authBits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8(`${KDF_VERSION}:auth`) },
      hkdf,
      256,
    ),
  );
  const wrapKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8(`${KDF_VERSION}:enc`) },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );

  return { authKey: toBase64(authBits), wrapKey };
}

export type Sealed = { iv: string; data: string };

async function seal(key: CryptoKey, plaintext: Bytes, aad?: Bytes): Promise<Sealed> {
  const iv = randomBytes(12);
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, ...(aad ? { additionalData: aad } : {}) },
    key,
    plaintext,
  );
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

async function unseal(key: CryptoKey, sealed: Sealed, aad?: Bytes): Promise<Bytes> {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(sealed.iv), ...(aad ? { additionalData: aad } : {}) },
    key,
    fromBase64(sealed.data),
  );
  return new Uint8Array(plain);
}

export class WrongPasswordError extends Error {
  constructor() {
    super("That username and master password do not match.");
    this.name = "WrongPasswordError";
  }
}

/** A brand new vault key, wrapped for the server. Returns the usable key too. */
export async function createVaultKey(wrapKey: CryptoKey): Promise<{ wrapped: Sealed; vaultKey: CryptoKey }> {
  const raw = randomBytes(32);
  const wrapped = await seal(wrapKey, raw, utf8("vault-key"));
  const vaultKey = await importVaultKey(raw);
  raw.fill(0);
  return { wrapped, vaultKey };
}

export async function unwrapVaultKey(wrapKey: CryptoKey, wrapped: Sealed): Promise<CryptoKey> {
  let raw: Bytes;
  try {
    raw = await unseal(wrapKey, wrapped, utf8("vault-key"));
  } catch {
    throw new WrongPasswordError();
  }
  const key = await importVaultKey(raw);
  raw.fill(0);
  return key;
}

/**
 * Non-extractable on purpose. It is stored in IndexedDB so the device stays
 * signed in across restarts, and a non-extractable CryptoKey can be stored
 * and used there but never read back out as bytes -- not even by our own
 * code, so an XSS bug cannot exfiltrate it.
 */
const importVaultKey = (raw: Bytes): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);

/**
 * Item ciphertext is bound to its id and kind via AES-GCM associated data,
 * so the server cannot swap one note's ciphertext into another's slot.
 */
const itemAad = (id: string, kind: string) => utf8(`item:${kind}:${id}`);

export async function encryptItem(vaultKey: CryptoKey, id: string, kind: string, value: unknown): Promise<string> {
  const sealed = await seal(vaultKey, utf8(JSON.stringify(value)), itemAad(id, kind));
  return `${sealed.iv}.${sealed.data}`;
}

export async function decryptItem<T>(vaultKey: CryptoKey, id: string, kind: string, blob: string): Promise<T> {
  const dot = blob.indexOf(".");
  if (dot < 0) throw new Error("Malformed item ciphertext.");
  const plain = await unseal(vaultKey, { iv: blob.slice(0, dot), data: blob.slice(dot + 1) }, itemAad(id, kind));
  return JSON.parse(fromUtf8(plain)) as T;
}

/**
 * Rough strength estimate for the sign-up form. Deliberately simple: it is a
 * nudge, not a gate, and anything cleverer would imply a precision it lacks.
 */
export function passwordStrength(password: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  if (!password) return { score: 0, label: "" };
  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(password)) pool += 33;
  const bits = password.length * Math.log2(Math.max(pool, 2));
  if (bits < 40) return { score: 1, label: "weak" };
  if (bits < 60) return { score: 2, label: "okay" };
  if (bits < 80) return { score: 3, label: "strong" };
  return { score: 4, label: "excellent" };
}

const PASSPHRASE_WORDS = [
  "amber", "anchor", "atlas", "beacon", "birch", "bramble", "canyon", "cinder", "cobalt", "comet",
  "copper", "coral", "delta", "dune", "ember", "falcon", "fathom", "fern", "flint", "forge",
  "frost", "garnet", "glacier", "granite", "harbor", "hazel", "indigo", "ivory", "jasper", "juniper",
  "kestrel", "lantern", "ledger", "lichen", "lotus", "marble", "meadow", "meridian", "mosaic", "nebula",
  "nickel", "oasis", "onyx", "orbit", "otter", "papyrus", "pebble", "pine", "prism", "quartz",
  "quiver", "raven", "ridge", "river", "saffron", "sequoia", "shale", "signal", "silver", "sparrow",
  "summit", "talon", "thicket", "timber", "trellis", "tundra", "umber", "velvet", "violet", "walnut",
  "willow", "zenith", "zephyr", "basalt", "cedar", "dawn", "echo", "fjord", "grove", "heron",
];

/** Six random words + a number (~45 bits): easy to remember, slow to guess
 *  through 600k PBKDF2 rounds per attempt. */
export function generatePassphrase(words = 6): string {
  const out: string[] = [];
  const buf = new Uint32Array(words + 1);
  crypto.getRandomValues(buf);
  for (let i = 0; i < words; i++) out.push(PASSPHRASE_WORDS[buf[i] % PASSPHRASE_WORDS.length]);
  out.push(String(buf[words] % 100));
  return out.join("-");
}
