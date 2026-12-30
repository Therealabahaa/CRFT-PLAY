'use strict';
// 🏪 Signing in with a crft account on this PC: which lounge opens here.
//
// Nothing to choose (the first PC of the account, or the PC that already runs one of its branches) = an ordinary sign-in, and the data here is
// left alone. Otherwise the owner picks:
//   open  one of the account's branches: its latest copy comes down from crft.live and becomes the lounge on this PC. The PC it was on stops.
//   new   another branch: empty, or with the menu, recipes, rooms, packages and settings of a branch the account has already.
//   keep  the lounge that is on this PC now, as a branch of its own.
// Switching branch (desktop/crft-account.js) always asks. So does a sign-in with another account than the one the lounge on this PC belongs to.
// Whatever was on this PC is saved in data\backups first. The database is swapped by the server as it starts (backend/database/startup.js:
// import-pending.db), so nothing here touches a lounge that is open. No Electron in this file: tests/branches.js runs it as it is.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const vault = require('../cloud-vault.js');
const { version: VERSION } = require('../package.json');

class SetupError extends Error {
  constructor(en, ar, more = {}) {
    super(en);
    this.answer = { ok: false, error: en, error_ar: ar, ...more };
  }
}
const newer = (a, b) => {
  const x = String(a || '').split('.').map(Number),
    y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
const setting = (db, key, value) =>
  db
    .prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);

// a new branch starts with these tables from the branch it is copied from; everything else (sales, bookings, stock, staff, money, linked PlayStations) starts empty
const KEEP = [
  'settings', 'users', 'custom_roles', 'categories', 'items', 'item_photos', 'ing_categories', 'ingredients', 'recipes', 'batch_components',
  'payment_methods', 'delivery_platforms', 'delivery_prices', 'item_packing', 'item_packing_off', 'storage_rooms', 'staff_drink_rules', 'staff_drink_pools', 'cafe_tables', 'play_packages',
];
// …but not what belongs to that branch or its PC: its Telegram, WhatsApp and Paymob accounts, balances, online menu, printers, address
const OWN_SETTINGS = /^(wa_|conn_|money_|backup_|cloud_|online_|remote_|main_copy$|branch_name$|printer$|ticket_printer$|address$|phone$|qr_)/;
function makeTemplate(file, name) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys = OFF; PRAGMA journal_mode = DELETE; BEGIN');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
    for (const t of tables) if (!KEEP.includes(t.name)) db.exec(`DELETE FROM "${t.name.replace(/"/g, '""')}"`);
    const has = (t) => tables.some((x) => x.name === t), cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    for (const s of db.prepare('SELECT key FROM settings').all()) if (OWN_SETTINGS.test(s.key)) db.prepare('DELETE FROM settings WHERE key = ?').run(s.key);
    const stations = db.prepare("SELECT value FROM settings WHERE key = 'stations'").get()?.value;
    try { if (stations) setting(db, 'stations', JSON.stringify(JSON.parse(stations).map((s) => ({ ...s, printer: '' })))); } catch { setting(db, 'stations', ''); }
    db.exec("DELETE FROM users WHERE role NOT IN ('owner', 'admin')"); // the owner and the managers sign in with the passwords they have
    db.exec("DELETE FROM cafe_tables WHERE active = 0; UPDATE cafe_tables SET status = 'active', notes = ''"); // its rooms and their prices, not what was wrong with one there
    const g = cols('ingredients');
    db.exec(`UPDATE ingredients SET stock = 0${g.includes('alert_state') ? ", alert_state = ''" : ''}${g.includes('bring_alert') ? ", bring_alert = ''" : ''}`);
    for (const t of ['staff_drink_rules', 'staff_drink_pools']) if (has(t)) db.exec(`DELETE FROM ${t} WHERE user_id IS NOT NULL`);
    setting(db, 'branch_name', name);
    setting(db, 'cloud_on', '1');
    setting(db, 'cloud_asked', '1');
    db.exec('COMMIT; VACUUM');
  } finally { db.close(); }
}

module.exports = function branchSetup({ dataDir, machine, account, licence, request = vault.request, log = () => {} }) {
  const base = () => (process.env.CRFT_CLOUD_URL || 'https://crft.live').replace(/\/+$/, '');
  const file = (n) => path.join(dataDir, n), DB = file('play.db'), TMP = file('import-cloud.db'), PENDING = file('import-pending.db');
  let offered = []; // the branches the last sign-in showed
  let login = null; // the username and password between the two steps of one sign-in, in memory only

  // the lounge on this PC now
  function local() {
    let key = null; try { key = Buffer.from(JSON.parse(fs.readFileSync(file('cloud.key'), 'utf8')).k, 'base64url'); } catch { /* never copied */ }
    const out = { data: false, name: '', orders: 0, last_order: null, vault: key?.length === 32 ? vault.vaultId(key) : '' };
    if (!fs.existsSync(DB)) return out;
    let db;
    try {
      db = new DatabaseSync(DB);
      const one = (sql) => { try { return Object.values(db.prepare(sql).get() || {})[0]; } catch { return null; } };
      out.orders = one('SELECT COUNT(*) FROM orders') || 0;
      out.last_order = one('SELECT MAX(created_at) FROM orders');
      out.data = !!(out.orders || one('SELECT COUNT(*) FROM items') || one('SELECT COUNT(*) FROM ingredients') || one('SELECT COUNT(*) FROM expenses'));
      out.name = one("SELECT value FROM settings WHERE key = 'branch_name'") || one("SELECT value FROM settings WHERE key = 'cafe_name'") || '';
    } catch (e) { out.data = true; out.unreadable = true; log('sign-in: the data here could not be read: ' + e.message); }
    finally { db?.close(); }
    return out;
  }
  const forgetKey = () => { for (const n of ['cloud.key', 'cloud-state.json']) fs.rmSync(file(n), { force: true }); };

  // everything here now, kept before another lounge takes its place
  function saveCurrent() {
    if (!fs.existsSync(DB)) return '';
    const d = new Date(), p = (n) => String(n).padStart(2, '0'), dir = file('backups');
    const name = `before-import-${d.toLocaleDateString('sv')}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    let to = path.join(dir, name + '.db');
    for (let n = 2; fs.existsSync(to); n++) to = path.join(dir, `${name}-${n}.db`); // never over another one
    fs.mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(DB);
    try { db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`); } finally { db.close(); }
    return to;
  }

  async function download(id) {
    let r; try { r = await request('GET', `${base()}/api/cloud/vault/${id}`, { timeout: 180000 }); } catch { r = { status: 0 }; }
    if (r.status !== 200) throw new SetupError('The branch could not be brought down from crft.live. Check the internet and try again — nothing was changed on this PC.',
      'مقدرناش ننزّل الفرع من crft.live. اتأكد من الإنترنت وجرّب تاني — مفيش حاجة اتغيرت على الجهاز ده.');
    return r;
  }
  // a branch's key: with it the copy is opened and checked here first, so a PC only stops being the branch's PC once this one can take over
  async function keyOf(id) {
    const r = await account.branches('play', machine(), login.username, login.password, id);
    if (!r.ok || !r.branch?.key) throw new SetupError(r.error || 'crft.live did not answer.', r.error_ar || 'crft.live مردش.');
    return Buffer.from(r.branch.key, 'base64url');
  }
  // the copy, unlocked and checked, as a database file next to the real one
  function unlock(key, blob) {
    const bad = (en) => { fs.rmSync(TMP, { force: true }); log('sign-in: ' + en); return new SetupError('The branch’s copy could not be opened, so nothing was changed on this PC. Contact crft.', 'نسخة الفرع مفتحتش، فمفيش حاجة اتغيرت على الجهاز ده. كلّم crft.'); };
    let opened; try { opened = vault.open(key, blob); } catch (e) { throw bad(e.message); }
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(TMP, opened.db);
    let db;
    try {
      db = new DatabaseSync(TMP);
      const check = String(Object.values(db.prepare('PRAGMA quick_check').get())[0]);
      if (check !== 'ok') throw new Error(check);
      if (!db.prepare('SELECT COUNT(*) n FROM users WHERE active = 1').get().n) throw new Error('nobody could sign in');
      db.prepare('SELECT COUNT(*) FROM orders').get();
      const copyTo = db.prepare("SELECT value FROM settings WHERE key = 'backup_copy_dir'").get()?.value;
      if (copyTo && !fs.existsSync(copyTo)) db.exec("DELETE FROM settings WHERE key IN ('backup_copy_dir', 'backup_copy_last')"); // a folder of the PC it came from
      setting(db, 'cloud_on', '1');
      setting(db, 'cloud_asked', '1'); // its key is with the account, so the owner has said yes
    } catch (e) { db?.close(); db = null; throw bad(e.message); }
    finally { db?.close(); }
    return opened.meta;
  }
  // the file in TMP becomes the lounge on this PC the moment the server starts
  function use(key) {
    forgetKey();
    if (key) fs.writeFileSync(file('cloud.key'), JSON.stringify({ k: key.toString('base64url'), created: new Date().toISOString() }));
    fs.rmSync(PENDING, { force: true });
    fs.renameSync(TMP, PENDING);
  }

  async function activate(more) {
    const r = await account.activate('play', machine(), login.username, login.password, login.label, more);
    if (!r.ok || !r.token) throw new SetupError(r.error || 'crft.live did not answer.', r.error_ar || 'crft.live مردش.');
    if (!licence.valid(r.token)) throw new SetupError('crft.live answered, but the answer was not valid for this PC.', 'crft.live رد، بس الرد مش صالح للجهاز ده.');
    return r;
  }
  // the lounge here is saved before the account changes anything: no room on the disk, or a refusal, and all stays as it was
  async function take(more) {
    const saved = saveCurrent();
    try { return await activate(more); }
    catch (e) { if (saved) fs.rmSync(saved, { force: true }); throw e; }
  }
  const finish = (r) => { login = null; licence.save(r.token, r.today); return { ok: true }; };
  const attempt = async (fn) => {
    try { return await fn(); }
    catch (e) {
      fs.rmSync(TMP, { force: true });
      if (e instanceof SetupError) return e.answer;
      log('sign-in: ' + (e.stack || e));
      return { ok: false, error: 'This PC could not finish setting up the lounge: ' + e.message, error_ar: 'الجهاز ده مقدرش يكمّل تجهيز المحل: ' + e.message };
    }
  };

  // step 1: { ok: true } = signed in; { choose: { branches, local, … } } = the owner picks
  const signIn = (username, password, label, { switching = false } = {}) => attempt(async () => {
    login = { username: String(username || ''), password: String(password || ''), label };
    const list = await account.branches('play', machine(), login.username, login.password);
    if (list.status === 404) return finish(await activate()); // a crft.live from before branches
    if (!list.ok) throw new SetupError(list.error, list.error_ar);
    const here = local(), mine = list.branches.find((b) => b.this_pc), known = list.branches.some((b) => b.vault === here.vault);
    const branches = (offered = list.branches.filter((b) => b.ready));
    const at = here.data && mine?.vault === here.vault;
    if (at && !switching) return finish(await activate());
    if ((here.data && !mine && list.known) || !branches.length) { // this PC never kept its lounge on the account, or there is nothing to choose from
      const r = await activate(), before = here.data && licence.before?.();
      if (!before || before === licence.account(r.token)) { if (here.vault && !known) forgetKey(); return finish(r); }
    }
    return { ok: true, choose: { branches: branches.map(({ vault: id, name, copy_at, seen_at, online, this_pc, running, pc, app }) => ({ id, name, copy_at, seen_at, online, this_pc, running, pc, newer: newer(app, VERSION), here: at && id === here.vault })),
      local: here.data && !at ? { name: here.name, orders: here.orders, last_order: here.last_order } : null, places: Math.max(0, list.pcs - list.used + (list.known ? 1 : 0)), pcs: list.pcs } };
  });

  // step 2
  const choose = (pick) => attempt(async () => {
    if (!login) throw new SetupError('Sign in again.', 'ادخل تاني.');
    const id = String(pick?.id || ''), name = String(pick?.name || '').trim().slice(0, 60);
    if (newer(offered.find((b) => b.vault === id)?.app, VERSION))
      throw new SetupError('That branch’s PC has a newer crft Play. Update this PC first.', 'جهاز الفرع ده عليه نسخة أحدث من البرنامج. حدّث الجهاز ده الأول.');
    if (pick?.kind === 'open') {
      const here = local();
      if (here.data && here.vault === id && offered.some((b) => b.vault === id && b.this_pc)) return finish(await activate()); // it is open here already
      const key = await keyOf(id), first = await download(id);
      unlock(key, first.body);
      const r = await take({ branch: id }); // from here on the other PC can send nothing
      const last = await download(id).catch(() => first); // did it send one more meanwhile?
      if (!last.body.equals(first.body)) try { unlock(key, last.body); } catch { unlock(key, first.body); }
      use(key);
      return finish(r);
    }
    if (pick?.kind === 'new') {
      if (!name) throw new SetupError('Type a name for the new branch.', 'اكتب اسم للفرع الجديد.');
      if (id) { unlock(await keyOf(id), (await download(id)).body); makeTemplate(TMP, name); }
      else {
        fs.mkdirSync(dataDir, { recursive: true });
        const db = new DatabaseSync(TMP);
        try { db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)'); for (const [k, v] of [['branch_name', name], ['cafe_name', name], ['cloud_on', '1'], ['cloud_asked', '1']]) setting(db, k, v); } finally { db.close(); }
      }
      const r = await take({ branch: 'new' });
      use(null); // a key of its own, made with its first copy
      return finish(r);
    }
    if (pick?.kind === 'keep') {
      const r = await activate({ branch: 'new' });
      forgetKey();
      return finish(r);
    }
    throw new SetupError('Choose what to open on this PC.', 'اختار إيه اللي يتفتح على الجهاز ده.');
  });

  return { signIn, choose, local, cancel: () => { login = null; } };
};
module.exports.makeTemplate = makeTemplate;
