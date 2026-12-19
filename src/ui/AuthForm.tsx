import { useState } from "react";
import { generatePassphrase, passwordStrength, WrongPasswordError } from "../crypto/vault";
import { ApiError } from "../lib/api";
import { signIn, signUp } from "../lib/session";
import { seedVault } from "./actions";

/**
 * Optional account for sync: one username + one master password, once per
 * device. No e-mail, no verification links, no reset flow to get stuck in --
 * and afterwards the device simply stays signed in. Used from Settings →
 * Account; the app itself opens without it.
 */

export function AuthForm({ initialMode = "signin", onDone }: { initialMode?: "signin" | "signup"; onDone?: () => void }) {
  const [mode, setMode] = useState<"signin" | "signup">(initialMode);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const strength = passwordStrength(password);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (mode === "signup") {
      if (password.length < 10) return setError("Use at least 10 characters. A few random words work well.");
      if (password !== confirm) return setError("The two passwords don't match.");
      if (!acknowledged) return setError("Please confirm you've saved your master password.");
    }
    setBusy(true);
    try {
      if (mode === "signup") {
        await signUp(username, password);
        seedVault();
      } else {
        await signIn(username, password);
      }
      onDone?.();
    } catch (e) {
      if (e instanceof WrongPasswordError || e instanceof ApiError) setError(e.message);
      else setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  const suggest = () => {
    const phrase = generatePassphrase();
    setPassword(phrase);
    setConfirm(phrase);
    setShow(true);
  };

  return (
    <form className="auth-form" onSubmit={submit}>
      <div className="segmented" role="tablist">
        <button type="button" role="tab" aria-selected={mode === "signin"} className={mode === "signin" ? "is-active" : ""} onClick={() => (setMode("signin"), setError(null))}>
          Sign in
        </button>
        <button type="button" role="tab" aria-selected={mode === "signup"} className={mode === "signup" ? "is-active" : ""} onClick={() => (setMode("signup"), setError(null))}>
          Create account
        </button>
      </div>

      <label className="field">
        <span>Username</span>
        <input
          className="input"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          minLength={3}
          maxLength={32}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="e.g. ada"
          autoFocus
        />
      </label>

      <label className="field">
        <span className="field-row">
          Master password
          <button type="button" className="link-btn" onClick={() => setShow((s) => !s)}>
            {show ? "Hide" : "Show"}
          </button>
        </span>
        <input
          className="input"
          name="password"
          type={show ? "text" : "password"}
          autoComplete={mode === "signup" ? "new-password" : "current-password"}
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={mode === "signup" ? "Long and memorable" : "Your master password"}
        />
        {mode === "signup" && (
          <span className="field-row">
            <span className={`strength strength--${strength.score}`}>
              <i />
              <i />
              <i />
              <i />
              <em>{strength.label}</em>
            </span>
            <button type="button" className="link-btn" onClick={suggest}>
              Suggest a passphrase
            </button>
          </span>
        )}
      </label>

      {mode === "signup" && (
        <>
          <label className="field">
            <span>Confirm master password</span>
            <input className="input" type={show ? "text" : "password"} autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <label className="check">
            <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
            <span>
              I've saved this password somewhere safe. <strong>There is no reset</strong> — it's the only key to my encrypted notes.
            </span>
          </label>
        </>
      )}

      {error && <p className="form-error">{error}</p>}

      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? "Unlocking…" : mode === "signup" ? "Create account" : "Sign in"}
      </button>
    </form>
  );
}
