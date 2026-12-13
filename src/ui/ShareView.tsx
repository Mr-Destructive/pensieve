import { lazy, Suspense, useEffect, useState } from "react";
import { loadShare, type SharedNote } from "../lib/share";
import { useTheme } from "../lib/theme";
import { Icon, Logo } from "./icons";

const CanvasEditor = lazy(() => import("../canvas/CanvasEditor"));

/**
 * The page behind a share link: /s/<id>#<secret>. No account needed.
 * Decrypts in the browser; asks for the password first if the note has one.
 */
export function ShareView({ id }: { id: string }) {
  const theme = useTheme();
  const secret = decodeURIComponent(window.location.hash.slice(1));
  const [state, setState] = useState<{ kind: "loading" } | { kind: "password"; error?: string } | { kind: "error"; message: string } | { kind: "ready"; note: SharedNote }>({ kind: "loading" });
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const open = async (pw?: string) => {
    setBusy(true);
    try {
      const result = await loadShare(id, secret, pw);
      if ("needsPassword" in result) setState({ kind: "password" });
      else setState({ kind: "ready", note: result.note });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (pw && message === "Wrong password.") setState({ kind: "password", error: message });
      else setState({ kind: "error", message });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!secret) setState({ kind: "error", message: "This link is incomplete: the part after # is missing." });
    else void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (state.kind === "ready") document.title = `${state.note.title} · Pensieve`;
  }, [state]);

  if (state.kind === "ready") {
    const updated = new Date(state.note.updatedAt);
    return (
      <div className="share-page">
        <header className="topbar share-topbar">
          <Logo size={20} />
          <div className="topbar-title">
            <span className="share-title">{state.note.title}</span>
          </div>
          <span className="share-meta hide-sm">Read-only · updated {updated.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span>
        </header>
        <div className="canvas-wrap">
          <Suspense fallback={<div className="loading">Opening…</div>}>
            <CanvasEditor scene={state.note.scene} theme={theme} readOnly onSave={() => {}} />
          </Suspense>
        </div>
      </div>
    );
  }

  return (
    <div className="auth">
      <div className="auth-card share-gate">
        <div className="auth-brand">
          <Logo size={40} />
          <div>
            <h1>Shared note</h1>
            <p>End-to-end encrypted with Pensieve. It's decrypted here in your browser.</p>
          </div>
        </div>
        {state.kind === "loading" && <p className="muted">Decrypting…</p>}
        {state.kind === "error" && <p className="form-error">{state.message}</p>}
        {state.kind === "password" && (
          <form
            className="auth-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (password) void open(password);
            }}
          >
            <label className="field">
              <span>
                <Icon name="lock" size={12} /> This note is password protected
              </span>
              <input className="input" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" autoComplete="current-password" />
            </label>
            {state.error && <p className="form-error">{state.error}</p>}
            <button type="submit" className="btn btn-primary btn-block" disabled={busy || !password}>
              {busy ? "Unlocking…" : "Open note"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
