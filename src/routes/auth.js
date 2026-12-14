'use strict';
const { HttpError } = require('../http');
const { hash, verify, validate } = require('../password');
const A = require('../auth');

module.exports = function authRoutes(router) {
  // Log in with the ID the admin created. Same answer for unknown ID, wrong password and deactivated ID.
  router.post('/api/auth/login', async (ctx) => {
    const { db, body, req, res, config } = ctx;
    if (!body || typeof body.id !== 'string' || typeof body.password !== 'string') throw new HttpError(400, 'Send id and password.', 'bad_request');
    A.housekeeping(ctx);
    const id = body.id.trim().toLowerCase().slice(0, 32);
    const ip = A.clientIp(req, config);
    const keys = [`user:${id}`, `ip:${ip}`];
    const wait = A.lockedMs(ctx, keys);
    if (wait > 0) throw A.lockedError(wait);

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const passwordOk = body.password.length <= 128 && await verify(body.password, user ? user.password_hash : await A.dummyHash());
    if (!user || !user.active || !passwordOk) {
      const lockedUser = A.recordFailure(ctx, keys[0], config.maxUserFails);
      const lockedIp = A.recordFailure(ctx, keys[1], config.maxIpFails);
      if (lockedUser || lockedIp) A.audit(ctx, id, 'login_locked', `ip ${ip}`);
      throw new HttpError(401, 'Wrong ID or password.', 'invalid_credentials');
    }
    db.prepare('DELETE FROM login_attempts WHERE key = ?').run(keys[0]);
    const token = A.createSession(ctx, user.id);
    res.setHeader('Set-Cookie', A.sessionCookie(config, token, config.sessionDays * 86400));
    return { user: A.publicUser(user), mustChange: !!user.must_change };
  });

  router.post('/api/auth/logout', async (ctx) => {
    if (ctx.session) ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(ctx.session.tokenHash);
    ctx.res.setHeader('Set-Cookie', A.sessionCookie(ctx.config, '', 0));
  });

  // Who am I, plus the name and contact of my facilitator (the only other person a member may see).
  router.get('/api/auth/me', A.guard({ allowMustChange: true }, ({ db, user }) => {
    const f = user.facilitator_id && db.prepare('SELECT id,name,phone,position,role FROM users WHERE id = ?').get(user.facilitator_id);
    return { user: A.publicUser(user), facilitator: f || null };
  }));

  router.post('/api/auth/change-password', A.guard({ allowMustChange: true }, async (ctx) => {
    const { db, body, user, session } = ctx;
    if (!body || typeof body.current !== 'string' || typeof body.next !== 'string') throw new HttpError(400, 'Send current and next.', 'bad_request');
    const wait = A.lockedMs(ctx, [`user:${user.id}`]);
    if (wait > 0) throw A.lockedError(wait);
    if (!(body.current.length <= 128 && await verify(body.current, user.password_hash))) {
      if (A.recordFailure(ctx, `user:${user.id}`, ctx.config.maxUserFails)) A.audit(ctx, user.id, 'login_locked', 'wrong current password');
      throw new HttpError(403, 'Your current password is wrong.', 'wrong_password');
    }
    const problem = validate(body.next);
    if (problem) throw new HttpError(400, problem, 'weak_password');
    if (body.next === body.current) throw new HttpError(400, 'Choose a different password.', 'weak_password');
    if (body.next.toLowerCase() === user.id) throw new HttpError(400, 'The password cannot be your ID.', 'weak_password');
    db.prepare('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?').run(await hash(body.next), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(user.id, session.tokenHash); // log out other devices
    A.audit(ctx, user.id, 'password_changed');
  }));
};
