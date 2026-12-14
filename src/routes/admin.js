'use strict';
const { HttpError } = require('../http');
const { tx } = require('../db');
const A = require('../auth');
const P = require('../points');
const V = require('../validate');
const { POSITIONS } = require('../constants');
const { isDate, addDays } = require('../dates');

const ADMIN = { roles: ['admin'] };
const PHONE_RE = /^[0-9+() -]{0,20}$/;
const getUser = (db, id) => { const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id); if (!u) throw new HttpError(404, 'Not found.', 'not_found'); return u; };
const devotee = (db, id) => { const u = db.prepare("SELECT * FROM users WHERE id = ? AND role <> 'admin' AND active = 1").get(id); if (!u) throw V.bad('Choose an active devotee.'); return u; };

module.exports = function adminRoutes(router) {
  // ---- devotee details, role and facilitator, with the chain rules ----
  router.patch('/api/admin/users/:id', A.guard(ADMIN, (ctx) => {
    const { db, params, body, user: admin } = ctx;
    const target = getUser(db, params.id);
    V.onlyKeys(body, ['name', 'phone', 'centre', 'position', 'role', 'facilitatorId']);
    if (target.role === 'admin' && ['position', 'role', 'facilitatorId'].some((k) => body[k] !== undefined)) throw V.bad('The admin account cannot be changed that way.');
    const next = {};
    if (body.name !== undefined) next.name = V.text(body.name, 1, 80, 'Name');
    if (body.phone !== undefined) { if (typeof body.phone !== 'string' || !PHONE_RE.test(body.phone)) throw V.bad('Phone can only have digits, spaces, + ( ) -.'); next.phone = body.phone; }
    if (body.centre !== undefined) next.centre = V.text(body.centre, 1, 80, 'Temple or centre');
    if (body.position !== undefined) { if (!POSITIONS.includes(body.position)) throw V.bad('Choose a valid position.'); next.position = body.position; }
    if (body.role !== undefined && body.role !== 'mem' && body.role !== 'fac') throw V.bad('Role must be mem or fac.');

    tx(db, () => {
      if (body.facilitatorId !== undefined) {
        const f = typeof body.facilitatorId === 'string' && db.prepare('SELECT * FROM users WHERE id = ?').get(body.facilitatorId);
        if (!f || !f.active || f.role === 'mem') throw V.bad('Choose an active facilitator.');
        if (f.id === target.id) throw V.bad('Nobody can guide themselves.');
        if (A.descendantIds(db, target.id).includes(f.id)) throw V.bad('That would create a loop: that person is guided by this one.');
        next.facilitator_id = f.id;
      }
      const sets = Object.keys(next);
      if (sets.length) db.prepare(`UPDATE users SET ${sets.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...sets.map((k) => next[k]), target.id);
      // Demoting a facilitator: their group moves up to their own facilitator, so nobody is left without one.
      if (body.role !== undefined && body.role !== target.role) {
        const after = db.prepare('SELECT facilitator_id FROM users WHERE id = ?').get(target.id).facilitator_id;
        if (body.role === 'mem') db.prepare('UPDATE users SET facilitator_id = ? WHERE facilitator_id = ?').run(after, target.id);
        db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.role, target.id);
      }
    });
    A.audit(ctx, admin.id, 'user_updated', `${target.id} ${Object.keys(body).join(',')}`);
    return { user: A.publicUser(getUser(db, target.id)) };
  }));

  // Deactivate keeps all past records. The person's group moves up and they are logged out at once.
  router.post('/api/admin/users/:id/deactivate', A.guard(ADMIN, (ctx) => {
    const { db, params, user: admin } = ctx;
    const target = getUser(db, params.id);
    if (target.role === 'admin') throw V.bad('The admin account cannot be deactivated.');
    if (!target.active) return;
    tx(db, () => {
      db.prepare('UPDATE users SET facilitator_id = ? WHERE facilitator_id = ?').run(target.facilitator_id, target.id);
      db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(target.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    });
    A.audit(ctx, admin.id, 'user_deactivated', target.id);
  }));
  router.post('/api/admin/users/:id/activate', A.guard(ADMIN, (ctx) => {
    const { db, params, user: admin } = ctx;
    const target = getUser(db, params.id);
    const f = db.prepare('SELECT active FROM users WHERE id = ?').get(target.facilitator_id);
    if (target.role !== 'admin' && !(f && f.active)) throw V.bad('Their facilitator is deactivated. Choose a new facilitator first.');
    db.prepare('UPDATE users SET active = 1 WHERE id = ?').run(target.id);
    A.audit(ctx, admin.id, 'user_activated', target.id);
  }));

  // A facilitator's group: who is directly under them, how many in total, and how they are doing.
  router.get('/api/users/:id/group', A.guard({ roles: ['admin', 'fac'] }, (ctx) => {
    const { db, params, user } = ctx;
    const today = ctx.today();
    const row = A.canView(db, user, params.id) && db.prepare('SELECT * FROM users WHERE id = ?').get(params.id);
    if (!row) throw new HttpError(404, 'Not found.', 'not_found');
    if (row.role === 'mem') throw V.bad('Members do not have a group.');
    const week = { from: addDays(today, -6), to: today, today };
    const card = (u) => {
      const e = db.prepare('SELECT rounds FROM sadhana_entries WHERE user_id = ? AND date = ?').get(u.id, today);
      const classes = db.prepare('SELECT a.present FROM class_attendance a JOIN classes c ON c.id = a.class_id WHERE a.user_id = ? AND c.date > ?').all(u.id, addDays(today, -30));
      return { id: u.id, name: u.name, role: u.role, position: u.position, active: !!u.active, weekPoints: P.total(db, u, week),
               attendancePercent: classes.length ? Math.round(100 * classes.filter((c) => c.present).length / classes.length) : null,
               todayRounds: e ? e.rounds : null, sevaPending: db.prepare('SELECT COUNT(*) n FROM seva WHERE user_id = ? AND done = 0').get(u.id).n };
    };
    const direct = db.prepare('SELECT * FROM users WHERE facilitator_id = ? ORDER BY name').all(row.id).map(card);
    const everyone = A.descendantIds(db, row.id).map((id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id)).filter((u) => u.active);
    const points = everyone.map((u) => P.total(db, u, week));
    return { facilitator: A.publicUser(row), direct, everyoneBelow: everyone.length,
             averageWeekPoints: points.length ? Math.round(points.reduce((s, p) => s + p, 0) / points.length) : 0,
             needAttention: points.filter((p) => p < 0).length };
  }));

  // ---- classes and attendance ----
  router.post('/api/admin/classes', A.guard(ADMIN, (ctx) => {
    V.onlyKeys(ctx.body, ['name', 'date']);
    const name = V.text(ctx.body.name, 1, 100, 'Class name');
    if (!isDate(ctx.body.date)) throw V.bad('Date must be YYYY-MM-DD.');
    const id = Number(ctx.db.prepare('INSERT INTO classes (name,date) VALUES (?,?)').run(name, ctx.body.date).lastInsertRowid);
    A.audit(ctx, ctx.user.id, 'class_created', `${id} ${name}`);
    return { class: { id, name, date: ctx.body.date } };
  }));
  router.get('/api/admin/classes', A.guard(ADMIN, ({ db }) => ({
    classes: db.prepare(`SELECT c.id, c.name, c.date, COUNT(a.user_id) marked, COALESCE(SUM(a.present),0) present
                         FROM classes c LEFT JOIN class_attendance a ON a.class_id = c.id GROUP BY c.id ORDER BY c.date DESC, c.id DESC`).all() })));
  router.get('/api/admin/classes/:id', A.guard(ADMIN, ({ db, params }) => {
    const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(Number(params.id) || 0);
    if (!c) throw new HttpError(404, 'Not found.', 'not_found');
    const roster = db.prepare(`SELECT u.id, u.name, a.present FROM users u LEFT JOIN class_attendance a ON a.user_id = u.id AND a.class_id = ?
                               WHERE u.role <> 'admin' AND u.active = 1 ORDER BY u.name`).all(c.id)
      .map((r) => ({ id: r.id, name: r.name, present: r.present === null ? null : !!r.present }));
    return { class: c, roster };
  }));
  router.put('/api/admin/classes/:id/attendance', A.guard(ADMIN, (ctx) => {
    const { db, params, body } = ctx;
    const c = db.prepare('SELECT id FROM classes WHERE id = ?').get(Number(params.id) || 0);
    if (!c) throw new HttpError(404, 'Not found.', 'not_found');
    V.onlyKeys(body, ['userId', 'present']);
    const u = devotee(db, body.userId);
    db.prepare(`INSERT INTO class_attendance (class_id,user_id,present) VALUES (?,?,?)
                ON CONFLICT(class_id,user_id) DO UPDATE SET present = excluded.present`).run(c.id, u.id, V.flag(body.present, 'present'));
  }));

  // ---- seva: to one devotee, or to a whole care group ----
  router.post('/api/admin/seva', A.guard(ADMIN, (ctx) => {
    const { db, body } = ctx;
    V.onlyKeys(body, ['userId', 'groupOf', 'text', 'due']);
    const text = V.text(body.text, 1, 200, 'Seva');
    if (!isDate(body.due)) throw V.bad('Due date must be YYYY-MM-DD.');
    if ((body.userId === undefined) === (body.groupOf === undefined)) throw V.bad('Send either userId or groupOf.');
    let ids;
    if (body.userId !== undefined) ids = [devotee(db, body.userId).id];
    else {
      const f = typeof body.groupOf === 'string' && db.prepare("SELECT id FROM users WHERE id = ? AND role <> 'mem' AND active = 1").get(body.groupOf);
      if (!f) throw V.bad('Choose an active facilitator.');
      ids = A.descendantIds(db, f.id).filter((id) => db.prepare("SELECT 1 FROM users WHERE id = ? AND active = 1 AND role <> 'admin'").get(id));
      if (!ids.length) throw V.bad('That group has no active devotees.');
    }
    tx(db, () => { const ins = db.prepare('INSERT INTO seva (user_id,text,due) VALUES (?,?,?)'); for (const id of ids) ins.run(id, text, body.due); });
    A.audit(ctx, ctx.user.id, 'seva_assigned', `${ids.length} devotee(s): ${text}`);
    return { assigned: ids.length };
  }));
  router.get('/api/admin/seva', A.guard(ADMIN, ({ db, today }) => {
    const t = today();
    return { seva: db.prepare('SELECT s.id, s.user_id userId, u.name, s.text, s.due, s.done FROM seva s JOIN users u ON u.id = s.user_id ORDER BY s.due DESC, s.id DESC').all()
      .map((s) => ({ ...s, done: !!s.done, overdue: !s.done && s.due < t })) };
  }));

  // ---- correct a wrong entry: delete it (last 7 days only) and the points recalculate ----
  router.delete('/api/admin/sadhana/:userId/:date', A.guard(ADMIN, (ctx) => {
    const { db, params } = ctx;
    const today = ctx.today();
    if (!isDate(params.date) || params.date > today || params.date < addDays(today, -7)) throw V.bad('Only entries from the last 7 days can be deleted.');
    const r = db.prepare('DELETE FROM sadhana_entries WHERE user_id = ? AND date = ?').run(params.userId, params.date);
    if (!r.changes) throw new HttpError(404, 'Not found.', 'not_found');
    A.audit(ctx, ctx.user.id, 'entry_deleted', `${params.userId} ${params.date}`);
  }));

  // ---- the admin's home screen ----
  router.get('/api/admin/overview', A.guard(ADMIN, (ctx) => {
    const { db } = ctx;
    const today = ctx.today(), yesterday = addDays(today, -1);
    const devs = db.prepare("SELECT * FROM users WHERE role <> 'admin' AND active = 1").all();
    const week = { from: addDays(today, -6), to: today, today };
    const rows = devs.map((u) => ({ u, week: P.total(db, u, week), filledYesterday: !!db.prepare('SELECT 1 FROM sadhana_entries WHERE user_id = ? AND date = ?').get(u.id, yesterday) }));
    const fac = (id) => (db.prepare('SELECT name FROM users WHERE id = ?').get(id) || {}).name || null;
    return {
      counts: {
        devotees: devs.length, facilitators: devs.filter((u) => u.role === 'fac').length,
        filledToday: db.prepare("SELECT COUNT(*) n FROM sadhana_entries e JOIN users u ON u.id = e.user_id WHERE e.date = ? AND u.active = 1 AND u.role <> 'admin'").get(today).n,
        openEvents: db.prepare('SELECT COUNT(*) n FROM events WHERE closed = 0 AND date >= ?').get(today).n,
        toApprove: db.prepare("SELECT COUNT(*) n FROM registrations WHERE status = 'submitted'").get().n,
      },
      needsAttention: rows.filter((r) => r.week < 0 || (!r.filledYesterday && r.u.since <= yesterday))
        .map((r) => ({ id: r.u.id, name: r.u.name, facilitator: fac(r.u.facilitator_id), weekPoints: r.week, filledYesterday: r.filledYesterday })),
      top5: rows.map((r) => ({ name: r.u.name, points: r.week })).sort((a, b) => b.points - a.points || a.name.localeCompare(b.name)).slice(0, 5),
    };
  }));
};
