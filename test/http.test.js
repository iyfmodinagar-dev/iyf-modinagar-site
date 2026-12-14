'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers');

test('health endpoint reports ok and checks the database', async (t) => {
  const app = await startApp(); t.after(app.close);
  const r = await fetch(app.url + '/api/health');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('health returns 500 without leaking details when the database is gone', async (t) => {
  const app = await startApp(); t.after(app.close);
  app.db.close();
  const r = await fetch(app.url + '/api/health');
  assert.equal(r.status, 500);
  assert.deepEqual(await r.json(), { error: { code: 'server_error', message: 'Something went wrong.' } });
});

test('unknown api paths return JSON 404, wrong methods return 405', async (t) => {
  const app = await startApp(); t.after(app.close);
  let r = await fetch(app.url + '/api/nope');
  assert.equal(r.status, 404); assert.equal((await r.json()).error.code, 'not_found');
  r = await fetch(app.url + '/api/health', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 405);
});

test('security headers are on every response', async (t) => {
  const app = await startApp(); t.after(app.close);
  for (const p of ['/', '/api/health', '/missing']) {
    const r = await fetch(app.url + p);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', p);
    assert.equal(r.headers.get('x-frame-options'), 'DENY', p);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/, p);
  }
});

test('static files: index, content types, 404, and no path traversal', async (t) => {
  const app = await startApp({ publicFiles: { 'index.html': '<h1>hi</h1>', 'a.css': 'b{}', 'a.js': '1', 'x.bin': 'z' } });
  t.after(app.close);
  let r = await fetch(app.url + '/');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/html/); assert.equal(await r.text(), '<h1>hi</h1>');
  assert.match((await fetch(app.url + '/a.css')).headers.get('content-type'), /text\/css/);
  assert.match((await fetch(app.url + '/a.js')).headers.get('content-type'), /javascript/);
  assert.equal((await fetch(app.url + '/missing.html')).status, 404);
  for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/a.css/../../secret.txt', '/%00', '/%E0%A4%A']) {
    const res = await fetch(app.url + p);
    assert.ok([400, 404].includes(res.status), `${p} -> ${res.status}`);
    assert.doesNotMatch(await res.text(), /top secret/);
  }
});

test('static folder only allows GET and HEAD', async (t) => {
  const app = await startApp(); t.after(app.close);
  assert.equal((await fetch(app.url + '/', { method: 'POST' })).status, 405);
  assert.equal((await fetch(app.url + '/', { method: 'HEAD' })).status, 200);
});

test('JSON body rules: content type, size limit, valid JSON', async (t) => {
  const app = await startApp(); t.after(app.close);
  app.router.post('/api/echo', ({ body }) => body);
  const post = (body, type = 'application/json') => fetch(app.url + '/api/echo', { method: 'POST', headers: { 'content-type': type }, body });
  let r = await post('{"a":1}'); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { a: 1 });
  r = await post('{"a":1}', 'text/plain'); assert.equal(r.status, 415);
  r = await post('{bad'); assert.equal(r.status, 400);
  r = await post(JSON.stringify({ big: 'x'.repeat(2000) })); assert.equal(r.status, 413);
});

test('handlers can throw HttpError and unexpected errors become a generic 500', async (t) => {
  const app = await startApp(); t.after(app.close);
  const { HttpError } = require('../src/http');
  app.router.get('/api/teapot', () => { throw new HttpError(418, 'I am a teapot.', 'teapot'); });
  app.router.get('/api/boom', () => { throw new Error('secret internals'); });
  let r = await fetch(app.url + '/api/teapot'); assert.equal(r.status, 418); assert.equal((await r.json()).error.code, 'teapot');
  r = await fetch(app.url + '/api/boom'); const j = await r.json();
  assert.equal(r.status, 500); assert.doesNotMatch(JSON.stringify(j), /secret internals/);
});

test('broken percent-escapes in an API path are a 400, not a crash', async (t) => {
  const app = await startApp(); t.after(app.close);
  app.router.get('/api/hello/:name', ({ params }) => ({ hi: params.name }));
  const r = await fetch(app.url + '/api/hello/%E0%A4%A');
  assert.equal(r.status, 400); assert.equal((await r.json()).error.code, 'bad_path');
});

test('route params are decoded', async (t) => {
  const app = await startApp(); t.after(app.close);
  app.router.get('/api/hello/:name', ({ params }) => ({ hi: params.name }));
  assert.deepEqual(await (await fetch(app.url + '/api/hello/a%20b')).json(), { hi: 'a b' });
});
