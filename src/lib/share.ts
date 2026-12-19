import { strFromU8, strToU8, unzlibSync, zlibSync } from "fflate";
import type { JSONContent } from "@tiptap/core";
import type { Sealed } from "../crypto/vault";
import { api, type ShareAuth } from "./api";
import type { Note, NoteShare, Scene } from "./model";
import { currentSession } from "./session";
import { store } from "./store";

/**
 * Sharing a note: an encrypted copy anyone with the link can open. No account
 * needed to share.
 *
 *   link = https://<host>/s/<id>#<secret>
 *
 * - The secret is 32 random bytes in the URL #fragment. Browsers never send
 *   the fragment to a server, so the Worker (and Turso) only ever see
 *   ciphertext -- same as your private notes.
 * - Changing or stopping a share needs its manage key, kept in this note
 *   (inside your encrypted vault). The server keeps only a hash of it.
 * - With a password, the key also needs PBKDF2(password): someone holding
 *   only the link can't open it, and someone holding only the database
 *   can't either (they'd need the link's secret *and* the password).
 * - The shared copy is a snapshot that is re-published as you edit. Links
 *   to your other notes are turned into plain text, so a share never
 *   points into the rest of your vault.
 * - Turning sharing off deletes the copy from the server. Anyone who already
 *   opened it may of course have kept what they saw.
 */

const ITERATIONS = 310_000;
const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  // Chunked: spreading megabytes into fromCharCode would overflow the stack.
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export const fromB64url = (text: string): Uint8Array => {
  const s = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const buf = (u: Uint8Array) => u as unknown as BufferSource;

/** Share key = HKDF(secret [|| PBKDF2(password)]). Returns raw key bytes. */
export async function deriveShareKey(secret: Uint8Array, password?: string, kdf?: { salt: string; iterations: number }): Promise<Uint8Array> {
  let ikm = secret;
  if (password && kdf) {
    const pw = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
    const stretched = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: buf(fromB64url(kdf.salt)), iterations: kdf.iterations }, pw, 256));
    ikm = new Uint8Array([...secret, ...stretched]);
  }
  const base = await crypto.subtle.importKey("raw", buf(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: buf(new Uint8Array(32)), info: enc.encode("pensieve/share/v1") }, base, 256));
}

const aesKey = (raw: Uint8Array, usage: KeyUsage) => crypto.subtle.importKey("raw", buf(raw), "AES-GCM", false, [usage]);

export type SharedNote = { v: 1; title: string; scene: Scene; daily?: string; updatedAt: number };

export async function seal(raw: Uint8Array, id: string, value: SharedNote): Promise<Sealed> {
  const iv = random(12);
  const plain = zlibSync(strToU8(JSON.stringify(value)), { level: 6 });
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: enc.encode(`share:${id}`) }, await aesKey(raw, "encrypt"), buf(plain));
  return { iv: b64url(iv), data: b64url(new Uint8Array(data)) };
}

export async function openSealed(raw: Uint8Array, id: string, sealed: Sealed): Promise<SharedNote> {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: buf(fromB64url(sealed.iv)), additionalData: enc.encode(`share:${id}`) },
    await aesKey(raw, "decrypt"),
    buf(fromB64url(sealed.data)),
  );
  return JSON.parse(strFromU8(unzlibSync(new Uint8Array(plain)))) as SharedNote;
}

/** [[Links]] to private notes become plain text in the shared copy. */
function unlinkDoc(node: JSONContent): JSONContent {
  if (node.type === "wikiLink") return { type: "text", text: String(node.attrs?.label ?? "") || "link" };
  return node.content ? { ...node, content: node.content.map(unlinkDoc).filter((n) => n.type !== "text" || n.text) } : node;
}

export function shareSnapshot(note: Note): SharedNote {
  const scene = note.scene ?? { elements: [] };
  const elements = (scene.elements as { customData?: { doc?: JSONContent } }[]).map((e) =>
    e.customData?.doc ? { ...e, customData: { ...e.customData, doc: unlinkDoc(e.customData.doc) } } : e,
  );
  return { v: 1, title: note.title || "Untitled", scene: { ...scene, elements }, daily: note.daily, updatedAt: note.updatedAt };
}

export const shareLink = (share: NoteShare) => `${location.origin}/s/${share.id}#${share.secret}`;

/** How this vault proves it may change a share. Shares from before anonymous sharing use the account. */
function shareAuth(share: NoteShare): ShareAuth {
  if (share.manage) return { manage: share.manage };
  const s = currentSession();
  if (s?.mode !== "synced") throw new Error("This link was made from an account: sign in (Settings → Account) to change it.");
  return { token: s.token };
}

/** Start sharing (or change the password). Returns the link. */
export async function shareNote(noteId: string, password?: string): Promise<string> {
  const note = store.get<Note>(noteId);
  if (!note) throw new Error("Note not found.");
  const id = note.share?.id ?? b64url(random(16));
  const secret = note.share?.secret ?? b64url(random(32));
  // A brand-new share gets a manage key; an older account share keeps its account auth.
  const manage = note.share?.manage ?? (note.share ? undefined : b64url(random(32)));
  const auth: ShareAuth = manage ? { manage } : shareAuth(note.share!);
  const kdf = password ? { salt: b64url(random(16)), iterations: ITERATIONS } : undefined;
  const raw = await deriveShareKey(fromB64url(secret), password, kdf);
  await api.putShare(id, await seal(raw, id, shareSnapshot(note)), kdf ?? null, auth);
  const share: NoteShare = {
    id,
    secret,
    key: b64url(raw),
    kdf,
    createdAt: note.share?.createdAt ?? Date.now(),
    ...(manage ? { manage } : {}),
  };
  store.update<Note>(noteId, { share });
  return shareLink(share);
}

export async function stopSharing(noteId: string): Promise<void> {
  const note = store.get<Note>(noteId);
  if (!note?.share) return;
  await api.deleteShare(note.share.id, shareAuth(note.share));
  store.update<Note>(noteId, { share: undefined });
}

/* Keep shared copies current as you edit: re-publish a few seconds after the last change. */
const pending = new Map<string, number>();
const published = new Map<string, number>();

export function scheduleShareRefresh(note: Note) {
  if (!note.share) return;
  if ((published.get(note.id) ?? 0) >= note.updatedAt) return;
  window.clearTimeout(pending.get(note.id));
  pending.set(
    note.id,
    window.setTimeout(async () => {
      pending.delete(note.id);
      const latest = store.get<Note>(note.id);
      if (!latest?.share) return;
      try {
        await api.putShare(latest.share.id, await seal(fromB64url(latest.share.key), latest.share.id, shareSnapshot(latest)), latest.share.kdf ?? null, shareAuth(latest.share));
        published.set(latest.id, latest.updatedAt);
      } catch {
        /* offline: the next edit tries again */
      }
    }, 3000),
  );
}

/** Open a share link (the viewer page). */
export async function loadShare(id: string, secret: string, password?: string): Promise<{ note: SharedNote } | { needsPassword: true }> {
  const res = await api.getShare(id);
  if (res.kdf && !password) return { needsPassword: true };
  const raw = await deriveShareKey(fromB64url(secret), password, res.kdf ?? undefined);
  try {
    return { note: await openSealed(raw, id, res.data) };
  } catch {
    throw new Error(res.kdf ? "Wrong password." : "This link is incomplete or damaged (the part after # is missing or wrong).");
  }
}
