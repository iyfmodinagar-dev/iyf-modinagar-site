'use strict';
const fs = require('node:fs');
const path = require('node:path');

class HttpError extends Error {
  constructor(status, message, code = 'error') { super(message); this.status = status; this.code = code; }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

// Tiny router: router.get('/api/things/:id', handler). Handlers get (ctx) and return JSON data.
function createRouter() {
  const routes = [];
  const add = (method, pattern, handler, options) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:([A-Za-z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    routes.push({ method, re, keys, handler, options });
  };
  return {
    // options: { raw: { limit } } makes the handler receive the request body as a Buffer instead of JSON.
    get: (p, h, o) => add('GET', p, h, o), post: (p, h, o) => add('POST', p, h, o),
    put: (p, h, o) => add('PUT', p, h, o), patch: (p, h, o) => add('PATCH', p, h, o), delete: (p, h, o) => add('DELETE', p, h, o),
    match(method, pathname) {
      let pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== method) continue;
        const params = {};
        try { r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); }); }
        catch { return { badPath: true }; }            // broken %-escapes are a client error, not a crash
        return { handler: r.handler, params, options: r.options };
      }
      return { pathMatched };
    },
  };
}

async function readJson(req, limit) {
  const type = (req.headers['content-type'] || '').split(';')[0].trim();
  if (type !== 'application/json') throw new HttpError(415, 'Send JSON.', 'unsupported_media_type');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'Request is too large.', 'too_large');
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new HttpError(400, 'Invalid JSON.', 'bad_json'); }
}

// Read the raw request body, refusing anything over the limit (checked early from Content-Length, then while reading).
async function readRaw(req, limit) {
  const declared = Number(req.headers['content-length']);
  if (declared > limit) throw new HttpError(413, 'File is too large.', 'too_large');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'File is too large.', 'too_large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

// Returned by a handler that has already written its own response (for example an image).
const SENT = Symbol('sent');
function sendBytes(res, status, bytes, headers = {}) {
  res.writeHead(status, { 'Content-Length': bytes.length, ...headers });
  res.end(bytes);
  return SENT;
}

function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data), 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}

function securityHeaders(isProd) {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    // The prototype front end uses inline handlers and styles; tighten in the front-end step.
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  };
  if (isProd) h['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return h;
}

// Serve files from rootDir only. Anything that resolves outside it is a 404.
function serveStatic(rootDir, pathname, req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.', 'method_not_allowed');
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { throw new HttpError(400, 'Bad path.', 'bad_path'); }
  if (rel.includes('\0')) throw new HttpError(400, 'Bad path.', 'bad_path');
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(rootDir, '.' + path.posix.normalize('/' + rel));
  if (file !== rootDir && !file.startsWith(rootDir + path.sep)) throw new HttpError(404, 'Not found.', 'not_found');
  let stat;
  try { stat = fs.statSync(file); } catch { throw new HttpError(404, 'Not found.', 'not_found'); }
  if (!stat.isFile()) throw new HttpError(404, 'Not found.', 'not_found');
  const ext = path.extname(file).toLowerCase();
  const isImage = ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp';
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': isImage ? 'public, max-age=86400' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

module.exports = { HttpError, createRouter, readJson, readRaw, SENT, sendBytes, sendJson, securityHeaders, serveStatic };
