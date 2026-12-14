'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startApp, client, ADMIN_PW, DEMO_PW } = require('./helpers');
const { open, MIGRATIONS } = require('../src/db');
const { verify } = require('../src/password');

// The seeded admin must change the first password; most tests skip that so they can use the admin straight away.
const setup = async ({ keepForced = false, ...opts } = {}) => {
  const app = await startApp({ seedDemo: true, ...opts });
  if (!keepForced) app.db.prepare("UPDATE users SET must_change = 0 WHERE id = 'admin'").run();
  return app;
};
const as = async (app, id, pw) => { const c = client(app); const r = await c.login(id, pw); assert.equal(r.status, 200, `login ${id}`); return c; };
const NEW_USER = { name: 'Test Devotee', phone: '98100 11111', position: 'Bhakta', facilitatorId: 'f1' };

test('the first admin must change the generated password before using any admin tool', async (t) => {
  const app = await setup({ keepForced: true }); t.after(app.close);
  const c = client(app);
  const l = await c.login('admin', ADMIN_PW);
  assert.equal(l.json.mustChange, true);
  assert.equal((await c.get('/api/users')).json.error.code, 'must_change_password');
  assert.equal((await c.post('/api/admin/users', NEW_USER)).status, 403);
  assert.equal((await c.post('/api/auth/change-password', { current: ADMIN_PW, next: 'My-Real-Admin-Pass-9' })).status, 200);
  assert.equal((await c.get('/api/users')).status, 200);
  assert.equal((await c.post('/api/admin/users', NEW_USER)).status, 200);
});

test('login sets a hardened cookie and never returns the token or hash', async (t) => {
  const app = await setup(); t.after(app.close);
  const c = client(app);
  const r = await c.login('m1', DEMO_PW);
  assert.equal(r.status, 200);
  assert.equal(r.json.user.id, 'm1'); assert.equal(r.json.user.role, 'mem'); assert.equal(r.json.mustChange, false);
  assert.match(r.setCookie, /^sid=[A-Za-z0-9_-]{40,}/);
  assert.match(r.setCookie, /HttpOnly/); assert.match(r.setCookie, /SameSite=Lax/); assert.match(r.setCookie, /Path=\//);
  assert.match(r.setCookie, new RegExp(`Max-Age=${7 * 86400}`)); assert.doesNotMatch(r.setCookie, /Secure/);
  assert.doesNotMatch(r.text, /password|scrypt|token/i);
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('production cookie is __Host- prefixed and Secure', async (t) => {
  const app = await setup({ config: { isProd: true } }); t.after(app.close);
  const r = await client(app).login('m1', DEMO_PW);
  assert.match(r.setCookie, /^__Host-sid=/); assert.match(r.setCookie, /Secure/); assert.match(r.setCookie, /Path=\//); assert.doesNotMatch(r.setCookie, /Domain/);
  assert.match(r.headers.get('strict-transport-security'), /max-age/);
});

test('ID is case-insensitive and trimmed', async (t) => {
  const app = await setup(); t.after(app.close);
  assert.equal((await client(app).login('  M1 ', DEMO_PW)).status, 200);
});

test('wrong password, unknown ID and deactivated ID give the same answer', async (t) => {
  const app = await setup(); t.after(app.close);
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'm5'").run();
  const answers = [];
  for (const [id, pw] of [['m1', 'wrong-pass'], ['nobody', DEMO_PW], ['m5', DEMO_PW]]) {
    const r = await client(app).login(id, pw);
    assert.equal(r.status, 401); assert.equal(r.setCookie, null);
    answers.push(JSON.stringify(r.json));
  }
  assert.equal(new Set(answers).size, 1);
  assert.match(answers[0], /Wrong ID or password/);
});

test('malformed login input is rejected without crashing', async (t) => {
  const app = await setup(); t.after(app.close);
  const c = client(app);
  for (const body of [{}, { id: 'm1' }, { password: 'x' }, { id: 5, password: 'x' }, { id: 'm1', password: ['a'] }, { id: null, password: null }])
    assert.equal((await c.call('POST', '/api/auth/login', body)).status, 400);
  assert.equal((await c.login('m1', 'x'.repeat(400))).status, 401);               // over-long password: no hashing work
  assert.equal((await c.login('x'.repeat(400), DEMO_PW)).status, 401);
  assert.equal((await c.login('m1', 'x'.repeat(5000))).status, 413);              // oversized request body
  assert.equal((await c.login("m1' OR '1'='1", DEMO_PW)).status, 401);             // SQL injection attempt
  assert.equal((await c.call('POST', '/api/auth/login', '[1,2]', {})).status, 400);
});

test('me: needs a session, forged and garbage cookies fail, facilitator contact is returned', async (t) => {
  const app = await setup(); t.after(app.close);
  assert.equal((await client(app).get('/api/auth/me')).status, 401);
  const forged = client(app); forged.cookie = 'sid=' + crypto.randomBytes(32).toString('base64url');
  assert.equal((await forged.get('/api/auth/me')).status, 401);
  for (const junk of ['sid=', 'sid=' + 'a'.repeat(500), 'sid=%00', 'other=1']) { forged.cookie = junk; assert.equal((await forged.get('/api/auth/me')).status, 401, junk); }
  const c = await as(app, 'm1', DEMO_PW);
  const me = await c.get('/api/auth/me');
  assert.equal(me.json.user.id, 'm1');
  assert.equal(me.json.facilitator.name, 'Radha Devi'); assert.ok(me.json.facilitator.phone);
  assert.equal((await (await as(app, 'admin', ADMIN_PW)).get('/api/auth/me')).json.facilitator, null);
});

test('only a hash of the session token is stored, and each login gets a new token', async (t) => {
  const app = await setup(); t.after(app.close);
  const a = await as(app, 'm1', DEMO_PW), b = await as(app, 'm1', DEMO_PW);
  assert.notEqual(a.cookie, b.cookie);
  const token = a.cookie.split('=')[1];
  const rows = app.db.prepare('SELECT token_hash FROM sessions').all().map((r) => r.token_hash);
  assert.ok(!rows.includes(token));
  assert.ok(rows.includes(crypto.createHash('sha256').update(token).digest('hex')));
});

test('logout ends the session on the server and clears the cookie', async (t) => {
  const app = await setup(); t.after(app.close);
  const c = await as(app, 'm1', DEMO_PW);
  const saved = c.cookie;
  const r = await c.post('/api/auth/logout');
  assert.equal(r.status, 200); assert.match(r.setCookie, /Max-Age=0/);
  const replay = client(app); replay.cookie = saved;                      // stolen cookie after logout
  assert.equal((await replay.get('/api/auth/me')).status, 401);
  assert.equal((await client(app).post('/api/auth/logout')).status, 200); // idempotent
});

test('sessions expire after the configured days and are removed', async (t) => {
  const clock = { t: Date.now() };
  const app = await setup({ clock }); t.after(app.close);
  const c = await as(app, 'm1', DEMO_PW);
  clock.t += 6.9 * 864e5; assert.equal((await c.get('/api/auth/me')).status, 200);
  clock.t += 0.2 * 864e5; assert.equal((await c.get('/api/auth/me')).status, 401);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
});

test('a deactivated devotee is logged out immediately', async (t) => {
  const app = await setup(); t.after(app.close);
  const c = await as(app, 'm1', DEMO_PW);
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'm1'").run();
  assert.equal((await c.get('/api/auth/me')).status, 401);
});

test('at most 10 sessions per user', async (t) => {
  const app = await setup(); t.after(app.close);
  for (let i = 0; i < 12; i++) await client(app).login('m1', DEMO_PW);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM sessions WHERE user_id='m1'").get().n, 10);
});

test('lockout: 5 wrong passwords lock the ID even for the right password, then it unlocks', async (t) => {
  const clock = { t: Date.now() };
  const app = await setup({ clock }); t.after(app.close);
  const c = client(app);
  for (let i = 0; i < 5; i++) assert.equal((await c.login('m1', 'bad-pass-' + i)).status, 401);
  const locked = await c.login('m1', DEMO_PW);
  assert.equal(locked.status, 429); assert.equal(locked.json.error.code, 'locked');
  assert.ok(Number(locked.headers.get('retry-after')) > 0); assert.match(locked.json.error.message, /15 minutes/);
  assert.equal((await client(app).login('m2', DEMO_PW)).status, 200);        // other IDs are fine
  clock.t += 14 * 60000; assert.equal((await c.login('m1', DEMO_PW)).status, 429);
  clock.t += 2 * 60000;  assert.equal((await c.login('m1', DEMO_PW)).status, 200);
  assert.equal(app.db.prepare("SELECT * FROM audit_log WHERE action='login_locked'").all().length, 1);
});

test('a successful login resets the failure counter', async (t) => {
  const app = await setup(); t.after(app.close);
  const c = client(app);
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 4; i++) assert.equal((await c.login('m1', 'nope-nope')).status, 401);
    assert.equal((await c.login('m1', DEMO_PW)).status, 200);
  }
});

test('lockout also works for IDs that do not exist, and per IP address', async (t) => {
  const app = await setup({ config: { maxIpFails: 6 } }); t.after(app.close);
  const c = client(app);
  for (let i = 0; i < 5; i++) await c.login('ghost', 'x');
  assert.equal((await c.login('ghost', 'x')).status, 429);
  await c.login('m1', 'bad'); // 6th failure from this IP in total locks the IP
  assert.equal((await c.login('m2', DEMO_PW)).status, 429);
});

test('with TRUST_PROXY the lock follows the proxy-reported address, not the proxy', async (t) => {
  const app = await setup({ config: { trustProxy: true, maxIpFails: 3 } }); t.after(app.close);
  const c = client(app);
  for (let i = 0; i < 3; i++) await c.call('POST', '/api/auth/login', { id: 'm' + i, password: 'x' }, { 'x-forwarded-for': '6.6.6.6, 9.9.9.9' });
  assert.equal((await c.call('POST', '/api/auth/login', { id: 'm1', password: DEMO_PW }, { 'x-forwarded-for': '1.1.1.1, 9.9.9.9' })).status, 429); // same last hop
  assert.equal((await c.call('POST', '/api/auth/login', { id: 'm1', password: DEMO_PW }, { 'x-forwarded-for': '1.1.1.1, 8.8.8.8' })).status, 200);
});

test('change password: checks current, enforces policy, revokes other sessions, keeps this one', async (t) => {
  const app = await setup(); t.after(app.close);
  const phone = await as(app, 'm1', DEMO_PW), laptop = await as(app, 'm1', DEMO_PW);
  const r = (b) => laptop.post('/api/auth/change-password', b);
  assert.equal((await r({ current: 'wrong-one', next: 'Brand-New-Pass1' })).status, 403);
  assert.equal((await r({ current: DEMO_PW, next: 'short' })).status, 400);
  assert.equal((await r({ current: DEMO_PW, next: DEMO_PW })).status, 400);
  assert.equal((await laptop.post('/api/auth/change-password', { current: DEMO_PW, next: 'Brand-New-Pass1' })).status, 200);
  assert.equal((await phone.get('/api/auth/me')).status, 401);        // other device logged out
  assert.equal((await laptop.get('/api/auth/me')).status, 200);       // this one stays
  assert.equal((await client(app).login('m1', DEMO_PW)).status, 401);
  assert.equal((await client(app).login('m1', 'Brand-New-Pass1')).status, 200);
  assert.equal((await laptop.post('/api/auth/change-password', { current: 'Brand-New-Pass1', next: 'm1' })).status, 400);
  assert.equal((await laptop.post('/api/auth/change-password', { next: 'x' })).status, 400);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='password_changed'").get().n, 1);
});

test('guessing the current password through change-password is rate limited too', async (t) => {
  const app = await setup(); t.after(app.close);
  const c = await as(app, 'm1', DEMO_PW);
  for (let i = 0; i < 5; i++) await c.post('/api/auth/change-password', { current: 'guess-' + i, next: 'Whatever-Pass1' });
  assert.equal((await c.post('/api/auth/change-password', { current: DEMO_PW, next: 'Whatever-Pass1' })).status, 429);
});

test('admin creates an ID: temporary password shown once, hashed in the database, must be changed', async (t) => {
  const app = await setup(); t.after(app.close);
  const admin = await as(app, 'admin', ADMIN_PW);
  const r = await admin.post('/api/admin/users', NEW_USER);
  assert.equal(r.status, 200);
  assert.match(r.json.user.id, /^d\d+$/); assert.equal(r.json.user.mustChange, true); assert.equal(r.json.user.role, 'mem');
  assert.match(r.json.temporaryPassword, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
  const dump = JSON.stringify([app.db.prepare('SELECT * FROM users').all(), app.db.prepare('SELECT * FROM audit_log').all(), app.db.prepare('SELECT * FROM sessions').all()]);
  assert.ok(!dump.includes(r.json.temporaryPassword));                              // never stored in plain text
  assert.ok(await verify(r.json.temporaryPassword, app.db.prepare('SELECT password_hash h FROM users WHERE id=?').get(r.json.user.id).h));
  assert.doesNotMatch(r.text, /scrypt/);
  assert.equal(app.db.prepare("SELECT detail FROM audit_log WHERE action='user_created'").get().detail, r.json.user.id);
  assert.equal((await admin.post('/api/admin/users', NEW_USER)).json.user.id, 'd2');  // ids keep counting
});

test('forced password change: new devotee can only reach me, logout and change-password until they change it', async (t) => {
  const app = await setup(); t.after(app.close);
  const admin = await as(app, 'admin', ADMIN_PW);
  const { json } = await admin.post('/api/admin/users', NEW_USER);
  const c = client(app);
  const login = await c.login(json.user.id, json.temporaryPassword);
  assert.equal(login.status, 200); assert.equal(login.json.mustChange, true);
  assert.equal((await c.get('/api/auth/me')).status, 200);
  const blocked = await c.get('/api/users/f1');
  assert.equal(blocked.status, 403); assert.equal(blocked.json.error.code, 'must_change_password');
  assert.equal((await c.post('/api/auth/change-password', { current: json.temporaryPassword, next: 'My-Own-Pass-1' })).status, 200);
  assert.equal((await c.get('/api/users/' + json.user.id)).status, 200);
  assert.equal((await c.get('/api/auth/me')).json.user.mustChange, false);
});

test('admin-created IDs are validated', async (t) => {
  const app = await setup(); t.after(app.close);
  const admin = await as(app, 'admin', ADMIN_PW);
  app.db.prepare("UPDATE users SET active = 0 WHERE id = 'f2'").run();
  const bad = [
    [{ ...NEW_USER, name: '' }, 400], [{ ...NEW_USER, name: 'x'.repeat(81) }, 400], [{ ...NEW_USER, name: 5 }, 400],
    [{ ...NEW_USER, phone: 'abc' }, 400], [{ ...NEW_USER, position: 'King' }, 400], [{ ...NEW_USER, position: undefined }, 400],
    [{ ...NEW_USER, facilitatorId: 'm1' }, 400],      // a member cannot be a facilitator
    [{ ...NEW_USER, facilitatorId: 'f2' }, 400],      // deactivated
    [{ ...NEW_USER, facilitatorId: 'nobody' }, 400], [{ ...NEW_USER, facilitatorId: undefined }, 400],
    [{ ...NEW_USER, role: 'admin' }, 400],            // cannot create admins here
    [{ ...NEW_USER, id: 'Bad Id!' }, 400], [{ ...NEW_USER, id: 'm1' }, 409], [{ ...NEW_USER, centre: '' }, 400],
  ];
  for (const [b, status] of bad) assert.equal((await admin.post('/api/admin/users', b)).status, status, JSON.stringify(b));
  const ok = await admin.post('/api/admin/users', { ...NEW_USER, role: 'fac', facilitatorId: 'admin', id: 'new_fac', centre: 'Noida' });
  assert.equal(ok.status, 200); assert.equal(ok.json.user.role, 'fac'); assert.equal(ok.json.user.centre, 'Noida');
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM users').get().n, 10);
});

test('role checks: only the admin may create IDs or reset passwords', async (t) => {
  const app = await setup(); t.after(app.close);
  for (const [id, pw] of [['m1', DEMO_PW], ['f1', DEMO_PW], ['sr1', DEMO_PW]]) {
    const c = await as(app, id, pw);
    assert.equal((await c.post('/api/admin/users', NEW_USER)).status, 403, id);
    assert.equal((await c.post('/api/admin/users/m2/reset-password')).status, 403, id);
  }
  const anon = client(app);
  assert.equal((await anon.post('/api/admin/users', NEW_USER)).status, 401);
  assert.equal((await anon.post('/api/admin/users/m2/reset-password')).status, 401);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM users').get().n, 9);
});

test('admin reset: new temporary password, old one dead, devotee logged out everywhere, lock cleared', async (t) => {
  const app = await setup(); t.after(app.close);
  const m1 = await as(app, 'm1', DEMO_PW);
  for (let i = 0; i < 5; i++) await client(app).login('m1', 'bad-' + i);       // lock m1
  const admin = await as(app, 'admin', ADMIN_PW);
  assert.equal((await admin.post('/api/admin/users/ghost/reset-password')).status, 404);
  const r = await admin.post('/api/admin/users/m1/reset-password');
  assert.equal(r.status, 200);
  assert.equal((await m1.get('/api/auth/me')).status, 401);
  assert.equal((await client(app).login('m1', DEMO_PW)).status, 401);
  const c = client(app); const l = await c.login('m1', r.json.temporaryPassword);
  assert.equal(l.status, 200); assert.equal(l.json.mustChange, true);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='password_reset'").get().n, 1);
});

test('visibility: members see no one else, facilitators see their branch, seniors the whole chain, admin everyone', async (t) => {
  const app = await setup(); t.after(app.close);
  const ids = async (c) => (await c.get('/api/users')).json.users.map((u) => u.id).sort();
  const admin = await as(app, 'admin', ADMIN_PW), sr1 = await as(app, 'sr1', DEMO_PW), f1 = await as(app, 'f1', DEMO_PW), m1 = await as(app, 'm1', DEMO_PW);
  assert.equal((await ids(admin)).length, 9);
  assert.deepEqual(await ids(sr1), ['f1', 'f2', 'm1', 'm2', 'm3', 'm4', 'm5', 'sr1']);   // not the admin
  assert.deepEqual(await ids(f1), ['f1', 'm1', 'm2']);
  assert.equal((await m1.get('/api/users')).status, 403);

  const code = async (c, id) => (await c.get('/api/users/' + id)).status;
  assert.equal(await code(m1, 'm1'), 200);
  for (const other of ['m2', 'f1', 'sr1', 'admin', 'm3', 'ghost']) assert.equal(await code(m1, other), 404, 'm1 -> ' + other);
  assert.equal(await code(f1, 'm2'), 200);
  for (const other of ['m3', 'm5', 'f2', 'sr1', 'admin']) assert.equal(await code(f1, other), 404, 'f1 -> ' + other);   // other branch and upward
  for (const other of ['f1', 'm1', 'm3', 'm5', 'f2']) assert.equal(await code(sr1, other), 200, 'sr1 -> ' + other);       // whole chain below
  assert.equal(await code(sr1, 'admin'), 404);
  assert.equal(await code(admin, 'm4'), 200);
  assert.equal((await client(app).get('/api/users/m1')).status, 401);
  assert.equal((await client(app).get('/api/users')).status, 401);
});

test('moving someone to another branch changes who can see them at once', async (t) => {
  const app = await setup(); t.after(app.close);
  const f2 = await as(app, 'f2', DEMO_PW);
  assert.equal((await f2.get('/api/users/m1')).status, 404);
  app.db.prepare("UPDATE users SET facilitator_id = 'f2' WHERE id = 'm1'").run();
  assert.equal((await f2.get('/api/users/m1')).status, 200);
});

test('no response ever contains a password hash', async (t) => {
  const app = await setup(); t.after(app.close);
  const admin = await as(app, 'admin', ADMIN_PW);
  for (const p of ['/api/users', '/api/users/m1', '/api/auth/me']) {
    const r = await admin.get(p);
    assert.doesNotMatch(r.text, /scrypt|password_hash|passwordHash/, p);
  }
});

test('cross-site requests are refused, JSON only', async (t) => {
  const app = await setup(); t.after(app.close);
  const c = client(app);
  const evil = await c.call('POST', '/api/auth/login', { id: 'm1', password: DEMO_PW }, { origin: 'https://evil.example' });
  assert.equal(evil.status, 403); assert.equal(evil.json.error.code, 'bad_origin'); assert.equal(evil.setCookie, null);
  assert.equal((await c.call('POST', '/api/auth/login', { id: 'm1', password: DEMO_PW }, { origin: app.url })).status, 200);
  assert.equal((await c.call('POST', '/api/auth/logout', {}, { origin: 'null' })).status, 403);
  assert.equal((await c.call('POST', '/api/auth/login', 'id=m1&password=x', { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await c.call('POST', '/api/auth/login', 'id=m1', { 'content-type': 'text/plain' })).status, 415);
});

test('GET requests cannot change anything and unknown methods are refused', async (t) => {
  const app = await setup(); t.after(app.close);
  const c = client(app);
  assert.equal((await c.get('/api/auth/logout')).status, 405);
  assert.equal((await c.call('DELETE', '/api/auth/me')).status, 405);
  assert.equal((await c.get('/api/admin/users')).status, 405);
});

test('migration 2 upgrades an existing version-1 database without losing data', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { DatabaseSync } = require('node:sqlite');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mig-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(MIGRATIONS[0]); old.exec('PRAGMA user_version = 1');
  old.prepare("INSERT INTO users (id,name,role,password_hash,since) VALUES ('admin','Admin','admin','h','2026-01-01')").run();
  old.prepare("INSERT INTO login_attempts (key,fails) VALUES ('user:x',2)").run();
  old.close();
  const db = open(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
  assert.equal(db.prepare("SELECT fails, updated_at FROM login_attempts WHERE key='user:x'").get().fails, 2);
  db.close();
  const again = open(file); assert.equal(again.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length); again.close();
});
