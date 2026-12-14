'use strict';
const path = require('node:path');
const config = require('./src/config');
const { open } = require('./src/db');
const { createApp } = require('./src/app');
const { createBackup } = require('./src/backup');
const { seed } = require('./src/seed');

async function start() {
const db = open(path.join(config.dataDir, 'sadhana.db'));
const users = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
if (users === 0) {
  await seed(db, { adminPassword: process.env.ADMIN_PASSWORD });
  console.log('First admin account initialized.');
}

const { server } = createApp({ db, config });
server.listen(config.port, config.host, () => console.log(`Sadhana server on http://${config.host}:${config.port}`));

const backupIntervalHours = Number(process.env.BACKUP_INTERVAL_HOURS) || 24;
const runBackup = () => {
  try { console.log(`Database backup created: ${createBackup({ db })}`); }
  catch (error) { console.error(`Automatic backup failed: ${error.message}`); }
};
runBackup();
const backupTimer = setInterval(runBackup, backupIntervalHours * 60 * 60 * 1000);
backupTimer.unref();

const stop = () => server.close(() => { clearInterval(backupTimer); db.close(); process.exit(0); });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
}

start().catch((error) => { console.error(error.message); process.exit(1); });
