-- Migration 3: guest access codes, payment timestamps, confirmation numbers, rate limiting.
ALTER TABLE registrations ADD COLUMN access_hash TEXT;   -- SHA-256 of the code shown once to a guest
ALTER TABLE registrations ADD COLUMN submitted_at TEXT;
ALTER TABLE registrations ADD COLUMN decided_at TEXT;
ALTER TABLE registrations ADD COLUMN decided_by TEXT;
CREATE UNIQUE INDEX uq_reg_ref ON registrations(ref) WHERE ref IS NOT NULL;
CREATE INDEX idx_reg_status ON registrations(status);
CREATE TABLE rate_limits (
  key          TEXT PRIMARY KEY,
  count        INTEGER NOT NULL,
  window_start TEXT NOT NULL
);
