import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * Promise-based prompt/confirm and toasts. `window.prompt` is ugly, blocks
 * the page and behaves badly on mobile; these are styled and accessible.
 */

type Dialog =
  | {
      kind: "prompt";
      title: string;
      value: string;
      placeholder?: string;
      confirm: string;
      /** Shown before the input, e.g. the start of a URL. */
      prefix?: string;
      hint?: string;
      /** Applied as you type (e.g. spaces -> dashes). */
      transform?: (v: string) => string;
      /** Error text, or null if the value is acceptable. */
      validate?: (v: string) => string | null;
      /** Optional third button, e.g. "Reset". Resolves with its value. */
      alt?: { label: string; value: string };
      resolve: (v: string | null) => void;
    }
  | { kind: "confirm"; title: string; body?: string; confirm: string; danger?: boolean; resolve: (v: boolean) => void };

type Toast = { id: number; text: string; action?: { label: string; run: () => void } };

let dialog: Dialog | null = null;
let toasts: Toast[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));

type PromptOptions = {
  placeholder?: string;
  confirm?: string;
  prefix?: string;
  hint?: string;
  transform?: (v: string) => string;
  validate?: (v: string) => string | null;
  alt?: { label: string; value: string };
};

export function promptText(title: string, value = "", options: PromptOptions = {}): Promise<string | null> {
  return new Promise((resolve) => {
    dialog = { kind: "prompt", title, value, ...options, confirm: options.confirm ?? "OK", resolve };
    emit();
  });
}

export function confirmAction(title: string, options: { body?: string; confirm?: string; danger?: boolean } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    dialog = { kind: "confirm", title, body: options.body, confirm: options.confirm ?? "OK", danger: options.danger, resolve };
    emit();
  });
}

let toastId = 0;
export function toast(text: string, action?: Toast["action"]) {
  const id = ++toastId;
  toasts = [...toasts, { id, text, action }];
  emit();
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  }, action ? 6000 : 3200);
}

function close() {
  dialog = null;
  emit();
}

export function DialogHost() {
  useSyncExternalStore(subscribe, () => dialog);
  useSyncExternalStore(subscribe, () => toasts);
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const current = dialog;

  useEffect(() => {
    if (current?.kind === "prompt") {
      setValue(current.value);
      requestAnimationFrame(() => inputRef.current?.select());
    }
  }, [current]);

  const cancel = () => {
    if (!current) return;
    if (current.kind === "prompt") current.resolve(null);
    else current.resolve(false);
    close();
  };
  const error = current?.kind === "prompt" && current.validate ? current.validate(value) : null;
  const accept = () => {
    if (!current) return;
    if (current.kind === "prompt" && error) return;
    if (current.kind === "prompt") current.resolve(value);
    else current.resolve(true);
    close();
  };

  return (
    <>
      {current && (
        <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
          <form
            className="modal"
            role="dialog"
            aria-modal="true"
            onSubmit={(e) => {
              e.preventDefault();
              accept();
            }}
            onKeyDown={(e) => e.key === "Escape" && cancel()}
          >
            <h2 className="modal-title">{current.title}</h2>
            {current.kind === "confirm" && current.body && <p className="modal-body">{current.body}</p>}
            {current.kind === "prompt" && (
              <>
                <div className={`input-group ${current.prefix ? "has-prefix" : ""}`}>
                  {current.prefix && <span className="input-prefix">{current.prefix}</span>}
                  <input
                    ref={inputRef}
                    className="input"
                    autoFocus
                    spellCheck={false}
                    autoCapitalize="none"
                    value={value}
                    placeholder={current.placeholder}
                    aria-invalid={!!error}
                    onChange={(e) => setValue(current.transform ? current.transform(e.target.value) : e.target.value)}
                  />
                </div>
                {error ? <p className="field-error">{error}</p> : current.hint ? <p className="field-hint">{current.hint}</p> : null}
              </>
            )}
            <div className="modal-actions">
              {current.kind === "prompt" && current.alt && (
                <button
                  type="button"
                  className="btn modal-alt"
                  onClick={() => {
                    current.resolve(current.alt!.value);
                    close();
                  }}
                >
                  {current.alt.label}
                </button>
              )}
              <button type="button" className="btn" onClick={cancel}>
                Cancel
              </button>
              <button type="submit" autoFocus={current.kind === "confirm"} className={`btn ${current.kind === "confirm" && current.danger ? "btn-danger" : "btn-primary"}`} disabled={!!error}>
                {current.confirm}
              </button>
            </div>
          </form>
        </div>
      )}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            <span>{t.text}</span>
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  t.action!.run();
                  toasts = toasts.filter((x) => x.id !== t.id);
                  emit();
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
