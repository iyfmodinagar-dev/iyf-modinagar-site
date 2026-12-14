'use strict';
const crypto = require('node:crypto');

// scrypt with a random salt per password. Stored as: scrypt$N$r$p$salt$key (base64).
const PARAMS = { N: 16384, r: 8, p: 1 };
const KEYLEN = 64;
const MAXMEM = 64 * 1024 * 1024;

const scrypt = (pw, salt, len, o) =>
  new Promise((res, rej) => crypto.scrypt(pw, salt, len, { ...o, maxmem: MAXMEM }, (e, k) => (e ? rej(e) : res(k))));

async function hash(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, KEYLEN, PARAMS);
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function verify(password, stored) {
  try {
    const [alg, N, r, p, salt, key] = String(stored).split('$');
    if (alg !== 'scrypt' || !key) return false;
    const expected = Buffer.from(key, 'base64');
    const actual = await scrypt(String(password).normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// Policy for passwords users choose themselves.
function validate(password) {
  if (typeof password !== 'string') return 'Password must be text.';
  if (password.length < 8) return 'Use at least 8 characters.';
  if (password.length > 128) return 'Use at most 128 characters.';
  return null;
}

module.exports = { hash, verify, validate };
