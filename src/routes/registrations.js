'use strict';
const { HttpError } = require('../http');
const { tx } = require('../db');
const A = require('../auth');
const V = require('../validate');
const U = require('../uploads');
const E = require('../events');
const L = require('../limits');

const ADMIN = { roles: ['admin'] };
const DEVOTEES = { roles: ['mem', 'fac'] };
const conflict = (m) => new HttpError(409, m, 'conflict');
const notFound = () => new HttpError(404, 'Not found.', 'not_found');
const shotOpts = { raw: { limit: (c) => c.screenshotMaxBytes } };
const HOUR = 3600e3;

function openEvent(ctx, id) {
  const e = ctx.db.prepare('SELECT * FROM events WHERE id = ?').get(Number(id) || 0);
  if (!e) throw notFound();
  if (e.closed) throw conflict('Registration is closed.');
  if (e.date < ctx.today()) throw conflict('This event has passed.');
  return e;
}
const paymentInfo = (db, e, amount) => {
  const q = db.prepare("SELECT value FROM settings WHERE key = 'payment_qr_file'").get();
  return { fee: e.fee, amount, info: e.info, qrUrl: q ? `/media/${q.value}` : null };
};
// Add a registration if there is room. Runs inside one transaction so two people cannot take the last seat.
function register(ctx, e, { userId = null, name = null, phone = null, people = 1, accessHash = null }) {
  return tx(ctx.db, () => {
    if (e.seats > 0 && E.takenSeats(ctx.db, e.id) + people > e.seats) throw conflict(`Only ${Math.max(0, e.seats - E.takenSeats(ctx.db, e.id))} seat(s) left.`);
    try {
      const id = Number(ctx.db.prepare(`INSERT INTO registrations (event_id,user_id,guest_name,guest_phone,people,amount,status,access_hash) VALUES (?,?,?,?,?,?,?,?)`)
        .run(e.id, userId, name, phone, people, e.fee * people, e.fee > 0 ? 'pending' : 'free', accessHash).lastInsertRowid);
      return ctx.db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);
    } catch (err) {
      if (/UNIQUE/.test(String(err.message))) throw conflict(userId ? 'You are already registered.' : 'This phone number is already registered for this event.');
      throw err;
    }
  });
}
const saveShot = (ctx, reg) => {
  const image = U.sanitize(ctx.body, ctx.req.headers['content-type']);
  const name = U.save(ctx.config, 'private', image);
  ctx.db.prepare('UPDATE registrations SET screenshot_file = ? WHERE id = ?').run(name, reg.id);
  U.remove(ctx.config, 'private', reg.screenshot_file);
};
const canUpload = (e, reg) => { if (e.fee <= 0 || !['pending', 'rejected'].includes(reg.status)) throw conflict('A screenshot is not needed now.'); };

module.exports = function registrationRoutes(router) {
  // ===================== devotees =====================
  router.post('/api/events/:id/register', A.guard(DEVOTEES, (ctx) => {
    const e = openEvent(ctx, ctx.params.id);
    const r = register(ctx, e, { userId: ctx.user.id });
    return { registration: E.regDto(r, e, ctx.today()), payment: e.fee ? paymentInfo(ctx.db, e, r.amount) : null };
  }));

  router.delete('/api/events/:id/register', A.guard(DEVOTEES, (ctx) => {
    const { db, user, config } = ctx;
    const e = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(ctx.params.id) || 0);
    const r = e && db.prepare('SELECT * FROM registrations WHERE event_id = ? AND user_id = ?').get(e.id, user.id);
    if (!r) throw notFound();
    if (e.date < ctx.today()) throw conflict('This event has passed.');
    if (r.attended) throw conflict('Attendance is already marked.');
    tx(db, () => {
      if (r.status === 'paid') db.prepare('INSERT INTO refunds (event_id,name,amount) VALUES (?,?,?)').run(e.id, user.name, r.amount);
      db.prepare('DELETE FROM registrations WHERE id = ?').run(r.id);
    });
    U.remove(config, 'private', r.screenshot_file);
  }));

  router.get('/api/registrations/me', A.guard(DEVOTEES, ({ db, user, today }) => {
    const t = today();
    return { registrations: db.prepare(`SELECT r.*, e.id eid FROM registrations r JOIN events e ON e.id = r.event_id WHERE r.user_id = ? ORDER BY e.date DESC, r.id DESC`).all(user.id)
      .map((r) => E.regDto(r, db.prepare('SELECT * FROM events WHERE id = ?').get(r.eid), t)) };
  }));

  const mine = (ctx) => {
    const e = ctx.db.prepare('SELECT * FROM events WHERE id = ?').get(Number(ctx.params.id) || 0);
    const r = e && ctx.db.prepare('SELECT * FROM registrations WHERE event_id = ? AND user_id = ?').get(e.id, ctx.user.id);
    if (!r) throw notFound();
    return { e, r };
  };
  router.put('/api/events/:id/screenshot', A.guard(DEVOTEES, (ctx) => { const { e, r } = mine(ctx); canUpload(e, r); saveShot(ctx, r); return { hasScreenshot: true }; }), shotOpts);
  router.post('/api/events/:id/payment', A.guard(DEVOTEES, (ctx) => {
    const { e, r } = mine(ctx);
    V.onlyKeys(ctx.body, ['method', 'utr']);
    E.applyPayment(ctx, r, e, ctx.body);
    return { registration: E.regDto(ctx.db.prepare('SELECT * FROM registrations WHERE id = ?').get(r.id), e, ctx.today()) };
  }));

  // ===================== guests (no account) =====================
  // A guest gets a one-time access code. Phone number plus code is needed for everything afterwards.
  router.post('/api/events/:id/guest-registrations', (ctx) => {
    const { body, db, req, config } = ctx;
    const ip = A.clientIp(req, config);
    L.hit(ctx, `greg:${ip}`, config.guestRegsPerHour || 10, HOUR);       // at most 10 sign-ups per hour from one address
    L.cleanup(ctx);
    V.onlyKeys(body, ['name', 'phone', 'people']);
    const name = V.text(body.name, 1, 80, 'Name');
    const phone = E.normalizePhone(body.phone);
    if (!/^[0-9]{7,15}$/.test(phone)) throw V.bad('Enter a valid phone number (7 to 15 digits).');
    const people = V.int(body.people === undefined ? 1 : body.people, 1, 10, 'Number of people');
    const e = openEvent(ctx, ctx.params.id);
    const code = A.temporaryPassword();
    const r = register(ctx, e, { name, phone, people, accessHash: E.hashCode(code) });
    return { registration: E.regDto(r, e, ctx.today()), accessCode: code, payment: e.fee ? paymentInfo(db, e, r.amount) : null };
  });

  // Find a guest registration. A wrong phone or code looks the same as "no such registration".
  function guestReg(ctx, id, code) {
    L.hit(ctx, `gaccess:${A.clientIp(ctx.req, ctx.config)}`, 60, HOUR / 4);
    const r = ctx.db.prepare('SELECT * FROM registrations WHERE id = ? AND user_id IS NULL').get(Number(id) || 0);
    if (!r || !r.access_hash || !E.sameHash(r.access_hash, E.hashCode(code))) throw notFound();
    return { r, e: ctx.db.prepare('SELECT * FROM events WHERE id = ?').get(r.event_id) };
  }
  router.post('/api/guest/lookup', (ctx) => {
    V.onlyKeys(ctx.body, ['phone', 'code']);
    L.hit(ctx, `gaccess:${A.clientIp(ctx.req, ctx.config)}`, 60, HOUR / 4);
    const phone = E.normalizePhone(ctx.body.phone);
    const hash = E.hashCode(ctx.body.code);
    const r = ctx.db.prepare('SELECT * FROM registrations WHERE guest_phone = ? AND access_hash = ?').get(phone, hash);
    if (!r) throw notFound();
    const e = ctx.db.prepare('SELECT * FROM events WHERE id = ?').get(r.event_id);
    return { registration: E.regDto(r, e, ctx.today()), payment: e.fee ? paymentInfo(ctx.db, e, r.amount) : null };
  });
  router.put('/api/guest/registrations/:id/screenshot', (ctx) => {
    const { r, e } = guestReg(ctx, ctx.params.id, ctx.req.headers['x-registration-code']);
    canUpload(e, r); saveShot(ctx, r);
    return { hasScreenshot: true };
  }, shotOpts);
  router.post('/api/guest/registrations/:id/payment', (ctx) => {
    V.onlyKeys(ctx.body, ['code', 'method', 'utr']);
    const { r, e } = guestReg(ctx, ctx.params.id, ctx.body.code);
    E.applyPayment(ctx, r, e, ctx.body);
    return { registration: E.regDto(ctx.db.prepare('SELECT * FROM registrations WHERE id = ?').get(r.id), e, ctx.today()) };
  });

  // ===================== admin: approvals =====================
  const getReg = (db, id) => { const r = db.prepare('SELECT * FROM registrations WHERE id = ?').get(Number(id) || 0); if (!r) throw notFound(); return r; };
  const decide = (ctx, r, status, fields) => ctx.db.prepare(`UPDATE registrations SET status = ?, how = ?, ref = ?, note = ?, decided_at = ?, decided_by = ? WHERE id = ?`)
    .run(status, fields.how, fields.ref, fields.note, new Date(ctx.now()).toISOString(), ctx.user.id, r.id);

  router.get('/api/admin/approvals', A.guard(ADMIN, ({ db }) => ({
    approvals: db.prepare(`SELECT r.id, r.user_id, r.guest_name, r.guest_phone, r.people, r.amount, r.utr, r.screenshot_file, r.submitted_at, e.id eventId, e.name eventName, u.name uname
                           FROM registrations r JOIN events e ON e.id = r.event_id LEFT JOIN users u ON u.id = r.user_id
                           WHERE r.status = 'submitted' ORDER BY r.submitted_at, r.id`).all()
      .map((r) => ({ id: r.id, kind: r.user_id ? 'devotee' : 'guest', name: r.uname || r.guest_name, phone: r.guest_phone, people: r.people, amount: r.amount, utr: r.utr,
                     hasScreenshot: !!r.screenshot_file, submittedAt: r.submitted_at, eventId: r.eventId, eventName: r.eventName })) })));

  // Approve: the registration is confirmed. Also used for "paid in cash at the temple".
  router.post('/api/admin/registrations/:id/approve', A.guard(ADMIN, (ctx) => {
    const r = getReg(ctx.db, ctx.params.id);
    if (!['pending', 'submitted', 'rejected'].includes(r.status)) throw conflict('Nothing to approve.');
    decide(ctx, r, 'paid', { how: r.status === 'submitted' ? 'Scan, approved' : 'Marked by admin', ref: r.utr || E.newRef(ctx.db), note: '' });
    A.audit(ctx, ctx.user.id, 'registration_approved', String(r.id));
    return { ref: ctx.db.prepare('SELECT ref FROM registrations WHERE id = ?').get(r.id).ref };
  }));
  router.post('/api/admin/registrations/:id/reject', A.guard(ADMIN, (ctx) => {
    const r = getReg(ctx.db, ctx.params.id);
    V.onlyKeys(ctx.body, ['reason']);
    const reason = ctx.body.reason === undefined ? 'Please check the screenshot and send it again.' : V.text(ctx.body.reason, 1, 200, 'Reason');
    if (r.status !== 'submitted') throw conflict('Only a submitted payment can be rejected.');
    decide(ctx, r, 'rejected', { how: 'Scan', ref: null, note: reason });
    A.audit(ctx, ctx.user.id, 'registration_rejected', String(r.id));
  }));
  router.post('/api/admin/registrations/:id/mark-unpaid', A.guard(ADMIN, (ctx) => {
    const r = getReg(ctx.db, ctx.params.id);
    if (r.status !== 'paid') throw conflict('Only a paid registration can be marked unpaid.');
    decide(ctx, r, 'pending', { how: '', ref: null, note: '' });
    A.audit(ctx, ctx.user.id, 'registration_unpaid', String(r.id));
  }));
  router.delete('/api/admin/registrations/:id', A.guard(ADMIN, (ctx) => {
    const { db } = ctx;
    const r = getReg(db, ctx.params.id);
    const name = r.user_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(r.user_id).name : r.guest_name;
    tx(db, () => {
      if (r.status === 'paid') db.prepare('INSERT INTO refunds (event_id,name,amount) VALUES (?,?,?)').run(r.event_id, name, r.amount);
      db.prepare('DELETE FROM registrations WHERE id = ?').run(r.id);
    });
    U.remove(ctx.config, 'private', r.screenshot_file);
    A.audit(ctx, ctx.user.id, 'registration_removed', String(r.id));
  }));
  router.post('/api/admin/refunds/:id/done', A.guard(ADMIN, (ctx) => {
    const r = ctx.db.prepare('UPDATE refunds SET done = 1 WHERE id = ?').run(Number(ctx.params.id) || 0);
    if (!r.changes) throw notFound();
    A.audit(ctx, ctx.user.id, 'refund_done', ctx.params.id);
  }));

  // The screenshot: the admin, or the devotee who sent it. Never a guest, never anyone else.
  router.get('/api/registrations/:id/screenshot', A.guard((ctx) => {
    const r = getReg(ctx.db, ctx.params.id);
    if (!r.screenshot_file || !(ctx.user.role === 'admin' || r.user_id === ctx.user.id)) throw notFound();
    return U.sendPrivate(ctx.config, r.screenshot_file, ctx.res);
  }));
};
