import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Item } from "./model";

/**
 * The on-device vault. IndexedDB is the source of truth for the UI: the app
 * reads and writes here first and syncs in the background, which is what
 * makes it work offline and feel instant.
 *
 * Items are stored decrypted, the same trust model as Obsidian's plain files
 * on disk: the device is yours. Encryption protects the copy on the server.
 */

export type StoredItem = {
  id: string;
  item: Item;
  /** Server sequence of the version this edit is based on; 0 if never synced. */
  seq: number;
  /** Changed locally since the last successful push. */
  dirty: boolean;
};

export type Snapshot = {
  id: string;
  createdAt: number;
  size: number;
  notes: number;
  zip: Uint8Array;
  reason: "auto" | "manual" | "before-restore";
};

export type SessionRecord =
  | { mode: "local" }
  | {
      mode: "synced";
      username: string;
      token: string;
      /** Non-extractable AES key: usable from IndexedDB, never readable. */
      vaultKey: CryptoKey;
    };

interface VaultDB extends DBSchema {
  items: { key: string; value: StoredItem };
  meta: { key: string; value: unknown };
  snapshots: { key: string; value: Snapshot; indexes: { createdAt: number } };
}

let dbPromise: Promise<IDBPDatabase<VaultDB>> | null = null;

export function db(): Promise<IDBPDatabase<VaultDB>> {
  dbPromise ??= // The database name predates the rename; keep it so local vaults survive.
  openDB<VaultDB>("drawkey-vault", 1, {
    upgrade(database) {
      database.createObjectStore("items", { keyPath: "id" });
      database.createObjectStore("meta");
      const snaps = database.createObjectStore("snapshots", { keyPath: "id" });
      snaps.createIndex("createdAt", "createdAt");
    },
  });
  return dbPromise;
}

export async function loadAll(): Promise<StoredItem[]> {
  return (await db()).getAll("items");
}

export async function putItems(records: StoredItem[]): Promise<void> {
  if (records.length === 0) return;
  const tx = (await db()).transaction("items", "readwrite");
  const puts = records.map((r) => tx.store.put(r));
  // Ask for the commit now rather than when the event loop drains: during
  // page unload there may be no "later" for an uncommitted transaction.
  (tx as unknown as { commit?: () => void }).commit?.();
  await Promise.all([...puts, tx.done]);
}

/** Forget items on this device. They are not tombstoned: they never reached the server. */
export async function deleteItems(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const tx = (await db()).transaction("items", "readwrite");
  await Promise.all([...ids.map((id) => tx.store.delete(id)), tx.done]);
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get("meta", key)) as T | undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await (await db()).put("meta", value, key);
}

export async function deleteMeta(key: string): Promise<void> {
  await (await db()).delete("meta", key);
}

export async function listSnapshots(): Promise<Snapshot[]> {
  const all = await (await db()).getAllFromIndex("snapshots", "createdAt");
  return all.reverse();
}

export async function addSnapshot(snapshot: Snapshot, keep: number): Promise<void> {
  const database = await db();
  await database.put("snapshots", snapshot);
  const all = await database.getAllKeysFromIndex("snapshots", "createdAt");
  const excess = all.length - Math.max(keep, 1);
  for (let i = 0; i < excess; i++) await database.delete("snapshots", all[i]);
}

export async function getSnapshot(id: string): Promise<Snapshot | undefined> {
  return (await db()).get("snapshots", id);
}

export async function deleteSnapshot(id: string): Promise<void> {
  await (await db()).delete("snapshots", id);
}

/** Sign-out wipes the device copy. Snapshots go too: they hold plaintext. */
export async function wipeVault(): Promise<void> {
  const database = await db();
  const tx = database.transaction(["items", "meta", "snapshots"], "readwrite");
  await Promise.all([
    tx.objectStore("items").clear(),
    tx.objectStore("meta").clear(),
    tx.objectStore("snapshots").clear(),
    tx.done,
  ]);
}
