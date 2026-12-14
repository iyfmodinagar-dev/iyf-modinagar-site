'use strict';
const P = require('../points');
const V = require('../validate');

// Public: names and scores only, for the landing page.
module.exports = function leaderboardRoutes(router) {
  router.get('/api/leaderboard', (ctx) => {
    const period = new URL(ctx.req.url, 'http://x').searchParams.get('period') || 'week';
    if (!['week', 'month', 'all'].includes(period)) throw V.bad('period must be week, month or all.');
    return { period, top: P.leaderboard(ctx.db, ctx.today(), period) };
  });
};
