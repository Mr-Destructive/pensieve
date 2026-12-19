import { applyTemplate, ensureDailyNote, isoDate, STARTER_TEMPLATES } from "../lib/daily";
import { EMPTY_DOC, newId, SETTINGS_ID, type Folder, type Note, type NoteType, type Settings, type Template } from "../lib/model";
import { navigate, notePath } from "../lib/router";
import { setMeta } from "../lib/localdb";
import { store } from "../lib/store";
import { freshNotes, pageScene, sketchNotes, textBlock } from "../lib/canvasNote";
import { autoSlug, slugPatch, slugify, uniqueSlug } from "../lib/links";

/** Vault operations shared by the sidebar, palette and shortcuts. */

/**
 * Every note is one canvas. A "note" starts with a writing block, caret in
 * it; a "sketch" starts blank with the pen selected. Same thing underneath.
 */
export function createNote(options: { type?: NoteType | "sketch"; folderId?: string | null; title?: string; templateId?: string } = {}): Note {
  const now = Date.now();
  const template = options.templateId ? store.get<Template>(options.templateId) : undefined;
  const title = options.title ?? "";
  const sketch = options.type === "sketch" || options.type === "canvas";
  const note: Note = {
    id: newId(),
    kind: "note",
    type: "canvas",
    title,
    folderId: options.folderId ?? null,
    createdAt: now,
    updatedAt: now,
    scene: sketch
      ? { elements: [], ...(store.settings().canvasBackground ? { background: store.settings().canvasBackground } : {}) }
      : pageScene(template ? applyTemplate(template.doc, { date: new Date(), title }) : EMPTY_DOC, store.settings().canvasBackground),
  };
  if (title) note.slug = autoSlug(note);
  store.put(note);
  (sketch ? sketchNotes : freshNotes).add(note.id);
  navigate(notePath(note.id));
  return note;
}

/** Rename a note; its link follows the title unless it was set by hand. */
export function renameNote(id: string, title: string) {
  const note = store.get<Note>(id);
  if (!note) return;
  const next = { ...note, title };
  store.update<Note>(id, { title, ...slugPatch(note, autoSlug(next), !!note.slugCustom) });
}

/** Set a note's link by hand (empty string: go back to following the title). */
export function setNoteLink(id: string, slug: string) {
  const note = store.get<Note>(id);
  if (!note) return;
  if (!slug) {
    const next = { ...note, slugCustom: undefined };
    store.update<Note>(id, slugPatch(note, autoSlug(next), false));
    return;
  }
  store.update<Note>(id, slugPatch(note, slug, true));
}

export function openToday() {
  navigate(notePath(ensureDailyNote(isoDate(new Date()))));
}

export function openDaily(iso: string) {
  navigate(notePath(ensureDailyNote(iso)));
}

export function createFolder(name: string, parentId: string | null = null): Folder {
  const now = Date.now();
  return store.put<Folder>({ id: newId(), kind: "folder", name: name.trim() || "New folder", parentId, createdAt: now, updatedAt: now });
}

/** Folder and everything inside it, recursively. */
export function folderDescendants(folderId: string): { folders: Folder[]; notes: Note[] } {
  const folders: Folder[] = [];
  const notes: Note[] = [];
  const queue = [folderId];
  while (queue.length) {
    const id = queue.shift()!;
    for (const f of store.folders()) if (f.parentId === id) (folders.push(f), queue.push(f.id));
    for (const n of store.notes()) if (n.folderId === id) notes.push(n);
  }
  return { folders, notes };
}

export function deleteFolder(folderId: string) {
  const { folders, notes } = folderDescendants(folderId);
  for (const n of notes) store.remove(n.id);
  for (const f of folders) store.remove(f.id);
  store.remove(folderId);
}

/** True if `candidate` is `folderId` or inside it (moving there would loop). */
export function isWithin(candidate: string | null, folderId: string): boolean {
  const seen = new Set<string>();
  let current = candidate;
  while (current && !seen.has(current)) {
    if (current === folderId) return true;
    seen.add(current);
    current = store.get<Folder>(current)?.parentId ?? null;
  }
  return false;
}

export function moveFolder(folderId: string, parentId: string | null) {
  if (parentId && isWithin(parentId, folderId)) return;
  store.update<Folder>(folderId, { parentId });
}

export function duplicateNote(id: string): Note | undefined {
  const note = store.get<Note>(id);
  if (!note) return;
  const now = Date.now();
  const copy: Note = { ...structuredClone(note), id: newId(), title: `${note.title || "Untitled"} copy`, daily: undefined, slug: undefined, slugCustom: undefined, slugAliases: undefined, createdAt: now, updatedAt: now };
  copy.slug = uniqueSlug(slugify(copy.title), copy.id);
  store.put(copy);
  navigate(notePath(copy.id));
  return copy;
}

/** The note's text blocks, top to bottom, become one template document. */
export function saveAsTemplate(id: string): Template | undefined {
  const note = store.get<Note>(id);
  if (!note) return;
  const blocks = ((note.scene?.elements ?? []) as { x: number; y: number; isDeleted?: boolean; customData?: { kind?: string; doc?: { content?: unknown[] } } }[])
    .filter((e) => !e.isDeleted && e.customData?.kind === "richtext" && e.customData.doc)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const content = blocks.flatMap((b) => (b.customData!.doc!.content ?? []) as never[]);
  const now = Date.now();
  return store.put<Template>({ id: newId(), kind: "template", name: note.title || "Untitled template", doc: content.length ? { type: "doc", content } : EMPTY_DOC, createdAt: now, updatedAt: now });
}

export function createTemplate(): Template {
  const now = Date.now();
  const t = store.put<Template>({ id: newId(), kind: "template", name: "New template", doc: EMPTY_DOC, createdAt: now, updatedAt: now });
  navigate(`/t/${t.id}`);
  return t;
}

export function updateSettings(patch: Partial<Settings>) {
  const current = store.settings();
  store.put<Settings>({ ...current, ...patch, id: SETTINGS_ID, kind: "settings" });
}

/** First run: starter templates and a welcome note, so the vault isn't blank. */
export function seedVault() {
  if (store.allRecords().length > 0) return;
  const now = Date.now();
  const templates = STARTER_TEMPLATES.map((t) =>
    store.put<Template>({ id: newId(), kind: "template", name: t.name, doc: structuredClone(t.doc), createdAt: now, updatedAt: now }),
  );
  updateSettings({ daily: { folderId: null, titleFormat: "dddd, MMMM D, YYYY", templateId: templates[0].id } });
  const journal = createFolder("Journal");
  updateSettings({ daily: { ...store.settings().daily, folderId: journal.id } });
  createFolder("Projects");

  const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const b = (text: string, rest: string) => ({
    type: "listItem",
    content: [{ type: "paragraph", content: [{ type: "text", text, marks: [{ type: "bold" }] }, { type: "text", text: rest }] }],
  });
  const welcome = {
    type: "doc",
    content: [
      p("This whole note is one canvas. You're reading a text block on it. Click anywhere in this text to write, drag it to move it, and draw anywhere around it."),
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Try these" }] },
      {
        type: "bulletList",
        content: [
          b("Draw", " with the pen in the toolbar above (or press P). Circle a word, add arrows, sketch beside the text. A finger or stylus works on a phone."),
          b("Double-click", " empty canvas to start a new text block anywhere."),
          b("Type /", " in a text block for headings, to-dos, quotes, code and images."),
          b("Type [[", " to link another note. Links survive renames; the ↩ button shows backlinks."),
          b("Ctrl/⌘ + K", " opens search; Ctrl/⌘ + Shift + D opens today's note."),
          b("Settings", " → Daily notes picks the folder, title format and template."),
        ],
      },
      p("Everything saves on this device first and works offline. Sign in to sync across devices — encrypted before it leaves the browser."),
    ],
  };
  const block = textBlock(welcome, 0, 0);
  store.put<Note>({
    id: newId(),
    kind: "note",
    type: "canvas",
    title: "Welcome to Pensieve",
    slug: "welcome",
    folderId: null,
    pinned: true,
    createdAt: now,
    updatedAt: now,
    scene: {
      elements: [
        block,
        { type: "arrow", id: `w-${newId()}`, x: 900, y: 140, width: 140, height: 10, points: [[0, 0], [-140, -10]], strokeColor: "#b45309", strokeWidth: 2, roughness: 1, endArrowhead: "arrow" },
        { type: "text", id: `w-${newId()}`, x: 915, y: 120, width: 230, height: 50, text: "draw anywhere\naround your writing", fontSize: 20, fontFamily: 5, strokeColor: "#b45309", textAlign: "left", verticalAlign: "top", originalText: "draw anywhere\naround your writing", lineHeight: 1.25 },
        { type: "ellipse", id: `w-${newId()}`, x: 22, y: 114, width: 92, height: 44, strokeColor: "#b45309", strokeWidth: 2, roughness: 1, backgroundColor: "transparent" },
      ],
    },
  });
  // Record exactly what the starter pack looks like. Signing in to an existing
  // account can then tell an untouched starter pack from notes the user made.
  void setMeta("starter", Object.fromEntries(store.allRecords().map((r) => [r.id, r.item.updatedAt])));
}
