import { detectEmbed } from "./embedProviders";
import type { JSONContent } from "@tiptap/core";
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { addSnapshot, getMeta, setMeta, type Snapshot } from "./localdb";
import { newId, type Folder, type Item, type Note, type Scene } from "./model";
import { store } from "./store";
import { docToMarkdown } from "./text";
import { RICHTEXT_KIND, pageScene } from "./canvasNote";
import { isoDate } from "./daily";

/**
 * Local backups. Three layers, from automatic to hands-on:
 *
 *  1. Snapshots: a zip of the whole vault kept in this browser, taken every
 *     few hours and before any restore. Survives sync mistakes, not a wiped
 *     browser.
 *  2. Backup folder (Chrome/Edge desktop): a real folder on disk that gets a
 *     dated zip plus a plain-markdown mirror of every note -- readable by
 *     Obsidian or any editor, with no Pensieve needed.
 *  3. Download: the same zip, on demand.
 *
 * Every zip carries `pensieve-vault.json`, the lossless copy that restore
 * reads; the markdown and .excalidraw files are for humans and other apps.
 */

const VAULT_FILE = "pensieve-vault.json";
/** Backups made before the rename. */
const LEGACY_VAULT_FILE = "drawkey-vault.json";

type VaultExport = { format: "pensieve-vault" | "drawkey-vault"; version: 1; exportedAt: number; items: Item[] };

const safeName = (name: string): string =>
  (name || "Untitled").replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/\s+/g, " ").trim().slice(0, 100) || "Untitled";

function folderPath(folderId: string | null, folders: Map<string, Folder>): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  let current = folderId ? folders.get(folderId) : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    parts.unshift(safeName(current.name));
    current = current.parentId ? folders.get(current.parentId) : undefined;
  }
  return parts.join("/");
}

const excalidrawFile = (scene: Scene) =>
  JSON.stringify(
    {
      type: "excalidraw",
      version: 2,
      source: "pensieve",
      elements: scene.elements,
      appState: { viewBackgroundColor: scene.background ?? "#ffffff" },
      files: scene.files ?? {},
    },
    null,
    1,
  );

const isTextBlock = (e: { customData?: { kind?: string } }) => e.customData?.kind === RICHTEXT_KIND;

/** Anything drawn on the canvas besides the text blocks themselves. */
const hasDrawing = (scene: Scene | undefined) =>
  ((scene?.elements ?? []) as { isDeleted?: boolean; customData?: { kind?: string } }[]).some((e) => !e.isDeleted && !isTextBlock(e));

const frontMatter = (note: Note) =>
  [
    "---",
    `id: ${note.id}`,
    `created: ${new Date(note.createdAt).toISOString()}`,
    `updated: ${new Date(note.updatedAt).toISOString()}`,
    ...(note.daily ? [`daily: ${note.daily}`] : []),
    "---",
    "",
  ].join("\n");

/**
 * A canvas note as Markdown: its text blocks in reading order (top to
 * bottom, then left to right), with the drawing linked as an .excalidraw.
 */
export function noteMarkdown(note: Note, titles?: Map<string, string>, drawingPath?: string | null): string {
  const names = titles ?? new Map(store.notes().map((n) => [n.id, n.title || "Untitled"]));
  const blocks = ((note.scene?.elements ?? []) as { x: number; y: number; isDeleted?: boolean; customData?: { kind?: string; doc?: JSONContent } }[])
    .filter((e) => !e.isDeleted && isTextBlock(e) && e.customData?.doc)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const body = blocks
    .map((b) => docToMarkdown(b.customData!.doc!, { titleOf: (id) => names.get(id) ?? "", drawingPath: () => "" }).trim())
    .filter(Boolean)
    .join("\n\n");
  const drawing = drawingPath === undefined ? (hasDrawing(note.scene) ? `${safeName(note.title)}.excalidraw` : null) : drawingPath;
  return `${body}\n${drawing ? `\n![[${drawing}]]\n` : ""}`;
}

/** Every file of a backup, as path -> text. */
export function vaultFiles(): Map<string, string> {
  const items = store.allRecords().map((r) => r.item).filter((i) => !i.deleted);
  const folders = new Map(store.folders().map((f) => [f.id, f]));
  const notes = store.notes();
  const files = new Map<string, string>();
  const used = new Set<string>();
  const unique = (path: string, ext: string) => {
    let candidate = `${path}${ext}`;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${path} (${n})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  };

  const exportData: VaultExport = { format: "pensieve-vault", version: 1, exportedAt: Date.now(), items };
  files.set(VAULT_FILE, JSON.stringify(exportData));

  const titles = new Map(notes.map((n) => [n.id, n.title || "Untitled"]));
  for (const note of notes) {
    const dir = folderPath(note.folderId, folders);
    const base = `${dir ? dir + "/" : ""}${safeName(note.title)}`;
    if (note.type === "canvas") {
      const drawing = hasDrawing(note.scene) ? unique(base, ".excalidraw") : null;
      if (drawing) files.set(drawing, excalidrawFile(note.scene ?? { elements: [] }));
      files.set(unique(base, ".md"), frontMatter(note) + noteMarkdown(note, titles, drawing));
      continue;
    }
    let drawingN = 0;
    const body = docToMarkdown(note.doc ?? { type: "doc" }, {
      titleOf: (id) => titles.get(id) ?? "",
      drawingPath: (attrs) => {
        const path = unique(`attachments/${safeName(note.title)} drawing ${++drawingN}`, ".excalidraw");
        files.set(path, excalidrawFile((attrs.scene as Scene) ?? { elements: [] }));
        return path;
      },
    });
    const front = [
      "---",
      `id: ${note.id}`,
      `created: ${new Date(note.createdAt).toISOString()}`,
      `updated: ${new Date(note.updatedAt).toISOString()}`,
      ...(note.daily ? [`daily: ${note.daily}`] : []),
      "---",
      "",
    ].join("\n");
    let ink = "";
    if (note.ink && (note.ink.elements as { isDeleted?: boolean }[]).some((e) => !e.isDeleted)) {
      const path = unique(`attachments/${safeName(note.title)} page drawing`, ".excalidraw");
      files.set(path, excalidrawFile(note.ink));
      ink = `\n---\n\nDrawn on this page: ![[${path}]]\n`;
    }
    files.set(unique(base, ".md"), front + body + ink);
  }
  for (const template of store.templates()) {
    files.set(unique(`templates/${safeName(template.name)}`, ".md"), docToMarkdown(template.doc, { titleOf: () => "", drawingPath: () => "" }));
  }
  return files;
}

export function buildBackupZip(): Uint8Array {
  const zippable: Zippable = {};
  for (const [path, text] of vaultFiles()) zippable[path] = strToU8(text);
  return zipSync(zippable, { level: 6 });
}

export function downloadBytes(bytes: Uint8Array, filename: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/zip" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const backupFilename = () => `pensieve-backup-${isoDate(new Date())}.zip`;

export function downloadBackup() {
  downloadBytes(buildBackupZip(), backupFilename());
}

export async function takeSnapshot(reason: Snapshot["reason"]): Promise<void> {
  const zip = buildBackupZip();
  await addSnapshot(
    { id: newId(), createdAt: Date.now(), size: zip.length, notes: store.notes().length, zip, reason },
    store.settings().backup.keep,
  );
  await setMeta("lastSnapshotAt", Date.now());
}

/** Called periodically; takes a snapshot when one is due. */
export async function maybeAutoSnapshot(): Promise<void> {
  const settings = store.settings().backup;
  if (!settings.autoSnapshot || store.notes().length === 0) return;
  const last = (await getMeta<number>("lastSnapshotAt")) ?? 0;
  if (Date.now() - last < settings.intervalHours * 3_600_000) return;
  await takeSnapshot("auto");
  await writeFolderBackup().catch(() => undefined);
}

/**
 * Merge a backup into the vault. Newer wins per item, nothing is deleted,
 * and a snapshot is taken first so a restore can itself be undone.
 */
export async function restoreFromZip(bytes: Uint8Array): Promise<{ added: number; updated: number }> {
  let data: VaultExport;
  try {
    const files = unzipSync(bytes, { filter: (f) => f.name === VAULT_FILE || f.name === LEGACY_VAULT_FILE });
    data = JSON.parse(strFromU8(files[VAULT_FILE] ?? files[LEGACY_VAULT_FILE]));
  } catch {
    throw new Error("That file is not a Pensieve backup (no pensieve-vault.json inside).");
  }
  if ((data?.format !== "pensieve-vault" && data?.format !== "drawkey-vault") || !Array.isArray(data.items)) {
    throw new Error("That file is not a Pensieve backup.");
  }
  await takeSnapshot("before-restore");
  let added = 0;
  let updated = 0;
  for (const item of data.items) {
    if (!item || typeof item.id !== "string" || !item.kind) continue;
    const current = store.record(item.id)?.item;
    if (!current || current.deleted) {
      store.put({ ...item, deleted: false });
      added++;
    } else if (item.updatedAt > current.updatedAt) {
      store.put(item);
      updated++;
    }
  }
  return { added, updated };
}

/* ----------------------------------------------------------- backup folder */

type DirHandle = FileSystemDirectoryHandle & {
  queryPermission?: (d: { mode: "readwrite" }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: "readwrite" }) => Promise<PermissionState>;
  entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
};

export const folderBackupSupported = (): boolean => typeof window !== "undefined" && "showDirectoryPicker" in window;

export async function pickBackupFolder(): Promise<string> {
  const picker = (window as unknown as { showDirectoryPicker: (o: object) => Promise<DirHandle> }).showDirectoryPicker;
  const handle = await picker({ id: "pensieve-backup", mode: "readwrite" });
  await setMeta("backupDir", handle);
  await writeFolderBackup(true);
  return handle.name;
}

export async function backupFolderState(): Promise<{ name: string; permission: PermissionState } | null> {
  const handle = await getMeta<DirHandle>("backupDir");
  if (!handle) return null;
  const permission = (await handle.queryPermission?.({ mode: "readwrite" })) ?? "prompt";
  return { name: handle.name, permission };
}

export async function forgetBackupFolder(): Promise<void> {
  await setMeta("backupDir", undefined);
}

async function writeFile(dir: FileSystemDirectoryHandle, path: string, data: string | Uint8Array) {
  const parts = path.split("/");
  let current = dir;
  for (const part of parts.slice(0, -1)) current = await current.getDirectoryHandle(part, { create: true });
  const file = await current.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await file.createWritable();
  await writable.write(data as FileSystemWriteChunkType);
  await writable.close();
}

/** Remove files in the mirror that no longer correspond to a note. */
async function prune(dir: DirHandle, keep: Set<string>, prefix = ""): Promise<void> {
  if (!dir.entries) return;
  for await (const [name, handle] of dir.entries()) {
    const path = prefix + name;
    if (handle.kind === "directory") {
      await prune(handle as DirHandle, keep, path + "/");
    } else if (!keep.has(path) && /\.(md|excalidraw|json)$/.test(name)) {
      await dir.removeEntry(name);
    }
  }
}

/**
 * Write a dated zip and refresh the markdown mirror. `interactive` may ask
 * for permission (needs a user gesture); background runs only write when it
 * is already granted.
 */
export async function writeFolderBackup(interactive = false): Promise<"written" | "no-folder" | "needs-permission"> {
  const handle = await getMeta<DirHandle>("backupDir");
  if (!handle) return "no-folder";
  let permission = (await handle.queryPermission?.({ mode: "readwrite" })) ?? "granted";
  if (permission !== "granted" && interactive) permission = (await handle.requestPermission?.({ mode: "readwrite" })) ?? "denied";
  if (permission !== "granted") return "needs-permission";

  await writeFile(handle, `zips/${backupFilename()}`, buildBackupZip());
  const mirror = (await handle.getDirectoryHandle("vault", { create: true })) as DirHandle;
  const files = vaultFiles();
  for (const [path, text] of files) await writeFile(mirror, path, text);
  await prune(mirror, new Set(files.keys()));
  await setMeta("lastFolderBackupAt", Date.now());
  return "written";
}

/** Import loose markdown files as new notes (plain paragraphs, headings, lists). */
export function markdownToDoc(markdown: string): JSONContent {
  const content: JSONContent[] = [];
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, "");
  for (const line of body.split(/\r?\n/)) {
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    const taskLine = /^\s*[-*] \[( |x)\] (.*)$/i.exec(line);
    const bullet = /^\s*[-*+] (.*)$/.exec(line);
    const text = (t: string) => (t ? [{ type: "text", text: t }] : undefined);
    const embed = /^\s*!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)\s*$/.exec(line);
    if (embed) {
      const target = detectEmbed(embed[2]);
      if (target.kind === "image") content.push({ type: "image", attrs: { src: embed[2], alt: embed[1] || null } });
      else content.push({ type: "embed", attrs: { url: embed[2], kind: target.kind, provider: target.provider, title: embed[1] || null, image: target.thumbnail ?? null, status: "loading" } });
      continue;
    }
    if (heading) content.push({ type: "heading", attrs: { level: heading[1].length }, content: text(heading[2]) });
    else if (taskLine) {
      const last = content[content.length - 1];
      const item = { type: "taskItem", attrs: { checked: taskLine[1] !== " " }, content: [{ type: "paragraph", content: text(taskLine[2]) }] };
      if (last?.type === "taskList") last.content!.push(item);
      else content.push({ type: "taskList", content: [item] });
    } else if (bullet) {
      const last = content[content.length - 1];
      const item = { type: "listItem", content: [{ type: "paragraph", content: text(bullet[1]) }] };
      if (last?.type === "bulletList") last.content!.push(item);
      else content.push({ type: "bulletList", content: [item] });
    } else if (line.trim() === "---") content.push({ type: "horizontalRule" });
    else content.push({ type: "paragraph", content: text(line) });
  }
  // Collapse runs of empty paragraphs.
  const out = content.filter((n, i) => !(n.type === "paragraph" && !n.content && content[i - 1]?.type === "paragraph" && !content[i - 1].content));
  return { type: "doc", content: out.length ? out : [{ type: "paragraph" }] };
}

export function importMarkdownFiles(files: { name: string; text: string }[], folderId: string | null): number {
  for (const file of files) {
    const now = Date.now();
    const note: Note = {
      id: newId(),
      kind: "note",
      type: "canvas",
      title: file.name.replace(/\.md$/i, ""),
      folderId,
      scene: pageScene(markdownToDoc(file.text)),
      createdAt: now,
      updatedAt: now,
    };
    store.put(note);
  }
  return files.length;
}
