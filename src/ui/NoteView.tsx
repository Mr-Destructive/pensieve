import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import type { Folder, Note, Template } from "../lib/model";
import { navigate, notePath } from "../lib/router";
import { store, useVaultVersion } from "../lib/store";
import { useTheme } from "../lib/theme";
import { addDays, isoDate, parseIsoDate } from "../lib/daily";
import { noteText, outgoingLinks } from "../lib/text";
import { setWriting, toggleFocusMode, useFocusMode } from "../lib/focus";
import { downloadBytes, noteMarkdown } from "../lib/backup";
import { freshNotes, migrateDocNote, primaryBlockId, sketchNotes } from "../lib/canvasNote";
import type { CanvasHandle } from "../canvas/CanvasEditor";
import { DocEditor, Toolbar } from "./DocEditor";
import { openDaily, renameNote } from "./actions";
import { autoSlug } from "../lib/links";
import { copyNoteLink, editNoteLink } from "./linkDialog";
import { AppearancePicker } from "./AppearancePicker";
import { ShareDialog } from "./ShareDialog";
import { scheduleShareRefresh } from "../lib/share";
import { Icon } from "./icons";
import { openMenu, type MenuEntry } from "./menu";
import { noteIcon, noteMenu } from "./Sidebar";
import { toast } from "./dialogs";

const CanvasEditor = lazy(() => import("../canvas/CanvasEditor"));

function TitleInput({ value, onChange, onEnter, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; onEnter: () => void; placeholder: string; autoFocus?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="title-input"
      rows={1}
      autoFocus={autoFocus}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value.replace(/\n/g, ""))}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onEnter();
        }
      }}
    />
  );
}

function Breadcrumb({ folderId }: { folderId: string | null }) {
  const parts: Folder[] = [];
  let f = folderId ? store.get<Folder>(folderId) : undefined;
  for (let guard = 0; f && guard < 20; guard++) {
    parts.unshift(f);
    f = f.parentId ? store.get<Folder>(f.parentId) : undefined;
  }
  if (!parts.length) return null;
  return (
    <span className="crumbs hide-sm">
      {parts.map((p) => (
        <span key={p.id} className="crumb">
          {p.name}
          <Icon name="chevronRight" size={12} />
        </span>
      ))}
    </span>
  );
}

const safeFile = (title: string) => (title || "Untitled").replace(/[\\/:*?"<>|]/g, "-");

function exportExcalidraw(note: Note) {
  const data = JSON.stringify({ type: "excalidraw", version: 2, source: "pensieve", elements: note.scene?.elements ?? [], appState: { viewBackgroundColor: note.scene?.background ?? "#ffffff" }, files: note.scene?.files ?? {} });
  downloadBytes(new TextEncoder().encode(data), `${safeFile(note.title)}.excalidraw`);
}

function exportMarkdown(note: Note) {
  downloadBytes(new TextEncoder().encode(noteMarkdown(note)), `${safeFile(note.title)}.md`);
}

export function TopBar({ sidebarHidden, onShowSidebar, children }: { sidebarHidden: boolean; onShowSidebar: () => void; children?: React.ReactNode }) {
  return (
    <header className="topbar">
      <button type="button" className={`icon-btn menu-btn ${sidebarHidden ? "is-visible" : ""}`} onClick={onShowSidebar} aria-label="Show sidebar" title="Show sidebar (Ctrl/⌘ \)">
        <Icon name="menu" size={19} />
      </button>
      {children}
    </header>
  );
}

/**
 * A note is one canvas: write in text blocks, draw anywhere around them,
 * all on the same surface.
 */
export function NoteView({ id, sidebarHidden, onShowSidebar }: { id: string; sidebarHidden: boolean; onShowSidebar: () => void }) {
  useVaultVersion();
  const theme = useTheme();
  const note = store.get<Note>(id);
  const canvasRef = useRef<CanvasHandle | null>(null);
  const [activeEditor, setActiveEditor] = useState<Editor | null>(null);
  const [appearance, setAppearance] = useState<DOMRect | null>(null);
  const [background, setBackground] = useState(() => store.get<Note>(id)?.scene?.background ?? "#ffffff");
  const [autoEdit] = useState<string | null>(() => {
    if (!freshNotes.has(id)) return null;
    freshNotes.delete(id);
    return primaryBlockId(store.get<Note>(id)?.scene);
  });
  const [penFirst] = useState(() => sketchNotes.delete(id));
  const focus = useFocusMode();
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    if (note) document.title = `${note.title || "Untitled"} · Pensieve`;
  }, [note?.title, note]);

  // Notes written in the earlier page format become a single canvas.
  useEffect(() => {
    if (note && note.type !== "canvas") store.put(migrateDocNote(note));
  }, [note]);

  useEffect(() => setActiveEditor(null), [id]);
  useEffect(() => setWriting(!!activeEditor), [activeEditor]);
  // Shared notes re-publish their encrypted copy a few seconds after edits.
  useEffect(() => {
    if (note?.share) scheduleShareRefresh(note);
  }, [note, note?.updatedAt]);
  useEffect(() => () => setWriting(false), []);

  // Notes from before readable links get one from their title.
  useEffect(() => {
    if (!note || note.slug || note.type !== "canvas") return;
    const slug = autoSlug(note);
    if (slug) store.update<Note>(note.id, { slug });
  }, [note]);

  // Keep the address bar on the note's current link: after a rename, a link
  // edit, or arriving through an old link or a bare id.
  const canonical = note ? notePath(note.id) : null;
  useEffect(() => {
    if (canonical && window.location.pathname !== canonical && window.location.pathname.startsWith("/n/")) {
      navigate(canonical, { replace: true });
    }
  }, [canonical]);

  if (!note) {
    const record = store.record(id);
    return (
      <div className="main-col">
        <TopBar sidebarHidden={sidebarHidden} onShowSidebar={onShowSidebar} />
        <div className="empty-state">
          <h2>{record ? "This note was deleted" : "Note not found"}</h2>
          {record && (
            <button type="button" className="btn btn-primary" onClick={() => store.put({ ...record.item, deleted: false })}>
              Restore it
            </button>
          )}
          <button type="button" className="btn" onClick={() => navigate("/")}>
            Go home
          </button>
        </div>
      </div>
    );
  }
  if (note.type !== "canvas") return <div className="loading">Opening…</div>;

  const daily = note.daily ? parseIsoDate(note.daily) : null;
  const backlinks = store.notes().filter((n) => n.id !== note.id && outgoingLinks(n).has(note.id));

  return (
    <div className="main-col">
      <TopBar sidebarHidden={sidebarHidden} onShowSidebar={onShowSidebar}>
        <div className="topbar-title">
          <Breadcrumb folderId={note.folderId} />
          {daily && (
            <span className="daily-arrows">
              <button type="button" className="icon-btn sm" onClick={() => openDaily(isoDate(addDays(daily, -1)))} aria-label="Previous day">
                <Icon name="chevronLeft" size={15} />
              </button>
              <button type="button" className="icon-btn sm" onClick={() => openDaily(isoDate(addDays(daily, 1)))} aria-label="Next day">
                <Icon name="chevronRight" size={15} />
              </button>
            </span>
          )}
          <input
            className="title-inline"
            value={note.title}
            placeholder="Untitled"
            aria-label="Note title"
            onChange={(e) => renameNote(note.id, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
            }}
          />
        </div>
        <div className="topbar-actions">
          {note.slug && (
            <button type="button" className="link-chip hide-sm" title="Edit this note's link" onClick={() => void editNoteLink(note.id)}>
              <Icon name="link" size={13} />
              <span>/n/{note.slug}</span>
            </button>
          )}
          {backlinks.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              title="Notes that link here"
              onClick={(e) =>
                openMenu(e.currentTarget.getBoundingClientRect(), [
                  { heading: "Linked from" },
                  ...backlinks.map<MenuEntry>((n) => ({ label: n.title || "Untitled", icon: noteIcon(n), onSelect: () => navigate(notePath(n.id)) })),
                ])
              }
            >
              <Icon name="backlink" size={15} /> {backlinks.length}
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm share-btn ${note.share ? "is-shared" : ""}`}
            onClick={() => setSharing(true)}
            title={note.share ? (note.share.kdf ? "Shared with a link and password" : "Shared with a link") : "Share a read-only link"}
          >
            <Icon name={note.share?.kdf ? "lock" : "globe"} size={14} />
            <span className="hide-sm">{note.share ? "Shared" : "Share"}</span>
          </button>
          <button type="button" className="icon-btn" onClick={() => canvasRef.current?.addTextCard(false)} aria-label="New text block" title="New text block (or double-click the canvas)">
            <Icon name="text" size={17} />
          </button>
          <button type="button" className="icon-btn" aria-label="Background and theme" title="Background and theme" onClick={(e) => setAppearance(e.currentTarget.getBoundingClientRect())}>
            <Icon name="palette" size={17} />
          </button>
          <button
            type="button"
            className={`icon-btn hide-sm ${focus ? "is-on" : ""}`}
            aria-label={focus ? "Leave focus mode" : "Focus mode"}
            title={focus ? "Leave focus mode (Ctrl/⌘ Shift F)" : "Focus mode (Ctrl/⌘ Shift F)"}
            onClick={toggleFocusMode}
          >
            <Icon name={focus ? "unfocus" : "focus"} size={17} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Note actions"
            onClick={(e) =>
              openMenu(e.currentTarget.getBoundingClientRect(), [
                ...noteMenu(note),
                "separator",
                { label: "Copy link", icon: "copy", onSelect: () => void copyNoteLink(note.id) },
                { label: "Paste as text block", icon: "copy", onSelect: () => canvasRef.current?.addTextCard(true) },
                { label: "Export markdown", icon: "download", onSelect: () => exportMarkdown(note) },
                { label: "Export .excalidraw", icon: "download", onSelect: () => exportExcalidraw(note) },
              ])
            }
          >
            <Icon name="more" size={19} />
          </button>
        </div>
      </TopBar>

      {sharing && <ShareDialog noteId={note.id} onClose={() => setSharing(false)} />}
      {appearance && (
        <AppearancePicker
          anchor={appearance}
          stored={background}
          onStored={(stored) => {
            setBackground(stored);
            canvasRef.current?.setBackground(stored);
          }}
          onClose={() => setAppearance(null)}
        />
      )}
      <div className="canvas-wrap">
        {activeEditor && (
          <div className="float-toolbar">
            <Toolbar editor={activeEditor as never} />
            <button type="button" className="btn btn-sm btn-primary float-done" onMouseDown={(e) => e.preventDefault()} onClick={() => canvasRef.current?.exitEdit()}>
              Done
            </button>
          </div>
        )}
        <NoteStatus note={note} backlinks={backlinks.length} />
        <Suspense fallback={<div className="loading">Loading…</div>}>
          <CanvasEditor
            key={note.id}
            ref={canvasRef}
            scene={note.scene ?? null}
            theme={theme}
            autoEditId={autoEdit}
            startWithPen={penFirst}
            onActiveEditor={setActiveEditor}
            onSave={(scene) => store.update<Note>(note.id, { scene })}
          />
        </Suspense>
      </div>
    </div>
  );
}

function NoteStatus({ note, backlinks }: { note: Note; backlinks: number }) {
  const text = noteText(note);
  const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
  const minutes = Math.max(1, Math.round(words / 230));
  const edited = new Date(note.updatedAt);
  const sameDay = edited.toDateString() === new Date().toDateString();
  return (
    <div className="note-status" aria-live="off">
      {words > 0 && <span>{words.toLocaleString()} {words === 1 ? "word" : "words"}</span>}
      {words > 60 && <span>{minutes} min read</span>}
      {backlinks > 0 && <span>{backlinks} backlink{backlinks === 1 ? "" : "s"}</span>}
      <span title={edited.toLocaleString()}>
        Edited {sameDay ? edited.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : edited.toLocaleDateString(undefined, { month: "short", day: "numeric" })}
      </span>
    </div>
  );
}

export function TemplateView({ id, sidebarHidden, onShowSidebar }: { id: string; sidebarHidden: boolean; onShowSidebar: () => void }) {
  useVaultVersion();
  const template = store.get<Template>(id);
  const pageWidth = store.settings().pageWidth;
  const isDaily = store.settings().daily.templateId === id;
  if (!template) {
    return (
      <div className="main-col">
        <TopBar sidebarHidden={sidebarHidden} onShowSidebar={onShowSidebar} />
        <div className="empty-state">
          <h2>Template not found</h2>
          <button type="button" className="btn" onClick={() => navigate("/settings/templates")}>
            All templates
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="main-col">
      <TopBar sidebarHidden={sidebarHidden} onShowSidebar={onShowSidebar}>
        <div className="topbar-title">
          <button type="button" className="crumb crumb-link" onClick={() => navigate("/settings/templates")}>
            Templates <Icon name="chevronRight" size={12} />
          </button>
          <span className="crumb-current">{template.name}</span>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              const s = store.settings();
              store.put({ ...s, daily: { ...s.daily, templateId: isDaily ? null : id } });
              toast(isDaily ? "Daily notes will use the default layout" : "New daily notes will use this template");
            }}
          >
            <Icon name="sun" size={15} /> {isDaily ? "Daily template ✓" : "Use for daily notes"}
          </button>
        </div>
      </TopBar>
      <div className="note-scroll">
        <DocEditor
          key={template.id}
          docKey={template.id}
          doc={template.doc}
          onChange={(doc) => store.update<Template>(template.id, { doc })}
          placeholder="Write the template… variables like {{date}}, {{time}}, {{title}} are filled in when it's used"
          pageClassName={`page--${pageWidth}`}
          header={
            <>
              <div className="template-badge">Template</div>
              <TitleInput value={template.name} placeholder="Template name" onChange={(name) => store.update<Template>(template.id, { name })} onEnter={() => {}} />
              <p className="page-meta">
                Variables: <code>{"{{date}}"}</code> <code>{"{{date:dddd, MMM D}}"}</code> <code>{"{{time}}"}</code> <code>{"{{title}}"}</code> <code>{"{{weekday}}"}</code>{" "}
                <code>{"{{yesterday}}"}</code> <code>{"{{tomorrow}}"}</code>
              </p>
            </>
          }
        />
      </div>
    </div>
  );
}
