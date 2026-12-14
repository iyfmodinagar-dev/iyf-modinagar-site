'use strict';
const crypto = require('node:crypto');
const { hash } = require('./password');
const { tx } = require('./db');

const DEMO_PASSWORD = 'Demo-1234';

// Creates the first admin. With demo:true it also adds the sample devotees, classes, events and sadhana
// entries used by the front-end prototype. Returns the credentials that were created.
async function seed(db, { demo = false, adminPassword, now = new Date() } = {}) {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) throw new Error('Database already has users.');
  const day = (n) => { const d = new Date(now); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  const adminPw = adminPassword || crypto.randomBytes(9).toString('base64url');
  const adminHash = await hash(adminPw);
  const demoHash = demo ? await hash(DEMO_PASSWORD) : null;
  const creds = [{ id: 'admin', password: adminPw }];

  tx(db, () => {
    const addUser = db.prepare(`INSERT INTO users (id,name,phone,centre,position,role,facilitator_id,password_hash,must_change,since)
                                VALUES (?,?,?,?,?,?,?,?,?,?)`);
    addUser.run('admin', 'Temple Admin', '', 'Main Temple', null, 'admin', null, adminHash, 1, day(0));
    if (!demo) return;

    const people = [
      ['sr1', 'Govinda Das', 'fac', 'admin', 'Initiated devotee', '9810000001'],
      ['f1', 'Radha Devi', 'fac', 'sr1', 'Shraddhavan', '9810000002'],
      ['f2', 'Nitai Das', 'fac', 'sr1', 'Bhakta-vriksha member', '9810000003'],
      ['m1', 'Arjun', 'mem', 'f1', 'Bhakta', '9810000011'],
      ['m2', 'Krishna Priya', 'mem', 'f1', 'Aspiring devotee', '9810000012'],
      ['m3', 'Gopal', 'mem', 'f2', 'Bhakta', '9810000013'],
      ['m4', 'Lalita', 'mem', 'f2', 'Shraddhavan', '9810000014'],
      ['m5', 'Mohan', 'mem', 'sr1', 'Visitor', '9810000015'],
    ];
    for (const [id, name, role, fac, pos, ph] of people) {
      addUser.run(id, name, ph, 'Main Temple', pos, role, fac, demoHash, 0, day(29));   // same span as the sample entries
      creds.push({ id, password: DEMO_PASSWORD });
    }

    // Deterministic sample sadhana entries and class attendance (same generator as the prototype).
    let sd = 7;
    const R = () => (sd = (sd * 9301 + 49297) % 233280) / 233280;
    const addEntry = db.prepare('INSERT INTO sadhana_entries (user_id,date,rounds,wake,reading,hearing,seva,late) VALUES (?,?,?,?,?,?,?,0)');
    const addClass = db.prepare('INSERT INTO classes (name,date) VALUES (?,?)');
    const classes = [['Bhagavad Gita class', day(3)], ['Sunday Love Feast', day(1)], ['Morning Gita class', day(5)]]
      .map(([n, d]) => Number(addClass.run(n, d).lastInsertRowid));
    const addAtt = db.prepare('INSERT INTO class_attendance (class_id,user_id,present) VALUES (?,?,?)');
    for (const [id] of people) {
      for (let d = 1; d < 30; d++) {
        if (R() > 0.12) addEntry.run(id, day(d), 8 + Math.round(R() * 10), R() > 0.3 ? 1 : 0, Math.round(R() * 50), Math.round(R() * 45), R() > 0.4 ? 1 : 0);
      }
      for (const c of classes) addAtt.run(c, id, R() > 0.25 ? 1 : 0);
    }

    const addEvent = db.prepare('INSERT INTO events (name,date,time,place,points,fee,info) VALUES (?,?,?,?,?,?,?)');
    const jan = Number(addEvent.run('Janmashtami Festival', day(-10), '6:00 PM', 'Main temple hall', 30, 100, 'Pay at the temple counter or by UPI.').lastInsertRowid);
    addEvent.run('Sunday Love Feast', day(-5), '12:00 PM', 'Temple courtyard', 10, 0, '');
    const kirtan = Number(addEvent.run('Kirtan Night', day(4), '7:00 PM', 'Temple hall', 15, 0, '').lastInsertRowid);
    const addReg = db.prepare('INSERT INTO registrations (event_id,user_id,people,amount,status,attended) VALUES (?,?,1,?,?,?)');
    addReg.run(jan, 'm1', 100, 'pending', 0);
    addReg.run(kirtan, 'm1', 0, 'free', 1);
    addReg.run(kirtan, 'm2', 0, 'free', 0);

    const addSeva = db.prepare('INSERT INTO seva (user_id,text,due) VALUES (?,?,?)');
    addSeva.run('m1', 'Kitchen vegetable cutting, 6 AM', day(-1));
    addSeva.run('m2', 'Flower garlands for the altar', day(2));
  });
  return creds;
}

module.exports = { seed, DEMO_PASSWORD };

if (require.main === module) {
  const config = require('./config');
  const path = require('node:path');
  const { open } = require('./db');
  const db = open(path.join(config.dataDir, 'sadhana.db'));
  seed(db, { demo: process.argv.includes('--demo'), adminPassword: process.env.ADMIN_PASSWORD })
    .then((creds) => {
      console.log('Created users (change passwords after first login):');
      for (const c of creds) console.log(`  ${c.id}  ${c.password}`);
    })
    .catch((e) => { console.error(e.message); process.exit(1); });
}
