'use strict';
const crypto = require('node:crypto');
const { HttpError } = require('./http');

// Seats in use: devotees count 1, guests count their head count. Walk-ins marked by the admin do not use seats.
const takenSeats = (db, eventId) =>
  db.prepare("SELECT COALESCE(SUM(people),0) n FROM registrations WHERE event_id = ? AND how <> 'walk-in'").get(eventId).n;

function eventDto(db, e) {
  const taken = takenSeats(db, e.id);
  return {
    id: e.id, name: e.name, date: e.date, time: e.time, place: e.place, points: e.points, fee: e.fee, info: e.info,
    seats: e.seats, seatsLeft: e.seats ? Math.max(0, e.seats - taken) : null, full: !!(e.seats && taken >= e.seats),
    closed: !!e.closed, photoUrl: e.photo_file ? `/media/${e.photo_file}` : null,
  };
}

// A registration as the person who made it (or the admin) may see it. Screenshots are never inlined: they have their own route.
function regDto(r, e, today) {
  return {
    id: r.id, kind: r.user_id ? 'devotee' : 'guest', eventId: e.id, event: { id: e.id, name: e.name, date: e.date, time: e.time, place: e.place, fee: e.fee, info: e.info },
    people: r.people, amount: r.amount, status: r.status, how: r.how, note: r.note, ref: r.status === 'paid' ? r.ref : null,
    hasScreenshot: !!r.screenshot_file, attended: !!r.attended,
    canPay: e.fee > 0 && (r.status === 'pending' || r.status === 'rejected') && e.date >= today,
  };
}

// Codes and confirmation numbers.
const normalizeCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashCode = (c) => crypto.createHash('sha256').update(normalizeCode(c)).digest('hex');
function sameHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
function newRef(db) {
  for (;;) {
    const ref = 'REG' + String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    if (!db.prepare('SELECT 1 FROM registrations WHERE ref = ?').get(ref)) return ref;
  }
}
const normalizePhone = (p) => (typeof p === 'string' ? p.replace(/[\s()+-]/g, '') : '');
const UTR_RE = /^[A-Z0-9]{8,22}$/;

// Fee changes never touch money already paid. Unpaid registrations follow the new fee.
function repriceUnpaid(db, eventId, fee) {
  db.prepare("UPDATE registrations SET amount = ? * people WHERE event_id = ? AND status IN ('pending','submitted','rejected')").run(fee, eventId);
  if (fee === 0) db.prepare("UPDATE registrations SET status = 'free', amount = 0, how = '' WHERE event_id = ? AND status IN ('pending','submitted','rejected')").run(eventId);
  else db.prepare("UPDATE registrations SET status = 'pending', amount = ? * people WHERE event_id = ? AND status = 'free' AND how <> 'walk-in'").run(fee, eventId);
}

// The payment step, shared by devotees and guests.
//  method 'temple': they will pay in person. method 'scan': they paid by QR and sent a screenshot (required) and maybe a transaction ID.
function applyPayment(ctx, reg, ev, { method, utr }) {
  const { db } = ctx;
  if (ev.fee <= 0 || reg.status === 'free') throw new HttpError(409, 'This registration is free.', 'conflict');
  if (reg.status === 'paid') throw new HttpError(409, 'Already confirmed.', 'conflict');
  if (reg.status === 'submitted') throw new HttpError(409, 'Already waiting for approval.', 'conflict');
  if (ev.date < ctx.today()) throw new HttpError(409, 'This event has passed.', 'conflict');
  if (method === 'temple') {
    db.prepare("UPDATE registrations SET status = 'pending', how = 'At temple', note = '' WHERE id = ?").run(reg.id);
    return;
  }
  if (method !== 'scan') throw new HttpError(400, 'method must be scan or temple.', 'bad_request');
  if (!reg.screenshot_file) throw new HttpError(400, 'Upload your payment screenshot first.', 'bad_request');
  let code = null;
  if (utr !== undefined && utr !== null && utr !== '') {
    code = typeof utr === 'string' ? utr.trim().toUpperCase() : '';
    if (!UTR_RE.test(code)) throw new HttpError(400, 'Transaction ID should be 8 to 22 letters or numbers, or leave it empty.', 'bad_request');
    if (db.prepare('SELECT 1 FROM registrations WHERE utr = ? AND id <> ?').get(code, reg.id)) throw new HttpError(409, 'This transaction ID has already been used.', 'conflict');
  }
  db.prepare("UPDATE registrations SET status = 'submitted', how = 'Scan', utr = ?, note = '', submitted_at = ? WHERE id = ?")
    .run(code, new Date(ctx.now()).toISOString(), reg.id);
}

module.exports = { takenSeats, eventDto, regDto, hashCode, normalizeCode, sameHash, newRef, normalizePhone, repriceUnpaid, applyPayment, UTR_RE };
