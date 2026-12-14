'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp, client, wipeActivity, T0, ADMIN_PW, DEMO_PW } = require('./helpers');

const TODAY = '2026-11-10', YESTERDAY = '2026-11-09';
const PERFECT = { rounds: 16, wake: true, reading: 50, hearing: 45, seva: true };

async function setup(since = TODAY) {
  const clock = { t: T0 };
  const app = await startApp({ seedDemo: true, clock });
  wipeActivity(app.db, since);
  return { app, clock };
}
const as = async (app, id, pw = DEMO_PW) => { const c = client(app); assert.equal((await c.login(id, pw)).status, 200, id); return c; };
const admin = (app) => as(app, 'admin', ADMIN_PW);
const fac = (app, id) => app.db.prepare('SELECT facilitator_id f FROM users WHERE id = ?').get(id).f;
const patch = (c, id, body) => c.call('PATCH', `/api/admin/users/${id}`, body);

test('editing a devotee: allowed fields only, validated, admin only', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app);
  const r = await patch(a, 'm1', { name: 'Arjun Das', phone: '+91 98100-00099', centre: 'Noida', position: 'Shraddhavan' });
  assert.equal(r.status, 200); assert.deepEqual([r.json.user.name, r.json.user.phone, r.json.user.centre, r.json.user.position], ['Arjun Das', '+91 98100-00099', 'Noida', 'Shraddhavan']);
  const bad = [{ name: '' }, { name: 'x'.repeat(81) }, { name: 5 }, { phone: 'abc' }, { phone: 5 }, { centre: '' }, { position: 'King' }, { role: 'admin' }, { role: 'boss' },
    { id: 'zzz' }, { password: 'x' }, { active: false }, { since: '2020-01-01' }, { password_hash: 'x' }];
  for (const b of bad) assert.equal((await patch(a, 'm1', b)).status, 400, JSON.stringify(b));
  assert.equal((await a.call('PATCH', '/api/admin/users/m1', '{"__proto__":{"role":"admin"}}')).status, 400);
  assert.equal((await patch(a, 'ghost', { name: 'x' })).status, 404);
  assert.equal(app.db.prepare("SELECT role FROM users WHERE id='m1'").get().role, 'mem');
  for (const id of ['m2', 'f1', 'sr1']) assert.equal((await patch(await as(app, id), 'm1', { name: 'Hack' })).status, 403, id);
  assert.equal((await patch(client(app), 'm1', { name: 'Hack' })).status, 401);
  assert.equal(app.db.prepare("SELECT name FROM users WHERE id='m1'").get().name, 'Arjun Das');
});

test('the admin account is protected from role, position and facilitator changes', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app);
  for (const b of [{ role: 'mem' }, { role: 'fac' }, { position: 'Bhakta' }, { facilitatorId: 'sr1' }]) assert.equal((await patch(a, 'admin', b)).status, 400, JSON.stringify(b));
  assert.equal((await patch(a, 'admin', { name: 'Head Admin' })).status, 200);
  assert.equal((await a.post('/api/admin/users/admin/deactivate')).status, 400);
  assert.equal(app.db.prepare("SELECT role, active, facilitator_id FROM users WHERE id='admin'").get().active, 1);
});

test('changing position changes strictness and the score is recalculated', async (t) => {
  const { app } = await setup('2026-11-08'); t.after(app.close);        // two missed days
  const a = await admin(app), m1 = await as(app, 'm1');
  assert.equal((await m1.get('/api/points/me')).json.totals.week, 2 * -16);          // Bhakta x0.5
  await patch(a, 'm1', { position: 'Initiated devotee' });
  const p = (await m1.get('/api/points/me')).json;
  assert.equal(p.totals.week, 2 * -52); assert.equal(p.strictness.label, 'Highest');
});

test('facilitator changes: valid moves update who can see whom at once', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app), f1 = await as(app, 'f1'), f2 = await as(app, 'f2');
  assert.equal((await f2.get('/api/users/m1')).status, 404); assert.equal((await f1.get('/api/users/m1')).status, 200);
  assert.equal((await patch(a, 'm1', { facilitatorId: 'f2' })).status, 200);
  assert.equal((await f2.get('/api/users/m1')).status, 200); assert.equal((await f1.get('/api/users/m1')).status, 404);
  assert.equal((await (await as(app, 'm1')).get('/api/auth/me')).json.facilitator.id, 'f2');
});

test('chain rules: no loops, no self, no members, no deactivated, no unknown facilitators', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app);
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'm5'").run();
  const cases = [['sr1', 'f1'], ['sr1', 'm1'], ['sr1', 'sr1'], ['f1', 'f1'], ['f1', 'm3'], ['f1', 'm5'], ['f1', 'ghost'], ['f1', null], ['f1', 5], ['f1', '']];
  for (const [id, f] of cases) assert.equal((await patch(a, id, { facilitatorId: f })).status, 400, `${id} -> ${f}`);
  assert.equal(fac(app, 'sr1'), 'admin'); assert.equal(fac(app, 'f1'), 'sr1');
  assert.equal((await patch(a, 'f1', { facilitatorId: 'f2' })).status, 200);          // sideways is fine
  assert.equal((await patch(a, 'f2', { facilitatorId: 'f1' })).status, 400);          // but now f2 is above f1: a loop
  assert.equal((await patch(a, 'f2', { facilitatorId: 'admin' })).status, 200);
  assert.equal((await patch(a, 'f2', { facilitatorId: 'f1' })).status, 400);
  // the database never ends up with a loop
  const loops = app.db.prepare(`WITH RECURSIVE up(id, fac, n) AS (SELECT id, facilitator_id, 0 FROM users UNION ALL SELECT up.id, u.facilitator_id, n+1 FROM up JOIN users u ON u.id = up.fac WHERE n < 30)
                                SELECT COUNT(DISTINCT id) c FROM up WHERE fac IS NULL`).get().c;
  assert.equal(loops, 9);
});

test('demoting a facilitator moves their group up; promoting works; both in one request', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app);
  assert.equal((await patch(a, 'f1', { role: 'mem' })).status, 200);
  assert.equal(fac(app, 'm1'), 'sr1'); assert.equal(fac(app, 'm2'), 'sr1');
  assert.equal(app.db.prepare("SELECT role FROM users WHERE id='f1'").get().role, 'mem');
  assert.equal((await patch(a, 'm3', { role: 'fac' })).status, 200);
  assert.equal((await patch(a, 'm1', { facilitatorId: 'm3' })).status, 200);
  // f2 becomes a member and moves under m5 in one go: its group (m3, m4) follows to the final facilitator
  assert.equal((await patch(a, 'm5', { role: 'fac' })).status, 200);
  assert.equal((await patch(a, 'f2', { role: 'mem', facilitatorId: 'm3' })).status, 400);      // m3 is f2's own child: that would be a loop
  assert.equal((await patch(a, 'f2', { role: 'mem', facilitatorId: 'm5' })).status, 200);
  assert.equal(fac(app, 'm4'), 'm5'); assert.equal(fac(app, 'm3'), 'm5'); assert.equal(fac(app, 'f2'), 'm5');
  assert.equal(app.db.prepare("SELECT role FROM users WHERE id='f2'").get().role, 'mem');
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM users WHERE role <> 'admin' AND (facilitator_id IS NULL OR facilitator_id IN (SELECT id FROM users WHERE role = 'mem'))").get().n, 0);
});

test('deactivate: group moves up, logged out at once, records kept, left out of lists; activate needs an active facilitator', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app), f1 = await as(app, 'f1'), anon = client(app);
  await (await as(app, 'm1')).call('PUT', `/api/sadhana/${TODAY}`, PERFECT);
  assert.equal((await a.post('/api/admin/users/f1/deactivate')).status, 200);
  assert.equal(fac(app, 'm1'), 'sr1'); assert.equal(fac(app, 'm2'), 'sr1');
  assert.equal((await f1.get('/api/auth/me')).status, 401);
  assert.equal((await client(app).login('f1', DEMO_PW)).status, 401);
  assert.equal((await a.post('/api/admin/users/f1/deactivate')).status, 200);        // again: harmless
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sadhana_entries').get().n, 1);   // nothing deleted
  assert.ok(!(await anon.get('/api/leaderboard')).json.top.some((x) => x.name === 'Radha Devi'));
  assert.equal((await a.post('/api/admin/seva', { groupOf: 'sr1', text: 'x', due: TODAY })).json.assigned, 6);   // everyone below sr1 except the deactivated f1
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'sr1'").run();
  assert.equal((await a.post('/api/admin/users/f1/activate')).status, 400);          // f1's facilitator (sr1) is deactivated
  app.db.prepare("UPDATE users SET active = 1 WHERE id = 'sr1'").run();
  assert.equal((await a.post('/api/admin/users/f1/activate')).status, 200);
  assert.equal((await client(app).login('f1', DEMO_PW)).status, 200);
  assert.equal((await a.post('/api/admin/users/ghost/deactivate')).status, 404);
  assert.equal((await (await as(app, 'm1')).post('/api/admin/users/m2/deactivate')).status, 403);
});

test('classes and attendance: validation, roster, effect on points', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app);
  for (const b of [{}, { name: '', date: TODAY }, { name: 'x', date: '2026-02-31' }, { name: 'x' }, { name: 'x', date: TODAY, extra: 1 }, { name: 'y'.repeat(101), date: TODAY }, { name: 5, date: TODAY }])
    assert.equal((await a.post('/api/admin/classes', b)).status, 400, JSON.stringify(b));
  const id = (await a.post('/api/admin/classes', { name: '  Gita class  ', date: YESTERDAY })).json.class.id;
  const mark = (uid, present, cid = id) => a.call('PUT', `/api/admin/classes/${cid}/attendance`, { userId: uid, present });
  assert.equal((await mark('m1', true)).status, 200); assert.equal((await mark('m2', false)).status, 200);
  for (const [u, p] of [['admin', true], ['ghost', true], [5, true], ['m1', 'yes'], ['m1', undefined]]) assert.equal((await mark(u, p)).status, 400, `${u} ${p}`);
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'm3'").run();
  assert.equal((await mark('m3', true)).status, 400);
  assert.equal((await mark('m1', true, 9999)).status, 404);
  const detail = (await a.get(`/api/admin/classes/${id}`)).json;
  assert.equal(detail.class.name, 'Gita class');
  assert.equal(detail.roster.length, 7);                                             // active devotees only
  assert.deepEqual(detail.roster.filter((r) => r.present !== null).map((r) => [r.id, r.present]), [['m1', true], ['m2', false]]);
  const list = (await a.get('/api/admin/classes')).json.classes;
  assert.deepEqual([list[0].marked, list[0].present], [2, 1]);
  assert.equal((await (await as(app, 'm1')).get('/api/points/me')).json.totals.week, 3);        // present +3
  assert.equal((await (await as(app, 'm2')).get('/api/points/me')).json.totals.week, -4);       // absent: -5 x0.75 rounds to -4
  assert.equal((await a.get('/api/admin/classes/abc')).status, 404);
});

test('assigning seva: to one devotee or to a whole care group, with checks', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app);
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'm4'").run();
  assert.equal((await a.post('/api/admin/seva', { groupOf: 'f1', text: 'Sweep', due: TODAY })).json.assigned, 2);        // m1, m2
  assert.equal((await a.post('/api/admin/seva', { groupOf: 'f2', text: 'Sweep', due: TODAY })).json.assigned, 1);        // m3 only: m4 is deactivated
  assert.equal((await a.post('/api/admin/seva', { groupOf: 'sr1', text: 'Cook', due: TODAY })).json.assigned, 6);        // f1, f2, m1, m2, m3, m5
  assert.equal((await a.post('/api/admin/seva', { groupOf: 'admin', text: 'All', due: TODAY })).json.assigned, 7);       // sr1 and everyone below, active only
  assert.equal((await a.post('/api/admin/seva', { userId: 'm5', text: 'One', due: TODAY })).json.assigned, 1);
  const bad = [{ text: 'x', due: TODAY }, { userId: 'm1', groupOf: 'f1', text: 'x', due: TODAY }, { userId: 'm1', text: '', due: TODAY }, { userId: 'm1', text: 'x'.repeat(201), due: TODAY },
    { userId: 'm1', text: 'x', due: 'soon' }, { userId: 'm1', text: 'x', due: '2026-02-30' }, { userId: 'admin', text: 'x', due: TODAY }, { userId: 'm4', text: 'x', due: TODAY }, { userId: 'ghost', text: 'x', due: TODAY },
    { groupOf: 'm1', text: 'x', due: TODAY }, { groupOf: 'ghost', text: 'x', due: TODAY }, { userId: 'm1', text: 'x', due: TODAY, extra: 1 }, { groupOf: 5, text: 'x', due: TODAY }];
  for (const b of bad) assert.equal((await a.post('/api/admin/seva', b)).status, 400, JSON.stringify(b));
  app.db.prepare("UPDATE users SET active = 0 WHERE id IN ('m1','m2')").run();
  assert.equal((await a.post('/api/admin/seva', { groupOf: 'f1', text: 'x', due: TODAY })).status, 400);                  // empty group
  assert.equal((await (await as(app, 'f1')).post('/api/admin/seva', { userId: 'm1', text: 'x', due: TODAY })).status, 403);
  const all = (await a.get('/api/admin/seva')).json.seva;
  assert.ok(all.length >= 17 && all.every((s) => typeof s.name === 'string'));
});

test('correcting an entry: admin deletes it within 7 days and the points recalculate', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app), m1 = await as(app, 'm1');
  await m1.call('PUT', `/api/sadhana/${TODAY}`, PERFECT);
  assert.equal((await m1.get('/api/points/me')).json.totals.today, 27);
  assert.equal((await (await as(app, 'm2')).call('DELETE', `/api/admin/sadhana/m1/${TODAY}`)).status, 403);
  assert.equal((await m1.call('DELETE', `/api/admin/sadhana/m1/${TODAY}`)).status, 403);
  for (const d of ['2026-11-02', '2026-11-11', '2026-02-31', 'xx']) assert.equal((await a.call('DELETE', `/api/admin/sadhana/m1/${d}`)).status, 400, d);
  assert.equal((await a.call('DELETE', `/api/admin/sadhana/ghost/${TODAY}`)).status, 404);
  assert.equal((await a.call('DELETE', `/api/admin/sadhana/m1/${TODAY}`)).status, 200);
  assert.equal((await m1.get('/api/points/me')).json.totals.today, 0);
  assert.equal((await a.call('DELETE', `/api/admin/sadhana/m1/${TODAY}`)).status, 404);
  assert.equal(app.db.prepare("SELECT detail FROM audit_log WHERE action='entry_deleted'").get().detail, `m1 ${TODAY}`);
});

test('overview: counts, needs attention, top 5, registrations waiting', async (t) => {
  const { app } = await setup('2026-11-05'); t.after(app.close);
  const a = await admin(app);
  for (const id of ['m1', 'f1']) await (await as(app, id)).call('PUT', `/api/sadhana/${TODAY}`, PERFECT);
  app.db.prepare("UPDATE users SET since = ? WHERE id = 'm5'").run(TODAY);                  // brand new: not flagged for yesterday
  app.db.prepare("INSERT INTO events (id,name,date) VALUES (1,'Open',?),(2,'Past','2026-11-01'),(3,'Closed',?)").run('2026-11-12', '2026-11-12');
  app.db.prepare("UPDATE events SET closed = 1 WHERE id = 3").run();
  app.db.prepare("INSERT INTO registrations (event_id,guest_name,guest_phone,status) VALUES (1,'G1','9000000001','submitted'),(1,'G2','9000000002','paid'),(1,'G3','9000000003','submitted')").run();
  const o = (await a.get('/api/admin/overview')).json;
  assert.deepEqual(o.counts, { devotees: 8, facilitators: 3, filledToday: 2, openEvents: 1, toApprove: 2 });
  assert.equal(o.top5.length, 5); assert.ok(o.top5[0].points >= o.top5[4].points);
  const flagged = o.needsAttention.map((x) => x.id);
  assert.ok(!flagged.includes('m5')); assert.ok(flagged.includes('m2'));
  assert.ok(o.needsAttention.every((x) => x.weekPoints < 0 || x.filledYesterday === false));
  assert.equal((await (await as(app, 'f1')).get('/api/admin/overview')).status, 403);
  assert.equal((await client(app).get('/api/admin/overview')).status, 401);
});

test('group view: stats and permissions', async (t) => {
  const { app } = await setup('2026-11-08'); t.after(app.close);
  app.db.prepare("UPDATE users SET since = ? WHERE id = 'm1'").run(TODAY);
  await (await as(app, 'm1')).call('PUT', `/api/sadhana/${TODAY}`, PERFECT);
  const a = await admin(app), f1 = await as(app, 'f1'), sr1 = await as(app, 'sr1');
  const g = (await f1.get('/api/users/f1/group')).json;
  assert.equal(g.facilitator.id, 'f1'); assert.equal(g.direct.length, 2); assert.equal(g.everyoneBelow, 2);
  assert.equal(g.averageWeekPoints, Math.round((27 + 2 * -27) / 2));                  // m1: +27, m2 (Aspiring, two missed days): -54
  assert.equal(g.needAttention, 1);
  const m1 = g.direct.find((x) => x.id === 'm1'), m2 = g.direct.find((x) => x.id === 'm2');
  assert.deepEqual([m1.weekPoints, m1.todayRounds, m2.weekPoints, m2.todayRounds], [27, 16, -54, null]);
  assert.equal((await sr1.get('/api/users/sr1/group')).json.everyoneBelow, 7);
  assert.equal((await sr1.get('/api/users/f2/group')).status, 200);                  // a senior sees down the chain
  assert.equal((await f1.get('/api/users/f2/group')).status, 404); assert.equal((await f1.get('/api/users/sr1/group')).status, 404);
  assert.equal((await a.get('/api/users/admin/group')).json.everyoneBelow, 8);
  assert.equal((await f1.get('/api/users/m1/group')).status, 400);                   // members have no group
  assert.equal((await (await as(app, 'm1')).get('/api/users/f1/group')).status, 403);
  assert.equal((await client(app).get('/api/users/f1/group')).status, 401);
});

test('admin actions are written to the audit log, and nothing secret is', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app);
  await patch(a, 'm1', { name: 'New Name' }); await a.post('/api/admin/users/m5/deactivate'); await a.post('/api/admin/users/m5/activate');
  await a.post('/api/admin/classes', { name: 'C', date: TODAY }); await a.post('/api/admin/seva', { userId: 'm1', text: 'S', due: TODAY });
  const actions = app.db.prepare('SELECT action FROM audit_log ORDER BY id').all().map((r) => r.action);
  for (const x of ['user_updated', 'user_deactivated', 'user_activated', 'class_created', 'seva_assigned']) assert.ok(actions.includes(x), x);
  assert.doesNotMatch(JSON.stringify(app.db.prepare('SELECT * FROM audit_log').all()), /scrypt|password/i);
});

test('route safety: odd paths, methods and ids never crash the server', async (t) => {
  const { app } = await setup(); t.after(app.close);
  const a = await admin(app);
  for (const p of ['/api/users/%00/points', '/api/users/' + 'x'.repeat(5000) + '/points', '/api/users/../admin', '/api/users/%E0%A4%A/points', '/api/admin/classes/1e999', '/api/admin/classes/-1'])
    assert.ok([400, 404].includes((await a.get(p)).status), p);
  for (const [m, p] of [['DELETE', '/api/admin/users/m1'], ['PUT', '/api/admin/users/m1'], ['GET', '/api/admin/users/m1/deactivate'], ['POST', '/api/leaderboard'], ['PATCH', '/api/sadhana/' + TODAY]])
    assert.equal((await a.call(m, p, m === 'GET' ? undefined : {})).status, 405, `${m} ${p}`);
  assert.equal((await a.get('/api/health')).status, 200);
});
