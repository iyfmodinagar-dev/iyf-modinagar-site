'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { HttpError, sendBytes, SENT } = require('./http');

// Safe image storage. We never trust the file name, the declared type or the content:
//  1. the file type is decided from its first bytes (JPEG, PNG or WebP only; no SVG, GIF or HTML),
//  2. the image is parsed and rebuilt, which drops metadata (GPS location, camera, text) and anything appended after the image,
//  3. absurd dimensions are refused, and the stored name is random.
const MAX_SIDE = 12000, MAX_PIXELS = 40e6;
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const NAME_RE = /^[a-f0-9]{48}\.(jpg|png|webp)$/;
const bad = (m = 'That is not a valid JPEG, PNG or WebP image.') => new HttpError(415, m, 'bad_image');

function sniff(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function cleanJpeg(b) {
  const out = [b.subarray(0, 2)];
  let i = 2, dims = null;
  while (i < b.length) {
    if (b[i] !== 0xff) throw bad();
    let m = b[i + 1];
    while (m === 0xff) { i++; m = b[i + 1]; }
    if (m === 0xd9) { out.push(Buffer.from([0xff, 0xd9])); if (!dims) throw bad(); return { bytes: Buffer.concat(out), width: dims[0], height: dims[1] }; }
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { out.push(b.subarray(i, i + 2)); i += 2; continue; }
    if (i + 4 > b.length) throw bad();
    const len = b.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > b.length) throw bad();
    const keep = !((m >= 0xe1 && m <= 0xef && m !== 0xe2) || m === 0xfe);     // drop EXIF/XMP/other APPn and comments; keep JFIF and colour profile
    if (keep) out.push(b.subarray(i, i + 2 + len));
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { if (len < 8) throw bad(); dims = [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; }
    i += 2 + len;
    if (m === 0xda) {                                                         // entropy-coded data: copy up to the next real marker
      let j = i;
      while (j < b.length - 1) {
        if (b[j] === 0xff) { const n = b[j + 1]; if (n === 0x00 || (n >= 0xd0 && n <= 0xd7)) { j += 2; continue; } if (n === 0xff) { j++; continue; } break; }
        j++;
      }
      out.push(b.subarray(i, j)); i = j;
    }
  }
  throw bad();
}

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'pHYs', 'sBIT', 'bKGD', 'acTL', 'fcTL', 'fdAT']);
function cleanPng(b) {
  const out = [b.subarray(0, 8)];
  let i = 8, dims = null, first = true;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i), type = b.toString('latin1', i + 4, i + 8);
    if (len > 0x7fffffff || i + 12 + len > b.length) throw bad();
    const body = b.subarray(i + 4, i + 8 + len);
    if (zlib.crc32(body) !== b.readUInt32BE(i + 8 + len)) throw bad();
    if (first && type !== 'IHDR') throw bad();
    first = false;
    if (type === 'IHDR') { if (len !== 13) throw bad(); dims = [b.readUInt32BE(i + 8), b.readUInt32BE(i + 12)]; }
    if (PNG_KEEP.has(type)) out.push(b.subarray(i, i + 12 + len));
    else if (type[0] >= 'A' && type[0] <= 'Z') throw bad();                  // an unknown critical chunk
    i += 12 + len;
    if (type === 'IEND') return { bytes: Buffer.concat(out), width: dims[0], height: dims[1] };
  }
  throw bad();
}

function cleanWebp(b) {
  const total = b.readUInt32LE(4) + 8;
  if (total > b.length || total < 20) throw bad();
  const out = [], dims = { w: 0, h: 0 };
  let i = 12;
  while (i + 8 <= total) {
    const id = b.toString('latin1', i, i + 4), len = b.readUInt32LE(i + 4), padded = len + (len & 1);
    if (i + 8 + len > total) throw bad();
    const p = b.subarray(i + 8, i + 8 + len);
    if (id === 'VP8X' && len >= 10) { dims.w = 1 + (p[4] | (p[5] << 8) | (p[6] << 16)); dims.h = 1 + (p[7] | (p[8] << 8) | (p[9] << 16)); }
    if (id === 'VP8 ' && len >= 10 && !dims.w) { dims.w = p.readUInt16LE(6) & 0x3fff; dims.h = p.readUInt16LE(8) & 0x3fff; }
    if (id === 'VP8L' && len >= 5 && !dims.w) { const v = p.readUInt32LE(1); dims.w = (v & 0x3fff) + 1; dims.h = ((v >>> 14) & 0x3fff) + 1; }
    if (id !== 'EXIF' && id !== 'XMP ') {
      const chunk = Buffer.from(b.subarray(i, i + 8 + padded > total ? i + 8 + len : i + 8 + padded));
      if (id === 'VP8X' && len >= 10) chunk[8] &= ~0x0c;                     // clear the EXIF and XMP flags
      out.push(chunk);
    }
    i += 8 + padded;
  }
  if (!dims.w) throw bad();
  const body = Buffer.concat(out);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(4 + body.length, 4); head.write('WEBP', 8, 'latin1');
  return { bytes: Buffer.concat([head, body]), width: dims.w, height: dims.h };
}

// Check and rebuild an uploaded image. Throws 415 for anything that is not a clean JPEG, PNG or WebP.
function sanitize(buffer, declaredType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) throw bad('Send an image file.');
  const ext = sniff(buffer);
  if (!ext) throw bad();
  if (String(declaredType || '').split(';')[0].trim().toLowerCase() !== MIME[ext]) throw bad('The Content-Type does not match the image.');
  let r;
  try { r = ext === 'jpg' ? cleanJpeg(buffer) : ext === 'png' ? cleanPng(buffer) : cleanWebp(buffer); }
  catch (e) { throw e instanceof HttpError ? e : bad(); }
  if (!r.width || !r.height || r.width > MAX_SIDE || r.height > MAX_SIDE || r.width * r.height > MAX_PIXELS) throw bad('The image is too large in pixels.');
  return { ext, bytes: r.bytes, width: r.width, height: r.height };
}

// Public files (event photos, the payment QR) and private files (payment screenshots) live in different folders.
const dirFor = (config, visibility) => path.join(config.uploadsDir, visibility);
function save(config, visibility, image) {
  const dir = dirFor(config, visibility);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = crypto.randomBytes(24).toString('hex') + '.' + image.ext;
  const tmp = path.join(dir, name + '.tmp');
  fs.writeFileSync(tmp, image.bytes, { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, name));
  return name;
}
function remove(config, visibility, name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return;
  try { fs.unlinkSync(path.join(dirFor(config, visibility), name)); } catch { /* already gone */ }
}
function read(config, visibility, name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return null;
  try { return { bytes: fs.readFileSync(path.join(dirFor(config, visibility), name)), type: MIME[name.split('.')[1]] }; } catch { return null; }
}

// Public images: GET /media/<random name>. Files are static, so browsers may cache them for a long time.
function serveMedia(config, name, req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.', 'method_not_allowed');
  const f = read(config, 'public', name);
  if (!f) throw new HttpError(404, 'Not found.', 'not_found');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  sendBytes(res, 200, req.method === 'HEAD' ? Buffer.alloc(0) : f.bytes, { 'Content-Type': f.type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Disposition': 'inline' });
  return SENT;
}
// Private images go through an authorised API route.
function sendPrivate(config, name, res) {
  const f = read(config, 'private', name);
  if (!f) throw new HttpError(404, 'Not found.', 'not_found');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  return sendBytes(res, 200, f.bytes, { 'Content-Type': f.type, 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline', 'Cross-Origin-Resource-Policy': 'same-origin' });
}

module.exports = { sanitize, save, remove, read, serveMedia, sendPrivate, NAME_RE, MIME };
