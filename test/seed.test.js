'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { memoryDb } = require('./helpers');
const { seed, DEMO_PASSWORD } = require('../src/seed');
const { verify } = require('../src/password');

const NOW = new Date('2026-11-04T00:00:00Z');

test('admin-only seed creates one admin who must change the password', async () => {
  const db = memoryDb();
  const creds = await seed(db, { adminPassword: 'Start-Pass-1', now: NOW });
  assert.deepEqual(creds, [{ id: 'admin', password: 'Start-Pass-1' }]);
  const u = db.prepare("SELECT * FROM users WHERE id='admin'").get();
  assert.equal(u.must_change, 1);
  assert.notEqual(u.password_hash, 'Start-Pass-1');
  assert.equal(await verify('Start-Pass-1', u.password_hash), true);
});

test('random admin password is generated when none is given', async () => {
  const creds = await seed(memoryDb(), { now: NOW });
  assert.ok(creds[0].password.length >= 12);
});

test('seed refuses to run on a database that already has users', async () => {
  const db = memoryDb();
  await seed(db, { now: NOW });
  await assert.rejects(() => seed(db, { now: NOW }), /already has users/);
});

test('demo seed creates the sample community with hashed passwords and a valid chain', async () => {
  const db = memoryDb();
  await seed(db, { demo: true, adminPassword: 'Start-Pass-1', now: NOW });
  const users = db.prepare('SELECT * FROM users ORDER BY id').all();
  assert.equal(users.length, 9);
  for (const u of users) assert.notEqual(u.password_hash, DEMO_PASSWORD);
  const m1 = users.find((u) => u.id === 'm1');
  assert.equal(await verify(DEMO_PASSWORD, m1.password_hash), true);
  assert.equal(await verify('wrong', m1.password_hash), false);
  // every non-admin has an active facilitator who is a facilitator or the admin
  for (const u of users.filter((x) => x.role !== 'admin')) {
    const f = users.find((x) => x.id === u.facilitator_id);
    assert.ok(f && f.role !== 'mem', `${u.id} has a bad facilitator`);
  }
  // the chain has no loops: every user reaches the admin
  const reach = db.prepare(`WITH RECURSIVE up(id, fac, depth) AS (
      SELECT id, facilitator_id, 0 FROM users
      UNION ALL SELECT up.id, u.facilitator_id, depth + 1 FROM up JOIN users u ON u.id = up.fac WHERE depth < 20)
    SELECT id FROM up WHERE fac IS NULL GROUP BY id`).all();
  assert.equal(reach.length, 9);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM sadhana_entries').get().n > 150);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM events').get().n, 3);
  assert.equal(db.prepare('SELECT fee FROM events WHERE name LIKE ?').get('Janmashtami%').fee, 100);
  // first entry belongs to the past: nothing is dated in the future
  assert.ok(db.prepare("SELECT MAX(date) d FROM sadhana_entries").get().d < '2026-11-04');
});
