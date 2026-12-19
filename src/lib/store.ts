import { useSyncExternalStore } from "react";
import { deleteItems, loadAll, putItems, type StoredItem } from "./localdb";
import {
  SETTINGS_ID,
  defaultSettings,
  type Folder,
  type Item,
  type ItemKind,
  type Note,
  type Settings,
  type Template,
} from "./model";

/**
 * In-memory view of the vault, mirrored to IndexedDB.
 *
 * The whole vault lives in memory: personal note collections are small enough
 * (thousands of notes is a few MB) that this is simpler and faster than
 * paging, and it makes search, backlinks and the folder tree plain array work.
 */

type Listener = () => void;

const PERSIST_DEBOUNCE_MS = 250;

class VaultStore {
  private records = new Map<string, StoredItem>();
  private listeners = new Set<Listener>();
  private localListeners = new Set<Listener>();
  private pendingPersist = new Set<string>();
  private persistTimer: number | undefined;
  private version = 0;
  loaded = false;
  /** Set once the page starts unloading: from then on every write is immediate. */
  unloading = false;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  /** Fires after any *local* edit; the sync engine listens to push. */
  onLocalChange(listener: Listener): () => void {
    this.localListeners.add(listener);
    return () => this.localListeners.delete(listener);
  }

  private emit() {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  async load(): Promise<void> {
    const all = await loadAll();
    this.records = new Map(all.map((r) => [r.id, r]));
    this.loaded = true;
    this.emit();
  }

  reset() {
    this.records.clear();
    this.pendingPersist.clear();
    this.emit();
  }

  record(id: string): StoredItem | undefined {
    return this.records.get(id);
  }

  allRecords(): StoredItem[] {
    return [...this.records.values()];
  }

  get<T extends Item = Item>(id: string): T | undefined {
    const r = this.records.get(id);
    return r && !r.item.deleted ? (r.item as T) : undefined;
  }

  list<K extends ItemKind>(kind: K): Extract<Item, { kind: K }>[] {
    const out: Extract<Item, { kind: K }>[] = [];
    for (const r of this.records.values()) {
      if (r.item.kind === kind && !r.item.deleted) out.push(r.item as Extract<Item, { kind: K }>);
    }
    return out;
  }

  notes = (): Note[] => this.list("note");
  folders = (): Folder[] => this.list("folder");
  templates = (): Template[] => this.list("template");

  settings(): Settings {
    const stored = this.get<Settings>(SETTINGS_ID);
    const defaults = defaultSettings();
    if (!stored) return defaults;
    // Merge so settings saved by an older build pick up new keys.
    return {
      ...defaults,
      ...stored,
      daily: { ...defaults.daily, ...stored.daily },
      backup: { ...defaults.backup, ...stored.backup },
    };
  }

  /** A local edit: stamped, marked dirty, persisted and queued for sync. */
  put<T extends Item>(item: T, options: { pristine?: boolean } = {}): T {
    const prev = this.records.get(item.id);
    const now = Date.now();
    // `pristine` marks a freshly generated item (createdAt === updatedAt) that
    // the user has not touched yet; see reconcile().
    const next = { ...item, updatedAt: now, ...(options.pristine ? { createdAt: now } : {}) } as T;
    this.records.set(item.id, { id: item.id, item: next, seq: prev?.seq ?? 0, dirty: true });
    this.schedulePersist(item.id);
    this.emit();
    for (const listener of this.localListeners) listener();
    return next;
  }

  update<T extends Item>(id: string, patch: Partial<T>): T | undefined {
    const current = this.get<T>(id);
    if (!current) return undefined;
    return this.put({ ...current, ...patch, id } as T);
  }

  remove(id: string) {
    const current = this.records.get(id)?.item;
    if (!current || current.deleted) return;
    this.put({ ...current, deleted: true });
  }

  /** Forget items on this device only (no tombstone, nothing is synced). */
  dropLocal(ids: string[]) {
    for (const id of ids) {
      this.records.delete(id);
      this.pendingPersist.delete(id);
    }
    void deleteItems(ids);
    this.emit();
  }

  /** Writes from sync. Not stamped and not re-queued. */
  applyRecords(records: StoredItem[]) {
    if (records.length === 0) return;
    for (const r of records) {
      this.records.set(r.id, r);
      this.pendingPersist.add(r.id);
    }
    void this.flush();
    this.emit();
  }

  /** Mark every item dirty and unsynced: used when a local vault joins an account. */
  markAllForUpload() {
    for (const r of this.records.values()) {
      r.seq = 0;
      r.dirty = true;
      this.pendingPersist.add(r.id);
    }
    void this.flush();
  }

  dirtyCount(): number {
    let n = 0;
    for (const r of this.records.values()) if (r.dirty) n++;
    return n;
  }

  private schedulePersist(id: string) {
    this.pendingPersist.add(id);
    // Hidden or closing tab: write now, a timer may never fire.
    if (this.unloading || (typeof document !== "undefined" && document.visibilityState === "hidden")) {
      void this.flush();
      return;
    }
    window.clearTimeout(this.persistTimer);
    this.persistTimer = window.setTimeout(() => void this.flush(), PERSIST_DEBOUNCE_MS);
  }

  async flush(): Promise<void> {
    window.clearTimeout(this.persistTimer);
    const ids = [...this.pendingPersist];
    this.pendingPersist.clear();
    const records = ids.map((id) => this.records.get(id)).filter((r): r is StoredItem => !!r);
    await putItems(records);
  }
}

export const store = new VaultStore();

if (typeof window !== "undefined") {
  // Capture phase on window runs before other pagehide listeners, so edits
  // handed over by them (e.g. the canvas flushing its last keystrokes) are
  // written immediately instead of waiting on a timer that will never fire.
  window.addEventListener("pagehide", () => {
    store.unloading = true;
    void store.flush();
  }, { capture: true });
  window.addEventListener("pageshow", () => (store.unloading = false));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void store.flush();
  });
}

/** Re-render on any vault change. Components derive what they need. */
export function useVaultVersion(): number {
  return useSyncExternalStore(store.subscribe, store.getVersion);
}
