/**
 * Slug rules, shared verbatim by the browser and the Worker.
 *
 * The slug is the memorable part of the link, so it is user-facing text that
 * the server must still treat as hostile input. Keeping one implementation
 * means the client's fast feedback and the server's enforcement can never
 * disagree -- which is the failure mode that produces links people cannot
 * open, or endpoints that accept something the UI swore was invalid.
 */

export const SLUG_MIN = 3;
export const SLUG_MAX = 48;

/** Lowercase letters, digits and single hyphens. No leading/trailing hyphen. */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Words that would collide with routes or read as an official page. Serving
 * `/d/api` or `/d/login` as user content is how a link gets mistaken for the
 * app itself.
 */
const RESERVED = new Set([
  "api",
  "app",
  "apps",
  "admin",
  "administrator",
  "assets",
  "auth",
  "billing",
  "blog",
  "canvas",
  "dashboard",
  "doc",
  "docs",
  "download",
  "edit",
  "embed",
  "explore",
  "feedback",
  "files",
  "help",
  "index",
  "invites",
  "login",
  "logout",
  "mail",
  "new",
  "owner",
  "password",
  "pricing",
  "privacy",
  "register",
  "reset",
  "root",
  "security",
  "settings",
  "signup",
  "static",
  "status",
  "support",
  "terms",
  "user",
  "users",
  "view",
  "www",
]);

export type SlugProblem =
  | "empty"
  | "too-short"
  | "too-long"
  | "bad-characters"
  | "reserved";

export type SlugCheck = { ok: true } | { ok: false; problem: SlugProblem };

export function validateSlug(slug: string): SlugCheck {
  const value = slug.trim().toLowerCase();
  if (!value) return { ok: false, problem: "empty" };
  if (value.length < SLUG_MIN) return { ok: false, problem: "too-short" };
  if (value.length > SLUG_MAX) return { ok: false, problem: "too-long" };
  if (!SLUG_PATTERN.test(value)) return { ok: false, problem: "bad-characters" };
  if (RESERVED.has(value)) return { ok: false, problem: "reserved" };
  return { ok: true };
}

export const isReservedSlug = (slug: string): boolean => RESERVED.has(slug.trim().toLowerCase());

/**
 * `word-word-XXXX`, the fallback when someone just wants a working link.
 *
 * The suffix is what keeps this collision-resistant: two words alone give a
 * few thousand combinations and would be exhaustible by anyone willing to
 * spend a little on requests.
 */
export function randomSlug(words: readonly string[], randomInt: (max: number) => number): string {
  const a = words[randomInt(words.length)] ?? "sheet";
  const b = words[randomInt(words.length)] ?? "page";
  const suffix = randomInt(36 ** 4).toString(36).padStart(4, "0");
  return `${a}-${b}-${suffix}`;
}

/** WebCrypto-backed, so this works in the browser and the Worker alike. */
export const cryptoRandomInt = (max: number): number => {
  const range = 0x100000000;
  const limit = Math.floor(range / max) * max;
  const buf = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value >= limit);
  return value % max;
};

export const DEFAULT_WORDS = [
  "amber", "atlas", "beacon", "birch", "bramble", "cinder", "cobalt", "comet",
  "copper", "coral", "delta", "ember", "falcon", "fathom", "fern", "flint",
  "forge", "frost", "gamma", "garnet", "glimmer", "granite", "harbor", "hazel",
  "indigo", "ivory", "jasper", "juniper", "kestrel", "lantern", "ledger", "lichen",
  "marble", "meadow", "meridian", "mosaic", "nebula", "nickel", "onyx", "orbit",
  "otter", "papyrus", "pebble", "pixel", "pluto", "quartz", "quiver", "raven",
  "ridge", "rivet", "saffron", "sequoia", "shale", "signal", "silver", "sparrow",
  "summit", "talon", "thicket", "timber", "trellis", "umber", "velvet", "violet",
  "walnut", "willow", "zenith", "zephyr",
];
