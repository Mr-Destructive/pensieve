import { useEffect, useState } from "react";
import type { Folder, Settings as SettingsT } from "../lib/model";
import { navigate } from "../lib/router";
import { store, useVaultVersion } from "../lib/store";
import { useSession, signOut } from "../lib/session";
import { sync, useSyncStatus } from "../lib/sync";
import { formatDate } from "../lib/daily";
import { deleteSnapshot, getMeta, getSnapshot, listSnapshots, type Snapshot } from "../lib/localdb";
import {
  backupFolderState,
  downloadBackup,
  downloadBytes,
  folderBackupSupported,
  forgetBackupFolder,
  importMarkdownFiles,
  pickBackupFolder,
  restoreFromZip,
  takeSnapshot,
  writeFolderBackup,
} from "../lib/backup";
import { createTemplate, updateSettings } from "./actions";
import { AuthForm } from "./AuthScreen";
import { BackgroundControls, ThemeSwitch } from "./AppearancePicker";
import { confirmAction, toast } from "./dialogs";
import { Icon } from "./icons";
import { TopBar } from "./NoteView";

const TABS = [
  { id: "general", label: "General" },
  { id: "daily", label: "Daily notes" },
  { id: "templates", label: "Templates" },
  { id: "backup", label: "Backups" },
  { id: "account", label: "Account & sync" },
] as const;

const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function folderOptions(): { id: string; label: string }[] {
  const folders = store.folders();
  const path = (f: Folder): string => {
    const parent = f.parentId ? folders.find((x) => x.id === f.parentId) : undefined;
    return parent ? `${path(parent)} / ${f.name}` : f.name;
  };
  return folders.map((f) => ({ id: f.id, label: path(f) })).sort((a, b) => a.label.localeCompare(b.label));
}

function General({ settings }: { settings: SettingsT }) {
  return (
    <div className="settings-group">
      <div className="setting">
        <div>
          <strong>Theme</strong>
          <p>Follow your system, or pick one. Canvas tones switch with it. Also in every note's palette menu.</p>
        </div>
        <ThemeSwitch />
      </div>
      <div className="setting">
        <div>
          <strong>Background for new notes</strong>
          <p>Tones follow your Light/Dark theme automatically. Each note can change its own from the palette button in its top bar.</p>
        </div>
        <BackgroundControls stored={settings.canvasBackground ?? "#ffffff"} onStored={(c) => updateSettings({ canvasBackground: c })} />
      </div>
      <div className="setting">
        <div>
          <strong>Writing font</strong>
          <p>For text blocks and templates. Fonts ship with the app, so text lines up with your drawings on every device.</p>
        </div>
        <div className="font-picker" role="radiogroup" aria-label="Writing font">
          {(
            [
              ["serif", "Serif", "Literata"],
              ["sans", "Sans", "Inter"],
              ["mono", "Mono", "JetBrains Mono"],
            ] as const
          ).map(([id, label, face]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={(settings.writingFont ?? "serif") === id}
              className={`font-option font-option--${id} ${(settings.writingFont ?? "serif") === id ? "is-active" : ""}`}
              onClick={() => updateSettings({ writingFont: id })}
            >
              <span className="font-sample">Aa</span>
              <span>{label}</span>
              <small>{face}</small>
            </button>
          ))}
        </div>
      </div>
      <div className="setting">
        <div>
          <strong>Text size</strong>
          <p>Changing the font or size reflows text, so drawings placed around words may shift a little.</p>
        </div>
        <div className="segmented segmented-3">
          {(["small", "medium", "large"] as const).map((size) => (
            <button key={size} type="button" className={(settings.textSize ?? "medium") === size ? "is-active" : ""} onClick={() => updateSettings({ textSize: size })}>
              {size[0].toUpperCase() + size.slice(1)}
            </button>
          ))}
        </div>
      </div>
      <div className="setting">
        <div>
          <strong>Zen while writing</strong>
          <p>When you write in a text block, the sidebar slides away and the top bar and tools fade out. While you type, the formatting bar hides too; move the mouse to bring it back.</p>
        </div>
        <div className="segmented">
          <button type="button" className={settings.zenWriting !== false ? "is-active" : ""} onClick={() => updateSettings({ zenWriting: true })}>
            On
          </button>
          <button type="button" className={settings.zenWriting === false ? "is-active" : ""} onClick={() => updateSettings({ zenWriting: false })}>
            Off
          </button>
        </div>
      </div>
      <div className="setting">
        <div>
          <strong>Keyboard shortcuts</strong>
          <div className="shortcut-grid">
            <span><kbd>Ctrl/⌘ K</kbd> Search and commands</span>
            <span><kbd>Ctrl/⌘ Shift D</kbd> Today's note</span>
            <span><kbd>Ctrl/⌘ Alt N</kbd> New note</span>
            <span><kbd>Ctrl/⌘ \</kbd> Toggle sidebar</span>
            <span><kbd>Ctrl/⌘ Shift F</kbd> Focus mode</span>
            <span><kbd>Esc</kbd> Stop writing in a block</span>
            <span><kbd>/</kbd> Blocks and embeds</span>
            <span><kbd>[[</kbd> Link a note</span>
            <span><kbd>Double-click</kbd> New text block</span>
            <span><kbd>P</kbd> Pen · <kbd>V</kbd> Select · <kbd>E</kbd> Eraser</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Daily({ settings }: { settings: SettingsT }) {
  const d = settings.daily;
  const set = (patch: Partial<SettingsT["daily"]>) => updateSettings({ daily: { ...d, ...patch } });
  const presets = ["dddd, MMMM D, YYYY", "YYYY-MM-DD", "MMM D, YYYY", "D MMMM YYYY", "ddd DD/MM/YY"];
  return (
    <div className="settings-group">
      <label className="setting">
        <div>
          <strong>Folder</strong>
          <p>Where new daily notes are created.</p>
        </div>
        <select className="input" value={d.folderId ?? ""} onChange={(e) => set({ folderId: e.target.value || null })}>
          <option value="">No folder</option>
          {folderOptions().map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      <label className="setting">
        <div>
          <strong>Title format</strong>
          <p>
            Preview: <em>{formatDate(new Date(), d.titleFormat || "YYYY-MM-DD")}</em>
          </p>
          <p className="muted">Tokens: YYYY MMMM MMM MM DD D dddd ddd · [literal text]</p>
        </div>
        <div className="stack">
          <input className="input" value={d.titleFormat} onChange={(e) => set({ titleFormat: e.target.value })} list="date-presets" />
          <datalist id="date-presets">
            {presets.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </div>
      </label>
      <label className="setting">
        <div>
          <strong>Template</strong>
          <p>Used to fill each new daily note.</p>
        </div>
        <div className="stack">
          <select className="input" value={d.templateId ?? ""} onChange={(e) => set({ templateId: e.target.value || null })}>
            <option value="">Built-in (Top 3 · Notes · End of day)</option>
            {store.templates().map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {d.templateId && (
            <button type="button" className="link-btn" onClick={() => navigate(`/t/${d.templateId}`)}>
              Edit this template →
            </button>
          )}
        </div>
      </label>
    </div>
  );
}

function Templates({ settings }: { settings: SettingsT }) {
  const templates = store.templates().sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="settings-group">
      <p className="settings-intro">
        Templates are pages you can start from — via <kbd>Ctrl/⌘ K</kbd>, the <kbd>/</kbd> menu inside a page, or automatically for daily notes. Use variables like{" "}
        <code>{"{{date}}"}</code>, <code>{"{{time}}"}</code> and <code>{"{{title}}"}</code>.
      </p>
      <div className="template-list">
        {templates.map((t) => (
          <div key={t.id} className="template-row">
            <button type="button" className="template-open" onClick={() => navigate(`/t/${t.id}`)}>
              <Icon name="template" size={16} />
              <span>{t.name || "Untitled template"}</span>
              {settings.daily.templateId === t.id && <span className="pill">Daily</span>}
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={`Delete ${t.name}`}
              onClick={async () => {
                if (await confirmAction(`Delete template “${t.name}”?`, { confirm: "Delete", danger: true })) {
                  store.remove(t.id);
                  if (settings.daily.templateId === t.id) updateSettings({ daily: { ...settings.daily, templateId: null } });
                }
              }}
            >
              <Icon name="trash" size={16} />
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="btn" onClick={createTemplate}>
        <Icon name="plus" size={15} /> New template
      </button>
    </div>
  );
}

function Backup({ settings }: { settings: SettingsT }) {
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [folder, setFolder] = useState<{ name: string; permission: PermissionState } | null>(null);
  const [lastFolderAt, setLastFolderAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    setSnapshots(await listSnapshots());
    setFolder(await backupFolderState());
    setLastFolderAt((await getMeta<number>("lastFolderBackupAt")) ?? null);
  };
  useEffect(() => {
    void refresh();
  }, []);

  const b = settings.backup;
  const setB = (patch: Partial<SettingsT["backup"]>) => updateSettings({ backup: { ...b, ...patch } });

  const restore = async (bytes: Uint8Array) => {
    try {
      const { added, updated } = await restoreFromZip(bytes);
      toast(`Restored: ${added} added, ${updated} updated`);
      void refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Restore failed");
    }
  };

  return (
    <div className="settings-group">
      <div className="setting">
        <div>
          <strong>Download a backup</strong>
          <p>A .zip with every note as Markdown, canvases as .excalidraw files, and a full copy for restoring.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={downloadBackup}>
          <Icon name="download" size={15} /> Download .zip
        </button>
      </div>

      <div className="setting">
        <div>
          <strong>Restore from a backup</strong>
          <p>Merges a Pensieve (or older Drawkey) .zip into this vault: newer versions win, nothing is deleted. A snapshot is taken first.</p>
        </div>
        <label className="btn">
          <Icon name="upload" size={15} /> Choose .zip
          <input
            type="file"
            accept=".zip,application/zip"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) await restore(new Uint8Array(await file.arrayBuffer()));
            }}
          />
        </label>
      </div>

      <div className="setting">
        <div>
          <strong>Import Markdown files</strong>
          <p>Bring in .md notes from Obsidian or anywhere else.</p>
        </div>
        <label className="btn">
          <Icon name="upload" size={15} /> Choose .md files
          <input
            type="file"
            accept=".md,.markdown,text/markdown"
            multiple
            hidden
            onChange={async (e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              const loaded = await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() })));
              toast(`Imported ${importMarkdownFiles(loaded, null)} note(s)`);
            }}
          />
        </label>
      </div>

      <h3 className="settings-sub">Backup folder on this computer</h3>
      {folderBackupSupported() ? (
        <div className="setting">
          <div>
            <strong>{folder ? `📁 ${folder.name}` : "Not set up"}</strong>
            <p>
              Keeps a dated .zip and a live <em>vault/</em> folder of plain Markdown files — you could open it in Obsidian.
              {lastFolderAt ? ` Last written ${new Date(lastFolderAt).toLocaleString()}.` : ""}
            </p>
            {folder && folder.permission !== "granted" && <p className="warn">The browser needs your permission again after a restart. Click “Back up now”.</p>}
          </div>
          <div className="stack">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  if (!folder) {
                    const name = await pickBackupFolder();
                    toast(`Backing up to “${name}”`);
                  } else {
                    const result = await writeFolderBackup(true);
                    toast(result === "written" ? "Backed up" : "Permission was not granted");
                  }
                } catch (e) {
                  if ((e as Error).name !== "AbortError") toast((e as Error).message);
                } finally {
                  setBusy(false);
                  void refresh();
                }
              }}
            >
              {folder ? "Back up now" : "Choose folder…"}
            </button>
            {folder && (
              <button type="button" className="link-btn" onClick={async () => (await forgetBackupFolder(), refresh())}>
                Stop using this folder
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="muted">Your browser can't write to folders (that needs Chrome or Edge on desktop). Use downloads and snapshots instead.</p>
      )}

      <h3 className="settings-sub">Automatic snapshots</h3>
      <label className="setting">
        <div>
          <strong>Snapshot every</strong>
          <p>Kept inside this browser, newest {b.keep}. Also refreshes the backup folder if it has permission.</p>
        </div>
        <div className="row">
          <input type="checkbox" checked={b.autoSnapshot} onChange={(e) => setB({ autoSnapshot: e.target.checked })} aria-label="Automatic snapshots" />
          <select className="input" value={b.intervalHours} disabled={!b.autoSnapshot} onChange={(e) => setB({ intervalHours: Number(e.target.value) })}>
            {[1, 3, 6, 12, 24].map((h) => (
              <option key={h} value={h}>
                {h} hour{h > 1 ? "s" : ""}
              </option>
            ))}
          </select>
        </div>
      </label>
      <div className="snapshot-list">
        {snapshots.length === 0 && <p className="muted">No snapshots yet.</p>}
        {snapshots.map((s) => (
          <div key={s.id} className="snapshot">
            <div>
              <strong>{new Date(s.createdAt).toLocaleString()}</strong>
              <span className="muted">
                {" "}
                · {s.notes} notes · {formatBytes(s.size)} · {s.reason === "before-restore" ? "before restore" : s.reason}
              </span>
            </div>
            <div className="row">
              <button type="button" className="link-btn" onClick={async () => {
                const snap = await getSnapshot(s.id);
                if (snap) downloadBytes(snap.zip, `pensieve-snapshot-${new Date(s.createdAt).toISOString().slice(0, 16).replace(":", "")}.zip`);
              }}>
                Download
              </button>
              <button
                type="button"
                className="link-btn"
                onClick={async () => {
                  if (!(await confirmAction("Restore this snapshot?", { body: "Newer versions in the snapshot replace current ones; nothing is deleted.", confirm: "Restore" }))) return;
                  const snap = await getSnapshot(s.id);
                  if (snap) await restore(snap.zip);
                }}
              >
                Restore
              </button>
              <button type="button" className="link-btn danger" onClick={async () => (await deleteSnapshot(s.id), refresh())}>
                Delete
              </button>
            </div>
          </div>
        ))}
        <button type="button" className="btn btn-sm" onClick={async () => (await takeSnapshot("manual"), refresh(), toast("Snapshot saved"))}>
          Take a snapshot now
        </button>
      </div>
    </div>
  );
}

function Account() {
  const { session } = useSession();
  const status = useSyncStatus();
  const [pending, setPending] = useState(store.dirtyCount());
  useVaultVersion();
  useEffect(() => setPending(store.dirtyCount()), [status]);

  if (session?.mode !== "synced") {
    return (
      <div className="settings-group">
        <p className="settings-intro">
          Your notes are stored <strong>only on this device</strong>. Create an account (or sign in) to sync them to your other devices — everything you've written comes along, encrypted
          before it leaves this browser.
        </p>
        <div className="auth-inline">
          <AuthForm initialMode="signup" onDone={() => toast("Sync is on")} />
        </div>
        <SecurityNotes />
      </div>
    );
  }

  return (
    <div className="settings-group">
      <div className="setting">
        <div>
          <strong>Signed in as {session.username}</strong>
          <p>
            {status.state === "syncing"
              ? "Syncing…"
              : status.state === "offline"
                ? "Offline. Changes are saved here and will sync when you reconnect."
                : status.state === "error"
                  ? `Sync problem: ${status.message}`
                  : status.state === "idle" && status.lastSyncedAt
                    ? `Synced ${new Date(status.lastSyncedAt).toLocaleTimeString()}`
                    : "Ready"}
            {pending > 0 && ` · ${pending} change(s) waiting to upload`}
          </p>
        </div>
        <button type="button" className="btn" onClick={() => void sync.syncNow()}>
          Sync now
        </button>
      </div>
      <div className="setting">
        <div>
          <strong>Sign out of this device</strong>
          <p>Removes the notes from this browser. They stay safe in your account.</p>
        </div>
        <button
          type="button"
          className="btn btn-danger"
          onClick={async () => {
            const unsynced = store.dirtyCount();
            const ok = await confirmAction("Sign out of this device?", {
              body: unsynced ? `${unsynced} change(s) haven't synced yet and will be lost. Download a backup first if unsure.` : "Your notes stay in your account and on your other devices.",
              confirm: "Sign out",
              danger: true,
            });
            if (ok) {
              await signOut();
              navigate("/");
            }
          }}
        >
          Sign out
        </button>
      </div>
      <SecurityNotes />
    </div>
  );
}

function SecurityNotes() {
  return (
    <details className="security">
      <summary>How sign-in and encryption work</summary>
      <ul>
        <li>Your master password and username are stretched with 600,000 rounds of PBKDF2 in your browser — the same idea LessPass uses, so no secret needs to be stored anywhere.</li>
        <li>From that, two keys are derived: one proves who you are to the server, the other unlocks your vault key. Only the first ever leaves your device.</li>
        <li>Every note, folder and setting is encrypted with AES-256-GCM before upload. The server (Turso on Cloudflare) holds only ciphertext.</li>
        <li>Each device stays signed in: the vault key is kept in the browser as a non-extractable key, usable but not readable, even by the app's own code.</li>
        <li>
          <strong>There's no password reset.</strong> If you forget your master password, the server can't decrypt your notes for you. Keep local backups.
        </li>
      </ul>
    </details>
  );
}

export function SettingsView({ tab, sidebarHidden, onShowSidebar }: { tab?: string; sidebarHidden: boolean; onShowSidebar: () => void }) {
  useVaultVersion();
  const settings = store.settings();
  const active = TABS.find((t) => t.id === tab)?.id ?? "general";
  useEffect(() => {
    document.title = "Settings · Pensieve";
  }, []);
  return (
    <div className="main-col">
      <TopBar sidebarHidden={sidebarHidden} onShowSidebar={onShowSidebar}>
        <div className="topbar-title">
          <span className="crumb-current">Settings</span>
        </div>
      </TopBar>
      <div className="settings">
        <div className="settings-tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={active === t.id} className={active === t.id ? "is-active" : ""} onClick={() => navigate(t.id === "general" ? "/settings" : `/settings/${t.id}`, { replace: true })}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="settings-body">
          <h1>{TABS.find((t) => t.id === active)!.label}</h1>
          {active === "general" && <General settings={settings} />}
          {active === "daily" && <Daily settings={settings} />}
          {active === "templates" && <Templates settings={settings} />}
          {active === "backup" && <Backup settings={settings} />}
          {active === "account" && <Account />}
        </div>
      </div>
    </div>
  );
}
