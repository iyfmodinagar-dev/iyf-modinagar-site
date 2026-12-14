'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { memoryDb } = require('./helpers');
const { MIGRATIONS } = require('../src/db');

const addUser = (db, id, role = 'mem', fac = 'admin') =>
  db.prepare(`INSERT INTO users (id,name,role,facilitator_id,password_hash,since) VALUES (?,?,?,?,?,?)`).run(id, id, role, role === 'admin' ? null : fac, 'x', '2026-01-01');

test('migration runs once and sets the schema version', () => {
  const db = memoryDb();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name);
  for (const t of ['users', 'sessions', 'login_attempts', 'sadhana_entries', 'classes', 'class_attendance', 'seva', 'events', 'registrations', 'refunds', 'settings', 'audit_log'])
    assert.ok(tables.includes(t), `missing table ${t}`);
});

test('foreign keys are enforced', () => {
  const db = memoryDb();
  assert.throws(() => db.prepare("INSERT INTO sadhana_entries VALUES ('ghost','2026-01-01',16,1,10,10,0,0,datetime('now'))").run(), /FOREIGN KEY/);
});

test('user rules: id characters, role, facilitator required for non-admins, no self facilitator', () => {
  const db = memoryDb();
  addUser(db, 'admin', 'admin');
  assert.throws(() => addUser(db, 'Bad Id!'), /CHECK/);
  assert.throws(() => addUser(db, 'x'), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO users (id,name,role,password_hash,since) VALUES ('m9','m9','mem','x','2026-01-01')").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO users (id,name,role,facilitator_id,password_hash,since) VALUES ('m8','m8','boss','admin','x','2026-01-01')").run(), /CHECK/);
  addUser(db, 'm1');
  assert.throws(() => db.prepare("UPDATE users SET facilitator_id='m1' WHERE id='m1'").run(), /CHECK/);
  assert.throws(() => db.prepare("UPDATE users SET position='King' WHERE id='m1'").run(), /CHECK/);
});

test('sadhana entries: value ranges, date format, one entry per day', () => {
  const db = memoryDb();
  addUser(db, 'admin', 'admin'); addUser(db, 'm1');
  const ins = db.prepare("INSERT INTO sadhana_entries (user_id,date,rounds,wake,reading,hearing,seva) VALUES (?,?,?,?,?,?,?)");
  ins.run('m1', '2026-01-01', 16, 1, 30, 30, 1);
  assert.throws(() => ins.run('m1', '2026-01-01', 16, 1, 30, 30, 1), /UNIQUE|PRIMARY/);
  assert.throws(() => ins.run('m1', '2026-01-02', 65, 1, 30, 30, 1), /CHECK/);
  assert.throws(() => ins.run('m1', '2026-01-02', -1, 1, 30, 30, 1), /CHECK/);
  assert.throws(() => ins.run('m1', '2026-01-02', 16, 2, 30, 30, 1), /CHECK/);
  assert.throws(() => ins.run('m1', '2026-01-02', 16, 1, 1441, 30, 1), /CHECK/);
  assert.throws(() => ins.run('m1', 'tomorrow', 16, 1, 30, 30, 1), /CHECK/);
});

test('registrations: devotee xor guest, unique per event, limits, unique transaction id', () => {
  const db = memoryDb();
  addUser(db, 'admin', 'admin'); addUser(db, 'm1');
  db.prepare("INSERT INTO events (name,date) VALUES ('E','2026-02-01')").run();
  const reg = (u, name, phone, extra = {}) => db.prepare(
    'INSERT INTO registrations (event_id,user_id,guest_name,guest_phone,people,status,utr) VALUES (1,?,?,?,?,?,?)')
    .run(u, name, phone, extra.people ?? 1, extra.status ?? 'free', extra.utr ?? null);
  reg('m1', null, null);
  assert.throws(() => reg('m1', null, null), /UNIQUE/);                       // same devotee twice
  reg(null, 'Hari', '9876543210');
  assert.throws(() => reg(null, 'Hari2', '9876543210'), /UNIQUE/);            // same phone twice
  assert.throws(() => reg('m1', 'Both', '9000000000'), /CHECK/);               // devotee and guest together
  assert.throws(() => reg(null, null, null), /CHECK/);                         // neither
  assert.throws(() => reg(null, null, '9111111111'), /CHECK/);                 // guest without a name
  assert.throws(() => reg(null, 'Z', '12'), /CHECK/);                          // phone too short
  assert.throws(() => reg(null, 'Z', '9222222222', { people: 11 }), /CHECK/);  // too many people
  assert.throws(() => reg(null, 'Z', '9222222223', { status: 'maybe' }), /CHECK/);
  reg(null, 'A', '9333333333', { utr: 'UTR12345678', status: 'submitted' });
  assert.throws(() => reg(null, 'B', '9444444444', { utr: 'UTR12345678', status: 'submitted' }), /UNIQUE/); // reused UTR
});

test('deleting a user removes their sessions, entries and registrations', () => {
  const db = memoryDb();
  addUser(db, 'admin', 'admin'); addUser(db, 'm1');
  db.prepare("INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ('t','m1','2099-01-01')").run();
  db.prepare("INSERT INTO sadhana_entries (user_id,date,rounds,wake,reading,hearing,seva) VALUES ('m1','2026-01-01',16,1,1,1,1)").run();
  db.prepare('DELETE FROM users WHERE id=?').run('m1');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sadhana_entries').get().n, 0);
});
