'use strict';
const { POSITIONS, MULTIPLIERS, STRICTNESS_LABELS } = require('./constants');
const { addDays } = require('./dates');

// Strictness: deductions are multiplied by a number that rises with the devotee's position.
function strictness(position) {
  const i = POSITIONS.indexOf(position);
  return { multiplier: MULTIPLIERS[i] ?? 1, label: STRICTNESS_LABELS[i] ?? 'Standard' };
}
// A deduction is scaled and rounded, but is never smaller than 1 point.
const deduct = (p, m) => Math.min(-1, Math.round(p * m));

// Points for one day's sadhana entry. Returns [[reason, points], ...]. Positive points are halved for late entries.
function entryPoints(e, m = 1) {
  const out = [];
  const k = e.late ? 0.5 : 1;
  const add = (reason, p) => out.push([reason, p > 0 ? Math.round(p * k) : deduct(p, m)]);
  const r = e.rounds;
  if (r >= 16) add(`Japa ${r} rounds`, 10); else add(`Japa ${r} rounds, short by ${16 - r}`, -(16 - r));
  if (!r) add('No japa at all', -4);
  if (e.wake) add('Mangala arati', 5); else add('Missed mangala arati', -5);
  if (e.reading < 20) add('Reading under 20 min', -3); else add(`Reading ${e.reading} min`, Math.min(5, Math.floor(e.reading / 10)));
  if (e.hearing < 15) add('Hearing under 15 min', -3); else add(`Hearing ${e.hearing} min`, Math.min(5, Math.floor(e.hearing / 10)));
  if (e.seva) add('Seva done', 3);
  if (e.late) out.push(['Late entry: positive points halved', 0]);
  return out;
}

const ZERO_DAY = { rounds: 0, wake: 0, reading: 0, hearing: 0, seva: 0, late: 0 };

// Every point change for a devotee between two dates (inclusive), newest first.
// Reads sadhana entries, class attendance, seva and events. Nothing is stored: the score is always recalculated.
function ledger(db, user, { from, to, today }) {
  const m = strictness(user.position).multiplier;
  const out = [];
  const push = (date, reason, points) => out.push({ date, reason, points });

  const entries = new Map(db.prepare('SELECT * FROM sadhana_entries WHERE user_id = ? AND date BETWEEN ? AND ?').all(user.id, from, to).map((e) => [e.date, e]));
  const first = db.prepare('SELECT MIN(date) d FROM sadhana_entries WHERE user_id = ?').get(user.id).d;
  const bound = first && first < user.since ? first : user.since;       // nothing to look at before this date
  for (let d = from < bound ? bound : from; d <= to; d = addDays(d, 1)) {
    const e = entries.get(d);
    if (e) { for (const [reason, p] of entryPoints(e, m)) push(d, reason, p); continue; }
    // A missed day costs points, but only for past days after the ID was created.
    if (d < today && d >= user.since) {
      for (const [reason, p] of entryPoints(ZERO_DAY, m)) push(d, `No entry: ${reason}`, p);
      push(d, 'No entry for the day', deduct(-5, m));
    }
  }

  for (const c of db.prepare(`SELECT c.name, c.date, a.present FROM class_attendance a JOIN classes c ON c.id = a.class_id
                              WHERE a.user_id = ? AND c.date BETWEEN ? AND ?`).all(user.id, from, to))
    push(c.date, `${c.name} ${c.present ? 'present' : 'absent'}`, c.present ? 3 : deduct(-5, m));

  for (const s of db.prepare('SELECT text, due, done FROM seva WHERE user_id = ? AND due BETWEEN ? AND ? AND due <= ?').all(user.id, from, to, today)) {
    if (s.done) push(s.due, `Seva done: ${s.text}`, 3);
    else if (s.due < today) push(s.due, `Seva not done: ${s.text}`, deduct(-5, m));
  }

  for (const ev of db.prepare(`SELECT e.name, e.date, e.points, r.attended FROM registrations r JOIN events e ON e.id = r.event_id
                               WHERE r.user_id = ? AND e.date BETWEEN ? AND ? AND e.date <= ? AND e.points > 0`).all(user.id, from, to, today)) {
    if (ev.attended) push(ev.date, `Event attended: ${ev.name}`, ev.points);
    else if (ev.date < today) push(ev.date, `Registered, not attended: ${ev.name}`, deduct(-ev.points, m));
  }

  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));   // stable: keeps the order within a day
}

const sum = (rows) => rows.reduce((s, r) => s + r.points, 0);
const total = (db, user, range) => sum(ledger(db, user, range));

const WINDOWS = { today: 0, week: 6, month: 29 };            // days back from today, inclusive
const ALL_TIME_FROM = '0001-01-01';
function windowRange(name, today) {
  return { from: name === 'all' ? ALL_TIME_FROM : addDays(today, -WINDOWS[name]), to: today, today };
}

// Today / week / month / all-time totals plus one total per day for the last 7 days.
function summary(db, user, today) {
  const month = ledger(db, user, windowRange('month', today));
  const inWindow = (from) => sum(month.filter((r) => r.date >= from));
  const daily = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(today, -i);
    daily.push({ date: d, points: sum(month.filter((r) => r.date === d)) });
  }
  return {
    totals: { today: inWindow(today), week: inWindow(addDays(today, -6)), month: sum(month), all: total(db, user, windowRange('all', today)) },
    daily,
    strictness: strictness(user.position),
    history: month.slice(0, 60),
  };
}

// Names and scores of the top devotees for a period. Admins and deactivated devotees are left out.
function leaderboard(db, today, period, limit = 10) {
  const range = windowRange(period, today);
  return db.prepare("SELECT * FROM users WHERE role <> 'admin' AND active = 1").all()
    .map((u) => ({ name: u.name, points: total(db, u, range) }))
    .sort((a, b) => b.points - a.points || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((r, i) => ({ rank: i + 1, ...r }));
}

module.exports = { strictness, deduct, entryPoints, ledger, total, summary, leaderboard, windowRange };
