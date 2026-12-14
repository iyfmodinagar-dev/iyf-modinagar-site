'use strict';
const { HttpError } = require('./http');

// Fixed-window rate limit kept in the database, so it survives restarts and works for every visitor.
// Throws 429 once `max` calls were made inside `windowMs`.
function hit(ctx, key, max, windowMs) {
  const now = ctx.now();
  const row = ctx.db.prepare('SELECT count, window_start FROM rate_limits WHERE key = ?').get(key);
  const start = row ? Date.parse(row.window_start) : 0;
  const inWindow = row && start + windowMs > now;
  if (inWindow && row.count >= max) {
    const wait = Math.ceil((start + windowMs - now) / 1000);
    throw Object.assign(new HttpError(429, 'Too many requests. Please try again later.', 'rate_limited'), { retryAfter: wait });
  }
  ctx.db.prepare(`INSERT INTO rate_limits (key,count,window_start) VALUES (?,?,?)
                  ON CONFLICT(key) DO UPDATE SET count = excluded.count, window_start = excluded.window_start`)
    .run(key, inWindow ? row.count + 1 : 1, new Date(inWindow ? start : now).toISOString());
}
const cleanup = (ctx) => ctx.db.prepare('DELETE FROM rate_limits WHERE window_start < ?').run(new Date(ctx.now() - 864e5).toISOString());

module.exports = { hit, cleanup };
