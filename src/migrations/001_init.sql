-- Migration 1: full schema. Money is stored in whole rupees. Dates are ISO text (YYYY-MM-DD).
CREATE TABLE users (
  id             TEXT PRIMARY KEY CHECK (length(id) BETWEEN 2 AND 32 AND id NOT GLOB '*[^a-z0-9_]*'),
  name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  phone          TEXT NOT NULL DEFAULT '' CHECK (length(phone) <= 20),
  centre         TEXT NOT NULL DEFAULT 'Main Temple' CHECK (length(centre) <= 80),
  position       TEXT CHECK (position IS NULL OR position IN
                   ('Visitor','Bhakta','Aspiring devotee','Shraddhavan','Bhakta-vriksha member','Initiated devotee')),
  role           TEXT NOT NULL CHECK (role IN ('admin','fac','mem')),
  facilitator_id TEXT REFERENCES users(id),
  password_hash  TEXT NOT NULL,
  must_change    INTEGER NOT NULL DEFAULT 0 CHECK (must_change IN (0,1)),
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  since          TEXT NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (id <> facilitator_id),
  CHECK (role = 'admin' OR facilitator_id IS NOT NULL)
);
CREATE INDEX idx_users_facilitator ON users(facilitator_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE login_attempts (
  key          TEXT PRIMARY KEY,
  fails        INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT
);

CREATE TABLE sadhana_entries (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date       TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  rounds     INTEGER NOT NULL CHECK (rounds BETWEEN 0 AND 64),
  wake       INTEGER NOT NULL CHECK (wake IN (0,1)),
  reading    INTEGER NOT NULL CHECK (reading BETWEEN 0 AND 1440),
  hearing    INTEGER NOT NULL CHECK (hearing BETWEEN 0 AND 1440),
  seva       INTEGER NOT NULL CHECK (seva IN (0,1)),
  late       INTEGER NOT NULL DEFAULT 0 CHECK (late IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, date)
) WITHOUT ROWID;

CREATE TABLE classes (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
);
CREATE TABLE class_attendance (
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  present  INTEGER NOT NULL CHECK (present IN (0,1)),
  PRIMARY KEY (class_id, user_id)
) WITHOUT ROWID;

CREATE TABLE seva (
  id      INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text    TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 200),
  due     TEXT NOT NULL CHECK (due GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  done    INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0,1))
);
CREATE INDEX idx_seva_user ON seva(user_id);

CREATE TABLE events (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  date       TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  time       TEXT NOT NULL DEFAULT '' CHECK (length(time) <= 20),
  place      TEXT NOT NULL DEFAULT '' CHECK (length(place) <= 120),
  points     INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
  seats      INTEGER NOT NULL DEFAULT 0 CHECK (seats >= 0),          -- 0 = unlimited
  fee        INTEGER NOT NULL DEFAULT 0 CHECK (fee BETWEEN 0 AND 100000), -- per person, 0 = free
  info       TEXT NOT NULL DEFAULT '' CHECK (length(info) <= 300),
  closed     INTEGER NOT NULL DEFAULT 0 CHECK (closed IN (0,1)),
  photo_file TEXT,                                                     -- file name inside the uploads folder
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One table for devotee and guest registrations: exactly one of user_id / guest_phone is set.
CREATE TABLE registrations (
  id              INTEGER PRIMARY KEY,
  event_id        INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id         TEXT REFERENCES users(id) ON DELETE CASCADE,
  guest_name      TEXT CHECK (guest_name IS NULL OR length(guest_name) BETWEEN 1 AND 80),
  guest_phone     TEXT CHECK (guest_phone IS NULL OR guest_phone GLOB '[0-9]*' AND length(guest_phone) BETWEEN 7 AND 15),
  people          INTEGER NOT NULL DEFAULT 1 CHECK (people BETWEEN 1 AND 10),
  amount          INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0),
  status          TEXT NOT NULL CHECK (status IN ('free','pending','submitted','paid','rejected')),
  how             TEXT NOT NULL DEFAULT '',
  utr             TEXT,
  screenshot_file TEXT,
  ref             TEXT,
  note            TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  attended        INTEGER NOT NULL DEFAULT 0 CHECK (attended IN (0,1)),
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((user_id IS NOT NULL) <> (guest_phone IS NOT NULL)),
  CHECK (user_id IS NOT NULL OR guest_name IS NOT NULL)
);
CREATE UNIQUE INDEX uq_reg_user  ON registrations(event_id, user_id)     WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX uq_reg_guest ON registrations(event_id, guest_phone) WHERE guest_phone IS NOT NULL;
CREATE UNIQUE INDEX uq_reg_utr   ON registrations(utr)                   WHERE utr IS NOT NULL AND utr <> '';
CREATE INDEX idx_reg_event ON registrations(event_id);

CREATE TABLE refunds (
  id       INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  amount   INTEGER NOT NULL CHECK (amount >= 0),
  done     INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0,1))
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);   -- e.g. payment_qr_file

CREATE TABLE audit_log (
  id     INTEGER PRIMARY KEY,
  at     TEXT NOT NULL DEFAULT (datetime('now')),
  actor  TEXT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
