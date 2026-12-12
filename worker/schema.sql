-- Control plane for Drawkey documents.
--
-- Everything here is ciphertext. The server's entire job is to store an
-- opaque envelope per slug, hand it back, and refuse writes from callers who
-- cannot prove they hold the edit capability. It never sees a password and
-- never decrypts anything.

CREATE TABLE IF NOT EXISTS docs (
  slug TEXT PRIMARY KEY,

  -- Opaque JSON: the client-owned envelope. The server must treat this as a
  -- blob and never inspect or rewrite it.
  envelope TEXT NOT NULL,

  -- SHA-256 of the document's random write secret, hex encoded. Storing a
  -- hash of a 256-bit random value rather than anything password-derived is
  -- deliberate: a stolen table gives no offline oracle over a password, and
  -- a cracked *view* password would be a content breach.
  write_secret_hash TEXT NOT NULL,

  -- Monotonic, so a client can detect its own writes being rolled back.
  -- Honest caveat: a compromised server can lie about this too. It defends
  -- against other clients and accidental clobbering, not against the host.
  revision INTEGER NOT NULL DEFAULT 1,

  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS docs_updated_at ON docs (updated_at);

-- Best-effort fixed-window rate limiting. D1 is eventually consistent across
-- locations, so this is a throttle against casual abuse, not a hard
-- guarantee; the security boundary is the crypto, not this table.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
