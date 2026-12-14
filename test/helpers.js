'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open } = require('../src/db');
const { createApp } = require('../src/app');
const { seed } = require('../src/seed');

const quiet = { error() {}, log() {}, warn() {} };
const memoryDb = () => open(':memory:');
const ADMIN_PW = 'Admin-Pass-1';
const DEMO_PW = 'Demo-1234';

// Start the app on a random port. Options: seedDemo (adds the sample community), config overrides, fake clock.
async function startApp({ db = memoryDb(), publicFiles = { 'index.html': '<h1>hi</h1>' }, seedDemo = false, config: over = {}, clock } = {}) {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-'));
  for (const [name, content] of Object.entries(publicFiles)) fs.writeFileSync(path.join(publicDir, name), content);
  fs.writeFileSync(path.join(path.dirname(publicDir), 'secret.txt'), 'top secret');
  if (seedDemo) await seed(db, { demo: true, adminPassword: ADMIN_PW, now: clock ? new Date(clock.t) : new Date() });
  const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'up-'));
  const config = { isProd: false, publicDir, uploadsDir, eventPhotoMaxBytes: 3 * 1024 * 1024, qrMaxBytes: 2 * 1024 * 1024, screenshotMaxBytes: 5 * 1024 * 1024, maxBodyBytes: 1000, sessionDays: 7, trustProxy: false,
                   maxUserFails: 5, maxIpFails: 30, lockMinutes: 15, ...over };
  const now = clock ? () => clock.t : Date.now;
  const app = createApp({ db, config, log: quiet, now });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.server.address().port}`;
  return { ...app, url, db, config, close: () => new Promise((r) => app.server.close(r)) };
}

// A tiny browser: remembers the session cookie between calls.
function client(app) {
  let cookie = '';
  async function call(method, p, body, headers = {}) {
    const h = { ...headers };
    if (body !== undefined) h['content-type'] = h['content-type'] || 'application/json';
    if (cookie) h.cookie = cookie;
    const r = await fetch(app.url + p, { method, headers: h, body: body === undefined ? undefined : (typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)) });
    const sc = r.headers.get('set-cookie');
    if (sc) { const pair = sc.split(';')[0]; cookie = pair.endsWith('=') ? '' : pair; }
    const buffer = Buffer.from(await r.arrayBuffer());
    const text = buffer.toString('utf8');
    let json = null; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text, buffer, headers: r.headers, setCookie: sc };
  }
  return {
    call, upload: (method, p, bytes, type, headers = {}) => call(method, p, bytes, { 'content-type': type, ...headers }),
    get: (p) => call('GET', p), post: (p, b = {}, h) => call('POST', p, b, h),
    login: (id, password) => call('POST', '/api/auth/login', { id, password }),
    get cookie() { return cookie; }, set cookie(v) { cookie = v; },
  };
}

// Remove the random sample activity so a test controls exactly what exists. Users stay.
function wipeActivity(db, since = '2026-01-01') {
  db.exec('DELETE FROM sadhana_entries; DELETE FROM class_attendance; DELETE FROM classes; DELETE FROM seva; DELETE FROM registrations; DELETE FROM events;');
  db.prepare('UPDATE users SET since = ?').run(since);
  db.prepare("UPDATE users SET must_change = 0 WHERE id = 'admin'").run();
}
const T0 = Date.parse('2026-11-10T06:00:00Z');   // "today" is 2026-11-10 in the tests that use it

module.exports = { memoryDb, startApp, client, wipeActivity, T0, ADMIN_PW, DEMO_PW };
