'use strict';
const crypto = require('node:crypto');
const { HttpError } = require('./http');
const { hash } = require('./password');

const { POSITIONS } = require('./constants');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const iso = (ms) => new Date(ms).toISOString();

// ---- temporary passwords: 10 characters from an alphabet without look-alikes (32 symbols, so no bias) ----
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function temporaryPassword() {
  let s = '';
  for (const b of crypto.randomBytes(10)) s += ALPHABET[b % 32];
  return s.slice(0, 5) + '-' + s.slice(5);
}

// ---- cookies ----
const cookieName = (config) => (config.isProd ? '__Host-sid' : 'sid');
function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
function sessionCookie(config, value, maxAgeSeconds) {
  const parts = [`${cookieName(config)}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (config.isProd) parts.push('Secure');
  return parts.join('; ');
}

// ---- sessions: the cookie holds a random token, the database holds only its SHA-256 ----
function createSession(ctx, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = ctx.now();
  ctx.db.prepare('INSERT INTO sessions (token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)')
    .run(sha256(token), userId, iso(now), iso(now + ctx.config.sessionDays * 864e5));
  // keep at most 10 sessions per user
  ctx.db.prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN
                  (SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 10)`).run(userId, userId);
  return token;
}

function resolveSession(ctx, req) {
  const token = parseCookies(req.headers.cookie)[cookieName(ctx.config)];
  if (!token || token.length > 100) return {};
  const tokenHash = sha256(token);
  const row = ctx.db.prepare(`SELECT s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(tokenHash);
  if (!row) return {};
  if (row.expires_at <= iso(ctx.now())) {
    ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return {};
  }
  if (!row.active) return {};          // a deactivated devotee is logged out immediately
  const { expires_at, ...user } = row;
  return { user, session: { tokenHash } };
}

// ---- brute-force protection ----
function lockedMs(ctx, keys) {
  const now = iso(ctx.now());
  let wait = 0;
  for (const key of keys) {
    const r = ctx.db.prepare('SELECT locked_until FROM login_attempts WHERE key = ?').get(key);
    if (r && r.locked_until && r.locked_until > now) wait = Math.max(wait, Date.parse(r.locked_until) - ctx.now());
  }
  return wait;
}
function lockedError(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  return Object.assign(new HttpError(429, `Too many attempts. Try again in ${minutes} minute${minutes > 1 ? 's' : ''}.`, 'locked'), { retryAfter: Math.ceil(ms / 1000) });
}
// Returns true if this failure caused a lock.
function recordFailure(ctx, key, limit) {
  const now = ctx.now();
  const r = ctx.db.prepare('SELECT fails FROM login_attempts WHERE key = ?').get(key);
  let fails = (r ? r.fails : 0) + 1, lockedUntil = null;
  if (fails >= limit) { lockedUntil = iso(now + ctx.config.lockMinutes * 60000); fails = 0; }
  ctx.db.prepare(`INSERT INTO login_attempts (key,fails,locked_until,updated_at) VALUES (?,?,?,?)
                  ON CONFLICT(key) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until, updated_at = excluded.updated_at`)
    .run(key, fails, lockedUntil, iso(now));
  return lockedUntil !== null;
}
function housekeeping(ctx) {
  const now = ctx.now();
  ctx.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(iso(now));
  ctx.db.prepare('DELETE FROM login_attempts WHERE updated_at < ? AND (locked_until IS NULL OR locked_until < ?)').run(iso(now - 864e5), iso(now));
}

function clientIp(req, config) {
  if (config.trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];     // the entry added by our own proxy
  }
  return req.socket.remoteAddress || 'unknown';
}

// A hash of a random value, used so "unknown ID" takes as long as "wrong password".
let dummy;
const dummyHash = () => dummy || (dummy = hash(crypto.randomBytes(16).toString('hex')));

// ---- permissions ----
// Wrap a handler: guard(handler) or guard({ roles: ['admin'], allowMustChange: true }, handler)
function guard(opts, fn) {
  if (typeof opts === 'function') { fn = opts; opts = {}; }
  return async (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'Please log in.', 'unauthenticated');
    if (ctx.user.must_change && !opts.allowMustChange) throw new HttpError(403, 'Set a new password first.', 'must_change_password');
    if (opts.roles && !opts.roles.includes(ctx.user.role)) throw new HttpError(403, 'You are not allowed to do that.', 'forbidden');
    return fn(ctx);
  };
}

// Everyone below `id` in the chain of guidance (children, grandchildren, ...). UNION stops on any loop.
function descendantIds(db, id) {
  return db.prepare(`WITH RECURSIVE d(id) AS (
      SELECT id FROM users WHERE facilitator_id = ?
      UNION SELECT u.id FROM users u JOIN d ON u.facilitator_id = d.id)
    SELECT id FROM d`).all(id).map((r) => r.id);
}
// Admin sees everyone, anyone sees themselves, a facilitator sees everyone below them. Nobody else.
function canView(db, viewer, targetId) {
  if (viewer.role === 'admin' || viewer.id === targetId) return true;
  return viewer.role === 'fac' && descendantIds(db, viewer.id).includes(targetId);
}

const publicUser = (u) => ({
  id: u.id, name: u.name, phone: u.phone, centre: u.centre, position: u.position, role: u.role,
  facilitatorId: u.facilitator_id, active: !!u.active, mustChange: !!u.must_change, since: u.since,
});
const audit = (ctx, actor, action, detail = '') =>
  ctx.db.prepare('INSERT INTO audit_log (actor,action,detail) VALUES (?,?,?)').run(actor, action, detail);

module.exports = {
  POSITIONS, sha256, temporaryPassword, cookieName, sessionCookie, createSession, resolveSession, lockedMs, lockedError,
  recordFailure, housekeeping, clientIp, dummyHash, guard, descendantIds, canView, publicUser, audit,
};
