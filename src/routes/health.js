'use strict';
module.exports = function health(router, { db }) {
  router.get('/api/health', () => {
    db.prepare('SELECT 1').get(); // throws (and returns 500) if the database is unreachable
    return { ok: true, time: new Date().toISOString() };
  });
};
