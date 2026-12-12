import { useState } from "react";
import { validateSlug } from "../lib/slug";

/**
 * The door to a document: create one, or open one with its password.
 *
 * Two passwords on create, because that is what makes the view/edit split
 * real rather than a label the server applies. The *edit* password is the
 * required one -- it is the creator's own key, and without it they could open
 * their document but never save it. The view password is the optional second
 * key you hand to readers.
 *
 * The open side takes a single field and works out which tier it unlocks.
 * Asking people to pick a role before they know which password they hold
 * would be a worse prompt for exactly the same information.
 */

type Props = {
  /** Slug already in the URL, meaning "open this one". */
  slug: string | null;
  onCreate: (input: { slug: string | null; editPassword: string; viewPassword?: string }) => Promise<void>;
  onOpen: (slug: string, password: string) => Promise<void>;
  busy: boolean;
  error: string | null;
};

export function DocGate({ slug, onCreate, onOpen, busy, error }: Props) {
  const opening = slug !== null;

  const [password, setPassword] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [viewPassword, setViewPassword] = useState("");
  const [customSlug, setCustomSlug] = useState("");
  const [slugError, setSlugError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;

    if (opening) {
      if (!password) return;
      await onOpen(slug, password);
      return;
    }

    // Validate eagerly, but fall back to a generated slug rather than
    // blocking someone who just wants a working link.
    let chosen: string | null = null;
    if (customSlug.trim()) {
      const check = validateSlug(customSlug);
      if (!check.ok) {
        setSlugError(slugProblemText(check.problem));
        return;
      }
      chosen = customSlug.trim().toLowerCase();
    }
    setSlugError(null);

    if (!editPassword) return;
    await onCreate({ slug: chosen, editPassword, viewPassword: viewPassword || undefined });
  };

  return (
    <div className="gate-scrim">
      <form className="gate" onSubmit={submit}>
        <h1 className="gate-title">{opening ? "Open this document" : "New document"}</h1>
        <p className="gate-blurb">
          {opening
            ? "Everything is encrypted in your browser. The password is never sent to the server — if it is lost, the document cannot be recovered."
            : "This link is yours to share. The edit password saves the document; the optional view password gives people a read-only copy they cannot change."}
        </p>

        {opening ? (
          <label className="gate-field">
            <span>Password</span>
            <input
              type="password"
              autoFocus
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Password"
              autoComplete="current-password"
            />
          </label>
        ) : (
          <>
            <label className="gate-field">
              <span>Link (optional)</span>
              <input
                type="text"
                value={customSlug}
                onChange={(event) => {
                  setCustomSlug(event.target.value);
                  setSlugError(null);
                }}
                placeholder="leave blank for a generated link"
                spellCheck={false}
                autoCapitalize="none"
              />
              {slugError && <em className="gate-error">{slugError}</em>}
            </label>

            <label className="gate-field">
              <span>Password to edit</span>
              <input
                type="password"
                name="editPassword"
                autoFocus
                value={editPassword}
                onChange={(event) => setEditPassword(event.target.value)}
                placeholder="Required — this is your key"
                autoComplete="new-password"
              />
              <em className="gate-note">
                This is the key you will save with, and anyone else who gets it can change the
                document. It cannot be reset — if it is lost, the document stays encrypted forever.
              </em>
            </label>

            <label className="gate-field">
              <span>Password to view (optional)</span>
              <input
                type="password"
                name="viewPassword"
                value={viewPassword}
                onChange={(event) => setViewPassword(event.target.value)}
                placeholder="Leave blank to share only with editors"
                autoComplete="new-password"
              />
              <em className="gate-note">
                People with this password can read the document and nothing else — no editing, even
                though the server cannot tell the difference.
              </em>
            </label>
          </>
        )}

        {error && <p className="gate-error">{error}</p>}

        <button type="submit" className="btn btn-primary gate-submit" disabled={busy}>
          {busy ? "Working…" : opening ? "Open" : "Create link"}
        </button>
      </form>
    </div>
  );
}

function slugProblemText(problem: string): string {
  switch (problem) {
    case "empty":
      return "Enter a link, or leave it blank to have one generated.";
    case "too-short":
      return "Links must be at least 3 characters.";
    case "too-long":
      return "Links must be 48 characters or fewer.";
    case "reserved":
      return "That link is reserved. Try another.";
    default:
      return "Use lowercase letters, numbers and single hyphens.";
  }
}
