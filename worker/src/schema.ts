/**
 * Schema, applied idempotently by the Worker on first use (and by
 * `npm run db:migrate`). Kept in TS rather than a .sql file so the Worker can
 * import it without bundler rules, and there is one copy that cannot drift.
 */
export const SCHEMA = `
-- Pensieve sync store (Turso / libSQL).
--
-- The server stores ciphertext and nothing else. Item payloads are encrypted
-- on the device with a vault key the server only ever sees wrapped. What the
-- server does know: usernames, item ids, item kinds, sizes and timestamps.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  -- SHA-256(salt || authKey). authKey is itself the output of 600k PBKDF2
  -- rounds on the device, so a stolen table still costs an attacker the full
  -- PBKDF2 work per password guess.
  auth_salt TEXT NOT NULL,
  auth_hash TEXT NOT NULL,
  -- The vault key, AES-GCM wrapped under a key derived from the master
  -- password. Opaque to the server.
  wrapped_vault_key TEXT NOT NULL,
  -- Per-user change counter. Every write takes the next value, so a device
  -- can ask for "everything since N" and never miss or repeat a change.
  seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device TEXT,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  blob TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS items_user_seq ON items (user_id, seq);

-- Shared notes. A share is a separate copy of one note, encrypted on the
-- device with a key that lives only in the share link's #fragment (which
-- browsers never send to the server), optionally combined with a password.
-- The server can't read shares either; it only serves the ciphertext.
--
-- Anyone can create a share, with no account. The device that creates it
-- gets a random manage key; only its SHA-256 is stored here, and that key is
-- what allows updating or deleting the share later. Shares made by an
-- account (before anonymous sharing) have a user_id and no manage_hash.
CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  manage_hash TEXT,
  blob TEXT NOT NULL,
  -- {"salt": "...", "iterations": N} when a password is required, else NULL.
  kdf TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS shares_user ON shares (user_id);

-- Fixed-window throttle for login and sign-up attempts.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
`;

export const schemaStatements = (): string[] =>
  SCHEMA.replace(/--.*$/gm, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
