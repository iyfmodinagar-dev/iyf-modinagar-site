'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { startApp, client, wipeActivity, T0, ADMIN_PW, DEMO_PW } = require('./helpers');
const U = require('../src/uploads');

const fx = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n));
const TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const SECRET = Buffer.from('SECRET-LOCATION');

test('sanitize: accepts JPEG, PNG and WebP and removes metadata', () => {
  for (const [file, type] of [['photo_exif.jpg', 'image/jpeg'], ['progressive.jpg', 'image/jpeg'], ['shot_text.png', 'image/png'], ['tiny.png', 'image/png'], ['pic_exif.webp', 'image/webp'], ['lossless.webp', 'image/webp']]) {
    const input = fx(file), out = U.sanitize(input, type);
    assert.ok(out.width > 0 && out.height > 0, file);
    assert.ok(!out.bytes.includes(SECRET), `${file}: secret text survived`);
    assert.ok(!out.bytes.includes(Buffer.from('Exif')), `${file}: EXIF survived`);
    assert.ok(!out.bytes.includes(Buffer.from('GPS')), `${file}: GPS survived`);
    assert.ok(out.bytes.length <= input.length, `${file}: output grew`);
  }
  assert.ok(fx('photo_exif.jpg').includes(SECRET) && fx('shot_text.png').includes(SECRET) && fx('pic_exif.webp').includes(SECRET)); // the fixtures really contain it
});

test('sanitize: rebuilt files are still well-formed', () => {
  const jpg = U.sanitize(fx('photo_exif.jpg'), 'image/jpeg').bytes;
  assert.deepEqual([jpg[0], jpg[1], jpg[jpg.length - 2], jpg[jpg.length - 1]], [0xff, 0xd8, 0xff, 0xd9]);
  const png = U.sanitize(fx('shot_text.png'), 'image/png').bytes;
  assert.equal(png.toString('latin1', png.length - 8, png.length - 4), 'IEND');
  let i = 8; const types = [];
  while (i < png.length) { const len = png.readUInt32BE(i); const body = png.subarray(i + 4, i + 8 + len); assert.equal(zlib.crc32(body), png.readUInt32BE(i + 8 + len)); types.push(png.toString('latin1', i + 4, i + 8)); i += 12 + len; }
  assert.deepEqual(types, ['IHDR', 'IDAT', 'IEND']);
  const webp = U.sanitize(fx('pic_exif.webp'), 'image/webp').bytes;
  assert.equal(webp.readUInt32LE(4) + 8, webp.length);
  assert.ok(!webp.includes(Buffer.from('EXIF')) && !webp.includes(Buffer.from('XMP ')));
  if (webp.includes(Buffer.from('VP8X'))) assert.equal(webp[webp.indexOf('VP8X') + 8] & 0x0c, 0);   // metadata flags cleared
});

test('sanitize: anything appended after the image is dropped (polyglot files)', () => {
  const out = U.sanitize(fx('polyglot.jpg'), 'image/jpeg').bytes;
  assert.ok(!out.includes(Buffer.from('<script')) && !out.includes(Buffer.from('<html')));
  assert.deepEqual([out[out.length - 2], out[out.length - 1]], [0xff, 0xd9]);
  const png = Buffer.concat([fx('tiny.png'), Buffer.from('<script>alert(1)</script>')]);
  assert.ok(!U.sanitize(png, 'image/png').bytes.includes(Buffer.from('<script')));
});

test('sanitize: refuses everything that is not a clean JPEG, PNG or WebP', () => {
  const refuse = (buf, type, why) => assert.throws(() => U.sanitize(buf, type), (e) => e.status === 415, why);
  refuse(fx('anim.gif'), 'image/gif', 'gif');
  refuse(fx('anim.gif'), 'image/jpeg', 'gif with a jpeg label');
  refuse(fx('evil.svg'), 'image/svg+xml', 'svg');
  refuse(fx('evil.svg'), 'image/png', 'svg labelled png');
  refuse(fx('evil.html'), 'text/html', 'html');
  refuse(fx('evil.html'), 'image/jpeg', 'html labelled jpeg');
  refuse(fx('truncated.jpg'), 'image/jpeg', 'truncated jpeg');
  refuse(fx('huge.png'), 'image/png', 'huge dimensions');
  refuse(fx('tiny.png'), 'image/jpeg', 'type mismatch');
  refuse(fx('tiny.png'), '', 'no type');
  refuse(fx('tiny.png'), undefined, 'undefined type');
  refuse(Buffer.alloc(0), 'image/png', 'empty'); refuse(Buffer.alloc(11), 'image/png', 'too short');
  refuse(Buffer.from('PK\x03\x04' + 'x'.repeat(100)), 'image/png', 'zip');
  refuse(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50)]), 'image/jpeg', 'jpeg header, garbage body');
  const broken = Buffer.from(fx('tiny.png')); broken[broken.length - 6] ^= 0xff;                                    // corrupt a CRC
  refuse(broken, 'image/png', 'bad crc');
  const crit = Buffer.from(fx('tiny.png'));                                                                          // inject an unknown critical chunk before IEND
  const body = Buffer.concat([Buffer.from('ZZZZ'), Buffer.from('x')]);
  const chunk = Buffer.alloc(12 + 1); chunk.writeUInt32BE(1, 0); body.copy(chunk, 4); chunk.writeUInt32BE(zlib.crc32(body), 9);
  refuse(Buffer.concat([crit.subarray(0, crit.length - 12), chunk, crit.subarray(crit.length - 12)]), 'image/png', 'unknown critical chunk');
  assert.doesNotThrow(() => U.sanitize(fx('tiny.png'), 'IMAGE/PNG; charset=binary'));                               // a sloppy but correct header is fine
});

test('stored names are random and strictly validated', () => {
  assert.match('a'.repeat(48) + '.jpg', U.NAME_RE);
  for (const n of ['../x.jpg', 'a.jpg', 'A'.repeat(48) + '.jpg', 'a'.repeat(48) + '.svg', 'a'.repeat(48) + '.jpg/../x', 'a'.repeat(47) + '.png', 'a'.repeat(48) + '.jpg\n'])
    assert.doesNotMatch(n, U.NAME_RE, n);
});

async function setup(config = {}) {
  const clock = { t: T0 };
  const app = await startApp({ seedDemo: true, clock, config }); wipeActivity(app.db, '2026-11-10');
  const files = (vis) => { try { return fs.readdirSync(path.join(app.config.uploadsDir, vis)).filter((f) => !f.endsWith('.tmp')); } catch { return []; } };
  return { app, files };
}
const as = async (app, id, pw = DEMO_PW) => { const c = client(app); assert.equal((await c.login(id, pw)).status, 200, id); return c; };
const mkEvent = async (a, o = {}) => (await a.post('/api/admin/events', { name: 'Feast', date: '2026-11-15', ...o })).json.event;

test('event photo: only the admin uploads, the stored copy has no metadata, replaced files are deleted', async (t) => {
  const { app, files } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), m1 = await as(app, 'm1');
  const ev = await mkEvent(a);
  const url = `/api/admin/events/${ev.id}/photo`;
  assert.equal((await client(app).upload('PUT', url, fx('photo_exif.jpg'), TYPE.jpg)).status, 401);
  assert.equal((await m1.upload('PUT', url, fx('photo_exif.jpg'), TYPE.jpg)).status, 403);
  const r = await a.upload('PUT', url, fx('photo_exif.jpg'), TYPE.jpg);
  assert.equal(r.status, 200); assert.match(r.json.photoUrl, /^\/media\/[a-f0-9]{48}\.jpg$/);
  assert.equal(files('public').length, 1);
  const pub = await client(app).get(r.json.photoUrl);                                                    // public, no login needed
  assert.equal(pub.status, 200); assert.equal(pub.headers.get('content-type'), 'image/jpeg');
  assert.ok(!pub.buffer.includes(SECRET) && !pub.buffer.includes(Buffer.from('Exif')));
  assert.equal(pub.headers.get('x-content-type-options'), 'nosniff'); assert.match(pub.headers.get('content-security-policy'), /sandbox/);
  assert.match(pub.headers.get('cache-control'), /immutable/);
  const r2 = await a.upload('PUT', url, fx('shot_text.png'), TYPE.png);                                  // replace: the old file is deleted
  assert.equal(files('public').length, 1); assert.notEqual(r2.json.photoUrl, r.json.photoUrl);
  assert.equal((await client(app).get(r.json.photoUrl)).status, 404);
  const list = (await client(app).get('/api/events')).json.events;
  assert.equal(list[0].photoUrl, r2.json.photoUrl);
  assert.equal((await a.call('DELETE', url)).status, 200); assert.equal(files('public').length, 0);
  assert.equal((await a.upload('PUT', '/api/admin/events/999/photo', fx('tiny.png'), TYPE.png)).status, 404);
});

test('upload refusals: wrong files, wrong labels, empty bodies and size limits (nothing is left on disk)', async (t) => {
  const { app, files } = await setup({ eventPhotoMaxBytes: 2000 }); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW);
  const ev = await mkEvent(a); const url = `/api/admin/events/${ev.id}/photo`;
  for (const [f, type] of [['anim.gif', 'image/gif'], ['evil.svg', 'image/svg+xml'], ['evil.html', 'text/html'], ['evil.html', 'image/png'], ['truncated.jpg', 'image/jpeg'], ['huge.png', 'image/png'], ['tiny.png', 'image/jpeg']])
    assert.equal((await a.upload('PUT', url, fx(f), type)).status, 415, f);
  assert.equal((await a.upload('PUT', url, Buffer.alloc(0), TYPE.png)).status, 415);
  assert.equal((await a.upload('PUT', url, 'not an image', 'text/plain')).status, 415);
  assert.equal((await a.upload('PUT', url, Buffer.alloc(5000, 1), TYPE.png)).status, 413);          // over the limit set in this test
  const big = await fetch(app.url + url, { method: 'PUT', headers: { cookie: a.cookie, 'content-type': 'image/png', 'content-length': '999999999' }, body: Buffer.alloc(10) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
  assert.equal(files('public').length, 0);
  assert.equal(app.db.prepare('SELECT photo_file FROM events').get().photo_file, null);
});

test('payment QR: admin sets and removes it, everyone can see it', async (t) => {
  const { app, files } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app);
  assert.equal((await anon.get('/api/payment-info')).json.qrUrl, null);
  assert.equal((await (await as(app, 'f1')).upload('PUT', '/api/admin/payment-qr', fx('tiny.png'), TYPE.png)).status, 403);
  const r = await a.upload('PUT', '/api/admin/payment-qr', fx('tiny.png'), TYPE.png);
  assert.equal(r.status, 200); assert.equal((await anon.get('/api/payment-info')).json.qrUrl, r.json.qrUrl);
  assert.equal((await anon.get(r.json.qrUrl)).status, 200);
  const r2 = await a.upload('PUT', '/api/admin/payment-qr', fx('lossless.webp'), TYPE.webp);
  assert.equal(files('public').length, 1); assert.equal((await anon.get(r.json.qrUrl)).status, 404);
  assert.equal((await a.call('DELETE', '/api/admin/payment-qr')).status, 200);
  assert.equal(files('public').length, 0); assert.equal((await anon.get('/api/payment-info')).json.qrUrl, null); assert.ok(r2.json.qrUrl);
});

test('/media only serves real stored names; no traversal, no listing, no private files', async (t) => {
  const { app, files } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), anon = client(app);
  const ev = await mkEvent(a, { fee: 50 });
  await a.upload('PUT', `/api/admin/events/${ev.id}/photo`, fx('tiny.png'), TYPE.png);
  const g = (await anon.post(`/api/events/${ev.id}/guest-registrations`, { name: 'Guest', phone: '9000000001', people: 1 })).json;
  await anon.upload('PUT', `/api/guest/registrations/${g.registration.id}/screenshot`, fx('tiny.png'), TYPE.png, { 'x-registration-code': g.accessCode });
  const privateName = files('private')[0]; assert.ok(privateName);
  for (const p of ['/media/', '/media', '/media/../secret.txt', '/media/%2e%2e/secret.txt', '/media/x.png', '/media/' + 'a'.repeat(48) + '.png', '/media/' + privateName, '/media/' + privateName.toUpperCase(),
                   '/media/' + files('public')[0] + '/', '/media/%00', '/media/%E0%A4%A'])
    assert.ok([400, 404].includes((await anon.get(p)).status), p);
  assert.equal((await anon.call('POST', '/media/' + files('public')[0], {})).status, 405);
  assert.equal((await anon.get('/media/' + files('public')[0])).status, 200);
});

test('screenshots are private: admin and the devotee who sent it only', async (t) => {
  const { app, files } = await setup(); t.after(app.close);
  const a = await as(app, 'admin', ADMIN_PW), m1 = await as(app, 'm1'), m2 = await as(app, 'm2');
  const ev = await mkEvent(a, { fee: 100 });
  const reg = (await m1.post(`/api/events/${ev.id}/register`)).json.registration;
  assert.equal((await m1.upload('PUT', `/api/events/${ev.id}/screenshot`, fx('shot_text.png'), TYPE.png)).status, 200);
  const url = `/api/registrations/${reg.id}/screenshot`;
  const own = await m1.get(url), adm = await a.get(url);
  for (const r of [own, adm]) { assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png'); assert.match(r.headers.get('cache-control'), /no-store/); assert.ok(!r.buffer.includes(SECRET)); }
  assert.equal((await m2.get(url)).status, 404); assert.equal((await (await as(app, 'f1')).get(url)).status, 404); assert.equal((await (await as(app, 'sr1')).get(url)).status, 404);
  assert.equal((await client(app).get(url)).status, 401);
  assert.equal((await a.get('/api/registrations/99999/screenshot')).status, 404);
  const guestEv = await mkEvent(a, { fee: 100, name: 'Guest feast' });
  const g = (await client(app).post(`/api/events/${guestEv.id}/guest-registrations`, { name: 'G', phone: '9111111111', people: 2 })).json;
  await client(app).upload('PUT', `/api/guest/registrations/${g.registration.id}/screenshot`, fx('tiny.png'), TYPE.png, { 'x-registration-code': g.accessCode });
  assert.equal((await a.get(`/api/registrations/${g.registration.id}/screenshot`)).status, 200);
  assert.equal((await m1.get(`/api/registrations/${g.registration.id}/screenshot`)).status, 404);
  assert.equal(files('private').length, 2);
  assert.equal(path.dirname(path.join(app.config.uploadsDir, 'private')), app.config.uploadsDir);
  assert.notEqual(app.config.uploadsDir, app.config.publicDir);                                    // uploads are never inside the website folder
});
