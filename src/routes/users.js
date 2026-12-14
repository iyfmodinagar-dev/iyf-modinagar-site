'use strict';
const { HttpError } = require('../http');
const { hash } = require('../password');
const A = require('../auth');

const ID_RE = /^[a-z0-9_]{2,32}$/;
const PHONE_RE = /^[0-9+() -]{0,20}$/;

module.exports = function userRoutes(router) {
  // Admin: everyone. Facilitator: themselves and everyone below them. Members: not allowed (they use /api/auth/me).
  router.get('/api/users', A.guard({ roles: ['admin', 'fac'] }, ({ db, user }) => {
    const rows = user.role === 'admin'
      ? db.prepare('SELECT * FROM users ORDER BY name').all()
      : db.prepare(`SELECT * FROM users WHERE id = ? OR id IN (SELECT value FROM json_each(?)) ORDER BY name`)
          .all(user.id, JSON.stringify(A.descendantIds(db, user.id)));
    return { users: rows.map(A.publicUser) };
  }));

  // A person you may not see looks exactly like a person who does not exist.
  router.get('/api/users/:id', A.guard(({ db, user, params }) => {
    const row = A.canView(db, user, params.id) && db.prepare('SELECT * FROM users WHERE id = ?').get(params.id);
    if (!row) throw new HttpError(404, 'Not found.', 'not_found');
    return { user: A.publicUser(row) };
  }));

  // Admin creates a devotee ID. The temporary password is shown once and only its hash is stored.
  router.post('/api/admin/users', A.guard({ roles: ['admin'] }, async (ctx) => {
    const { db, body, user } = ctx;
    const b = body || {};
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (name.length < 1 || name.length > 80) throw new HttpError(400, 'Name must be 1 to 80 characters.', 'bad_request');
    const phone = b.phone === undefined ? '' : b.phone;
    if (typeof phone !== 'string' || !PHONE_RE.test(phone)) throw new HttpError(400, 'Phone can only have digits, spaces, + ( ) -.', 'bad_request');
    const centre = b.centre === undefined ? 'Main Temple' : String(b.centre).trim();
    if (centre.length < 1 || centre.length > 80) throw new HttpError(400, 'Temple or centre must be 1 to 80 characters.', 'bad_request');
    if (!A.POSITIONS.includes(b.position)) throw new HttpError(400, 'Choose a valid position.', 'bad_request');
    const role = b.role === undefined ? 'mem' : b.role;
    if (role !== 'mem' && role !== 'fac') throw new HttpError(400, 'Role must be mem or fac.', 'bad_request');
    const fac = typeof b.facilitatorId === 'string' && db.prepare('SELECT id,role,active FROM users WHERE id = ?').get(b.facilitatorId);
    if (!fac || !fac.active || fac.role === 'mem') throw new HttpError(400, 'Choose an active facilitator.', 'bad_request');
    let id = b.id;
    if (id === undefined) {
      const max = db.prepare("SELECT id FROM users WHERE id GLOB 'd[0-9]*'").all().reduce((m, r) => Math.max(m, parseInt(r.id.slice(1), 10) || 0), 0);
      id = `d${max + 1}`;
    }
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, 'ID must be 2 to 32 lowercase letters, digits or _.', 'bad_request');
    if (db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw new HttpError(409, 'That ID is already used.', 'conflict');

    const temp = A.temporaryPassword();
    db.prepare(`INSERT INTO users (id,name,phone,centre,position,role,facilitator_id,password_hash,must_change,since)
                VALUES (?,?,?,?,?,?,?,?,1,?)`)
      .run(id, name, phone, centre, b.position, role, fac.id, await hash(temp), new Date(ctx.now()).toISOString().slice(0, 10));
    A.audit(ctx, user.id, 'user_created', id);
    return { user: A.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)), temporaryPassword: temp };
  }));

  // Admin: new temporary password for someone who forgot theirs. Logs them out everywhere.
  router.post('/api/admin/users/:id/reset-password', A.guard({ roles: ['admin'] }, async (ctx) => {
    const { db, params, user } = ctx;
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(params.id)) throw new HttpError(404, 'Not found.', 'not_found');
    const temp = A.temporaryPassword();
    db.prepare('UPDATE users SET password_hash = ?, must_change = 1 WHERE id = ?').run(await hash(temp), params.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(params.id);
    db.prepare('DELETE FROM login_attempts WHERE key = ?').run(`user:${params.id}`);
    A.audit(ctx, user.id, 'password_reset', params.id);
    return { temporaryPassword: temp };
  }));
};
