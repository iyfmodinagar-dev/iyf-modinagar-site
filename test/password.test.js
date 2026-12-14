'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { hash, verify, validate } = require('../src/password');

test('hash is salted and verifies only the right password', async () => {
  const a = await hash('correct horse'), b = await hash('correct horse');
  assert.notEqual(a, b);
  assert.ok(a.startsWith('scrypt$'));
  assert.equal(await verify('correct horse', a), true);
  assert.equal(await verify('correct horsf', a), false);
  assert.equal(await verify('', a), false);
});

test('tampered or malformed hashes never verify', async () => {
  const h = await hash('secret-pass');
  assert.equal(await verify('secret-pass', h.replace('scrypt', 'md5')), false);
  assert.equal(await verify('secret-pass', h.slice(0, -4) + 'AAAA'), false);
  assert.equal(await verify('secret-pass', ''), false);
  assert.equal(await verify('secret-pass', 'garbage'), false);
  assert.equal(await verify('secret-pass', null), false);
});

test('unicode passwords are normalised', async () => {
  const h = await hash('caf\u00e9-pass');
  assert.equal(await verify('cafe\u0301-pass', h), true);
});

test('password policy', () => {
  assert.equal(validate('12345678'), null);
  assert.match(validate('short'), /8/);
  assert.match(validate('x'.repeat(129)), /128/);
  assert.ok(validate(12345678));
  assert.ok(validate(undefined));
});
