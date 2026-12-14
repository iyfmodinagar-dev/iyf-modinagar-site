'use strict';
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

function createBackup({ db = null, keep = Number(process.env.BACKUP_KEEP) || 30 } = {}) {
  const backupDir = path.resolve(process.env.BACKUP_DIR || path.join(config.dataDir, 'backups'));
  fs.mkdirSync(backupDir, { recursive: true });

  const source = path.join(config.dataDir, 'sadhana.db');
  if (!fs.existsSync(source)) throw new Error('Database does not exist yet.');

  if (db) db.exec('PRAGMA wal_checkpoint(PASSIVE);');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destination = path.join(backupDir, `sadhana-${stamp}.db`);
  fs.copyFileSync(source, destination);

  const backups = fs.readdirSync(backupDir)
    .filter((name) => /^sadhana-.+\.db$/.test(name))
    .map((name) => ({ name, time: fs.statSync(path.join(backupDir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const old of backups.slice(Math.max(1, keep))) fs.unlinkSync(path.join(backupDir, old.name));

  return destination;
}

module.exports = { createBackup };

if (require.main === module) {
  try {
    console.log(`Database backup created: ${createBackup()}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
