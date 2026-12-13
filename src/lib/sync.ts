import { useSyncExternalStore } from "react";
import { decryptItem, encryptItem } from "../crypto/vault";
import { ApiError, api, isOffline } from "./api";
import { getMeta, setMeta, type StoredItem } from "./localdb";
import type { Item } from "./model";
import { reconcile } from "./reconcile";
import { store } from "./store";

/**
 * Background sync between the device vault and the server.
 *
 * Pull first (so local edits are rebased onto the latest server state), then
 * push whatever is dirty. Runs on start, shortly after every edit, when the
 * tab regains focus or the network returns, and on a slow timer.
 */

export type SyncStatus =
  | { state: "local" }
  | { state: "idle"; lastSyncedAt: number | null }
  | { state: "syncing" }
  | { state: "offline" }
  | { state: "error"; message: string };

const PUSH_DEBOUNCE_MS = 1500;
const POLL_MS = 30_000;
const PUSH_BATCH = 40;
/** Keep each push request well under typical body limits. */
const PUSH_BATCH_BYTES = 6 * 1024 * 1024;

type Credentials = { token: string; vaultKey: CryptoKey };

class SyncEngine {
  private creds: Credentials | null = null;
  private status: SyncStatus = { state: "local" };
  private listeners = new Set<() => void>();
  private running = false;
  private again = false;
  private timer: number | undefined;
  private poll: number | undefined;
  private unsubscribe: (() => void) | null = null;
  onUnauthorized: (() => void) | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getStatus = () => this.status;

  private set(status: SyncStatus) {
    this.status = status;
    for (const l of this.listeners) l();
  }

  start(creds: Credentials) {
    this.stop();
    this.creds = creds;
    this.set({ state: "idle", lastSyncedAt: null });
    this.unsubscribe = store.onLocalChange(() => this.schedule());
    window.addEventListener("online", this.kick);
    window.addEventListener("focus", this.kick);
    this.poll = window.setInterval(this.kick, POLL_MS);
    void this.syncNow();
  }

  stop() {
    this.creds = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    window.removeEventListener("online", this.kick);
    window.removeEventListener("focus", this.kick);
    window.clearInterval(this.poll);
    window.clearTimeout(this.timer);
    this.set({ state: "local" });
  }

  private kick = () => void this.syncNow();

  schedule() {
    if (!this.creds) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(this.kick, PUSH_DEBOUNCE_MS);
  }

  async syncNow(): Promise<void> {
    if (!this.creds) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.set({ state: "syncing" });
    try {
      await store.flush();
      await this.pull(this.creds);
      await this.push(this.creds);
      this.set({ state: "idle", lastSyncedAt: Date.now() });
    } catch (error) {
      if (isOffline(error)) this.set({ state: "offline" });
      else if (error instanceof ApiError && error.status === 401) {
        this.set({ state: "error", message: "Signed out on the server." });
        this.onUnauthorized?.();
      } else this.set({ state: "error", message: error instanceof Error ? error.message : "Sync failed." });
    } finally {
      this.running = false;
      if (this.again && this.creds) {
        this.again = false;
        void this.syncNow();
      }
    }
  }

  private async pull({ token, vaultKey }: Credentials) {
    let cursor = (await getMeta<number>("cursor")) ?? 0;
    for (;;) {
      const page = await api.pull(token, cursor);
      const updates: StoredItem[] = [];
      for (const remote of page.items) {
        let item: Item;
        try {
          item = await decryptItem<Item>(vaultKey, remote.id, remote.kind, remote.blob);
        } catch {
          // Undecryptable (tampered, or written by a newer format). Skip it
          // rather than wedge sync for everything else.
          console.warn("Skipping undecryptable item", remote.id);
          continue;
        }
        const local = updates.find((u) => u.id === remote.id) ?? store.record(remote.id);
        updates.push(...reconcile(local, { item, seq: remote.seq }, deviceLabel()));
      }
      store.applyRecords(updates);
      cursor = page.cursor;
      await setMeta("cursor", cursor);
      if (!page.more) break;
    }
  }

  private async push({ token, vaultKey }: Credentials) {
    // A few rounds at most: conflicts resolved in round N push in round N+1.
    for (let round = 0; round < 4; round++) {
      const dirty = store.allRecords().filter((r) => r.dirty);
      if (dirty.length === 0) return;

      const batch: { record: StoredItem; blob: string }[] = [];
      let bytes = 0;
      for (const record of dirty) {
        const blob = await encryptItem(vaultKey, record.id, record.item.kind, record.item);
        if (batch.length > 0 && (batch.length >= PUSH_BATCH || bytes + blob.length > PUSH_BATCH_BYTES)) break;
        batch.push({ record, blob });
        bytes += blob.length;
      }

      const { results } = await api.push(
        token,
        batch.map(({ record, blob }) => ({
          id: record.id,
          kind: record.item.kind,
          blob,
          deleted: !!record.item.deleted,
          baseSeq: record.seq,
        })),
      );

      const updates: StoredItem[] = [];
      for (const result of results) {
        const sent = batch.find((b) => b.record.id === result.id)!.record;
        const now = store.record(result.id) ?? sent;
        if (result.status === "ok") {
          // Edited again while the request was in flight: stay dirty, rebased.
          const changedSince = now.item.updatedAt !== sent.item.updatedAt;
          updates.push({ ...now, seq: result.seq, dirty: changedSince });
        } else if (result.current) {
          const item = await decryptItem<Item>(vaultKey, result.id, result.current.kind, result.current.blob);
          updates.push(...reconcile(now, { item, seq: result.current.seq }, deviceLabel()));
        } else {
          // The server has no copy at all (e.g. a reset database): recreate it.
          updates.push({ ...now, seq: 0, dirty: true });
        }
      }
      store.applyRecords(updates);
    }
  }
}

const deviceLabel = () => {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return "phone";
  if (/iPhone|iPad/.test(ua)) return "iOS";
  return "desktop";
};

export const sync = new SyncEngine();

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(sync.subscribe, sync.getStatus);
}
