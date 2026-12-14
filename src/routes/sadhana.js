'use strict';
const { HttpError } = require('../http');
const A = require('../auth');
const P = require('../points');
const V = require('../validate');
const { isDate, addDays } = require('../dates');

// Everything a devotee (or the people allowed to look after them) can read about one person.
function entriesFor(db, user, today, days) {
  const from = addDays(today, -(days - 1));
  const rows = db.prepare('SELECT * FROM sadhana_entries WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date DESC').all(user.id, from, today);
  const ledger = P.ledger(db, user, { from, to: today, today });
  return rows.map((e) => {
    const mine = ledger.filter((r) => r.date === e.date);
    return { date: e.date, rounds: e.rounds, wake: !!e.wake, reading: e.reading, hearing: e.hearing, seva: !!e.seva, late: !!e.late,
             points: mine.reduce((s, r) => s + r.points, 0), reasons: mine.map((r) => ({ reason: r.reason, points: r.points })) };
  });
}
function attendanceFor(db, user, today) {
  const classes = db.prepare(`SELECT c.name, c.date, a.present FROM class_attendance a JOIN classes c ON c.id = a.class_id
                              WHERE a.user_id = ? ORDER BY c.date DESC`).all(user.id);
  const month = classes.filter((c) => c.date > addDays(today, -30));
  const present = month.filter((c) => c.present).length;
  return { percent: month.length ? Math.round((present / month.length) * 100) : null, present, total: month.length,
           classes: classes.map((c) => ({ name: c.name, date: c.date, present: !!c.present })) };
}
const sevaFor = (db, user, today) => db.prepare('SELECT id, text, due, done FROM seva WHERE user_id = ? ORDER BY due DESC').all(user.id)
  .map((s) => ({ id: s.id, text: s.text, due: s.due, done: !!s.done, overdue: !s.done && s.due < today }));

// A person you may not look at looks the same as one who does not exist.
function viewable(ctx, id) {
  const row = A.canView(ctx.db, ctx.user, id) && ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'Not found.', 'not_found');
  return row;
}
const daysParam = (q) => { const n = Number(q); return Number.isInteger(n) && n >= 1 && n <= 60 ? n : 7; };
const DEVOTEES = { roles: ['mem', 'fac'] };       // the admin has no sadhana of their own

module.exports = function sadhanaRoutes(router) {
  // Save my sadhana for today (on time) or yesterday (late). Editing an entry after its day counts as late.
  router.put('/api/sadhana/:date', A.guard(DEVOTEES, (ctx) => {
    const { db, params, body, user } = ctx;
    const today = ctx.today();
    if (!isDate(params.date)) throw V.bad('Date must be YYYY-MM-DD.');
    if (params.date !== today && params.date !== addDays(today, -1)) throw V.bad('You can only fill in today or yesterday.');
    V.onlyKeys(body, ['rounds', 'wake', 'reading', 'hearing', 'seva']);
    const e = {
      rounds: V.int(body.rounds, 0, 64, 'Japa rounds'), wake: V.flag(body.wake, 'Mangala arati'),
      reading: V.int(body.reading, 0, 1440, 'Reading minutes'), hearing: V.int(body.hearing, 0, 1440, 'Hearing minutes'),
      seva: V.flag(body.seva, 'Seva'), late: params.date === today ? 0 : 1,
    };
    db.prepare(`INSERT INTO sadhana_entries (user_id,date,rounds,wake,reading,hearing,seva,late) VALUES (?,?,?,?,?,?,?,?)
                ON CONFLICT(user_id,date) DO UPDATE SET rounds=excluded.rounds, wake=excluded.wake, reading=excluded.reading,
                  hearing=excluded.hearing, seva=excluded.seva, late=excluded.late, updated_at=datetime('now')`)
      .run(user.id, params.date, e.rounds, e.wake, e.reading, e.hearing, e.seva, e.late);
    const reasons = P.entryPoints(e, P.strictness(user.position).multiplier).map(([reason, points]) => ({ reason, points }));
    return { date: params.date, late: !!e.late, points: reasons.reduce((s, r) => s + r.points, 0), reasons };
  }));

  router.get('/api/sadhana', A.guard(DEVOTEES, (ctx) => ({ entries: entriesFor(ctx.db, ctx.user, ctx.today(), daysParam(new URL(ctx.req.url, 'http://x').searchParams.get('days'))) })));
  router.get('/api/users/:id/sadhana', A.guard((ctx) => ({ entries: entriesFor(ctx.db, viewable(ctx, ctx.params.id), ctx.today(), daysParam(new URL(ctx.req.url, 'http://x').searchParams.get('days'))) })));

  router.get('/api/points/me', A.guard(DEVOTEES, (ctx) => P.summary(ctx.db, ctx.user, ctx.today())));
  router.get('/api/users/:id/points', A.guard((ctx) => P.summary(ctx.db, viewable(ctx, ctx.params.id), ctx.today())));

  router.get('/api/attendance/me', A.guard(DEVOTEES, (ctx) => attendanceFor(ctx.db, ctx.user, ctx.today())));
  router.get('/api/users/:id/attendance', A.guard((ctx) => attendanceFor(ctx.db, viewable(ctx, ctx.params.id), ctx.today())));

  router.get('/api/seva/me', A.guard(DEVOTEES, (ctx) => ({ seva: sevaFor(ctx.db, ctx.user, ctx.today()) })));
  router.get('/api/users/:id/seva', A.guard((ctx) => ({ seva: sevaFor(ctx.db, viewable(ctx, ctx.params.id), ctx.today()) })));
  // Only the person it was assigned to can mark it done.
  router.post('/api/seva/:id/done', A.guard(DEVOTEES, ({ db, params, user }) => {
    const r = db.prepare('UPDATE seva SET done = 1 WHERE id = ? AND user_id = ?').run(Number(params.id) || 0, user.id);
    if (!r.changes) throw new HttpError(404, 'Not found.', 'not_found');
  }));
};
