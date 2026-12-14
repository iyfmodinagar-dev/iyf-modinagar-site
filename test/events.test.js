'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, client, wipeActivity, T0, ADMIN_PW, DEMO_PW } = require('./helpers');

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n));
const PNG = 'image/png';
const TODAY = '2026-11-10';

async function setup(config = {}) {
  const clock = { t: T0 };
  const app = await startApp({ seedDemo: true, clock, config }); wipeActivity(app.db, TODAY);
  return { app, clock, files: (vis) => { try { return fs.readdirSync(path.join(app.config.uploadsDir, vis)); } catch { return []; } } };
}
const as = async (app, id, pw = DEMO_PW) => { const c = client(app); assert.equal((await c.login(id, pw)).status, 200, id); return c; };
const mk = async (a, o = {}) => { const r = await a.post('/api/admin/events', { name: 'Feast', date: '2026-11-15', time: '6 PM', place: 'Hall', points: 20, ...o }); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.event; };
const guest = (c, ev, o = {}) => c.post(`/api/events/${ev.id}/guest-registrations`, { name: 'Hari', phone: '98765 43210', people: 2, ...o });
const TYPES = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', svg: 'image/svg+xml' };
const shot = (c, id, code, file = 'tiny.png') => c.upload('PUT', `/api/guest/registrations/${id}/screenshot`, fx(file), TYPES[file.split('.').pop()], { 'x-registration-code': code });
const pay = (c, id, code, body) => c.post(`/api/guest/registrations/${id}/payment`, { code, ...body });

test('creating and editing events: validation and permissions', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW);
  const ev = await mk(a, { seats: 5, fee: 100, info: 'UPI at the counter' });
  assert.deepEqual([ev.seats, ev.seatsLeft, ev.fee, ev.closed, ev.photoUrl, ev.full], [5, 5, 100, false, null, false]);
  const bad = [{}, { name: '', date: '2026-11-15' }, { name: 'x', date: '2026-02-31' }, { name: 'x' }, { name: 'x', date: '2026-11-15', fee: -1 }, { name: 'x', date: '2026-11-15', fee: 100001 },
    { name: 'x', date: '2026-11-15', fee: 1.5 }, { name: 'x', date: '2026-11-15', seats: '5' }, { name: 'x', date: '2026-11-15', points: -1 }, { name: 'x', date: '2026-11-15', time: 'x'.repeat(21) },
    { name: 'x', date: '2026-11-15', info: 'x'.repeat(301) }, { name: 'x', date: '2026-11-15', closed: true }, { name: 'x', date: '2026-11-15', photo_file: 'x' }, { name: 'y'.repeat(101), date: '2026-11-15' }];
  for (const b of bad) assert.equal((await a.post('/api/admin/events', b)).status, 400, JSON.stringify(b));
  for (const id of ['m1', 'f1']) { const c = await as(app, id); assert.equal((await c.post('/api/admin/events', { name: 'x', date: '2026-11-15' })).status, 403); assert.equal((await c.call('PATCH', `/api/admin/events/${ev.id}`, { name: 'x' })).status, 403); }
  assert.equal((await client(app).post('/api/admin/events', { name: 'x', date: '2026-11-15' })).status, 401);
  const p = await a.call('PATCH', `/api/admin/events/${ev.id}`, { name: 'Big Feast', points: 30, closed: true });
  assert.deepEqual([p.json.event.name, p.json.event.points, p.json.event.closed], ['Big Feast', 30, true]);
  for (const b of [{ extra: 1 }, { seats: -1 }, { date: 'soon' }, { closed: 'yes' }]) assert.equal((await a.call('PATCH', `/api/admin/events/${ev.id}`, b)).status, 400, JSON.stringify(b));
  assert.equal((await a.call('PATCH', '/api/admin/events/999', { name: 'x' })).status, 404);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action IN ('event_created','event_updated')").get().n, 2);
});

test('the public list shows only open, upcoming events and nothing private', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW);
  const open = await mk(a, { name: 'Open', fee: 50, seats: 3 });
  const past = await mk(a, { name: 'Past', date: '2026-11-09' });
  const closed = await mk(a, { name: 'Closed' }); await a.call('PATCH', `/api/admin/events/${closed.id}`, { closed: true });
  const today = await mk(a, { name: 'Today', date: TODAY });
  await guest(client(app), open, { phone: '9000000001', people: 2 });
  const r = await client(app).get('/api/events');
  assert.deepEqual(r.json.events.map((e) => e.name), ['Today', 'Open']);               // sorted by date; past and closed are hidden
  assert.equal(r.json.events[1].seatsLeft, 1);
  assert.doesNotMatch(r.text, /9000000001|Hari|phone|access|screenshot/i);
  assert.ok(past && today);
});

test('devotee registration: instant, once, seats, closed, past, free or paid', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), m1 = await as(app, 'm1'), m2 = await as(app, 'm2'), f1 = await as(app, 'f1');
  const free = await mk(a), paid = await mk(a, { name: 'Paid', fee: 100 }), tiny = await mk(a, { name: 'Tiny', seats: 1 });
  const r = await m1.post(`/api/events/${free.id}/register`);
  assert.equal(r.status, 200); assert.equal(r.json.registration.status, 'free'); assert.equal(r.json.payment, null);
  assert.equal((await m1.post(`/api/events/${free.id}/register`)).status, 409);                      // twice
  const p = await m1.post(`/api/events/${paid.id}/register`);
  assert.deepEqual([p.json.registration.status, p.json.registration.amount, p.json.registration.canPay], ['pending', 100, true]);
  assert.equal(p.json.payment.fee, 100);
  assert.equal((await m1.post(`/api/events/${tiny.id}/register`)).status, 200);
  assert.equal((await m2.post(`/api/events/${tiny.id}/register`)).status, 409);                      // full
  assert.equal((await client(app).get('/api/events')).json.events.find((e) => e.name === 'Tiny').full, true);
  assert.equal((await a.post(`/api/events/${free.id}/register`)).status, 403);                       // the admin does not register
  assert.equal((await client(app).post(`/api/events/${free.id}/register`)).status, 401);
  for (const id of ['abc', '0', '-3', '99999']) assert.equal((await m1.post(`/api/events/${id}/register`)).status, 404, id);
  await a.call('PATCH', `/api/admin/events/${free.id}`, { closed: true });
  assert.equal((await f1.post(`/api/events/${free.id}/register`)).status, 409);
  const past = await mk(a, { date: '2026-11-09' });
  assert.equal((await f1.post(`/api/events/${past.id}/register`)).status, 409);
  const mine = (await m1.get('/api/registrations/me')).json.registrations;
  assert.equal(mine.length, 3); assert.ok(mine.every((x) => x.kind === 'devotee'));
  assert.equal((await (await as(app, 'f1')).get('/api/registrations/me')).json.registrations.length, 0);
  const listed = (await m1.get('/api/events')).json.events.find((e) => e.name === 'Paid');
  assert.equal(listed.mine.status, 'pending'); assert.equal((await m2.get('/api/events')).json.events.find((e) => e.name === 'Paid').mine, null);
});

test('seats: parallel sign-ups never overbook', async (t) => {
  const { app } = await setup({ maxIpFails: 1000 }); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW);
  const ev = await mk(a, { seats: 5 });
  app.db.prepare('DELETE FROM rate_limits').run();
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => guest(client(app), ev, { phone: '90000000' + String(10 + i), people: 1, name: 'G' + i })));
  const ok = results.filter((r) => r.status === 200).length;
  assert.equal(ok, 5); assert.equal(results.filter((r) => r.status === 409).length, 3);
  assert.equal(app.db.prepare('SELECT COALESCE(SUM(people),0) n FROM registrations').get().n, 5);
});

test('guest registration: validation, one phone per event, access code stored only as a hash', async (t) => {
  const { app } = await setup({ guestRegsPerHour: 1000 }); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app);
  const ev = await mk(a, { seats: 4 });
  const r = await guest(anon, ev, { phone: '+91 (98765) 43-210', people: 2 });
  assert.equal(r.status, 200); assert.match(r.json.accessCode, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
  assert.equal(r.json.registration.status, 'free'); assert.equal(r.json.registration.people, 2);
  assert.equal(app.db.prepare('SELECT guest_phone p FROM registrations').get().p, '919876543210');
  assert.ok(!JSON.stringify(app.db.prepare('SELECT * FROM registrations').all()).includes(r.json.accessCode));
  assert.equal((await guest(anon, ev, { phone: '919876543210', name: 'Other' })).status, 409);       // same phone, formatted differently
  const bad = [{ name: '' }, { name: 'x'.repeat(81) }, { name: 5 }, { phone: '123' }, { phone: 'abcdefghij' }, { phone: '1'.repeat(16) }, { phone: null }, { people: 0 }, { people: 11 }, { people: 1.5 }, { people: '2' },
    { extra: 1 }, { userId: 'm1' }, { accessHash: 'x' }];
  for (const b of bad) assert.equal((await guest(anon, ev, { phone: '9111111111', ...b })).status, 400, JSON.stringify(b));
  assert.equal((await guest(anon, ev, { phone: '9222222222', people: 3 })).status, 409);              // only 2 seats left
  assert.equal((await guest(anon, ev, { phone: '9222222222', people: 2 })).status, 200);
  for (const id of ['abc', '999']) assert.equal((await guest(anon, { id }, { phone: '9333333333' })).status, 404);
  const closed = await mk(a, { name: 'C' }); await a.call('PATCH', `/api/admin/events/${closed.id}`, { closed: true });
  assert.equal((await guest(anon, closed, { phone: '9444444444' })).status, 409);
});

test('guest registration is rate limited per address', async (t) => {
  const { app } = await setup({ trustProxy: true }); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW);
  const ev = await mk(a);
  const from = (ip, i) => client(app).call('POST', `/api/events/${ev.id}/guest-registrations`, { name: 'G', phone: '90000' + String(10000 + i), people: 1 }, { 'x-forwarded-for': ip });
  for (let i = 0; i < 10; i++) assert.equal((await from('5.5.5.5', i)).status, 200, String(i));
  const blocked = await from('5.5.5.5', 11);
  assert.equal(blocked.status, 429); assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  assert.equal((await from('6.6.6.6', 12)).status, 200);                                                // other visitors are unaffected
});

test('guest access: wrong code, wrong phone and unknown id all look the same', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app);
  const ev = await mk(a, { fee: 100 });
  const g = (await guest(anon, ev, { people: 2 })).json, id = g.registration.id;
  const lookup = (phone, code) => anon.post('/api/guest/lookup', { phone, code });
  const ok2 = await lookup('+91 98765 43210'.replace('+91 ', ''), g.accessCode.toLowerCase().replace('-', ' '));   // spaces, case and the dash do not matter
  assert.equal(ok2.status, 200); assert.equal(ok2.json.registration.amount, 200); assert.equal(ok2.json.registration.canPay, true);
  assert.equal((await lookup('(98765) 43-210', g.accessCode)).status, 200);
  const same = [await lookup('9876543210', 'AAAAA-AAAAA'), await lookup('9000000000', g.accessCode), await lookup('9876543210', ''), await lookup('', '')];
  assert.ok(same.every((r) => r.status === 404 && r.json.error.code === 'not_found'));
  assert.equal((await anon.post('/api/guest/lookup', { phone: '9876543210', code: g.accessCode, extra: 1 })).status, 400);
  assert.equal((await pay(anon, id, 'WRONG-CODE1', { method: 'temple' })).status, 404);
  assert.equal((await pay(anon, 99999, g.accessCode, { method: 'temple' })).status, 404);
  assert.equal((await shot(anon, id, 'WRONG-CODE1')).status, 404);
  assert.equal((await anon.upload('PUT', `/api/guest/registrations/${id}/screenshot`, fx('tiny.png'), PNG)).status, 404);   // no code at all
  const mine = (await as(app, 'm1')); const d = (await mine.post(`/api/events/${ev.id}/register`)).json.registration;       // a devotee's registration cannot be reached as a guest
  assert.equal((await pay(anon, d.id, g.accessCode, { method: 'temple' })).status, 404);
});

test('paying by QR: screenshot required, transaction id optional and unique, then approval confirms', async (t) => {
  const { app, files } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app);
  const ev = await mk(a, { fee: 100 });
  const g = (await guest(anon, ev, { people: 2 })).json, id = g.registration.id, code = g.accessCode;
  assert.equal((await pay(anon, id, code, { method: 'scan' })).status, 400);                         // no screenshot yet
  assert.equal((await shot(anon, id, code, 'evil.svg')).status, 415);
  assert.equal((await shot(anon, id, code, 'shot_text.png')).status, 200);
  assert.equal(files('private').length, 1);
  for (const utr of ['bad', 'x'.repeat(30), 12345678, '12 345 678']) assert.equal((await pay(anon, id, code, { method: 'scan', utr })).status, 400, String(utr));
  assert.equal((await pay(anon, id, code, { method: 'sms' })).status, 400);
  assert.equal((await pay(anon, id, code, { method: 'scan', utr: ' utr12345678 ' })).status, 200);
  assert.equal(app.db.prepare('SELECT status, utr, how FROM registrations').get().utr, 'UTR12345678');
  assert.equal((await pay(anon, id, code, { method: 'scan' })).status, 409);                         // already waiting
  assert.equal((await shot(anon, id, code)).status, 409);                                            // and the screenshot is locked while it is reviewed
  const g2 = (await guest(anon, ev, { phone: '9000000002', name: 'Second' })).json;
  await shot(anon, g2.registration.id, g2.accessCode);
  assert.equal((await pay(anon, g2.registration.id, g2.accessCode, { method: 'scan', utr: 'UTR12345678' })).status, 409);   // reused id
  const q = (await a.get('/api/admin/approvals')).json.approvals;
  assert.equal(q.length, 1); assert.deepEqual([q[0].name, q[0].amount, q[0].utr, q[0].hasScreenshot, q[0].eventName], ['Hari', 200, 'UTR12345678', true, 'Feast']);
  assert.equal((await a.get(`/api/registrations/${id}/screenshot`)).status, 200);
  const ap = await a.post(`/api/admin/registrations/${id}/approve`);
  assert.equal(ap.status, 200); assert.equal(ap.json.ref, 'UTR12345678');
  const looked = await anon.post('/api/guest/lookup', { phone: '98765 43210', code });
  assert.deepEqual([looked.json.registration.status, looked.json.registration.ref, looked.json.registration.canPay], ['paid', 'UTR12345678', false]);
  assert.equal((await a.post(`/api/admin/registrations/${id}/approve`)).status, 409);                // already confirmed
  assert.equal((await pay(anon, id, code, { method: 'temple' })).status, 409);
});

test('approval without a transaction id gets a confirmation number; rejection can be retried', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app);
  const ev = await mk(a, { fee: 50 });
  const g = (await guest(anon, ev, { people: 1 })).json, id = g.registration.id, code = g.accessCode;
  await shot(anon, id, code); await pay(anon, id, code, { method: 'scan' });
  assert.equal((await a.post(`/api/admin/registrations/${id}/reject`, { reason: '' })).status, 400);
  assert.equal((await a.post(`/api/admin/registrations/${id}/reject`, { reason: 'x'.repeat(201) })).status, 400);
  assert.equal((await a.post(`/api/admin/registrations/${id}/reject`, { why: 'x' })).status, 400);
  assert.equal((await a.post(`/api/admin/registrations/${id}/reject`, { reason: 'Amount does not match' })).status, 200);
  const r = (await anon.post('/api/guest/lookup', { phone: '9876543210', code })).json;
  assert.deepEqual([r.registration.status, r.registration.note, r.registration.canPay, r.registration.ref], ['rejected', 'Amount does not match', true, null]);
  assert.equal((await a.post(`/api/admin/registrations/${id}/reject`, {})).status, 409);            // only submitted ones can be rejected
  assert.equal((await shot(anon, id, code, 'lossless.webp')).status, 200);                           // send a new screenshot
  assert.equal((await pay(anon, id, code, { method: 'scan' })).status, 200);
  const ap = await a.post(`/api/admin/registrations/${id}/approve`);
  assert.match(ap.json.ref, /^REG\d{6}$/);
  assert.equal((await a.post(`/api/admin/registrations/${id}/mark-unpaid`)).status, 200);
  assert.equal(app.db.prepare('SELECT status, ref FROM registrations WHERE id = ?').get(id).ref, null);
  assert.equal((await a.post(`/api/admin/registrations/${id}/mark-unpaid`)).status, 409);
});

test('pay at the temple, then the admin marks it paid; free registrations need no payment', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app);
  const ev = await mk(a, { fee: 70 }), free = await mk(a, { name: 'Free', fee: 0 });
  const g = (await guest(anon, ev, { people: 3 })).json;
  assert.equal((await pay(anon, g.registration.id, g.accessCode, { method: 'temple' })).json.registration.how, 'At temple');
  assert.equal((await a.post(`/api/admin/registrations/${g.registration.id}/approve`)).status, 200);
  assert.equal(app.db.prepare('SELECT how, status FROM registrations').get().how, 'Marked by admin');
  const f = (await guest(anon, free, { phone: '9555555555' })).json;
  assert.equal(f.registration.status, 'free'); assert.equal(f.payment, null);
  assert.equal((await pay(anon, f.registration.id, f.accessCode, { method: 'temple' })).status, 409);
  assert.equal((await shot(anon, f.registration.id, f.accessCode)).status, 409);
  assert.equal((await a.post(`/api/admin/registrations/${f.registration.id}/approve`)).status, 409);
});

test('devotee paying: screenshot, proof, approval; other devotees cannot touch it', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), m1 = await as(app, 'm1'), m2 = await as(app, 'm2');
  const ev = await mk(a, { fee: 100 });
  await m1.post(`/api/events/${ev.id}/register`);
  assert.equal((await m1.post(`/api/events/${ev.id}/payment`, { method: 'scan' })).status, 400);
  assert.equal((await m2.upload('PUT', `/api/events/${ev.id}/screenshot`, fx('tiny.png'), PNG)).status, 404);   // m2 is not registered
  assert.equal((await m1.upload('PUT', `/api/events/${ev.id}/screenshot`, fx('anim.gif'), 'image/gif')).status, 415);
  assert.equal((await m1.upload('PUT', `/api/events/${ev.id}/screenshot`, fx('tiny.png'), PNG)).status, 200);
  assert.equal((await m1.post(`/api/events/${ev.id}/payment`, { method: 'scan', utr: 'DEVUTR000001', extra: 1 })).status, 400);
  const r = await m1.post(`/api/events/${ev.id}/payment`, { method: 'scan', utr: 'devutr000001' });
  assert.equal(r.json.registration.status, 'submitted');
  assert.equal((await m1.get('/api/registrations/me')).json.registrations[0].status, 'submitted');
  const id = r.json.registration.id;
  assert.equal((await m1.post(`/api/admin/registrations/${id}/approve`)).status, 403);
  assert.equal((await m1.post(`/api/admin/registrations/${id}/reject`, {})).status, 403);
  assert.equal((await a.post(`/api/admin/registrations/${id}/approve`)).status, 200);
  assert.equal((await m1.get('/api/registrations/me')).json.registrations[0].ref, 'DEVUTR000001');
});

test('cancelling: allowed until the event day ends, paid cancellations create a refund and delete the screenshot', async (t) => {
  const { app, files, clock } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), m1 = await as(app, 'm1');
  const ev = await mk(a, { fee: 100, date: '2026-11-11' });
  const reg = (await m1.post(`/api/events/${ev.id}/register`)).json.registration;
  await m1.upload('PUT', `/api/events/${ev.id}/screenshot`, fx('tiny.png'), PNG); await m1.post(`/api/events/${ev.id}/payment`, { method: 'scan' });
  await a.post(`/api/admin/registrations/${reg.id}/approve`);
  assert.equal(files('private').length, 1);
  assert.equal((await (await as(app, 'm2')).call('DELETE', `/api/events/${ev.id}/register`)).status, 404);
  assert.equal((await m1.call('DELETE', `/api/events/${ev.id}/register`)).status, 200);
  assert.equal(files('private').length, 0);
  const d = (await a.get(`/api/admin/events/${ev.id}`)).json;
  assert.deepEqual(d.refunds.map((r) => [r.name, r.amount, r.done]), [['Arjun', 100, false]]);
  assert.equal((await a.post(`/api/admin/refunds/${d.refunds[0].id}/done`)).status, 200);
  assert.equal((await a.post('/api/admin/refunds/9999/done')).status, 404);
  assert.equal((await a.get('/api/admin/events')).json.events.find((e) => e.id === ev.id).money.refundsDue, 0);
  await m1.post(`/api/events/${ev.id}/register`);
  clock.t += 2 * 864e5;                                                                              // the event is over
  assert.equal((await m1.call('DELETE', `/api/events/${ev.id}/register`)).status, 409);
});

test('admin can remove a registration; paid ones create a refund; the screenshot file goes too', async (t) => {
  const { app, files } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app);
  const ev = await mk(a, { fee: 100 });
  const g = (await guest(anon, ev, { people: 3 })).json;
  await shot(anon, g.registration.id, g.accessCode); await pay(anon, g.registration.id, g.accessCode, { method: 'scan', utr: 'REFUND00001' });
  await a.post(`/api/admin/registrations/${g.registration.id}/approve`);
  assert.equal((await (await as(app, 'm1')).call('DELETE', `/api/admin/registrations/${g.registration.id}`)).status, 403);
  assert.equal((await a.call('DELETE', `/api/admin/registrations/${g.registration.id}`)).status, 200);
  assert.equal(files('private').length, 0); assert.equal(app.db.prepare('SELECT amount FROM refunds').get().amount, 300);
  assert.equal((await a.call('DELETE', `/api/admin/registrations/${g.registration.id}`)).status, 404);
  const again = await guest(anon, ev, { people: 1 }); assert.equal(again.status, 200);                // the phone number is free again
});

test('changing the fee reprices unpaid registrations and never touches money already paid', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app), m1 = await as(app, 'm1');
  const ev = await mk(a, { fee: 100 });
  const paid = (await guest(anon, ev, { phone: '9000000001', people: 2 })).json;
  await a.post(`/api/admin/registrations/${paid.registration.id}/approve`);
  const open = (await guest(anon, ev, { phone: '9000000002', people: 3 })).json;
  await m1.post(`/api/events/${ev.id}/register`);
  await a.call('PATCH', `/api/admin/events/${ev.id}`, { fee: 150 });
  const amounts = () => app.db.prepare('SELECT id, amount, status FROM registrations ORDER BY id').all().map((r) => [r.amount, r.status]);
  assert.deepEqual(amounts(), [[200, 'paid'], [450, 'pending'], [150, 'pending']]);
  await a.call('PATCH', `/api/admin/events/${ev.id}`, { fee: 0 });
  assert.deepEqual(amounts(), [[200, 'paid'], [0, 'free'], [0, 'free']]);
  await a.call('PATCH', `/api/admin/events/${ev.id}`, { fee: 20 });
  assert.deepEqual(amounts(), [[200, 'paid'], [60, 'pending'], [20, 'pending']]);
  const list = (await a.get('/api/admin/events')).json.events[0];
  assert.deepEqual(list.money, { collected: 200, pending: 80, refundsDue: 0 }); assert.equal(list.counts.guests, 2); assert.equal(open.registration.people, 3);
});

test('attendance by the admin drives the points: attended earns, registered no-show loses, walk-ins work', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), m1 = await as(app, 'm1'), m2 = await as(app, 'm2'), m3 = await as(app, 'm3');
  const ev = await mk(a, { date: TODAY, points: 20, seats: 2 });
  await m1.post(`/api/events/${ev.id}/register`); await m2.post(`/api/events/${ev.id}/register`);
  const att = (userId, attended) => a.call('PUT', `/api/admin/events/${ev.id}/attendance`, { userId, attended });
  assert.equal((await att('m1', true)).status, 200); assert.equal((await att('m3', true)).status, 200);      // m3 never registered: a walk-in
  for (const [u, x] of [['admin', true], ['ghost', true], [5, true], ['m1', 'yes']]) assert.equal((await att(u, x)).status, 400, `${u} ${x}`);
  assert.equal((await (await as(app, 'f1')).call('PUT', `/api/admin/events/${ev.id}/attendance`, { userId: 'm1', attended: true })).status, 403);
  assert.equal((await m1.get('/api/points/me')).json.history.find((h) => /Event attended/.test(h.reason)).points, 20);
  assert.equal((await m3.get('/api/points/me')).json.history.find((h) => /Event attended/.test(h.reason)).points, 20);
  assert.equal((await client(app).get('/api/events')).json.events[0].seatsLeft, 0);                         // walk-in did not take a seat or open one
  assert.equal((await m1.call('DELETE', `/api/events/${ev.id}/register`)).status, 409);                      // attendance is already marked
  await att('m1', false);                                                                                    // the admin corrects a mistake
  const d = (await a.get(`/api/admin/events/${ev.id}`)).json;
  assert.deepEqual(d.registrations.map((r) => [r.userId, r.attended, r.walkIn]), [['m1', false, false], ['m2', false, false], ['m3', true, true]]);
});

test('a no-show is penalised once the event day has passed, scaled by strictness', async (t) => {
  const { app, clock } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), m1 = await as(app, 'm1'), m5 = await as(app, 'm5');
  const ev = await mk(a, { date: '2026-11-11', points: 20 });
  await m1.post(`/api/events/${ev.id}/register`); await m5.post(`/api/events/${ev.id}/register`);
  clock.t += 2 * 864e5;                                                                                      // 2026-11-12
  const noShow = async (c) => (await c.get('/api/points/me')).json.history.find((h) => /not attended/.test(h.reason)).points;
  assert.equal(await noShow(m1), -10);                                                                       // Bhakta x0.5
  assert.equal(await noShow(m5), -5);                                                                        // Visitor x0.25
});

test('admin event detail and list: registrations, money and permissions', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app);
  const ev = await mk(a, { fee: 100 });
  const g = (await guest(anon, ev, { people: 2 })).json;
  await (await as(app, 'm1')).post(`/api/events/${ev.id}/register`);
  const d = (await a.get(`/api/admin/events/${ev.id}`)).json;
  assert.equal(d.registrations.length, 2);
  const gr = d.registrations.find((r) => r.kind === 'guest');
  assert.deepEqual([gr.name, gr.phone, gr.people, gr.amount, gr.status], ['Hari', '9876543210', 2, 200, 'pending']);
  assert.doesNotMatch(JSON.stringify(d), new RegExp(g.accessCode + '|access_hash|accessHash|scrypt'));
  for (const id of ['m1', 'f1', 'sr1']) { const c = await as(app, id); assert.equal((await c.get(`/api/admin/events/${ev.id}`)).status, 403); assert.equal((await c.get('/api/admin/events')).status, 403); assert.equal((await c.get('/api/admin/approvals')).status, 403); }
  assert.equal((await anon.get('/api/admin/events')).status, 401);
  assert.equal((await a.get('/api/admin/events/abc')).status, 404);
});

test('migration 3 upgrades an existing version-2 database', async () => {
  const { MIGRATIONS, open } = require('../src/db');
  const { DatabaseSync } = require('node:sqlite');
  const os = require('node:os');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mig3-')), 'old.db');
  const old = new DatabaseSync(file); old.exec('PRAGMA foreign_keys = ON');
  old.exec(MIGRATIONS[0]); old.exec(MIGRATIONS[1]); old.exec('PRAGMA user_version = 2');
  old.prepare("INSERT INTO events (id,name,date) VALUES (1,'E','2026-12-01')").run();
  old.prepare("INSERT INTO registrations (event_id,guest_name,guest_phone,status) VALUES (1,'G','9000000000','free')").run();
  old.close();
  const db = open(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
  assert.equal(db.prepare('SELECT guest_name, access_hash FROM registrations').get().access_hash, null);
  db.prepare("INSERT INTO rate_limits VALUES ('k',1,'2026-01-01')").run();
  db.close();
});
