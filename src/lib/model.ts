import type { JSONContent } from "@tiptap/core";

/**
 * Everything in a vault is an Item. Items sync independently, each encrypted
 * on its own, so editing one note never re-uploads the rest of the vault.
 */

export type ItemKind = "folder" | "note" | "template" | "settings";

type Base = {
  id: string;
  createdAt: number;
  updatedAt: number;
  /** Soft delete. Tombstones sync so other devices remove the item too. */
  deleted?: boolean;
};

export type Folder = Base & {
  kind: "folder";
  name: string;
  parentId: string | null;
  /** Emoji or short glyph shown before the name. */
  icon?: string;
};

/** A drawing scene: Excalidraw elements plus embedded image files. */
export type Scene = {
  elements: unknown[];
  files?: Record<string, unknown>;
  background?: string;
};

export type NoteType = "doc" | "canvas";

export type Note = Base & {
  kind: "note";
  title: string;
  folderId: string | null;
  type: NoteType;
  /** Rich text document (doc notes). May contain embedded drawings. */
  doc?: JSONContent;
  /** Free drawing over the page (doc notes): scene y is page position,
   *  scene x is measured from the left edge of the text column. */
  ink?: Scene;
  /** Infinite canvas (canvas notes). */
  scene?: Scene;
  /** ISO date for daily notes, e.g. "2026-12-12". */
  daily?: string;
  pinned?: boolean;
  icon?: string;
  /** Readable link: /n/<slug>. Follows the title unless set by hand. */
  slug?: string;
  /** The slug was chosen by hand: stop following the title. */
  slugCustom?: boolean;
  /** Earlier slugs, so old links keep working. */
  slugAliases?: string[];
  /** Public share link, if this note is shared (see lib/share). */
  share?: NoteShare;
};

export type NoteShare = {
  id: string;
  /** Random secret that goes in the link's #fragment (never sent to the server). */
  secret: string;
  /** The derived AES key (raw, base64url), kept so edits can re-publish. */
  key: string;
  /** Present when a password is also required. The password itself is never stored. */
  kdf?: { salt: string; iterations: number };
  /**
   * Lets this vault update or stop the share without an account. Absent on
   * shares made by an account before anonymous sharing (those use the account).
   */
  manage?: string;
  createdAt: number;
};

export type Template = Base & {
  kind: "template";
  name: string;
  doc: JSONContent;
};

export type Settings = Base & {
  kind: "settings";
  daily: {
    folderId: string | null;
    /** Tokens: YYYY YY MMMM MMM MM M DD D dddd ddd */
    titleFormat: string;
    templateId: string | null;
  };
  theme: "system" | "light" | "dark";
  /** Page width for writing. */
  pageWidth: "narrow" | "normal" | "wide";
  /** Background for new notes (stored canvas colour; see lib/color). */
  canvasBackground?: string;
  /** Typeface for writing: serif (Literata), sans (Inter) or mono. */
  writingFont?: "serif" | "sans" | "mono";
  textSize?: "small" | "medium" | "large";
  /** Hide the sidebar and fade the chrome while writing (default on). */
  zenWriting?: boolean;
  backup: {
    autoSnapshot: boolean;
    /** Hours between automatic snapshots. */
    intervalHours: number;
    keep: number;
  };
};

export type Item = Folder | Note | Template | Settings;

export const SETTINGS_ID = "settings";

export const defaultSettings = (): Settings => ({
  id: SETTINGS_ID,
  kind: "settings",
  createdAt: Date.now(),
  updatedAt: 0,
  daily: { folderId: null, titleFormat: "dddd, MMMM D, YYYY", templateId: null },
  theme: "system",
  pageWidth: "normal",
  backup: { autoSnapshot: true, intervalHours: 6, keep: 10 },
});

export const newId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 20);
};

/** Deterministic, so two offline devices creating the same day collide by
 *  id and get reconciled, instead of silently producing duplicates. */
export const dailyNoteId = (isoDate: string): string => `daily-${isoDate}`;

export const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] };
