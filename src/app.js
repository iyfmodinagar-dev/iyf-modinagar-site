'use strict';
const http = require('node:http');
const { HttpError, createRouter, readJson, readRaw, SENT, sendJson, securityHeaders, serveStatic } = require('./http');
const uploads = require('./uploads');
const registerRoutes = require('./routes');
const { resolveSession } = require('./auth');
const dates = require('./dates');

const safeHost = (origin) => { try { return new URL(origin).host; } catch { return null; } };

function createApp({ db, config, log = console, now = Date.now }) {
  const router = createRouter();
  const ctx = { db, config, log, now, today: () => dates.today(now(), config.timezone || 'UTC') };
  registerRoutes(router, ctx);
  const sec = securityHeaders(config.isProd);

  const server = http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(sec)) res.setHeader(k, v);
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname.startsWith('/api/')) {
        const m = router.match(req.method, pathname);
        if (m.badPath) throw new HttpError(400, 'Bad path.', 'bad_path');
        if (!m.handler) throw m.pathMatched ? new HttpError(405, 'Method not allowed.', 'method_not_allowed') : new HttpError(404, 'Not found.', 'not_found');
        const unsafe = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
        // Browsers always send Origin on cross-site writes. Refuse any that is not this site.
        if (unsafe && req.headers.origin && safeHost(req.headers.origin) !== req.headers.host) throw new HttpError(403, 'Cross-site request refused.', 'bad_origin');
        const raw = m.options && m.options.raw;
        const body = raw ? await readRaw(req, raw.limit(config)) : ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req, config.maxBodyBytes) : undefined;
        const result = await m.handler({ req, res, params: m.params, body, ...ctx, ...resolveSession(ctx, req) });
        if (result === SENT) return;
        return sendJson(res, 200, result === undefined ? { ok: true } : result);
      }
      if (pathname.startsWith('/media/')) return uploads.serveMedia(config, pathname.slice(7), req, res);
      return serveStatic(config.publicDir, pathname, req, res);
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: { code: e.code, message: e.message } }, e.retryAfter ? { 'Retry-After': e.retryAfter } : {});
      log.error(e);
      return sendJson(res, 500, { error: { code: 'server_error', message: 'Something went wrong.' } });
    }
  });

  return { server, router, ctx };
}

module.exports = { createApp };
