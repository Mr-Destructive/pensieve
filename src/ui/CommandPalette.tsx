import { useEffect, useMemo, useRef, useState } from "react";
import type { Note } from "../lib/model";
import { navigate, notePath } from "../lib/router";
import { store } from "../lib/store";
import { fuzzyScore, searchNotes } from "../lib/text";
import { createNote, createTemplate, openToday } from "./actions";
import { Icon, type IconName } from "./icons";
import { noteIcon } from "./Sidebar";

/**
 * Ctrl/⌘+K: jump to any note by title, search inside notes, or run a
 * command (prefix with ">"). Also creates a note from whatever you typed.
 */

type Entry = { id: string; icon: IconName; label: string; detail?: string; run: () => void };

const commands = (): Entry[] => [
  { id: "c:today", icon: "sun", label: "Open today's daily note", detail: "Ctrl+Shift+D", run: openToday },
  { id: "c:page", icon: "file", label: "New note", detail: "Ctrl+Alt+N", run: () => createNote() },
  { id: "c:canvas", icon: "pen", label: "New sketch (blank canvas, pen ready)", run: () => createNote({ type: "sketch" }) },
  { id: "c:template", icon: "template", label: "New template", run: createTemplate },
  ...store.templates().map<Entry>((t) => ({ id: `c:tpl:${t.id}`, icon: "template", label: `New note from “${t.name}”`, run: () => createNote({ templateId: t.id, title: "" }) })),
  { id: "c:settings", icon: "settings", label: "Settings", run: () => navigate("/settings") },
  { id: "c:backup", icon: "download", label: "Backups", run: () => navigate("/settings/backup") },
  { id: "c:home", icon: "home", label: "Home", run: () => navigate("/") },
];

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const entries = useMemo<Entry[]>(() => {
    const q = query.trim();
    if (q.startsWith(">")) {
      const cq = q.slice(1).trim();
      return commands()
        .map((c) => ({ c, s: fuzzyScore(c.label, cq) }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.c);
    }
    const notes = store.notes();
    const open = (n: Note): Entry => ({ id: n.id, icon: noteIcon(n), label: n.title || "Untitled", run: () => navigate(notePath(n.id)) });
    if (!q) {
      const recent = [...notes].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8).map(open);
      return [...recent, ...commands().slice(0, 3)];
    }
    const byTitle = notes
      .map((n) => ({ n, s: fuzzyScore(n.title || "Untitled", q) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s || b.n.updatedAt - a.n.updatedAt)
      .slice(0, 8)
      .map((x) => open(x.n));
    const seen = new Set(byTitle.map((e) => e.id));
    const byText = searchNotes(notes, q, 12)
      .filter((h) => !seen.has(h.note.id))
      .map((h) => ({ ...open(h.note), detail: h.snippet }));
    const cmds = commands()
      .map((c) => ({ c, s: fuzzyScore(c.label, q) }))
      .filter((x) => x.s > 3)
      .slice(0, 3)
      .map((x) => x.c);
    return [
      ...byTitle,
      ...byText,
      ...cmds,
      { id: "c:create", icon: "plus", label: `Create note “${q}”`, run: () => createNote({ title: q }) },
    ];
  }, [query]);

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const run = (entry: Entry | undefined) => {
    if (!entry) return;
    onClose();
    entry.run();
  };

  return (
    <div className="modal-scrim palette-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search and commands">
        <div className="palette-input">
          <Icon name="search" size={17} />
          <input
            autoFocus
            value={query}
            placeholder="Search notes, or type > for commands"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (e.preventDefault(), setIndex((i) => Math.min(i + 1, entries.length - 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((i) => Math.max(i - 1, 0)));
              else if (e.key === "Enter") (e.preventDefault(), run(entries[index]));
              else if (e.key === "Escape") onClose();
            }}
          />
          <kbd>esc</kbd>
        </div>
        <div className="palette-list" ref={listRef} role="listbox">
          {!query && <div className="palette-section">Recent</div>}
          {entries.map((entry, i) => (
            <button
              key={entry.id}
              type="button"
              role="option"
              aria-selected={i === index}
              className={`palette-item ${i === index ? "is-active" : ""}`}
              onMouseMove={() => setIndex(i)}
              onClick={() => run(entry)}
            >
              <Icon name={entry.icon} size={16} />
              <span className="palette-label">{entry.label}</span>
              {entry.detail && <span className="palette-detail">{entry.detail}</span>}
            </button>
          ))}
          {entries.length === 0 && <div className="palette-empty">Nothing found</div>}
        </div>
      </div>
    </div>
  );
}
