'use strict';
const path = require('node:path');
const env = process.env;
const root = path.join(__dirname, '..');

module.exports = {
  port: Number(env.PORT) || 3000,
  host: env.HOST || '127.0.0.1',
  isProd: env.NODE_ENV === 'production',
  dataDir: path.resolve(env.DATA_DIR || path.join(root, 'data')),
  publicDir: path.resolve(env.PUBLIC_DIR || path.join(root, 'public')),
  timezone: env.TIMEZONE || 'Asia/Kolkata',   // the temple's time zone: decides when "today" changes
  uploadsDir: path.resolve(env.UPLOADS_DIR || path.join(env.DATA_DIR || path.join(root, 'data'), 'uploads')),
  maxBodyBytes: 1_000_000,
  eventPhotoMaxBytes: 3 * 1024 * 1024,
  qrMaxBytes: 2 * 1024 * 1024,
  screenshotMaxBytes: 5 * 1024 * 1024,
  sessionDays: Number(env.SESSION_DAYS) || 7,
  trustProxy: env.TRUST_PROXY === '1',   // set when running behind a reverse proxy (uses the last X-Forwarded-For entry)
  maxUserFails: 5,                       // wrong passwords before an ID is locked
  maxIpFails: 30,                        // wrong passwords before an IP address is locked
  lockMinutes: 15,
  guestRegsPerHour: 10,                  // guest sign-ups allowed per hour from one address
};
