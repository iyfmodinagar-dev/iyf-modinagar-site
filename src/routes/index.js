'use strict';
// Register every route module here. Later steps add sadhana, events, uploads.
module.exports = function registerRoutes(router, ctx) {
  require('./health')(router, ctx);
  require('./auth')(router, ctx);
  require('./users')(router, ctx);
  require('./sadhana')(router, ctx);
  require('./admin')(router, ctx);
  require('./leaderboard')(router, ctx);
  require('./events')(router, ctx);
  require('./registrations')(router, ctx);
};
