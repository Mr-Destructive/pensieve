import { describe, expect, it } from "vitest";
import { reconcile } from "../src/lib/reconcile";
import type { StoredItem } from "../src/lib/localdb";
import type { Folder, Note } from "../src/lib/model";

const note = (patch: Partial<Note> = {}): Note => ({
  id: "n1",
  kind: "note",
  type: "doc",
  title: "Draft",
  folderId: null,
  doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "v1" }] }] },
  createdAt: 1,
  updatedAt: 2,
  ...patch,
});
const stored = (item: Note | Folder, seq: number, dirty: boolean): StoredItem => ({ id: item.id, item, seq, dirty });
const text = (t: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] });

describe("reconcile", () => {
  it("takes the server version when nothing is pending locally", () => {
    const out = reconcile(stored(note(), 3, false), { item: note({ title: "Server", updatedAt: 9 }), seq: 5 });
    expect(out).toEqual([{ id: "n1", item: note({ title: "Server", updatedAt: 9 }), seq: 5, dirty: false }]);
  });

  it("keeps both sides when the same note was edited on two devices", () => {
    const local = stored(note({ doc: text("mine"), updatedAt: 10 }), 3, true);
    const out = reconcile(local, { item: note({ doc: text("theirs"), updatedAt: 11 }), seq: 6 }, "phone");
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: "n1", seq: 6, dirty: false });
    expect((out[0].item as Note).doc).toEqual(text("theirs"));
    expect(out[1].id).not.toBe("n1");
    expect(out[1]).toMatchObject({ seq: 0, dirty: true });
    expect((out[1].item as Note).title).toBe("Draft (conflict, phone)");
    expect((out[1].item as Note).doc).toEqual(text("mine"));
  });

  it("quietly replaces an untouched local daily note", () => {
    const local = stored(note({ id: "daily-2026-12-12", daily: "2026-12-12", createdAt: 5, updatedAt: 5 }), 0, true);
    const out = reconcile(local, { item: note({ id: "daily-2026-12-12", daily: "2026-12-12", doc: text("written elsewhere") }), seq: 4 });
    expect(out).toHaveLength(1);
    expect(out[0].dirty).toBe(false);
  });

  it("does not create a conflict when both sides are identical", () => {
    const local = stored(note({ updatedAt: 10 }), 3, true);
    const out = reconcile(local, { item: note({ updatedAt: 12 }), seq: 7 });
    expect(out).toEqual([{ id: "n1", item: note({ updatedAt: 12 }), seq: 7, dirty: false }]);
  });

  it("lets the newer edit win for folders", () => {
    const folder = (name: string, updatedAt: number): Folder => ({ id: "f1", kind: "folder", name, parentId: null, createdAt: 1, updatedAt });
    expect(reconcile(stored(folder("Local", 20), 1, true), { item: folder("Server", 10), seq: 2 })).toEqual([
      { id: "f1", item: folder("Local", 20), seq: 2, dirty: true },
    ]);
    expect(reconcile(stored(folder("Local", 5), 1, true), { item: folder("Server", 10), seq: 2 })[0]).toMatchObject({ dirty: false, seq: 2 });
  });

  it("keeps a local edit alive if the note was deleted elsewhere", () => {
    const out = reconcile(stored(note({ doc: text("still writing"), updatedAt: 10 }), 3, true), { item: note({ deleted: true }), seq: 8 });
    expect(out).toEqual([{ id: "n1", item: note({ doc: text("still writing"), updatedAt: 10 }), seq: 8, dirty: true }]);
  });
});
