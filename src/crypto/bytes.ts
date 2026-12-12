/**
 * Bytes, base64 and randomness.
 *
 * Everything that crosses the network or lands in a URL fragment is base64.
 * These helpers are deliberately hand-rolled rather than relying on Buffer
 * (absent in browsers and Workers) or spread-calling `String.fromCharCode`
 * (which overflows the argument list on anything but tiny arrays).
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * TypeScript 5.7 made typed arrays generic over their backing buffer, and
 * WebCrypto's `BufferSource` accepts only `Uint8Array<ArrayBuffer>` -- not
 * the default `Uint8Array<ArrayBufferLike>`, which may alias a
 * SharedArrayBuffer. Naming it once keeps the crypto call sites readable.
 */
export type Bytes = Uint8Array<ArrayBuffer>;

export const utf8 = (text: string): Bytes => encoder.encode(text);
export const fromUtf8 = (bytes: Bytes): string => decoder.decode(bytes);

const BASE64_CHUNK = 0x8000;

export function toBase64(bytes: Bytes): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK));
  }
  return btoa(binary);
}

export function fromBase64(value: string): Bytes {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function concatBytes(...parts: Bytes[]): Bytes {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Constant-time comparison.
 *
 * Used for checking a write capability, where a timing side channel would let
 * an attacker recover the secret one byte at a time.
 */
export function timingSafeEqual(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
