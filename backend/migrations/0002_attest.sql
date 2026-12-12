-- One-time challenges for App Attest. A challenge is deleted when it is used, or
-- by the daily cleanup once it expires.
CREATE TABLE IF NOT EXISTS challenges (
  challenge TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

-- Tokens issued to iPhones that passed App Attest, stored only as salted hashes.
-- Each attestation makes one grant with two tokens: 'phone' for the iPhone itself
-- and 'companion' for the Mac it shares with. Both count against the grant's quota,
-- which `usage` records under 'grant:<grant_id>'. To cut off a grant, delete its rows.
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tokens_by_grant ON tokens (grant_id);
