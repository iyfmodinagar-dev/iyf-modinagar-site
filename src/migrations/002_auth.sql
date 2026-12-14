-- Migration 2: login lockout bookkeeping and a faster session cleanup.
ALTER TABLE login_attempts ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_sessions_expires ON sessions(expires_at);
