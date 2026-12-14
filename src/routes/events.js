'use strict';
const { HttpError } = require('../http');
const { tx } = require('../db');
const A = require('../auth');
const V = require('../validate');
const U = require('../uploads');
const E = require('../events');
const { isDate } = require('../dates');

const ADMIN = { roles: ['admin'] };
const getEvent = (db, id) => { const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(id) || 0); if (!e) throw new HttpError(404, 'Not found.', 'not_found'); return e; };
const photoOpts = { raw: { limit: (c) => c.eventPhotoMaxBytes } };
const qrOpts = { raw: { limit: (c) => c.qrMaxBytes } };

function parseFields(b, create) {
  V.onlyKeys(b, ['name', 'date', 'time', 'place', 'points', 'seats', 'fee', 'info', ...(create ? [] : ['closed'])]);
  const o = {};
  if (create || b.name !== undefined) o.name = V.text(b.name, 1, 100, 'Event name');
  if (create || b.date !== undefined) { if (!isDate(b.date)) throw V.bad('Date must be YYYY-MM-DD.'); o.date = b.date; }
  if (b.time !== undefined) o.time = V.text(b.time, 0, 20, 'Time');
  if (b.place !== undefined) o.place = V.text(b.place, 0, 120, 'Place');
  if (b.points !== undefined) o.points = V.int(b.points, 0, 10000, 'Points');
  if (b.seats !== undefined) o.seats = V.int(b.seats, 0, 100000, 'Seats');
  if (b.fee !== undefined) o.fee = V.int(b.fee, 0, 100000, 'Fee');
  if (b.info !== undefined) o.info = V.text(b.info, 0, 300, 'Payment instructions');
  if (b.closed !== undefined) o.closed = V.flag(b.closed, 'closed');
  return o;
}

module.exports = function eventRoutes(router, { config }) {
  // Public: open events that have not happened yet. Nothing about who registered.
  router.get('/api/events', ({ db, user, today }) => {
    const t = today();
    const events = db.prepare('SELECT * FROM events WHERE closed = 0 AND date >= ? ORDER BY date, id').all(t).map((e) => {
      const dto = E.eventDto(db, e);
      if (user && user.role !== 'admin') {
        const r = db.prepare('SELECT * FROM registrations WHERE event_id = ? AND user_id = ?').get(e.id, user.id);
        dto.mine = r ? E.regDto(r, e, t) : null;
      }
      return dto;
    });
    return { events };
  });
  router.get('/api/payment-info', ({ db }) => {
    const r = db.prepare("SELECT value FROM settings WHERE key = 'payment_qr_file'").get();
    return { qrUrl: r ? `/media/${r.value}` : null };
  });

  // ---- admin: events ----
  router.post('/api/admin/events', A.guard(ADMIN, (ctx) => {
    const o = parseFields(ctx.body, true);
    const row = { time: '', place: '', points: 0, seats: 0, fee: 0, info: '', ...o };
    const id = Number(ctx.db.prepare('INSERT INTO events (name,date,time,place,points,seats,fee,info) VALUES (?,?,?,?,?,?,?,?)')
      .run(row.name, row.date, row.time, row.place, row.points, row.seats, row.fee, row.info).lastInsertRowid);
    A.audit(ctx, ctx.user.id, 'event_created', `${id} ${row.name}`);
    return { event: E.eventDto(ctx.db, getEvent(ctx.db, id)) };
  }));

  router.get('/api/admin/events', A.guard(ADMIN, ({ db }) => ({
    events: db.prepare('SELECT * FROM events ORDER BY date DESC, id DESC').all().map((e) => ({
      ...E.eventDto(db, e),
      counts: db.prepare(`SELECT SUM(user_id IS NOT NULL) devotees, SUM(user_id IS NULL) guests, SUM(status = 'submitted') toApprove FROM registrations WHERE event_id = ?`).get(e.id),
      money: {
        collected: db.prepare("SELECT COALESCE(SUM(amount),0) n FROM registrations WHERE event_id = ? AND status = 'paid'").get(e.id).n,
        pending: db.prepare("SELECT COALESCE(SUM(amount),0) n FROM registrations WHERE event_id = ? AND status IN ('pending','submitted','rejected')").get(e.id).n,
        refundsDue: db.prepare('SELECT COALESCE(SUM(amount),0) n FROM refunds WHERE event_id = ? AND done = 0').get(e.id).n,
      },
    })),
  })));

  router.get('/api/admin/events/:id', A.guard(ADMIN, ({ db, params, today }) => {
    const e = getEvent(db, params.id);
    const t = today();
    const registrations = db.prepare('SELECT r.*, u.name uname FROM registrations r LEFT JOIN users u ON u.id = r.user_id WHERE r.event_id = ? ORDER BY r.id').all(e.id).map((r) => ({
      ...E.regDto(r, e, t), userId: r.user_id, name: r.uname || r.guest_name, phone: r.guest_phone, utr: r.utr, walkIn: r.how === 'walk-in', createdAt: r.created_at,
    }));
    return { event: E.eventDto(db, e), registrations, refunds: db.prepare('SELECT id, name, amount, done FROM refunds WHERE event_id = ? ORDER BY id').all(e.id).map((r) => ({ ...r, done: !!r.done })) };
  }));

  router.patch('/api/admin/events/:id', A.guard(ADMIN, (ctx) => {
    const { db } = ctx;
    const e = getEvent(db, ctx.params.id);
    const o = parseFields(ctx.body, false);
    tx(db, () => {
      const keys = Object.keys(o);
      if (keys.length) db.prepare(`UPDATE events SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => o[k]), e.id);
      if (o.fee !== undefined && o.fee !== e.fee) E.repriceUnpaid(db, e.id, o.fee);
    });
    A.audit(ctx, ctx.user.id, 'event_updated', `${e.id} ${Object.keys(ctx.body).join(',')}`);
    return { event: E.eventDto(db, getEvent(db, e.id)) };
  }));

  // Walk-ins and no-shows: the admin marks attendance for any devotee, registered or not. Points follow from the ledger.
  router.put('/api/admin/events/:id/attendance', A.guard(ADMIN, (ctx) => {
    const { db, body } = ctx;
    const e = getEvent(db, ctx.params.id);
    V.onlyKeys(body, ['userId', 'attended']);
    const u = typeof body.userId === 'string' && db.prepare("SELECT id FROM users WHERE id = ? AND role <> 'admin' AND active = 1").get(body.userId);
    if (!u) throw V.bad('Choose an active devotee.');
    const attended = V.flag(body.attended, 'attended');
    const r = db.prepare('UPDATE registrations SET attended = ? WHERE event_id = ? AND user_id = ?').run(attended, e.id, u.id);
    if (!r.changes && attended) db.prepare("INSERT INTO registrations (event_id,user_id,people,amount,status,how,attended) VALUES (?,?,1,0,'free','walk-in',1)").run(e.id, u.id);
  }));

  // ---- admin: event photo and the temple's payment QR ----
  const storePublic = (ctx, oldName) => {
    const image = U.sanitize(ctx.body, ctx.req.headers['content-type']);
    const name = U.save(config, 'public', image);
    return { name, cleanup: () => U.remove(config, 'public', oldName) };
  };
  router.put('/api/admin/events/:id/photo', A.guard(ADMIN, (ctx) => {
    const e = getEvent(ctx.db, ctx.params.id);
    const { name, cleanup } = storePublic(ctx, e.photo_file);
    ctx.db.prepare('UPDATE events SET photo_file = ? WHERE id = ?').run(name, e.id);
    cleanup(); A.audit(ctx, ctx.user.id, 'event_photo_set', String(e.id));
    return { photoUrl: `/media/${name}` };
  }), photoOpts);
  router.delete('/api/admin/events/:id/photo', A.guard(ADMIN, (ctx) => {
    const e = getEvent(ctx.db, ctx.params.id);
    ctx.db.prepare('UPDATE events SET photo_file = NULL WHERE id = ?').run(e.id);
    U.remove(config, 'public', e.photo_file);
  }));
  router.put('/api/admin/payment-qr', A.guard(ADMIN, (ctx) => {
    const old = ctx.db.prepare("SELECT value FROM settings WHERE key = 'payment_qr_file'").get();
    const { name, cleanup } = storePublic(ctx, old && old.value);
    ctx.db.prepare("INSERT INTO settings (key,value) VALUES ('payment_qr_file',?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(name);
    cleanup(); A.audit(ctx, ctx.user.id, 'payment_qr_set');
    return { qrUrl: `/media/${name}` };
  }), qrOpts);
  router.delete('/api/admin/payment-qr', A.guard(ADMIN, (ctx) => {
    const old = ctx.db.prepare("SELECT value FROM settings WHERE key = 'payment_qr_file'").get();
    ctx.db.prepare("DELETE FROM settings WHERE key = 'payment_qr_file'").run();
    if (old) U.remove(config, 'public', old.value);
    A.audit(ctx, ctx.user.id, 'payment_qr_removed');
  }));
};
