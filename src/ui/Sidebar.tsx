import { useMemo, useState } from "react";
import type { Folder, Note } from "../lib/model";
import { navigate, notePath, routeNoteId, useRoute } from "../lib/router";
import { store, useVaultVersion } from "../lib/store";
import { primaryBlockId } from "../lib/canvasNote";
import { useSession } from "../lib/session";
import { useSyncStatus } from "../lib/sync";
import { addDays, isoDate, parseIsoDate } from "../lib/daily";
import { renameNote, createFolder, createNote, deleteFolder, duplicateNote, folderDescendants, isWithin, moveFolder, openDaily, openToday, saveAsTemplate } from "./actions";
import { confirmAction, promptText, toast } from "./dialogs";
import { Icon, Logo } from "./icons";
import { contextMenuProps, openMenu, type MenuEntry } from "./menu";
import { editNoteLink } from "./linkDialog";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const EXPANDED_KEY = "drawkey:expanded";
const loadExpanded = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
};

export const noteIcon = (n: Note): "canvas" | "sun" | "file" =>
  n.daily ? "sun" : n.type !== "canvas" || primaryBlockId(n.scene) ? "file" : "canvas";

function sortNotes(notes: Note[]): Note[] {
  return notes.sort((a, b) => {
    if (a.daily && b.daily) return b.daily.localeCompare(a.daily);
    if (a.daily !== b.daily) return a.daily ? 1 : -1;
    return collator.compare(a.title || "Untitled", b.title || "Untitled");
  });
}

export function moveNoteMenu(note: Note): MenuEntry[] {
  const entries: MenuEntry[] = [{ heading: "Move to" }, { label: "No folder", icon: "home", onSelect: () => store.update<Note>(note.id, { folderId: null }), disabled: note.folderId === null }];
  const path = (f: Folder): string => {
    const parts = [f.name];
    let p = f.parentId ? store.get<Folder>(f.parentId) : undefined;
    for (let guard = 0; p && guard < 20; guard++) (parts.unshift(p.name), (p = p.parentId ? store.get<Folder>(p.parentId) : undefined));
    return parts.join(" / ");
  };
  for (const f of store.folders().sort((a, b) => collator.compare(path(a), path(b)))) {
    entries.push({ label: path(f), icon: "folder", onSelect: () => store.update<Note>(note.id, { folderId: f.id }), disabled: note.folderId === f.id });
  }
  return entries;
}

export function noteMenu(note: Note): MenuEntry[] {
  return [
    { label: note.pinned ? "Unpin" : "Pin to top", icon: "pin", onSelect: () => store.update<Note>(note.id, { pinned: !note.pinned }) },
    {
      label: "Rename",
      icon: "text",
      onSelect: async () => {
        const name = await promptText("Rename note", note.title, { confirm: "Rename" });
        if (name !== null) renameNote(note.id, name.trim());
      },
    },
    { label: "Edit link…", icon: "link", onSelect: () => void editNoteLink(note.id) },
    { label: "Move to…", icon: "folder", onSelect: () => setTimeout(() => openMenu({ x: window.innerWidth / 2 - 110, y: 120 }, moveNoteMenu(note)), 0) },
    { label: "Duplicate", icon: "copy", onSelect: () => duplicateNote(note.id) },
    { label: "Save text as template", icon: "template", onSelect: () => (saveAsTemplate(note.id), toast("Saved as a template")) },
    "separator",
    {
      label: "Delete",
      icon: "trash",
      danger: true,
      onSelect: () => {
        store.remove(note.id);
        toast(`Deleted “${note.title || "Untitled"}”`, {
          label: "Undo",
          run: () => {
            const r = store.record(note.id);
            if (r) store.put({ ...r.item, deleted: false });
          },
        });
      },
    },
  ];
}

function folderMenu(folder: Folder): MenuEntry[] {
  return [
    { label: "New note here", icon: "file", onSelect: () => createNote({ folderId: folder.id }) },
    { label: "New sketch here", icon: "pen", onSelect: () => createNote({ folderId: folder.id, type: "sketch" }) },
    {
      label: "New subfolder",
      icon: "folder",
      onSelect: async () => {
        const name = await promptText("New folder", "", { placeholder: "Folder name", confirm: "Create" });
        if (name?.trim()) createFolder(name, folder.id);
      },
    },
    {
      label: "Rename",
      icon: "text",
      onSelect: async () => {
        const name = await promptText("Rename folder", folder.name, { confirm: "Rename" });
        if (name?.trim()) store.update<Folder>(folder.id, { name: name.trim() });
      },
    },
    {
      label: "Move to top level",
      icon: "home",
      disabled: folder.parentId === null,
      onSelect: () => moveFolder(folder.id, null),
    },
    "separator",
    {
      label: "Delete folder",
      icon: "trash",
      danger: true,
      onSelect: async () => {
        const { notes, folders } = folderDescendants(folder.id);
        const ok = await confirmAction(`Delete “${folder.name}”?`, {
          body: notes.length || folders.length ? `This also deletes ${notes.length} note(s) and ${folders.length} subfolder(s) inside it.` : undefined,
          confirm: "Delete",
          danger: true,
        });
        if (ok) deleteFolder(folder.id);
      },
    },
  ];
}

function MiniCalendar() {
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const days = new Set(store.notes().filter((n) => n.daily).map((n) => n.daily!));
  const today = isoDate(new Date());
  const route = useRoute();
  const activeNoteId = routeNoteId(route);
  const activeDaily = activeNoteId ? store.get<Note>(activeNoteId)?.daily : undefined;
  const start = addDays(month, -((month.getDay() + 6) % 7)); // weeks start Monday
  const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const label = month.toLocaleDateString(undefined, { month: "long", year: "numeric" });

  return (
    <div className="calendar">
      <div className="calendar-head">
        <button type="button" className="icon-btn sm" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month">
          <Icon name="chevronLeft" size={14} />
        </button>
        <button type="button" className="calendar-label" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}>
          {label}
        </button>
        <button type="button" className="icon-btn sm" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month">
          <Icon name="chevronRight" size={14} />
        </button>
      </div>
      <div className="calendar-grid">
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <span key={i} className="calendar-dow">
            {d}
          </span>
        ))}
        {cells.map((d) => {
          const iso = isoDate(d);
          return (
            <button
              key={iso}
              type="button"
              className={[
                "calendar-day",
                d.getMonth() !== month.getMonth() && "is-outside",
                iso === today && "is-today",
                days.has(iso) && "has-note",
                iso === activeDaily && "is-active",
              ]
                .filter(Boolean)
                .join(" ")}
              onClick={() => openDaily(iso)}
              title={parseIsoDate(iso).toDateString()}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type DragData = { kind: "note" | "folder"; id: string };

export function Sidebar({ onNavigate, onCollapse, onSearch }: { onNavigate: () => void; onCollapse: () => void; onSearch: () => void }) {
  useVaultVersion();
  const route = useRoute();
  const { session } = useSession();
  const status = useSyncStatus();
  const [expanded, setExpanded] = useState(loadExpanded);
  const [showCalendar, setShowCalendar] = useState(() => localStorage.getItem("drawkey:calendar") !== "0");
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const activeId = routeNoteId(route);
  const todayActive = !!activeId && store.get<Note>(activeId)?.daily === isoDate(new Date());

  const notes = store.notes();
  const folders = store.folders();
  const byFolder = useMemo(() => {
    const map = new Map<string | null, Note[]>();
    for (const n of notes) {
      const key = n.folderId && store.get(n.folderId) ? n.folderId : null;
      map.set(key, [...(map.get(key) ?? []), n]);
    }
    for (const list of map.values()) sortNotes(list);
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes]);
  const childFolders = (parentId: string | null) =>
    folders.filter((f) => (f.parentId && store.get(f.parentId) ? f.parentId : null) === parentId).sort((a, b) => collator.compare(a.name, b.name));
  const pinned = sortNotes(notes.filter((n) => n.pinned));

  const toggle = (id: string, force?: boolean) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      const open = force ?? !next.has(id);
      if (open) next.add(id);
      else next.delete(id);
      localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]));
      return next;
    });
  };

  const go = (path: string) => {
    navigate(path);
    onNavigate();
  };

  const onDrop = (folderId: string | null) => (e: React.DragEvent) => {
    e.preventDefault();
    setDropTarget(null);
    let data: DragData;
    try {
      data = JSON.parse(e.dataTransfer.getData("application/x-drawkey"));
    } catch {
      return;
    }
    if (data.kind === "note") store.update<Note>(data.id, { folderId });
    else if (data.id !== folderId && !(folderId && isWithin(folderId, data.id))) moveFolder(data.id, folderId);
    if (folderId) toggle(folderId, true);
  };

  const dropProps = (folderId: string | null, key: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("application/x-drawkey")) return;
      e.preventDefault();
      setDropTarget(key);
    },
    onDragLeave: () => setDropTarget((t) => (t === key ? null : t)),
    onDrop: onDrop(folderId),
  });

  const dragProps = (data: DragData) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData("application/x-drawkey", JSON.stringify(data));
      e.dataTransfer.effectAllowed = "move";
    },
  });

  const noteRow = (note: Note, depth: number) => (
    <button
      key={note.id}
      type="button"
      className={`tree-row ${activeId === note.id ? "is-active" : ""}`}
      style={{ paddingLeft: 10 + depth * 14 }}
      onClick={() => go(notePath(note.id))}
      {...dragProps({ kind: "note", id: note.id })}
      {...contextMenuProps(() => noteMenu(note))}
    >
      <Icon name={noteIcon(note)} size={15} className="tree-icon" />
      <span className="tree-label">{note.title || "Untitled"}</span>
      <span
        className="tree-more"
        role="button"
        aria-label="More"
        onClick={(e) => {
          e.stopPropagation();
          openMenu((e.currentTarget as HTMLElement).getBoundingClientRect(), noteMenu(note));
        }}
      >
        <Icon name="more" size={15} />
      </span>
    </button>
  );

  const folderNode = (folder: Folder, depth: number): React.ReactNode => {
    const open = expanded.has(folder.id);
    const kids = childFolders(folder.id);
    const items = byFolder.get(folder.id) ?? [];
    return (
      <div key={folder.id}>
        <button
          type="button"
          className={`tree-row tree-folder ${dropTarget === folder.id ? "is-drop" : ""}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={() => toggle(folder.id)}
          {...dragProps({ kind: "folder", id: folder.id })}
          {...dropProps(folder.id, folder.id)}
          {...contextMenuProps(() => folderMenu(folder))}
        >
          <Icon name={open ? "chevronDown" : "chevronRight"} size={13} className="tree-chevron" />
          <Icon name="folder" size={15} className="tree-icon" />
          <span className="tree-label">{folder.name}</span>
          <span className="tree-count">{items.length || ""}</span>
          <span
            className="tree-more"
            role="button"
            aria-label="Folder actions"
            onClick={(e) => {
              e.stopPropagation();
              openMenu((e.currentTarget as HTMLElement).getBoundingClientRect(), folderMenu(folder));
            }}
          >
            <Icon name="more" size={15} />
          </span>
        </button>
        {open && (
          <div className="tree-children">
            {kids.map((f) => folderNode(f, depth + 1))}
            {items.map((n) => noteRow(n, depth + 1))}
            {kids.length === 0 && items.length === 0 && (
              <div className="tree-empty" style={{ paddingLeft: 30 + depth * 14 }}>
                Empty
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const syncLabel =
    session?.mode !== "synced"
      ? "On this device only"
      : status.state === "syncing"
        ? "Syncing…"
        : status.state === "offline"
          ? "Offline — saved locally"
          : status.state === "error"
            ? status.message
            : "Synced";

  return (
    <nav className="sidebar" aria-label="Notes">
      <div className="sidebar-head">
        <button type="button" className="vault-name" onClick={() => go("/")}>
          <Logo size={22} />
          <span>{session?.mode === "synced" ? session.username : "Pensieve"}</span>
        </button>
        <button
          type="button"
          className={`sync-dot sync--${session?.mode === "synced" ? status.state : "local"}`}
          title={syncLabel}
          aria-label={syncLabel}
          onClick={() => go("/settings/account")}
        >
          <Icon name={session?.mode !== "synced" ? "device" : status.state === "offline" || status.state === "error" ? "cloudOff" : "cloud"} size={16} />
        </button>
        <button type="button" className="icon-btn" onClick={onCollapse} aria-label="Hide sidebar">
          <Icon name="sidebar" size={17} />
        </button>
      </div>

      <button type="button" className="search-btn" onClick={onSearch}>
        <Icon name="search" size={15} />
        <span>Search</span>
        <kbd>⌘K</kbd>
      </button>

      <div className="nav">
        <button type="button" className={`nav-row ${todayActive ? "is-active" : ""}`} onClick={() => (openToday(), onNavigate())}>
          <Icon name="sun" size={16} />
          <span>Today</span>
          <span className="nav-meta">{new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
        </button>
        <button type="button" className="nav-row" onClick={() => (createNote(), onNavigate())}>
          <Icon name="filePlus" size={16} />
          <span>New note</span>
          <kbd className="nav-kbd">Alt N</kbd>
        </button>
        <button type="button" className="nav-row" onClick={() => (createNote({ type: "sketch" }), onNavigate())}>
          <Icon name="sketch" size={16} />
          <span>New sketch</span>
        </button>
      </div>

      <div className="sidebar-scroll">
        {pinned.length > 0 && (
          <section>
            <h3 className="section-title">Pinned</h3>
            {pinned.map((n) => noteRow(n, 0))}
          </section>
        )}

        <section>
          <h3 className="section-title">
            <button
              type="button"
              className="section-toggle"
              onClick={() => {
                setShowCalendar((s) => {
                  localStorage.setItem("drawkey:calendar", s ? "0" : "1");
                  return !s;
                });
              }}
            >
              <Icon name={showCalendar ? "chevronDown" : "chevronRight"} size={12} /> Daily notes
            </button>
          </h3>
          {showCalendar && <MiniCalendar />}
        </section>

        <section {...dropProps(null, "root")} className={dropTarget === "root" ? "is-drop-root" : ""}>
          <h3 className="section-title">
            Notes
            <span className="section-actions">
              <button type="button" className="icon-btn sm" aria-label="New note" title="New note" onClick={() => (createNote(), onNavigate())}>
                <Icon name="filePlus" size={14} />
              </button>
              <button
                type="button"
                className="icon-btn sm"
                aria-label="New folder"
                title="New folder"
                onClick={async () => {
                  const name = await promptText("New folder", "", { placeholder: "Folder name", confirm: "Create" });
                  if (name?.trim()) createFolder(name);
                }}
              >
                <Icon name="folderPlus" size={14} />
              </button>
            </span>
          </h3>
          {childFolders(null).map((f) => folderNode(f, 0))}
          {(byFolder.get(null) ?? []).map((n) => noteRow(n, 0))}
          {notes.length === 0 && folders.length === 0 && <p className="tree-empty">No notes yet.</p>}
        </section>
      </div>

      <div className="sidebar-foot">
        <button type="button" className={route.name === "template" || (route.name === "settings" && route.tab === "templates") ? "is-active" : ""} onClick={() => go("/settings/templates")}>
          <Icon name="template" size={16} />
          Templates
        </button>
        <button type="button" className={route.name === "settings" && route.tab !== "templates" ? "is-active" : ""} onClick={() => go("/settings")}>
          <Icon name="settings" size={16} />
          Settings
        </button>
      </div>
    </nav>
  );
}
