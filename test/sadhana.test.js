'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client, wipeActivity, T0, ADMIN_PW, DEMO_PW } = require('./helpers');

const TODAY = '2026-11-10', YESTERDAY = '2026-11-09';
const PERFECT = { rounds: 16, wake: true, reading: 50, hearing: 45, seva: true };

async function setup(config = {}, since = TODAY) {
  const clock = { t: T0 };
  const app = await startApp({ seedDemo: true, clock, config });
  wipeActivity(app.db, since);
  return { app, clock };
}
const as = async (app, id, pw = DEMO_PW) => { const c = client(app); const r = await c.login(id, pw); assert.equal(r.status, 200, id); return c; };
const put = (c, date, body) => c.call('PUT', `/api/sadhana/${date}`, body);

test('saving today: points come from the server and match the rules', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const c = await as(app, 'm1');
  const r = await put(c, TODAY, PERFECT);
  assert.equal(r.status, 200); assert.equal(r.json.points, 27); assert.equal(r.json.late, false);
  assert.ok(r.json.reasons.some((x) => x.reason === 'Japa 16 rounds' && x.points === 10));
  const list = (await c.get('/api/sadhana')).json.entries;
  assert.equal(list.length, 1); assert.deepEqual({ ...list[0], reasons: undefined }, { date: TODAY, rounds: 16, wake: true, reading: 50, hearing: 45, seva: true, late: false, points: 27, reasons: undefined });
  const p = (await c.get('/api/points/me')).json;
  assert.deepEqual(p.totals, { today: 27, week: 27, month: 27, all: 27 });
  assert.equal(p.strictness.label, 'Low'); assert.equal(p.daily.length, 7); assert.equal(p.daily[6].points, 27);
  assert.ok(p.history.length >= 5);
});

test('yesterday is a late entry with half the positive points', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const c = await as(app, 'm1');
  const r = await put(c, YESTERDAY, PERFECT);
  assert.equal(r.json.late, true); assert.equal(r.json.points, 15);
  assert.equal((await c.get('/api/sadhana')).json.entries[0].late, true);
});

test('only today and yesterday can be filled in, and only with real dates', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const c = await as(app, 'm1');
  for (const d of ['2026-11-08', '2026-11-11', '2025-11-10', '2026-02-31', '2026-13-01', 'abc', '2026-11-1', '10-11-2026', '%20', '2026-11-10x'])
    assert.equal((await put(c, d, PERFECT)).status, 400, d);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sadhana_entries').get().n, 0);
});

test('every value is validated, nothing is silently clamped, unknown fields are refused', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const c = await as(app, 'm1');
  const bad = [{ rounds: 65 }, { rounds: -1 }, { rounds: 1.5 }, { rounds: '16' }, { rounds: null }, { rounds: undefined }, { wake: 2 }, { wake: 'yes' }, { wake: undefined },
    { reading: 1441 }, { reading: -5 }, { hearing: -1 }, { hearing: 'x' }, { seva: 'x' }, { seva: null }, { userId: 'm2' }, { late: false }, { points: 999 }, { extra: 1 }];
  for (const b of bad) assert.equal((await put(c, TODAY, { ...PERFECT, ...b })).status, 400, JSON.stringify(b));
  assert.equal((await put(c, TODAY, [])).status, 400);
  assert.equal((await put(c, TODAY, {})).status, 400);
  assert.equal((await c.call('PUT', `/api/sadhana/${TODAY}`, '{"__proto__":{"admin":true},"rounds":16}')).status, 400);
  assert.equal((await put(c, TODAY, { rounds: 64, wake: 1, reading: 1440, hearing: 1440, seva: 0 })).status, 200);   // limits themselves are fine, 0/1 flags too
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sadhana_entries').get().n, 1);
});

test('who can save: logged-in devotees and facilitators only, for themselves only', async (t) => {
  const { app } = await setup(); t.after(app.close);
  assert.equal((await put(client(app), TODAY, PERFECT)).status, 401);
  assert.equal((await put(await as(app, 'admin', ADMIN_PW), TODAY, PERFECT)).status, 403);
  assert.equal((await put(await as(app, 'f1'), TODAY, PERFECT)).status, 200);
  const rows = app.db.prepare('SELECT user_id FROM sadhana_entries').all();
  assert.deepEqual(rows.map((r) => r.user_id), ['f1']);
  app.db.prepare("UPDATE users SET must_change = 1 WHERE id = 'm1'").run();
  assert.equal((await put(await as(app, 'm1'), TODAY, PERFECT)).json.error.code, 'must_change_password');
});

test('saving again replaces the entry; editing it after its day counts as late', async (t) => {
  const { app, clock } = await setup(); t.after(app.close);
  const c = await as(app, 'm1');
  await put(c, TODAY, PERFECT);
  assert.equal((await put(c, TODAY, { ...PERFECT, rounds: 10 })).json.points, 27 - 10 - 3);   // Bhakta: the 6 missing rounds cost 3
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sadhana_entries').get().n, 1);
  clock.t += 864e5;                                                       // it is now the next day
  const edit = await put(c, TODAY, PERFECT);                              // fixing yesterday's entry
  assert.equal(edit.status, 200); assert.equal(edit.json.late, true); assert.equal(edit.json.points, 15);
  clock.t += 864e5;
  assert.equal((await put(c, TODAY, PERFECT)).status, 400);               // two days later it is closed for good
});

test('the day changes at the temple\'s midnight, not UTC midnight', async (t) => {
  const clock = { t: Date.parse('2026-11-09T19:00:00Z') };                // 00:30 on 10 Nov in India
  const app = await startApp({ seedDemo: true, clock, config: { timezone: 'Asia/Kolkata' } }); t.after(app.close);
  wipeActivity(app.db, TODAY);
  const c = await as(app, 'm1');
  assert.equal((await put(c, TODAY, PERFECT)).json.late, false);
  assert.equal((await put(c, YESTERDAY, PERFECT)).json.late, true);
  assert.equal((await put(c, '2026-11-11', PERFECT)).status, 400);
});

test('parallel saves for the same day never duplicate or crash', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const c = await as(app, 'm1');
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) => put(c, TODAY, { ...PERFECT, rounds: i })));
  assert.ok(res.every((r) => r.status === 200));
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sadhana_entries').get().n, 1);
});

test('strictness by level: the same missed days cost more at a higher level', async (t) => {
  const { app } = await setup({}, '2026-11-08'); t.after(app.close);      // two missed days: the 8th and 9th
  const week = async (id) => (await (await as(app, id)).get('/api/points/me')).json.totals.week;
  assert.equal(await week('m5'), 2 * -9);        // Visitor        x0.25
  assert.equal(await week('m1'), 2 * -16);       // Bhakta         x0.5
  assert.equal(await week('m2'), 2 * -27);       // Aspiring       x0.75
  assert.equal(await week('m4'), 2 * -36);       // Shraddhavan    x1
  assert.equal(await week('f2'), 2 * -45);       // Bhakta-vriksha x1.25 (-39 and -6)
  assert.equal(await week('sr1'), 2 * -52);      // Initiated      x1.5
});

test('who may look at someone else\'s sadhana, points, attendance and seva', async (t) => {
  const { app } = await setup(); t.after(app.close);
  await put(await as(app, 'm1'), TODAY, PERFECT);
  const kinds = ['sadhana', 'points', 'attendance', 'seva'];
  const check = async (viewer, target, status) => {
    for (const k of kinds) assert.equal((await viewer.c.get(`/api/users/${target}/${k}`)).status, status, `${viewer.id} -> ${target}/${k}`);
  };
  const v = async (id, pw) => ({ id, c: await as(app, id, pw) });
  const m2 = await v('m2'), m1 = await v('m1'), f1 = await v('f1'), f2 = await v('f2'), sr1 = await v('sr1'), admin = await v('admin', ADMIN_PW);
  await check(m1, 'm1', 200); await check(m1, 'm2', 404); await check(m1, 'f1', 404); await check(m1, 'nobody', 404);
  await check(m2, 'm1', 404);
  await check(f1, 'm1', 200); await check(f1, 'm3', 404); await check(f1, 'f2', 404); await check(f1, 'sr1', 404);
  await check(f2, 'm1', 404);
  await check(sr1, 'm1', 200); await check(sr1, 'm3', 200); await check(sr1, 'f1', 200); await check(sr1, 'admin', 404);
  await check(admin, 'm1', 200); await check(admin, 'f2', 200);
  assert.equal((await f1.c.get('/api/users/m1/points')).json.totals.today, 27);
  assert.equal((await client(app).get('/api/users/m1/points')).status, 401);
  assert.equal((await m1.c.get('/api/users/m1%27%20OR%20%271%27=%271/points')).status, 404);   // injection attempt is just an unknown ID
});

test('own-data endpoints are for devotees; the admin has none', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const admin = await as(app, 'admin', ADMIN_PW);
  for (const p of ['/api/sadhana', '/api/points/me', '/api/attendance/me', '/api/seva/me']) {
    assert.equal((await admin.get(p)).status, 403, p);
    assert.equal((await client(app).get(p)).status, 401, p);
  }
});

test('the days parameter is bounded', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const c = await as(app, 'm1');
  for (const d of ['2026-11-10', '2026-11-09']) await put(c, d, PERFECT);
  const n = async (q) => (await c.get('/api/sadhana' + q)).json.entries.length;
  assert.equal(await n('?days=1'), 1); assert.equal(await n('?days=2'), 2); assert.equal(await n(''), 2);
  for (const bad of ['?days=0', '?days=-1', '?days=abc', '?days=9999', '?days=1.5']) assert.equal(await n(bad), 2, bad);   // falls back to 7 days
});

test('attendance: percentage covers the last 30 days, the list shows everything, members cannot change it', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const admin = await as(app, 'admin', ADMIN_PW), m1 = await as(app, 'm1');
  const mk = async (name, date) => (await admin.post('/api/admin/classes', { name, date })).json.class.id;
  const ids = [await mk('A', '2026-11-09'), await mk('B', '2026-11-05'), await mk('C', '2026-11-01'), await mk('Old', '2026-08-01')];
  const mark = (id, present) => admin.call('PUT', `/api/admin/classes/${id}/attendance`, { userId: 'm1', present });
  for (const [i, present] of [[0, true], [1, true], [2, false], [3, false]]) assert.equal((await mark(ids[i], present)).status, 200);
  const a = (await m1.get('/api/attendance/me')).json;
  assert.equal(a.total, 3); assert.equal(a.present, 2); assert.equal(a.percent, 67); assert.equal(a.classes.length, 4);
  assert.equal((await m1.call('PUT', `/api/admin/classes/${ids[0]}/attendance`, { userId: 'm1', present: true })).status, 403);
  assert.equal((await m1.post('/api/admin/classes', { name: 'x', date: TODAY })).status, 403);
  await mark(ids[2], true);
  assert.equal((await m1.get('/api/attendance/me')).json.percent, 100);                       // changed my mind: upsert
  assert.equal((await (await as(app, 'm2')).get('/api/attendance/me')).json.percent, null);   // no classes yet
});

test('seva: devotees mark only their own as done, and it affects points', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const admin = await as(app, 'admin', ADMIN_PW), m1 = await as(app, 'm1'), m2 = await as(app, 'm2');
  assert.equal((await admin.post('/api/admin/seva', { userId: 'm1', text: 'Cut vegetables', due: YESTERDAY })).json.assigned, 1);
  assert.equal((await admin.post('/api/admin/seva', { userId: 'm1', text: 'Garlands', due: '2026-11-12' })).status, 200);
  const list = (await m1.get('/api/seva/me')).json.seva;
  assert.equal(list.length, 2); assert.equal(list.find((s) => s.text === 'Cut vegetables').overdue, true); assert.equal(list.find((s) => s.text === 'Garlands').overdue, false);
  const id = list.find((s) => s.text === 'Cut vegetables').id;
  assert.equal((await m1.get('/api/points/me')).json.history.find((h) => /Seva not done/.test(h.reason)).points, -2);   // Bhakta x0.5
  assert.equal((await m2.post(`/api/seva/${id}/done`)).status, 404);                        // not theirs
  assert.equal((await client(app).post(`/api/seva/${id}/done`)).status, 401);
  assert.equal((await admin.post(`/api/seva/${id}/done`)).status, 403);
  for (const bad of ['abc', '0', '-1', '9999999']) assert.equal((await m1.post(`/api/seva/${bad}/done`)).status, 404, bad);
  assert.equal((await m1.post(`/api/seva/${id}/done`)).status, 200);
  assert.equal((await m1.post(`/api/seva/${id}/done`)).status, 200);                        // marking twice is harmless
  const h = (await m1.get('/api/points/me')).json.history;
  assert.ok(h.some((x) => /Seva done: Cut vegetables/.test(x.reason) && x.points === 3));
  assert.ok(!h.some((x) => /Seva not done/.test(x.reason)));
});

test('the public leaderboard shows names and scores only', async (t) => {
  const { app } = await setup(); t.after(app.close);
  for (const [id, rounds] of [['m1', 16], ['m2', 8], ['f1', 12]]) await put(await as(app, id), TODAY, { ...PERFECT, rounds });
  const anon = client(app);
  const r = await anon.get('/api/leaderboard');
  assert.equal(r.status, 200); assert.equal(r.json.period, 'week'); assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.json.top.length, 8);                                                        // every active devotee
  assert.deepEqual(r.json.top.slice(0, 3).map((x) => x.name), ['Arjun', 'Radha Devi', 'Krishna Priya']);
  assert.ok(r.json.top.every((x) => Object.keys(x).sort().join() === 'name,points,rank'));
  assert.doesNotMatch(r.text, /"id"|phone|facilitator|m1|f1|password|admin/i);
  for (const p of ['month', 'all']) assert.equal((await anon.get('/api/leaderboard?period=' + p)).json.period, p);
  for (const p of ['year', '', 'week;drop', '%00']) assert.equal((await anon.get('/api/leaderboard?period=' + p)).status, p === '' ? 200 : 400, p);
  await (await as(app, 'admin', ADMIN_PW)).post('/api/admin/users/m1/deactivate');
  assert.ok(!(await anon.get('/api/leaderboard')).json.top.some((x) => x.name === 'Arjun'));
});

test('the leaderboard stays fast with a few hundred devotees', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const ins = app.db.prepare("INSERT INTO users (id,name,role,facilitator_id,position,password_hash,since) VALUES (?,?,?,?,?,?,?)");
  const e = app.db.prepare('INSERT INTO sadhana_entries (user_id,date,rounds,wake,reading,hearing,seva) VALUES (?,?,16,1,30,30,1)');
  app.db.exec('BEGIN');
  for (let i = 0; i < 300; i++) { ins.run('x' + i, 'X' + i, 'mem', 'f1', 'Bhakta', 'h', '2026-10-01'); for (let d = 0; d < 40; d++) e.run('x' + i, new Date(Date.parse('2026-11-10') - d * 864e5).toISOString().slice(0, 10)); }
  app.db.exec('COMMIT');
  const t0 = Date.now();
  for (const p of ['week', 'month', 'all']) assert.equal((await client(app).get('/api/leaderboard?period=' + p)).status, 200);
  assert.ok(Date.now() - t0 < 4000, `took ${Date.now() - t0} ms`);
});
