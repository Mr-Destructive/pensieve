import type { Note } from "./model";
import { store } from "./store";

/**
 * Human-readable note links: /n/chapter-one instead of /n/1r29075v4w4p0i3b532v.
 *
 * A note's slug follows its title until you set one yourself; after that it
 * stays put. Every slug a note has had is kept as an alias, so an old
 * bookmark or a link pasted somewhere keeps working after a rename. Links
 * between notes ([[wiki links]]) use ids underneath and never depend on
 * slugs, so changing a link can't break them.
 */

export const SLUG_MAX = 60;

export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // strip accents: café -> cafe
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, "");
}

export type SlugProblem = "empty" | "too-long" | "characters" | "taken";

export function validateSlug(slug: string, ownerId: string, notes: Note[] = store.notes()): SlugProblem | null {
  if (!slug) return "empty";
  if (slug.length > SLUG_MAX) return "too-long";
  if (slug !== slugify(slug)) return "characters";
  if (notes.some((n) => n.id !== ownerId && (n.slug === slug || n.id === slug))) return "taken";
  return null;
}

export const slugProblemText: Record<SlugProblem, string> = {
  empty: "A link needs at least one letter or number.",
  "too-long": `Keep it under ${SLUG_MAX} characters.`,
  characters: "Use lowercase letters, numbers and dashes.",
  taken: "Another note already uses that link.",
};

/** `base`, or `base-2`, `base-3`… whichever no other note uses. */
export function uniqueSlug(base: string, ownerId: string, notes: Note[] = store.notes()): string {
  const taken = new Set(notes.filter((n) => n.id !== ownerId).flatMap((n) => [n.slug, n.id]));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base.slice(0, SLUG_MAX - String(i).length - 1)}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The slug a note should have now, given its title (unless set by hand). */
export function autoSlug(note: Note, notes?: Note[]): string | undefined {
  if (note.slugCustom) return note.slug;
  const base = note.daily ?? slugify(note.title);
  return base ? uniqueSlug(base, note.id, notes) : undefined;
}

/**
 * Patch for a note whose title (or link) changed: the new slug, plus the
 * old one kept as an alias -- but only if the old one had been around for a
 * while, so typing a title doesn't leave a trail of "c", "ch", "cha"…
 */
/**
 * Slugs replaced during this session (old slug -> note id). While a title is
 * being typed the slug changes on every keystroke, and for a moment the
 * address bar still holds the previous one; this keeps it resolving.
 */
const recentSlugs = new Map<string, string>();

export function slugPatch(note: Note, next: string | undefined, custom: boolean, settledMs = 30_000): Partial<Note> {
  if (next === note.slug && custom === !!note.slugCustom) return {};
  if (note.slug && note.slug !== next) recentSlugs.set(note.slug, note.id);
  const aliases = new Set(note.slugAliases ?? []);
  if (note.slug && note.slug !== next && (custom || Date.now() - note.updatedAt > settledMs)) aliases.add(note.slug);
  if (next) aliases.delete(next);
  return { slug: next, slugCustom: custom || undefined, slugAliases: aliases.size ? [...aliases].slice(-20) : undefined };
}

/**
 * Find the note a URL segment refers to: its current slug, an old slug, or
 * its id. If two notes ever claim the same slug (possible when two offline
 * devices pick it), the older note wins, deterministically.
 */
export function resolveNoteRef(ref: string, notes: Note[] = store.notes()): { id: string; canonical: boolean } | null {
  const byAge = [...notes].sort((a, b) => a.createdAt - b.createdAt);
  const current = byAge.find((n) => n.slug === ref);
  if (current) return { id: current.id, canonical: true };
  const byId = store.record(ref)?.item;
  if (byId?.kind === "note") return { id: byId.id, canonical: !(byId as Note).slug };
  const alias = byAge.find((n) => n.slugAliases?.includes(ref));
  if (alias) return { id: alias.id, canonical: false };
  const recent = recentSlugs.get(ref);
  if (recent && store.get(recent)) return { id: recent, canonical: false };
  return null;
}
