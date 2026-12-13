import { useState } from "react";
import type { Note } from "../lib/model";
import { useSession } from "../lib/session";
import { shareLink, shareNote, stopSharing } from "../lib/share";
import { store, useVaultVersion } from "../lib/store";
import { navigate } from "../lib/router";
import { toast } from "./dialogs";
import { Icon } from "./icons";

/**
 * Share a note: one link, optionally behind a password. The shared copy is
 * encrypted in this browser; the server stores ciphertext it can't read.
 */
export function ShareDialog({ noteId, onClose }: { noteId: string; onClose: () => void }) {
  useVaultVersion();
  const { session } = useSession();
  const note = store.get<Note>(noteId);
  const share = note?.share;
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!note) return null;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast("Share link copied");
    } catch {
      toast("Couldn't copy: select the link and copy it");
    }
  };

  return (
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal share-modal" role="dialog" aria-modal="true" aria-label="Share" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <h2 className="modal-title">
          <Icon name="globe" size={18} /> Share “{note.title || "Untitled"}”
        </h2>

        {session?.mode !== "synced" ? (
          <>
            <p className="modal-body">Sharing needs an account, because the shared copy lives on your server. Your notes stay end-to-end encrypted either way.</p>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={onClose}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onClose();
                  navigate("/settings/account");
                }}
              >
                Turn on sync
              </button>
            </div>
          </>
        ) : share ? (
          <>
            <p className="modal-body">
              Anyone with this link can view the note{share.kdf ? <strong> and the password</strong> : null}. It updates as you edit. Links to your other notes show as plain text.
            </p>
            <div className="share-link-row">
              <input className="input share-link" readOnly value={shareLink(share)} onFocus={(e) => e.currentTarget.select()} aria-label="Share link" />
              <button type="button" className="btn btn-primary" onClick={() => void copy(shareLink(share))}>
                <Icon name="copy" size={14} /> Copy
              </button>
            </div>
            <p className="share-status">
              <Icon name={share.kdf ? "lock" : "globe"} size={13} /> {share.kdf ? "Password protected" : "No password: the link alone opens it"}
            </p>
            <details className="share-more">
              <summary>{share.kdf ? "Change or remove the password" : "Add a password"}</summary>
              <div className="share-password">
                <input className="input" type="password" placeholder={share.kdf ? "New password (empty removes it)" : "Password"} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
                <button
                  type="button"
                  className="btn"
                  disabled={busy || (!share.kdf && !password)}
                  onClick={() =>
                    run(async () => {
                      await shareNote(noteId, password || undefined);
                      setPassword("");
                      toast(password ? "Password set — send it separately from the link" : "Password removed");
                    })
                  }
                >
                  Save
                </button>
              </div>
              <p className="field-hint">Changing the password keeps the same link; the old password stops working.</p>
            </details>
            {error && <p className="form-error">{error}</p>}
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-danger modal-alt"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await stopSharing(noteId);
                    toast("Sharing turned off — the link no longer works");
                  })
                }
              >
                Stop sharing
              </button>
              <button type="button" className="btn" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="modal-body">Create a link anyone can open to view this note, read-only. It's encrypted in your browser: the key is in the link itself, so even your server can't read it.</p>
            <label className="check">
              <input type="checkbox" checked={usePassword} onChange={(e) => setUsePassword(e.target.checked)} />
              <span>Also require a password</span>
            </label>
            {usePassword && <input className="input" type="password" autoFocus placeholder="Password for this note" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />}
            {error && <p className="form-error">{error}</p>}
            <div className="modal-actions">
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || (usePassword && password.length < 4)}
                onClick={() =>
                  run(async () => {
                    const link = await shareNote(noteId, usePassword ? password : undefined);
                    setPassword("");
                    await copy(link);
                  })
                }
              >
                {busy ? "Encrypting…" : "Create link"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
