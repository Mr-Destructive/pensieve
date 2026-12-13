import type { StoredItem } from "./localdb";
import { newId, type Item, type Note } from "./model";

/**
 * Decide what happens when a server version meets the local copy.
 *
 * Pure, so the rules can be tested without a server. The rules:
 *
 *  - No local edits pending: the server version wins. Nothing to decide.
 *  - Local edits pending, and the server has moved on:
 *      notes     -> keep both. The server copy takes the note's place and the
 *                   local edits become a "conflict copy" note beside it. Two
 *                   devices editing the same text offline cannot be merged
 *                   safely, and dropping either side would lose writing.
 *                   Exception: a local note that was never edited (e.g. a
 *                   daily note created from a template on both devices) is
 *                   simply replaced.
 *      the rest  -> newest edit wins (folders, templates, settings are small
 *                   and a duplicate folder would be worse than either).
 */

export type Remote = { item: Item; seq: number };

const sameContent = (a: Item, b: Item): boolean => {
  const strip = ({ updatedAt: _u, ...rest }: Item) => rest;
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
};

export function reconcile(local: StoredItem | undefined, remote: Remote, deviceLabel = "this device"): StoredItem[] {
  const accept: StoredItem = { id: remote.item.id, item: remote.item, seq: remote.seq, dirty: false };

  if (!local || !local.dirty) return [accept];
  if (local.seq === remote.seq) return [local]; // our own write echoing back
  if (sameContent(local.item, remote.item)) return [accept];

  // Local tombstone vs remote edit: the edit is newer information. Keep it.
  if (local.item.deleted && !remote.item.deleted) return [accept];
  // Remote tombstone vs local edit: keep the local edit alive, rebased.
  if (remote.item.deleted && !local.item.deleted) {
    return [{ ...local, seq: remote.seq, dirty: true }];
  }

  if (local.item.kind === "note" && remote.item.kind === "note") {
    const mine = local.item as Note;
    if (mine.createdAt === mine.updatedAt) return [accept];
    const copy: Note = {
      ...mine,
      id: newId(),
      title: `${mine.title || "Untitled"} (conflict, ${deviceLabel})`,
      daily: undefined,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    return [accept, { id: copy.id, item: copy, seq: 0, dirty: true }];
  }

  if (local.item.updatedAt >= remote.item.updatedAt) {
    return [{ ...local, seq: remote.seq, dirty: true }];
  }
  return [accept];
}
