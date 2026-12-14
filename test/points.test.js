'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { memoryDb } = require('./helpers');
const P = require('../src/points');
const { isDate, addDays, today } = require('../src/dates');

const sum = (rows) => rows.reduce((s, r) => s + (Array.isArray(r) ? r[1] : r.points), 0);
const ZERO = { rounds: 0, wake: 0, reading: 0, hearing: 0, seva: 0 };
const PERFECT = { rounds: 16, wake: 1, reading: 50, hearing: 45, seva: 1 };

test('one day of sadhana: the standard rules', () => {
  assert.equal(sum(P.entryPoints(PERFECT)), 27);                 // 10 + 5 + 5 + 4 + 3
  assert.equal(sum(P.entryPoints(ZERO)), -31);                   // -16 -4 -5 -3 -3
  assert.equal(sum(P.entryPoints({ ...PERFECT, rounds: 20, reading: 500, hearing: 500 })), 10 + 5 + 5 + 5 + 3); // caps hold
  assert.equal(sum(P.entryPoints({ ...PERFECT, rounds: 15 })), 27 - 10 - 1);   // 15 rounds: loses the +10 and one point
  assert.equal(sum(P.entryPoints({ ...PERFECT, reading: 19 })), 27 - 5 - 3);
  assert.equal(sum(P.entryPoints({ ...PERFECT, reading: 20 })), 27 - 5 + 2);
  assert.equal(sum(P.entryPoints({ ...PERFECT, hearing: 14 })), 27 - 4 - 3);
  assert.equal(sum(P.entryPoints({ ...PERFECT, wake: 0 })), 27 - 5 - 5);
  assert.equal(sum(P.entryPoints({ ...PERFECT, seva: 0 })), 24);
  assert.ok(P.entryPoints(ZERO).some(([r]) => r === 'No japa at all'));
});

test('late entries halve positive points but never reduce a deduction', () => {
  assert.equal(sum(P.entryPoints({ ...PERFECT, late: 1 })), 15);
  assert.equal(sum(P.entryPoints({ ...ZERO, late: 1 })), -31);
  assert.deepEqual(P.entryPoints({ ...PERFECT, rounds: 10, late: 1 }).filter(([r]) => r.startsWith('Japa')), [['Japa 10 rounds, short by 6', -6]]);
  assert.ok(P.entryPoints({ ...PERFECT, late: 1 }).some(([r]) => /Late entry/.test(r)));
});

test('strictness rises with the position and only changes deductions', () => {
  const want = { Visitor: [0.25, 'Very low', -8, -1], Bhakta: [0.5, 'Low', -14, -2], 'Aspiring devotee': [0.75, 'Moderate', -23, -4],
    Shraddhavan: [1, 'Standard', -31, -5], 'Bhakta-vriksha member': [1.25, 'High', -39, -6], 'Initiated devotee': [1.5, 'Highest', -45, -7] };
  for (const [pos, [mult, label, zeroDay, missed]] of Object.entries(want)) {
    const s = P.strictness(pos);
    assert.equal(s.multiplier, mult, pos); assert.equal(s.label, label, pos);
    assert.equal(sum(P.entryPoints(ZERO, mult)), zeroDay, pos);
    assert.equal(P.deduct(-5, mult), missed, pos);
    assert.equal(sum(P.entryPoints(PERFECT, mult)), 27, pos);              // good days are worth the same for everyone
  }
  assert.deepEqual(P.strictness(null), { multiplier: 1, label: 'Standard' });
  assert.deepEqual(P.strictness('Nonsense'), { multiplier: 1, label: 'Standard' });
  for (const m of [0.25, 0.5, 0.75, 1, 1.25, 1.5]) for (const [, p] of P.entryPoints(ZERO, m)) assert.ok(p <= -1, 'every deduction costs at least 1');
});

test('date helpers: real dates only, day arithmetic across months, temple time zone', () => {
  assert.ok(isDate('2026-02-28')); assert.ok(isDate('2028-02-29'));
  for (const bad of ['2026-02-29', '2026-13-01', '2026-00-10', '26-01-01', '2026-1-1', '', null, 20260101, '2026-01-01T00:00', ' 2026-01-01'])
    assert.equal(isDate(bad), false, String(bad));
  assert.equal(addDays('2026-03-01', -1), '2026-02-28'); assert.equal(addDays('2026-12-31', 1), '2027-01-01'); assert.equal(addDays('2026-11-10', 0), '2026-11-10');
  const ms = Date.parse('2026-11-04T19:00:00Z');                 // 00:30 on 5 Nov in India
  assert.equal(today(ms, 'UTC'), '2026-11-04'); assert.equal(today(ms, 'Asia/Kolkata'), '2026-11-05');
});

function world() {
  const db = memoryDb();
  const add = (id, role, fac, position, since) => db.prepare('INSERT INTO users (id,name,role,facilitator_id,position,password_hash,since) VALUES (?,?,?,?,?,?,?)')
    .run(id, id.toUpperCase(), role, fac, position, 'x', since);
  add('admin', 'admin', null, null, '2026-01-01');
  return { db, add, entry: (u, d, e = PERFECT) => db.prepare('INSERT INTO sadhana_entries (user_id,date,rounds,wake,reading,hearing,seva,late) VALUES (?,?,?,?,?,?,?,?)').run(u, d, e.rounds, e.wake, e.reading, e.hearing, e.seva, e.late || 0) };
}
const TODAY = '2026-11-10';
const range = (db, u, name) => P.windowRange(name, TODAY);

test('ledger: a new devotee starts at zero and is only penalised for days after joining', () => {
  const { db, add } = world(); add('m1', 'mem', 'admin', 'Shraddhavan', TODAY);
  const u = db.prepare("SELECT * FROM users WHERE id='m1'").get();
  assert.equal(P.total(db, u, range(db, u, 'all')), 0);
  db.prepare("UPDATE users SET since = '2026-11-07' WHERE id='m1'").run();
  const u2 = db.prepare("SELECT * FROM users WHERE id='m1'").get();
  assert.equal(P.total(db, u2, range(db, u2, 'all')), 3 * (-36));       // 7th, 8th, 9th missed; today is not missed yet
});

test('ledger: today without an entry is not penalised, days before the ID existed are not penalised', () => {
  const { db, add } = world(); add('m1', 'mem', 'admin', 'Shraddhavan', '2026-11-09');
  const u = db.prepare("SELECT * FROM users WHERE id='m1'").get();
  const l = P.ledger(db, u, range(db, u, 'week'));
  assert.deepEqual([...new Set(l.map((r) => r.date))], ['2026-11-09']);
  assert.equal(sum(l), -36);
});

test('ledger: windows are today, 7 days, 30 days and true all-time', () => {
  const { db, add, entry } = world(); add('m1', 'mem', 'admin', 'Shraddhavan', addDays(TODAY, -99));
  const u = db.prepare("SELECT * FROM users WHERE id='m1'").get();
  for (let i = 0; i < 100; i++) entry('m1', addDays(TODAY, -i));        // a perfect 100-day streak
  assert.equal(P.total(db, u, range(db, u, 'today')), 27);
  assert.equal(P.total(db, u, range(db, u, 'week')), 7 * 27);
  assert.equal(P.total(db, u, range(db, u, 'month')), 30 * 27);
  assert.equal(P.total(db, u, range(db, u, 'all')), 100 * 27);      // all-time sees all 100 days, unlike a 30-day view
  const s = P.summary(db, u, TODAY);
  assert.deepEqual(s.totals, { today: 27, week: 189, month: 810, all: 2700 });
  assert.equal(s.daily.length, 7); assert.equal(s.daily[6].date, TODAY); assert.ok(s.daily.every((d) => d.points === 27));
  assert.equal(s.strictness.label, 'Standard');
});

test('ledger: strictness scales every kind of deduction', () => {
  const mk = (pos) => {
    const { db, add } = world(); add('m1', 'mem', 'admin', pos, '2026-11-01');
    db.prepare("INSERT INTO classes (id,name,date) VALUES (1,'Gita','2026-11-08')").run();
    db.prepare("INSERT INTO class_attendance VALUES (1,'m1',0)").run();
    db.prepare("INSERT INTO seva (user_id,text,due) VALUES ('m1','Kitchen','2026-11-08')").run();
    db.prepare("INSERT INTO events (id,name,date,points) VALUES (1,'Feast','2026-11-08',20)").run();
    db.prepare("INSERT INTO registrations (event_id,user_id,status) VALUES (1,'m1','free')").run();
    const u = db.prepare("SELECT * FROM users WHERE id='m1'").get();
    return P.ledger(db, u, { from: '2026-11-08', to: '2026-11-08', today: TODAY });
  };
  const byReason = (l, re) => l.find((r) => re.test(r.reason)).points;
  const visitor = mk('Visitor'), standard = mk('Shraddhavan'), initiated = mk('Initiated devotee');
  assert.deepEqual([visitor, standard, initiated].map((l) => byReason(l, /absent/)), [-1, -5, -7]);
  assert.deepEqual([visitor, standard, initiated].map((l) => byReason(l, /Seva not done/)), [-1, -5, -7]);
  assert.deepEqual([visitor, standard, initiated].map((l) => byReason(l, /not attended/)), [-5, -20, -30]);
  assert.deepEqual([visitor, standard, initiated].map((l) => byReason(l, /No entry for the day/)), [-1, -5, -7]);
});

test('ledger: class, seva and event rules', () => {
  const { db, add } = world(); add('m1', 'mem', 'admin', 'Shraddhavan', '2026-11-01');
  db.prepare("INSERT INTO classes (id,name,date) VALUES (1,'Present class','2026-11-09'),(2,'Absent class','2026-11-09')").run();
  db.prepare("INSERT INTO class_attendance VALUES (1,'m1',1),(2,'m1',0)").run();
  db.prepare("INSERT INTO seva (user_id,text,due,done) VALUES ('m1','Done early','2026-11-09',1),('m1','Due today','2026-11-10',0),('m1','Future','2026-11-12',0),('m1','Overdue','2026-11-09',0)").run();
  db.prepare("INSERT INTO events (id,name,date,points) VALUES (1,'Went',?,10),(2,'Skipped','2026-11-09',10),(3,'Tomorrow','2026-11-11',10),(4,'Free of points','2026-11-09',0),(5,'Not registered','2026-11-09',10)").run('2026-11-09');
  db.prepare("INSERT INTO registrations (event_id,user_id,status,attended) VALUES (1,'m1','free',1),(2,'m1','free',0),(3,'m1','free',0),(4,'m1','free',0)").run();
  const u = db.prepare("SELECT * FROM users WHERE id='m1'").get();
  const l = P.ledger(db, u, { from: '2026-11-09', to: '2026-11-10', today: TODAY }).filter((r) => !/^No entry/.test(r.reason));
  const get = (re) => l.filter((r) => re.test(r.reason));
  assert.equal(get(/Present class present/)[0].points, 3); assert.equal(get(/Absent class absent/)[0].points, -5);
  assert.equal(get(/Seva done: Done early/)[0].points, 3); assert.equal(get(/Seva not done: Overdue/)[0].points, -5);
  assert.equal(get(/Due today|Future/).length, 0);                                // not yet overdue
  assert.equal(get(/Event attended: Went/)[0].points, 10); assert.equal(get(/Registered, not attended: Skipped/)[0].points, -10);
  assert.equal(get(/Tomorrow|Free of points|Not registered/).length, 0);          // future, zero-point and unregistered events do nothing
});

test('ledger: newest first, and history before the ID date still counts when entries exist', () => {
  const { db, add, entry } = world(); add('m1', 'mem', 'admin', 'Shraddhavan', '2026-11-05');
  entry('m1', '2026-11-01'); entry('m1', '2026-11-09');
  const u = db.prepare("SELECT * FROM users WHERE id='m1'").get();
  const l = P.ledger(db, u, range(db, u, 'all'));
  assert.equal(l[0].date, '2026-11-09'); assert.equal(l[l.length - 1].date, '2026-11-01');
  assert.equal(sum(l.filter((r) => r.date === '2026-11-01')), 27);
});

test('leaderboard: sorted, top 10, names and points only, skips admin and deactivated', () => {
  const { db, add, entry } = world();
  for (let i = 1; i <= 12; i++) { add('m' + i, 'mem', 'admin', 'Shraddhavan', '2026-11-09'); entry('m' + i, TODAY, { ...PERFECT, rounds: i }); }
  add('ghost', 'mem', 'admin', 'Shraddhavan', '2026-11-09'); entry('ghost', TODAY); db.prepare("UPDATE users SET active = 0 WHERE id='ghost'").run();
  const top = P.leaderboard(db, TODAY, 'week');
  assert.equal(top.length, 10);
  assert.deepEqual(Object.keys(top[0]).sort(), ['name', 'points', 'rank']);
  assert.ok(top.every((r, i) => r.rank === i + 1 && (i === 0 || top[i - 1].points >= r.points)));
  assert.ok(!top.some((r) => r.name === 'GHOST' || r.name === 'ADMIN'));
  assert.equal(top[0].name, 'M12');
  add('a1', 'mem', 'admin', 'Shraddhavan', '2026-11-09'); add('a2', 'mem', 'admin', 'Shraddhavan', '2026-11-09');
  entry('a1', TODAY, { ...PERFECT, rounds: 0 }); entry('a2', TODAY, { ...PERFECT, rounds: 0 });
  const all = P.leaderboard(db, TODAY, 'all', 100);
  const tie = all.filter((r) => r.name === 'A1' || r.name === 'A2');
  assert.deepEqual(tie.map((r) => r.name), ['A1', 'A2']);                         // ties are ordered by name
});
