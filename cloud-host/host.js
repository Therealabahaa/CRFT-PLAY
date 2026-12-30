'use strict';
/* ☁️🖥 crft host — runs each lounge's cloud copy as the full crft Play app (the "twin", twin.js), so the owner can use it from
   anywhere, even with the lounge PC off. It runs on crft's server (a VPS) behind Caddy (HTTPS), at play.crft.live.

   - The lounge PC hands over its cloud key once (POST /host/api/register, signed with its crft account; crft.live confirms the PC owns that copy).
     The keys are kept here, so this server can open the copies (the owner chose this: like any cloud system, crft's server can read them).
   - The owner opens /open/<copy>#w=<write token> (the link in crft.live/owner and on the lounge PC). The token proves they hold the key; a
     cookie then ties this browser to that lounge, and they sign in with their own crft Play password as at the lounge.
   - The twin is started on demand from the latest copy on crft.live and stopped after 20 idle minutes. Selling is refused there.
   - Each change made in the twin (journal) is locked and sent through crft.live's change queue; the lounge PC applies it (or refuses it if the
     same rows changed at the lounge) and answers. When everything is answered and the lounge PC has sent a newer copy, the twin starts again
     from it: the lounge PC's data always wins.

   A lounge can also keep its MAIN copy here (mains.js): then it runs all the time, tablets sell on it with a link, and the lounge's PC is a till of it.

   env: HOST_URL (https://play.crft.live, what the links say), HOST_PORT (8090), HOST_ADDR (127.0.0.1), HOST_DATA (./host-data), CRFT_CLOUD_URL (https://crft.live), HOST_SECURE ('1' behind HTTPS) */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const vault = require('../cloud-vault.js');
const { APP_VERSION } = require('../twin.js');

const APP_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.HOST_PORT) || 8090, ADDR = process.env.HOST_ADDR || '127.0.0.1';
const DATA = path.resolve(process.env.HOST_DATA || path.join(__dirname, 'host-data'));
const CRFT = () => (process.env.CRFT_CLOUD_URL || 'https://crft.live').replace(/\/+$/, '');
const SECURE = process.env.HOST_SECURE === '1';
const IDLE = Number(process.env.HOST_IDLE_MS) || 20 * 60 * 1000, LOOP = Number(process.env.HOST_LOOP_MS) || 20 * 1000;
const log = (...a) => console.log(new Date().toISOString(), ...a);

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(path.join(DATA, 'host.db'));
db.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS lounges (vault TEXT PRIMARY KEY, key TEXT NOT NULL, account INTEGER, machine TEXT, cafe_name TEXT NOT NULL DEFAULT '',
    copy_at INTEGER, pc_seen_at INTEGER, plan TEXT, plan_type TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS forgotten (vault TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, vault TEXT NOT NULL, created_at INTEGER NOT NULL, last_at INTEGER NOT NULL);`);
try { fs.chmodSync(path.join(DATA, 'host.db'), 0o600); } catch { /* Windows */ }

const keyOf = c => Buffer.from(c.key, 'base64url');
const loungeDir = v => path.join(DATA, 'lounges', v);
const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const readBody = req => new Promise((ok, no) => { const p = []; let n = 0; req.on('data', d => { n += d.length; if (n > 1e6) { no(new Error('too big')); req.destroy(); } else p.push(d); }); req.on('end', () => ok(Buffer.concat(p))); req.on('error', no); });
const cookieOf = req => Object.fromEntries(String(req.headers.cookie || '').split(';').map(x => x.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, v.join('=')]));
const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ---------- the twins ----------
const twins = new Map(); // vault → { proc, port, last, base, starting }
class HostError extends Error { constructor(code, en, ar) { super(en); this.code = code; this.ar = ar; } }

function journalOf(v) {
  const f = path.join(loungeDir(v), 'journal.db');
  if (!fs.existsSync(f)) return null;
  const j = new DatabaseSync(f);
  j.exec('PRAGMA busy_timeout = 5000');
  return j;
}
const waiting = v => { const j = journalOf(v); if (!j) return 0; try { return j.prepare("SELECT COUNT(*) n FROM changes WHERE state != 'done'").get().n; } catch { return 0; } finally { j.close(); } };

// the latest copy from crft.live, unlocked, as the twin's database (the twin's own sign-ins are kept, so the owner stays signed in)
async function loadCopy(c) {
  const r = await vault.request('GET', `${CRFT()}/api/cloud/vault/${c.vault}`, { timeout: 120000 });
  if (r.status === 404) { forget(c.vault).catch(() => {}); throw new HostError(404, 'This lounge has no cloud copy any more (it was switched off at the lounge).', 'المحل ده مبقاش له نسخة سحابية (اتقفلت من جهاز المحل).'); }
  if (r.status !== 200) throw new HostError(502, 'crft.live could not be reached. Try again in a minute.', 'مقدرناش نوصل لـ crft.live. جرّب تاني بعد دقيقة.');
  const { meta, db: bytes } = vault.open(keyOf(c), r.body);
  if (meta.app !== APP_VERSION) throw new HostError(409, `The lounge PC has crft Play ${meta.app || 'an older version'}; the cloud runs ${APP_VERSION}. Update the lounge PC (it updates by itself when it is on), then open this again.`,
    `جهاز المحل عليه نسخة ${meta.app || 'أقدم'} والسحابة عليها ${APP_VERSION}. حدّث جهاز المحل (بيتحدّث لوحده لما يشتغل) وافتح تاني.`);
  const dir = path.join(loungeDir(c.vault), 'data'), file = path.join(dir, 'play.db'), old = path.join(dir, 'kur-before.db');
  fs.mkdirSync(dir, { recursive: true });
  for (const s of ['', '-wal', '-shm']) fs.rmSync(old + s, { force: true });
  if (fs.existsSync(file)) for (const s of ['', '-wal']) if (fs.existsSync(file + s)) fs.renameSync(file + s, old + s); // the WAL holds the twin's latest sign-ins
  fs.rmSync(file + '-shm', { force: true });
  fs.writeFileSync(file, bytes);
  if (fs.existsSync(old)) {
    try { const d = new DatabaseSync(file); d.exec(`ATTACH '${old.replace(/'/g, "''")}' AS o; INSERT OR IGNORE INTO sessions SELECT * FROM o.sessions; DETACH o;`); d.close(); } catch { /* an older layout: sign in again */ }
    for (const s of ['', '-wal', '-shm']) fs.rmSync(old + s, { force: true });
  }
  const copyAt = Date.parse(r.headers?.['x-crft-uploaded'] || '') || Date.now(); // crft.live's own clock, like copy_at in the queue answer (never the lounge PC's)
  db.prepare('UPDATE lounges SET cafe_name = ?, copy_at = ?, plan = ?, plan_type = ?, updated_at = ? WHERE vault = ?').run(String(meta.cafe_name || ''), copyAt, meta.plan || null, meta.plan_type || null, Date.now(), c.vault);
  return { meta, copyAt };
}

const freePort = () => new Promise((ok, no) => { const s = require('node:net').createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); s.on('error', no); });

const mains = require('./mains')({ db, DATA, APP_DIR, APP_VERSION, CRFT, PORT, PUBLIC: (process.env.HOST_URL || 'https://play.crft.live').replace(/\/+$/, ''), freePort, request: vault.request, vaultId: vault.vaultId, log, HostError });
const startLounge = require('./start')({ db, CRFT, APP_VERSION, mains, HostError, log }); // 📱 a lounge with no PC
const START_PAGE = fs.readFileSync(path.join(__dirname, 'start.html'));
// the lounge opened from here: its main copy when that is here, otherwise the copy of its PC
const opened = c => (mains.has(c.vault) ? mains.ensure(c.vault) : ensureTwin(c));

async function startTwin(c, { fresh = false } = {}) {
  const dir = loungeDir(c.vault), data = path.join(dir, 'data');
  let meta = null;
  if (fresh || !fs.existsSync(path.join(data, 'play.db')) || !waiting(c.vault)) ({ meta } = await loadCopy(c));
  else meta = { plan: c.plan, plan_type: c.plan_type };
  fs.mkdirSync(path.join(dir, 'home'), { recursive: true });
  const copyAt = db.prepare('SELECT copy_at FROM lounges WHERE vault = ?').get(c.vault)?.copy_at || 0; // which of the lounge's copies this one runs on
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(APP_DIR, 'server.js')], {
    cwd: APP_DIR, stdio: ['pipe', 'pipe', 'pipe'], // the twin stops when this server does (its stdin closes)
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, TZ: meta?.tz || process.env.TZ,
      PORT: String(port), KUR_DATA: data, KUR_TWIN: '1', KUR_TWIN_PARENT: '1', KUR_TWIN_JOURNAL: path.join(dir, 'journal.db'), KUR_TWIN_BASE: String(copyAt), KUR_NO_CLOUD: '1', KUR_NO_TG_BOT: '1', KUR_LAN: '',
      LOCALAPPDATA: path.join(dir, 'home'), ...(meta?.plan ? { KUR_PLAN: meta.plan } : {}), ...(meta?.plan_type ? { KUR_PLAN_TYPE: meta.plan_type } : {}) } });
  let out = '';
  proc.stdout.on('data', d => { out = (out + d).slice(-4000); }); proc.stderr.on('data', d => { out = (out + d).slice(-4000); });
  for (let i = 0; i < 150 && !out.includes('is running') && proc.exitCode === null; i++) await new Promise(r => setTimeout(r, 100));
  if (!out.includes('is running')) { proc.kill(); log('twin did not start', c.vault.slice(0, 8), out); throw new HostError(500, 'The cloud copy could not start. crft has been told.', 'النسخة السحابية مقدرتش تشتغل. crft اتبلغت.'); }
  proc.on('exit', () => { const t = twins.get(c.vault); if (t?.proc === proc) twins.delete(c.vault); });
  const t = { proc, port, last: Date.now(), base: copyAt };
  twins.set(c.vault, t);
  log('twin up', c.vault.slice(0, 8), 'port', port);
  return t;
}
async function ensureTwin(c) {
  const t = twins.get(c.vault);
  if (t?.port) { t.last = Date.now(); return t; }
  if (t?.starting) return t.starting;
  const starting = startTwin(c).finally(() => { const x = twins.get(c.vault); if (x?.starting === starting) twins.delete(c.vault); });
  twins.set(c.vault, { starting });
  return starting;
}
async function stopTwin(v) {
  await twins.get(v)?.starting?.catch(() => {}); // one that is just starting is stopped too
  const t = twins.get(v); if (!t?.proc) return;
  twins.delete(v);
  const done = new Promise(r => t.proc.once('exit', r));
  t.proc.kill(); await Promise.race([done, new Promise(r => setTimeout(r, 5000))]);
}
async function forget(v) { // the lounge switched its cloud copy off, or the owner removed the branch
  if (mains.has(v)) return; // the main copy is the lounge itself: only the lounge can end it
  db.prepare('DELETE FROM sessions WHERE vault = ?').run(v);
  db.prepare('DELETE FROM lounges WHERE vault = ?').run(v);
  db.prepare('INSERT OR IGNORE INTO forgotten VALUES (?)').run(v);
  await stopTwin(v);
  sweep();
}
// the files of a lounge that was forgotten. When one is still in use (its last changes were just being sent) they go the next time.
function sweep() {
  for (const { vault: v } of db.prepare('SELECT vault FROM forgotten').all()) {
    if (twins.has(v)) continue;
    if (!db.prepare('SELECT 1 FROM lounges WHERE vault = ?').get(v)) { // (it may have come back since)
      try { fs.rmSync(loungeDir(v), { recursive: true, force: true }); } catch (e) { log('files still in use', v.slice(0, 8), e.code); continue; }
    }
    db.prepare('DELETE FROM forgotten WHERE vault = ?').run(v);
  }
}

// ---------- changes: twin → crft.live queue → lounge PC → answer ----------
async function syncLounge(c) {
  const j = journalOf(c.vault);
  const k = keyOf(c), q = `${CRFT()}/api/cloud/vault/${c.vault}/queue`, headers = { 'X-Crft-Write': vault.writeToken(k) };
  let refused = false;
  try {
    if (j) for (const row of j.prepare("SELECT * FROM changes WHERE state = 'new' ORDER BY id").all()) {
      const body = vault.sealJson(k, { op: 'changeset', data: Buffer.from(row.data).toString('base64'), app: row.app, label_en: row.label_en, label_ar: row.label_ar,
        user_name: row.user_name, path: row.path, body: row.body || undefined, base: row.base || '', made_at: row.created_at.replace(' ', 'T') + 'Z', name: row.label_en });
      const r = await vault.request('POST', q, { body, headers, timeout: 30000 });
      if (r.status !== 200) { log('queue refused a change', c.vault.slice(0, 8), r.status, r.body.toString().slice(0, 200)); break; }
      j.prepare("UPDATE changes SET state = 'sent', qid = ? WHERE id = ?").run(JSON.parse(r.body.toString()).id, row.id);
    }
    const r = await vault.request('GET', q, { headers, timeout: 30000 });
    if (r.status !== 200) return;
    const ans = JSON.parse(r.body.toString());
    db.prepare('UPDATE lounges SET pc_seen_at = ? WHERE vault = ?').run(ans.pc_seen_at || null, c.vault);
    if (j) for (const row of j.prepare("SELECT id, qid FROM changes WHERE state = 'sent'").all()) {
      const it = (ans.changes || []).find(x => x.id === row.qid);
      if (!it || it.state !== 'done' || !it.result) continue;
      let res; try { res = vault.openJson(k, Buffer.from(it.result, 'base64')); } catch { res = { ok: false, message_en: 'The answer could not be read', message_ar: 'الرد مش مقروء' }; }
      if (!res.ok) refused = true;
      j.prepare("UPDATE changes SET state = 'done', result = ? WHERE id = ?").run(JSON.stringify(res), row.id);
    }
    // everything answered and the lounge PC sent a newer copy (it does right after applying): start again from it — the lounge's data wins
    const t = twins.get(c.vault);
    if (t?.port && !waiting(c.vault) && ((ans.copy_at || 0) > t.base || refused)) {
      log('twin reloads from the newer copy', c.vault.slice(0, 8));
      await stopTwin(c.vault);
      await ensureTwin(db.prepare('SELECT * FROM lounges WHERE vault = ?').get(c.vault)).catch(e => log('reload failed', e.message));
    }
  } finally { j?.close(); }
}
let looping = false;
async function loop() {
  if (looping) return; looping = true;
  try {
    sweep();
    for (const [v, t] of twins) if (t.port && Date.now() - t.last > IDLE) { log('twin idle, stopped', v.slice(0, 8)); await stopTwin(v); }
    for (const c of db.prepare('SELECT * FROM lounges').all()) if (!mains.has(c.vault)) if (twins.get(c.vault)?.port || waiting(c.vault)) await syncLounge(c).catch(e => log('sync', c.vault.slice(0, 8), e.message));
  } finally { looping = false; }
}
setInterval(loop, LOOP).unref();
setInterval(() => mains.keep(), Number(process.env.HOST_KEEP_MS) || 15 * 1000).unref();
setInterval(() => { mains.renew(); mains.tidy(); }, Number(process.env.HOST_RENEW_MS) || 60 * 60 * 1000).unref();
// twice a day: a branch whose copy is gone from crft.live (switched off at the lounge, removed by the owner) leaves nothing here, its key included
async function clean() {
  for (const c of db.prepare('SELECT * FROM lounges').all()) {
    const r = await vault.request('GET', `${CRFT()}/api/cloud/vault/${c.vault}/queue?state=pending`, { headers: { 'X-Crft-Write': vault.writeToken(keyOf(c)) }, timeout: 30000 }).catch(() => null);
    let gone = false; try { gone = r?.status === 404 && JSON.parse(r.body.toString()).ok === false; } catch { /* not crft.live's own answer */ }
    if (gone) { log('its copy is gone, forgotten', c.vault.slice(0, 8)); await forget(c.vault); }
  }
}
setInterval(() => clean().catch(e => log('clean', e.message)), Number(process.env.HOST_CLEAN_MS) || 12 * 60 * 60 * 1000).unref();

// ---------- the pages and the proxy ----------
const OPEN_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>crft</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}p{max-width:420px;padding:0 16px;line-height:1.6}</style></head>
<body><p id="m">…</p><script src="/host/open.js"></script></body></html>`;
const OPEN_JS = `(async () => {
  const m = document.getElementById('m'), ar = (navigator.language || '').startsWith('ar');
  m.textContent = ar ? 'بنفتح نسخة المحل السحابية… (أول مرة ممكن تاخد شوية ثواني)' : 'Opening the lounge’s cloud copy… (the first time takes a few seconds)';
  const w = new URLSearchParams(location.hash.slice(1)).get('w') || '', v = location.pathname.split('/')[2] || '';
  history.replaceState(null, '', location.pathname);
  try {
    const r = await fetch('/host/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vault: v, w }) });
    const j = await r.json();
    if (!r.ok) throw new Error(ar ? (j.error_ar || j.error) : j.error);
    location.replace('/');
  } catch (e) { m.textContent = e.message || 'Error'; }
})();`;
const TABLET_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>crft</title>
<style>*{box-sizing:border-box}body{font:16px/1.6 system-ui,sans-serif;background:#0e0e0e;color:#f4f4f2;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px 16px}main{width:100%;max-width:400px}
h1{font-size:24px;line-height:1.3;margin:0 0 6px}p{margin:0 0 18px;color:#aaa9a4}[hidden]{display:none!important}label{display:block;font-size:14px;color:#c9c8c3;margin:0 0 16px}
input{display:block;width:100%;margin-top:6px;font:inherit;color:inherit;background:#181817;border:1px solid #3a3a37;border-radius:12px;padding:13px 14px;min-height:50px}
#pin{font-size:24px;letter-spacing:8px;text-align:center}input:focus-visible,button:focus-visible{outline:2px solid #ffb257;outline-offset:2px}
button{width:100%;font:600 16px system-ui;padding:14px 18px;min-height:50px;border:0;border-radius:12px;background:#f4f4f2;color:#111;cursor:pointer}button:disabled{opacity:.5}#e{color:#ff9a8a}#e:empty{display:none}</style></head>
<body><main><form id="f"><h1 id="h"></h1><p id="m"></p><label><span id="ln"></span><input id="name" maxlength="40" required autocomplete="off"></label>
<label><span id="lp"></span><input id="pin" dir="ltr" inputmode="numeric" pattern="[0-9 ]{6,8}" maxlength="8" required autocomplete="one-time-code"></label><p id="e" role="alert"></p><button id="b"></button></form></main><script src="/host/tablet.js"></script></body></html>`;
const TABLET_JS = `(() => {
  const $ = (id) => document.getElementById(id), b = $('b'), ar = (navigator.language || '').startsWith('ar');
  document.documentElement.lang = ar ? 'ar' : 'en'; if (ar) document.documentElement.dir = 'rtl';
  $('h').textContent = ar ? 'وصّل الجهاز ده بالمحل' : 'Link this device to the lounge';
  $('m').textContent = ar ? 'مرة واحدة بس. بعدها المحل هيفتكر الجهاز ده.' : 'Only once. The lounge remembers this device after that.';
  $('ln').textContent = ar ? 'اسم الجهاز' : 'Name of this device'; $('name').placeholder = ar ? 'مثلا: تابلت الكاشير' : 'e.g. Counter tablet';
  $('lp').textContent = ar ? 'الرقم السري اللي ظاهر عند المالك' : 'The PIN on the owner’s screen';
  if (location.hash === '#same') { $('name').required = false; $('name').parentNode.hidden = true; $('m').textContent = ar ? 'هياخد مكان الجهاز القديم، بنفس اسمه وشغله.' : 'It takes the place of the old device, with the same name and job.'; }
  b.textContent = ar ? 'وصّل' : 'Link'; $(location.hash === '#same' ? 'pin' : 'name').focus();
  $('f').onsubmit = async (e) => {
    e.preventDefault(); b.disabled = true; $('e').textContent = '';
    try {
      const r = await fetch('/host/api/tablet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: location.pathname.split('/')[2] || '', name: $('name').value, pin: $('pin').value, touch: navigator.maxTouchPoints > 1 }) });
      const j = await r.json(); if (!r.ok) throw new Error(ar ? (j.error_ar || j.error) : j.error);
      location.replace('/');
    } catch (x) { $('e').textContent = x.message || 'Error'; b.disabled = false; }
  };
})();`;
function sessionOf(req) {
  const sid = cookieOf(req).crft_host;
  if (!sid || !/^[0-9a-f]{64}$/.test(sid)) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid);
  if (!s) return null;
  if (Date.now() - s.last_at > 60000) db.prepare('UPDATE sessions SET last_at = ? WHERE id = ?').run(Date.now(), sid);
  return db.prepare('SELECT * FROM lounges WHERE vault = ?').get(s.vault) || null;
}

// does this PC (its crft account's token) own that copy? crft.live says so. Answers and returns null when it does not.
// max: only for a lounge in the Max plan (a lounge already here may always join or leave).
async function owns(res, token, b, { max = true } = {}) {
  const k = Buffer.from(String(b.key || ''), 'base64url');
  if (k.length !== 32 || vault.vaultId(k) !== b.vault) { send(res, 400, { error: 'That key does not match the copy' }); return null; }
  const r = await vault.request('GET', `${CRFT()}/api/cloud/vault/${b.vault}/owner`, { token, timeout: 20000 }).catch(() => ({ status: 502, body: Buffer.from('{}') }));
  if (r.status !== 200) { let e = {}; try { e = JSON.parse(r.body.toString()); } catch { /* */ } send(res, r.status === 404 ? 409 : r.status, { error: e.error || 'crft.live did not confirm this PC owns the copy' }); return null; }
  const who = JSON.parse(r.body.toString()), now = Date.now();
  if (max && who.plan !== 'max') { send(res, 403, { error: 'Running from the crft server is in the Max plan. Ask crft to upgrade.', error_ar: 'التشغيل من سيرفر crft في باقة Max. اطلب من crft ترقية.' }); return null; }
  db.prepare(`INSERT INTO lounges (vault, key, account, machine, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(vault) DO UPDATE SET key = excluded.key, account = excluded.account, machine = excluded.machine, updated_at = excluded.updated_at`).run(b.vault, k.toString('base64url'), who.account, who.machine, now, now);
  return who;
}
const bearer = req => String(req.headers.authorization || '').replace(/^Bearer /, '');

// ☁️ the lounge's main copy: moving here, another PC joining, going back, and the tablets' links
async function mainApi(req, res, url) {
  const what = url.pathname.slice('/host/api/main/'.length), refuse = e => send(res, e.code || 500, { error: e.message, error_ar: e.ar || e.message });
  if ((what === 'begin' || what === 'join') && req.method === 'POST') {
    let b; try { b = JSON.parse(Buffer.from(String(req.headers['x-crft-lounge'] || ''), 'base64').toString()); } catch { return send(res, 400, { error: 'Bad request' }); }
    if (!(await owns(res, bearer(req), b, { max: what === 'begin' }))) return;
    if (what === 'join') {
      if (!mains.has(b.vault)) return send(res, 404, { error: 'This lounge does not run from the crft server.' });
      try { return send(res, 200, { ok: true, token: await mains.join(b.vault, { machine: b.machine, token: bearer(req) }) }); } catch (e) { return refuse(e); }
    }
    if (b.app !== APP_VERSION) return send(res, 409, { error: `The crft server runs version ${APP_VERSION} and this PC has ${b.app}. Update this PC first.`, error_ar: `سيرفر crft عليه نسخة ${APP_VERSION} والجهاز ده عليه ${b.app}. حدّث الجهاز الأول.` });
    try {
      const token = await mains.begin(req, b.vault, { machine: b.machine, tz: b.tz, token: bearer(req) });
      await stopTwin(b.vault);
      log('the main copy of', b.vault.slice(0, 8), 'is here now');
      return send(res, 200, { ok: true, token });
    } catch (e) { return refuse(e); }
  }
  if (what === 'closing' || what === 'end') { // its PC takes the main copy back: nobody else may sell from here on, then it goes
    const t = mains.till(req); if (!t || req.method !== 'POST') return send(res, 403, { error: 'Not allowed' });
    if (what === 'closing') { mains.closing.add(t.vault); setTimeout(() => mains.closing.delete(t.vault), 5 * 60 * 1000).unref(); return send(res, 200, { ok: true }); }
    try { await mains.end(t.vault); log('the main copy of', t.vault.slice(0, 8), 'went back to its PC'); return send(res, 200, { ok: true }); } catch (e) { return refuse(e); }
  }
  if (what === 'tablets') {
    const v = mains.bySecret(req.headers['x-crft-main']); if (!v) return send(res, 403, { error: 'Not allowed' });
    if (req.method === 'GET') return send(res, 200, { tablets: mains.tablets.list(v) });
    if (req.method === 'DELETE') return send(res, 200, { ok: mains.tablets.remove(v, url.searchParams.get('id')) });
    let b; try { b = JSON.parse((await readBody(req)).toString() || '{}'); } catch { return send(res, 400, { error: 'Bad request' }); }
    try { return send(res, 200, req.method === 'PUT' ? { ok: mains.tablets.change(v, url.searchParams.get('id'), b) } : mains.tablets.link(v, b)); } catch (e) { if (!e.ar) throw e; return refuse(e); }
  }
  return send(res, 404, { error: 'Not found' });
}

const strict = (name, value, path, age) => `${name}=${value}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${value ? age : 0}${SECURE ? '; Secure' : ''}`;
const passCookie = pass => strict('crft_pass', pass, '/host/api/start', 1800), askCookie = v => strict('crft_ask', v, '/start', 120);
// The page to open or start a lounge. A browser asks crft.live first whether its owner is signed in there; back with a code, or with in=no.
async function startPage(req, res, url) {
  const go = (to, cookies) => { res.writeHead(303, { Location: to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Set-Cookie': cookies }); res.end(); };
  const code = url.pathname === '/start' && url.searchParams.get('code');
  if (code) {
    const pass = await startLounge.take(cookieOf(req).crft_ask || '', code).catch(() => '');
    return go('/start?in=' + (pass ? 'yes' : 'no'), [askCookie(''), passCookie(pass)]);
  }
  if (req.method === 'GET' && !url.searchParams.has('in') && /text\/html/.test(req.headers.accept || '')) { const { verifier, to } = startLounge.hand(); return go(to, [askCookie(verifier)]); }
  return send(res, 200, START_PAGE, 'text/html; charset=utf-8', { 'Referrer-Policy': 'no-referrer' });
}
// what a device is, as its browser says, so the owner recognises it in the list
function deviceOf(req, touch) {
  const ua = String(req.headers['user-agent'] || ''), has = re => re.test(ua);
  const what = has(/iPad/) || (touch === true && has(/Macintosh/)) ? 'iPad' : has(/iPhone/) ? 'iPhone' : has(/Android/) ? (has(/Mobile/) ? 'Android phone' : 'Android tablet') : has(/Windows/) ? 'Windows PC' : has(/Macintosh/) ? 'Mac' : has(/Linux|CrOS/) ? 'Linux PC' : '';
  const by = has(/Edg/) ? 'Edge' : has(/SamsungBrowser/) ? 'Samsung Internet' : has(/OPR\//) ? 'Opera' : has(/Firefox|FxiOS/) ? 'Firefox' : has(/Chrome|CriOS/) ? 'Chrome' : has(/Safari/) ? 'Safari' : '';
  return what && by ? what + ' · ' + by : what;
}
const tabletCookie = sid => ({ 'Set-Cookie': `crft_host=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${365 * 86400}${SECURE ? '; Secure' : ''}` });
async function api(req, res, url) {
  if (url.pathname.startsWith('/host/api/main/')) return mainApi(req, res, url);
  if (url.pathname === '/host/api/tablet' && req.method === 'POST') { // a tablet opened its link and typed the PIN
    let b; try { b = JSON.parse((await readBody(req)).toString()); } catch { return send(res, 400, { error: 'Bad request' }); }
    try { return send(res, 200, { ok: true }, undefined, tabletCookie(mains.tablets.connect({ ...b, device: deviceOf(req, b?.touch), sid: cookieOf(req).crft_host }))); }
    catch (e) { if (!e.ar) throw e; return send(res, e.code, { error: e.message, error_ar: e.ar }); }
  }
  if (url.pathname.startsWith('/host/api/start/') && req.method === 'POST') { // the page at /start
    let b; try { b = JSON.parse((await readBody(req)).toString()); } catch { return send(res, 400, { error: 'Bad request' }); }
    const ip = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress; // Caddy adds the last one
    try {
      const pass = cookieOf(req).crft_pass, a = await startLounge.call(url.pathname.slice('/host/api/start/'.length), ip, { ...b, from: deviceOf(req, b?.touch), sid: cookieOf(req).crft_host }, pass);
      if (!a) return send(res, 404, { error: 'Not found' });
      const { session, ...rest } = a;
      return send(res, 200, { ok: true, ...rest }, undefined, session ? { 'Set-Cookie': [tabletCookie(session)['Set-Cookie'], ...(pass ? [passCookie('')] : [])] } : {});
    } catch (e) { if (!e.ar) log('start', e.stack || e); return send(res, Number(e.code) || 500, { error: e.ar ? e.message : 'That did not work. Try again.', error_ar: e.ar || 'منفعش. جرّب تاني.' }); }
  }
  if (url.pathname === '/host/api/register' && req.method === 'POST') { // the lounge PC hands over its key
    let b; try { b = JSON.parse((await readBody(req)).toString()); } catch { return send(res, 400, { error: 'Bad request' }); }
    const who = await owns(res, bearer(req), b); if (!who) return;
    log('registered', b.vault.slice(0, 8), 'account', who.account);
    return send(res, 200, { ok: true });
  }
  if (url.pathname === '/host/api/session' && req.method === 'POST') { // the owner's link: the write token proves they hold the key
    let b; try { b = JSON.parse((await readBody(req)).toString()); } catch { return send(res, 400, { error: 'Bad request' }); }
    const c = /^[0-9a-f]{64}$/.test(b.vault || '') ? db.prepare('SELECT * FROM lounges WHERE vault = ?').get(b.vault) : null;
    if (!c || !sameText(b.w, vault.writeToken(keyOf(c)))) return send(res, 403, { error: 'This link does not open a lounge. Take the link again from crft.live/owner or the lounge PC.', error_ar: 'اللينك ده مش بيفتح محل. خد اللينك تاني من crft.live/owner أو من جهاز المحل.' });
    try { await opened(c); } catch (e) { return send(res, e.code || 500, { error: e.message, error_ar: e.ar || e.message }); }
    const sid = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions (id, vault, created_at, last_at) VALUES (?, ?, ?, ?)').run(sid, c.vault, Date.now(), Date.now());
    return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': `crft_host=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${SECURE ? '; Secure' : ''}` });
  }
  if (url.pathname === '/host/api/status' && req.method === 'GET') { // the banner at the top of the cloud copy
    const c = sessionOf(req); if (!c) return send(res, 401, { error: 'Open the lounge from its link' });
    const j = journalOf(c.vault);
    let recent = [];
    try { recent = j ? j.prepare('SELECT id, created_at, user_name, label_en, label_ar, state, result FROM changes ORDER BY id DESC LIMIT 15').all().map(r => ({ ...r, result: r.result ? JSON.parse(r.result) : null })) : []; } finally { j?.close(); }
    return send(res, 200, { cafe_name: c.cafe_name, copy_at: c.copy_at, pc_seen_at: c.pc_seen_at, now: Date.now(), waiting: recent.filter(r => r.state !== 'done').length, recent, app: APP_VERSION });
  }
  if (url.pathname === '/host/api/leave') { return send(res, 200, { ok: true }, undefined, { 'Set-Cookie': `crft_host=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${SECURE ? '; Secure' : ''}` }); }
  return send(res, 404, { error: 'Not found' });
}

function proxy(req, res, t, more = {}, cookie = null) {
  const headers = { ...req.headers, host: `127.0.0.1:${t.port}` };
  for (const h of ['cookie', 'x-forwarded-for', 'x-real-ip', 'x-crft-guest', 'x-crft-remote-link', 'x-crft-device', 'x-crft-tablet', 'x-crft-job', 'x-test-remote']) delete headers[h]; // the app's own markers never come from outside
  delete headers['x-crft-till']; delete headers['x-crft-main']; Object.assign(headers, more);
  const p = http.request({ host: '127.0.0.1', port: t.port, method: req.method, path: req.url, headers }, r => {
    res.writeHead(r.statusCode, cookie ? { ...r.headers, ...cookie } : r.headers); r.pipe(res);
  });
  p.on('error', () => { if (!res.headersSent) send(res, 502, { error: 'The cloud copy is restarting — try again in a moment', error_ar: 'النسخة السحابية بتعيد التشغيل — جرّب تاني بعد لحظة' }); else res.end(); });
  req.pipe(p); res.on('close', () => p.destroy()); // e.g. a tablet closed its page: its line for news closes too
  t.last = Date.now();
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://host');
    if (url.pathname.startsWith('/host/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/till/')) { // the lounge's PC, a till of the main copy here
      if (/^\/till\/(first|owner|door|linked)\b/.test(url.pathname)) return send(res, 404, { error: 'Not found' }); // only start.js asks these
      const t = mains.till(req);
      if (!t) return send(res, 403, { error: 'This lounge does not run from the crft server any more.', removed: true });
      const m = await mains.ensure(t.vault).catch(e => { send(res, e.code || 503, { error: e.message }); return null; });
      if (m) proxy(req, res, m, { 'x-crft-till': m.secret });
      return;
    }
    if (url.pathname.startsWith('/t/')) return send(res, 200, TABLET_PAGE, 'text/html; charset=utf-8', { 'Referrer-Policy': 'no-referrer' });
    if (url.pathname === '/host/tablet.js') return send(res, 200, TABLET_JS, 'text/javascript; charset=utf-8');
    if (url.pathname === '/host/open.js') return send(res, 200, OPEN_JS, 'text/javascript; charset=utf-8');
    if (url.pathname === '/start') return await startPage(req, res, url);
    if (url.pathname.startsWith('/open/')) return send(res, 200, OPEN_PAGE, 'text/html; charset=utf-8', { 'Referrer-Policy': 'no-referrer' });
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, app: APP_VERSION, twins: [...twins.values()].filter(t => t.port).length, mains: mains.running.size });
    const c = sessionOf(req);
    if (!c) return url.pathname.startsWith('/api/') ? send(res, 401, { error: 'Open the lounge from its link' }) : await startPage(req, res, url);
    if (mains.has(c.vault)) {
      const stop = mains.closing.has(c.vault) ? ['The lounge is moving back to its PC. Use the lounge PC.', 'المحل بيرجع لجهازه. استخدم جهاز المحل.'] : !mains.max(c.vault) ? (mains.noPc(c.vault) ? ['A lounge with no PC is in the Max plan. Ask crft to upgrade: everything in it is kept.', 'المحل من غير جهاز في باقة Max. اطلب من crft ترقية: كل اللي فيه محفوظ.'] : ['Selling from tablets is in the Max plan. Use the lounge PC.', 'البيع من التابلت في باقة Max. استخدم جهاز المحل.']) : mains.refused(c.vault) ? ['The crft subscription of this lounge has ended. Ask crft to renew it.', 'اشتراك المحل في crft خلص. اطلب من crft يجدده.'] : null;
      if (stop) return url.pathname.startsWith('/api/') ? send(res, 403, { error: stop[0], error_ar: stop[1] }) : send(res, 200, `<!DOCTYPE html><meta charset="utf-8"><p style="font-family:system-ui;padding:24px">${stop[0]}<br><br>${stop[1]}</p>`, 'text/html; charset=utf-8');
    }
    let t; try { t = await opened(c); } catch (e) { return send(res, e.code || 500, url.pathname.startsWith('/api/') ? { error: e.message } : `<p style="font-family:system-ui;padding:24px">${e.message}<br><br>${e.ar || ''}</p>`, url.pathname.startsWith('/api/') ? undefined : 'text/html; charset=utf-8'); }
    const sid = cookieOf(req).crft_host, tablet = mains.tablets.known(sid), again = url.pathname === '/' && tablet ? tabletCookie(sid) : null; // a linked device in use stays remembered
    proxy(req, res, t, mains.has(c.vault) ? { 'x-crft-remote-link': '1', ...(tablet ? { 'x-crft-tablet': String(tablet.id), 'x-crft-job': tablet.job } : {}) } : {}, again); // like the owner's link from home: this is not the lounge's own PC
  } catch (e) { log('error', e.stack || e); if (!res.headersSent) send(res, 500, { error: 'Server error' }); else res.end(); }
});
server.listen(PORT, ADDR, () => log(`crft host (app ${APP_VERSION}) on http://${ADDR}:${PORT}, data in ${DATA}`));
mains.keep();
const bye = async () => { await mains.stopAll(); for (const v of [...twins.keys()]) await stopTwin(v); process.exit(0); };
process.on('SIGINT', bye); process.on('SIGTERM', bye);
module.exports = { server, loop, clean, twins, mains };
