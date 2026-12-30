'use strict';
/* ☁️ The lounges whose MAIN copy is here: one crft Play (KUR_MAIN=1, backend/sync/main.js) running all the time for each of them,
   whether the lounge's PC is on or not. host.js passes to it:
   - the lounge's PC (a "till", backend/sync/till.js): /till/…, with the secret it got when the lounge moved here;
   - tablets: the owner makes a link (/t/<code>, used once, within half an hour) and gets a PIN with it. The link does nothing without the PIN,
     which is typed on the tablet with a name for it; that browser is then remembered until the owner removes it. Each has a job (what it is
     for: '' = cashier, 'waiter', 'kitchen'), which goes to the lounge with every request (backend/runtime/devices.js). A link can also be made for
     a new device that takes over the name and the job of an old one: the old one works until the new one is linked;
   - the owner, from the same link as before (/open/<copy>).
   The online menu needs nothing here: the main copy keeps the same line to crft.live that the lounge's PC had, with the PC's own sign-in. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { DatabaseSync } = require('node:sqlite');

const { JOBS } = require('../backend/runtime/devices');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const LINK_FOR = 30 * 60e3,
  TRIES = 5, // wrong PINs before a tablet's link is thrown away
  KEEP_ENDED = 30 * 864e5,
  MAX_DATA = 600e6;

module.exports = function mains({ db, DATA, APP_DIR, APP_VERSION, CRFT, PORT, PUBLIC, freePort, request, vaultId, log, HostError }) {
  db.exec(`CREATE TABLE IF NOT EXISTS mains (vault TEXT PRIMARY KEY, machine TEXT NOT NULL, tz TEXT NOT NULL DEFAULT '', refused INTEGER NOT NULL DEFAULT 0, plan TEXT NOT NULL DEFAULT 'max', created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS made_here (vault TEXT PRIMARY KEY); -- started here, with no PC (start.js)
    CREATE TABLE IF NOT EXISTS tills (token_hash TEXT PRIMARY KEY, vault TEXT NOT NULL, created_at INTEGER NOT NULL, last_at INTEGER);
    CREATE TABLE IF NOT EXISTS tablet_links (code_hash TEXT PRIMARY KEY, vault TEXT NOT NULL, name TEXT NOT NULL, until INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tablets (id INTEGER PRIMARY KEY, session TEXT NOT NULL UNIQUE, vault TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL);`);
  const more = (table, col, type) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`); };
  more('tablet_links', 'pin_hash', "TEXT NOT NULL DEFAULT ''"); more('tablet_links', 'tries', 'INTEGER NOT NULL DEFAULT 0');
  more('tablets', 'device', "TEXT NOT NULL DEFAULT ''"); // what it is, as its browser says: "Android tablet · Chrome"
  more('tablets', 'job', "TEXT NOT NULL DEFAULT ''"); more('tablet_links', 'job', "TEXT NOT NULL DEFAULT ''"); more('tablet_links', 'replaces', 'INTEGER NOT NULL DEFAULT 0');
  const running = new Map(); // vault → { proc, port, secret } or { starting }
  const closing = new Set(), ending = new Set();
  const folder = (v) => path.join(DATA, 'lounges', v, 'main');
  const row = (v) => db.prepare('SELECT * FROM mains WHERE vault = ?').get(v);
  const lounge = (v) => db.prepare('SELECT * FROM lounges WHERE vault = ?').get(v);
  const licence = (v) => path.join(folder(v), 'home', 'PlayStation Cyber', 'license.key');

  // a lounge takes about 100 MB all the time: a full server says so before it takes another one, instead of slowing down everyone's
  function room() {
    const least = Number(process.env.HOST_MIN_FREE_MB) || (process.platform === 'linux' ? 400 : 0);
    if (require('node:os').freemem() / 1048576 >= least) return;
    log('NO ROOM FOR ANOTHER CAFÉ');
    throw new HostError(503, 'The crft server is full right now. Contact crft.', 'سيرفر crft مليان دلوقتي. كلّم crft.');
  }
  const zoneOf = (tz) => { try { return new Intl.DateTimeFormat('en', { timeZone: String(tz) }).resolvedOptions().timeZone; } catch { return ''; } }; // unknown: Cairo

  async function start(v) {
    const m = row(v),
      dir = folder(v),
      data = path.join(dir, 'data'),
      port = await freePort(),
      secret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(path.join(data, 'cloud.key'), JSON.stringify({ k: lounge(v).key, created: new Date().toISOString() }), { mode: 0o600 });
    const pass = Object.fromEntries(
      ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'CRFT_CLOUD_URL', 'CRFT_REMOTE_URL', 'CRFT_MENU_URL', 'KUR_NO_TG_BOT', 'KUR_NO_CLOUD', 'KUR_TILL_SEEN'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])
    );
    const proc = spawn(process.execPath, [path.join(APP_DIR, 'server.js')], {
      cwd: APP_DIR,
      stdio: ['pipe', 'pipe', 'pipe'], // it closes its data properly when this server stops (its stdin ends)
      env: { ...pass, TZ: m.tz || 'Africa/Cairo', PORT: String(port), KUR_DATA: data, KUR_MAIN: '1', KUR_MAIN_SECRET: secret, KUR_MACHINE: m.machine, KUR_LAN: '', KUR_REMOTE_LINK: '1',
        KUR_HOST: `http://127.0.0.1:${PORT}`, CRFT_HOST_URL: `http://127.0.0.1:${PORT}`, LOCALAPPDATA: path.join(dir, 'home') },
    });
    let out = '';
    for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => { out = (out + d).slice(-6000); });
    proc.stdin.on('error', () => {});
    for (let i = 0; i < 600 && !out.includes('is running') && proc.exitCode === null; i++) await new Promise((r) => setTimeout(r, 100));
    if (!out.includes('is running')) {
      proc.kill();
      log('MAIN COPY DID NOT START', v.slice(0, 8), out);
      throw new HostError(503, 'The lounge is starting on the crft server. Try again in a minute.', 'المحل بيشتغل على سيرفر crft. جرّب تاني بعد دقيقة.');
    }
    const it = { proc, port, secret };
    proc.on('exit', (code) => {
      if (running.get(v)?.proc === proc) { running.delete(v); log('main copy stopped', v.slice(0, 8), code, out.slice(-1500)); }
    });
    running.set(v, it);
    log('main copy up', v.slice(0, 8), 'port', port);
    return it;
  }
  async function ensure(v) {
    const now = running.get(v);
    if (ending.has(v) || !row(v)) throw new HostError(503, 'The lounge is moving back to its PC.', 'المحل بيرجع لجهازه.');
    if (now?.port) return now;
    if (now?.starting) return now.starting;
    const starting = start(v).finally(() => { if (running.get(v)?.starting === starting) running.delete(v); });
    running.set(v, { starting });
    return starting;
  }
  async function stop(v) {
    const it = await (running.get(v)?.starting?.catch(() => null) || running.get(v));
    if (!it?.proc) return;
    running.delete(v);
    const done = new Promise((r) => it.proc.once('exit', r));
    it.proc.stdin.end();
    const late = setTimeout(() => it.proc.kill(), 15e3);
    await done;
    clearTimeout(late);
  }
  // every main copy is always on
  async function keep() {
    for (const { vault } of db.prepare('SELECT vault FROM mains').all()) await ensure(vault).catch(() => {});
    db.prepare('DELETE FROM tablet_links WHERE until < ?').run(Date.now());
  }
  // the lounge's sign-in is renewed here too, so the online menu goes on when its PC is off for weeks
  async function renew() {
    for (const m of db.prepare('SELECT * FROM mains').all()) {
      try {
        const token = fs.readFileSync(licence(m.vault), 'utf8').trim();
        const r = await request('POST', `${CRFT()}/api/app/refresh`, { body: Buffer.from(JSON.stringify({ app: 'play', machine: m.machine, token, version: APP_VERSION, plan_token: true })), headers: { 'Content-Type': 'application/json' }, timeout: 20000 });
        let a = {};
        try { a = JSON.parse(r.body.toString()); } catch { /* not crft.live's own answer */ }
        if (a.ok && a.token) {
          fs.writeFileSync(licence(m.vault), a.token);
          if (m.refused) db.prepare('UPDATE mains SET refused = 0 WHERE vault = ?').run(m.vault);
          if (a.plan && a.plan !== m.plan) db.prepare('UPDATE mains SET plan = ? WHERE vault = ?').run(a.plan, m.vault); // a smaller plan: its PC takes the lounge back by itself
        } else if (r.status === 403 && a.ok === false && a.error) {
          db.prepare('UPDATE mains SET refused = refused + 1 WHERE vault = ?').run(m.vault);
          log('crft.live refused the sign-in of', m.vault.slice(0, 8), a.error);
        }
      } catch (e) { log('renewing the sign-in', m.vault.slice(0, 8), e.message); }
    }
  }
  // months of copies are not kept: a lounge that went back to its PC leaves its last data here for 30 days
  function tidy() {
    const all = path.join(DATA, 'lounges');
    if (!fs.existsSync(all)) return;
    for (const v of fs.readdirSync(all)) for (const f of fs.readdirSync(path.join(all, v))) {
      const at = Number(/^main-ended-(\d+)$/.exec(f)?.[1]);
      if (at && Date.now() - at > KEEP_ENDED) fs.rmSync(path.join(all, v, f), { recursive: true, force: true });
    }
  }

  function newTill(v) {
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO tills (token_hash, vault, created_at) VALUES (?, ?, ?)').run(sha(token), v, Date.now());
    return token;
  }
  // the lounge moves here: its data comes with the request (gzip), host.js has checked that this PC owns it
  async function begin(req, v, { machine, tz, token }) {
    room();
    if (row(v) && !db.prepare('SELECT 1 FROM made_here WHERE vault = ?').get(v) && !db.prepare('SELECT 1 FROM tills WHERE vault = ? AND last_at IS NOT NULL').get(v) && !db.prepare('SELECT 1 FROM tablets WHERE vault = ?').get(v)) {
      await end(v); // it moved here before, but its PC never heard back and went on by itself: that one has the newer data
    }
    if (row(v)) throw new HostError(409, 'This lounge already runs from the crft server.', 'المحل ده شغال من سيرفر crft بالفعل.');
    const dir = folder(v), data = path.join(dir, 'data'), file = path.join(data, 'play.db');
    fs.rmSync(dir, { recursive: true, force: true }); // what a move that did not finish left
    fs.mkdirSync(data, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(licence(v)), { recursive: true, mode: 0o700 });
    let size = 0;
    const limit = async function* (from) { for await (const d of from) { if ((size += d.length) > MAX_DATA) throw new Error('too big'); yield d; } };
    try {
      await pipeline(req, zlib.createGunzip(), limit, fs.createWriteStream(file, { mode: 0o600 }));
      const d = new DatabaseSync(file, { readOnly: true });
      try {
        if (d.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok' || !d.prepare("SELECT COUNT(*) n FROM users WHERE role = 'owner' AND active = 1").get().n) throw new Error('not a lounge');
      } finally { d.close(); }
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw new HostError(400, 'The lounge’s data did not arrive complete. Try again.', 'بيانات المحل ماوصلتش كاملة. جرّب تاني.');
    }
    fs.writeFileSync(licence(v), token, { mode: 0o600 });
    db.prepare('INSERT INTO mains (vault, machine, tz, created_at) VALUES (?, ?, ?, ?)').run(v, String(machine || ''), zoneOf(tz), Date.now());
    try { await ensure(v); } catch (e) { db.prepare('DELETE FROM mains WHERE vault = ?').run(v); throw e; }
    return newTill(v);
  }
  // a lounge with no PC: an empty one, which has its name and its owner's password before anyone can open it
  async function create({ machine, tz, token, ...first }) {
    const key = crypto.randomBytes(32), v = vaultId(key), now = Date.now();
    try {
      fs.mkdirSync(path.join(folder(v), 'data'), { recursive: true, mode: 0o700 });
      fs.mkdirSync(path.dirname(licence(v)), { recursive: true, mode: 0o700 });
      fs.writeFileSync(licence(v), token, { mode: 0o600 });
      db.prepare('INSERT INTO lounges (vault, key, machine, cafe_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(v, key.toString('base64url'), machine, first.lounge, now, now);
      db.prepare('INSERT INTO made_here VALUES (?)').run(v);
      db.prepare('INSERT INTO mains (vault, machine, tz, created_at) VALUES (?, ?, ?, ?)').run(v, machine, zoneOf(tz), now);
      await tell(v, 'first', first);
      return v;
    } catch (e) {
      await stop(v);
      for (const t of ['mains', 'made_here', 'lounges']) db.prepare(`DELETE FROM ${t} WHERE vault = ?`).run(v);
      fs.rmSync(path.join(DATA, 'lounges', v), { recursive: true, force: true });
      throw e;
    }
  }
  // something only this server may ask of a main copy (backend/cloud/no-pc.js)
  async function askMain(v, what, body) {
    const m = await ensure(v);
    const r = await request('POST', `http://127.0.0.1:${m.port}/till/${what}`, { body: Buffer.from(JSON.stringify(body)), headers: { 'Content-Type': 'application/json', 'X-Crft-Till': m.secret }, timeout: 30000 });
    if (r.status !== 200) throw new HostError(500, 'That did not work. Try again.', 'منفعش. جرّب تاني.');
    return JSON.parse(r.body.toString());
  }
  async function tell(v, what, body) {
    if (!(await askMain(v, what, body)).ok) throw new HostError(500, 'That did not work. Try again.', 'منفعش. جرّب تاني.');
  }
  // another PC opened this lounge (its owner signed in there): the online menu goes on under that PC's sign-in, the old one's ends
  async function join(v, { machine, token }) {
    fs.writeFileSync(licence(v), token, { mode: 0o600 });
    db.prepare("UPDATE mains SET machine = COALESCE(NULLIF(?, ''), machine), refused = 0 WHERE vault = ?").run(String(machine || ''), v);
    await stop(v); // it starts again under that sign-in
    await ensure(v);
    return newTill(v);
  }
  async function end(v) {
    ending.add(v);
    try {
      await stop(v);
      for (const t of ['mains', 'made_here', 'tills', 'tablet_links', 'tablets', 'sessions']) db.prepare(`DELETE FROM ${t} WHERE vault = ?`).run(v);
      fs.renameSync(folder(v), path.join(DATA, 'lounges', v, 'main-ended-' + Date.now()));
    } finally { closing.delete(v); ending.delete(v); }
  }

  const till = (req) => {
    const t = db.prepare('SELECT * FROM tills WHERE token_hash = ?').get(sha(req.headers['x-crft-till'] || ''));
    if (t && !(Date.now() - t.last_at < 60e3)) db.prepare('UPDATE tills SET last_at = ? WHERE token_hash = ?').run(Date.now(), t.token_hash);
    return t || null;
  };
  // the main copy itself asks (the owner made a tablet link in it)
  const bySecret = (secret) => [...running].find(([, m]) => m.secret && secret && sha(m.secret) === sha(secret))?.[0] || null;

  const newSession = (v) => {
    const id = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions (id, vault, created_at, last_at) VALUES (?, ?, ?, ?)').run(id, v, Date.now(), Date.now());
    return id;
  };
  const told = (v, about) => tell(v, 'linked', about).catch((e) => log('telling the owner of a linked device', e.message));
  const tablets = {
    list: (v) => db.prepare('SELECT t.id, t.name, t.device, t.job, t.created_at, s.last_at FROM tablets t LEFT JOIN sessions s ON s.id = t.session WHERE t.vault = ? ORDER BY t.id').all(v),
    link(v, { job = '', replaces = 0 } = {}) {
      const old = replaces ? db.prepare('SELECT id, job FROM tablets WHERE vault = ? AND id = ?').get(v, Number(replaces)) : null;
      if (replaces && !old) throw new HostError(404, 'That device was removed.', 'الجهاز ده اتمسح.');
      if (!old && !JOBS.includes(job)) throw new HostError(400, 'Choose what this device is for.', 'اختار الجهاز ده بتاع إيه.');
      const code = crypto.randomBytes(16).toString('base64url'), pin = String(crypto.randomInt(100000, 1000000));
      db.prepare("INSERT INTO tablet_links (code_hash, vault, name, until, pin_hash, job, replaces) VALUES (?, ?, '', ?, ?, ?, ?)").run(sha(code), v, Date.now() + LINK_FOR, sha(code + ':' + pin), old ? old.job : job, old ? old.id : 0);
      return { url: `${PUBLIC}/t/${code}${old ? '#same' : ''}`, pin, minutes: LINK_FOR / 60e3 };
    },
    remove(v, id) {
      const t = db.prepare('SELECT session FROM tablets WHERE vault = ? AND id = ?').get(v, Number(id));
      if (!t) return false;
      db.prepare('DELETE FROM sessions WHERE id = ?').run(t.session);
      db.prepare('DELETE FROM tablets WHERE id = ?').run(Number(id));
      db.prepare('DELETE FROM tablet_links WHERE replaces = ?').run(Number(id));
      return true;
    },
    change(v, id, { name, job }) {
      name = String(name ?? '').trim().slice(0, 40);
      if (!name) throw new HostError(400, 'Give this device a name.', 'اكتب اسم للجهاز ده.');
      if (!JOBS.includes(job)) throw new HostError(400, 'Choose what this device is for.', 'اختار الجهاز ده بتاع إيه.');
      return !!db.prepare('UPDATE tablets SET name = ?, job = ? WHERE vault = ? AND id = ?').run(name, job, v, Number(id)).changes;
    },
    // the tablet opened its link and typed the PIN: from now on this browser belongs to the lounge
    connect({ code, pin, name, device, sid }) {
      const l = db.prepare("SELECT * FROM tablet_links WHERE code_hash = ? AND until > ? AND pin_hash != ''").get(sha(String(code || '')), Date.now());
      if (!l || !row(l.vault)) throw new HostError(403, 'This link was already used, or it is too old. Make a new one in Settings.', 'اللينك ده اتستخدم قبل كده أو قديم. اعمل واحد جديد من الإعدادات.');
      name = String(name ?? '').trim().slice(0, 40);
      if (!name && !l.replaces) throw new HostError(400, 'Give this device a name.', 'اكتب اسم للجهاز ده.');
      if (sha(code + ':' + String(pin ?? '').replace(/\s/g, '')) !== l.pin_hash) {
        const left = TRIES - l.tries - 1;
        if (left > 0) db.prepare('UPDATE tablet_links SET tries = tries + 1 WHERE code_hash = ?').run(l.code_hash);
        else db.prepare('DELETE FROM tablet_links WHERE code_hash = ?').run(l.code_hash);
        throw left > 0 ? new HostError(403, `Wrong PIN. Tries left: ${left}.`, `الرقم السري غلط. فاضل ${left} محاولات.`)
          : new HostError(403, 'Wrong PIN too many times. Make a new link in Settings.', 'الرقم السري غلط مرات كتير. اعمل لينك جديد من الإعدادات.');
      }
      db.prepare('DELETE FROM tablet_links WHERE code_hash = ?').run(l.code_hash);
      return l.replaces ? tablets.takeOver(l.vault, l.replaces, { device, sid }) : tablets.add(l.vault, { name, device, sid, job: l.job });
    },
    known: (sid) => (sid && db.prepare('SELECT id, job FROM tablets WHERE session = ?').get(sid)) || null,
    // a new device in the place of an old one, which is locked out now
    takeOver(v, id, { device = '', sid = '' }) {
      const old = db.prepare('SELECT * FROM tablets WHERE vault = ? AND id = ?').get(v, id);
      if (!old) throw new HostError(403, 'That device was removed. Make a new link in Settings.', 'الجهاز ده اتمسح. اعمل لينك جديد من الإعدادات.');
      if (sid && sid === old.session) return sid; // the same browser
      const now = Date.now(), session = newSession(v), mine = sid && db.prepare('SELECT id FROM tablets WHERE session = ? AND vault = ?').get(sid, v);
      if (mine) tablets.remove(v, mine.id); // this browser was in the list under another name
      device = String(device).slice(0, 60);
      db.prepare('UPDATE tablets SET session = ?, device = ?, created_at = ? WHERE id = ?').run(session, device, now, id);
      db.prepare('DELETE FROM sessions WHERE id = ?').run(old.session);
      told(v, { name: old.name, device, replaced: id });
      return session;
    },
    add(v, { name = '', device = '', sid = '', job = '' } = {}) {
      device = String(device).slice(0, 60);
      // this browser is linked to this lounge already: the same device under its new name, not one more in the list
      if (sid && db.prepare('SELECT 1 FROM tablets t JOIN sessions s ON s.id = t.session WHERE t.session = ? AND t.vault = ?').get(sid, v)) {
        db.prepare("UPDATE tablets SET name = COALESCE(NULLIF(?, ''), name), device = ?, job = ? WHERE session = ?").run(name, device, job, sid);
        return sid;
      }
      if (!name) for (let n = 1; !name; n++) if (!db.prepare('SELECT 1 FROM tablets WHERE vault = ? AND name = ?').get(v, 'Tablet ' + n)) name = 'Tablet ' + n;
      const id = newSession(v);
      db.prepare('INSERT INTO tablets (session, vault, name, device, created_at, job) VALUES (?, ?, ?, ?, ?, ?)').run(id, v, name, device, Date.now(), job);
      told(v, { name, device });
      return id;
    },
  };
  return { has: (v) => !!row(v), noPc: (v) => !db.prepare('SELECT 1 FROM tills WHERE vault = ?').get(v), room, create, tell, askMain, refused: (v) => (row(v)?.refused || 0) > 1, max: (v) => row(v)?.plan === 'max', closing, ensure, keep, renew, tidy, begin, join, end, till, bySecret, tablets, running,
    stopAll: () => Promise.all([...running.keys()].map(stop)) };
};
