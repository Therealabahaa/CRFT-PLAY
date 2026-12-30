'use strict';
// ☁️ Cloud copy: the lounge's data, locked on this PC, kept with its crft account on crft.live — so signing in on another PC brings the lounge
// back, the owner can look at it when this PC is off, and an account with several branches sees them side by side.
//
// What leaves this PC is one locked file: the whole database, compressed and encrypted with AES-256-GCM under a key made here
// (data\cloud.key). The key goes to crft.live too, apart from the copies and locked there (worker/branches.js), because the crft account is
// what opens the lounge on a new PC. So crft's server is able to open a copy: the owner is told before switching this on.
// With each copy go the branch's name and its days in short (backend/cloud/numbers.js), for the owner's all-branches report.
//
// When: while the setting is on and this PC is signed in to a crft account (that is what proves to crft.live which lounge is uploading),
// at most every 5 minutes when something changed, once a day even if nothing did, and when the app closes. No internet: it waits.
//
// File format (the owner's page on crft.live reads the same — CRFT/public/owner/vault.js):
//   "CRFTV1\0\0" · 12-byte IV · AES-256-GCM( u32 length of meta · meta JSON · gzip(the SQLite database) ), additional data = the vault id
//   key   = sha256("crft-vault-key|" + K)      vault = hex sha256("crft-vault-id|" + K)      K = 32 random bytes
//
// 📝 The owner's changes made on crft.live/owner while this PC is off (a price, an item off the menu, a staff account switched off) wait on
// crft.live, locked the same way ("CRFTQ1\0\0" · IV · AES-GCM(JSON), additional data = vault id + "|q"). Only a key holder can add or read
// them: they carry the write token, hex sha256("crft-vault-write|" + K), and crft.live keeps only its hash (sent with every copy). This PC
// looks every 2 minutes and at start, applies each change only if what it changes is still as the owner saw it, and answers, locked too.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const https = require('node:https');
const http = require('node:http');
const { version: APP_VERSION } = require('./package.json');

const MAGIC = Buffer.from('CRFTV1\0\0', 'latin1'), QMAGIC = Buffer.from('CRFTQ1\0\0', 'latin1');
const QUEUE_EVERY = 2 * 60 * 1000;
const EVERY = 5 * 60 * 1000, DAILY = 24 * 60 * 60 * 1000, MAX_BYTES = 90 * 1024 * 1024;

const deriveKey = k => crypto.createHash('sha256').update(Buffer.concat([Buffer.from('crft-vault-key|'), k])).digest();
const vaultId = k => crypto.createHash('sha256').update(Buffer.concat([Buffer.from('crft-vault-id|'), k])).digest('hex');
const writeToken = k => crypto.createHash('sha256').update(Buffer.concat([Buffer.from('crft-vault-write|'), k])).digest('hex');
const writeHash = k => crypto.createHash('sha256').update(writeToken(k)).digest('hex');
function sealJson(k, obj) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', deriveKey(k), iv);
  c.setAAD(Buffer.from(vaultId(k) + '|q'));
  return Buffer.concat([QMAGIC, iv, c.update(Buffer.from(JSON.stringify(obj))), c.final(), c.getAuthTag()]);
}
function openJson(k, blob) {
  if (!Buffer.isBuffer(blob) || blob.length < 8 + 12 + 16 || !blob.subarray(0, 8).equals(QMAGIC)) throw new Error('not a locked change');
  const d = createDecipher(k, blob.subarray(8, 20), blob.subarray(blob.length - 16)); d.setAAD(Buffer.from(vaultId(k) + '|q'));
  return JSON.parse(Buffer.concat([d.update(blob.subarray(20, blob.length - 16)), d.final()]).toString('utf8'));
}
function createDecipher(k, iv, tag) { const d = crypto.createDecipheriv('aes-256-gcm', deriveKey(k), iv); d.setAuthTag(tag); return d; }

function seal(k, meta, dbBytes) { return lock(k, meta, zlib.gzipSync(dbBytes, { level: 6 })); }
function lock(k, meta, packed) {
  const m = Buffer.from(JSON.stringify(meta)), len = Buffer.alloc(4); len.writeUInt32BE(m.length);
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', deriveKey(k), iv);
  c.setAAD(Buffer.from(vaultId(k)));
  const body = Buffer.concat([c.update(Buffer.concat([len, m, packed])), c.final(), c.getAuthTag()]);
  return Buffer.concat([MAGIC, iv, body]);
}
function open(k, blob) {
  if (!Buffer.isBuffer(blob) || blob.length < MAGIC.length + 12 + 16 + 4 || !blob.subarray(0, 8).equals(MAGIC)) throw new Error('That is not a crft cloud copy');
  const iv = blob.subarray(8, 20), tag = blob.subarray(blob.length - 16), d = crypto.createDecipheriv('aes-256-gcm', deriveKey(k), iv);
  d.setAAD(Buffer.from(vaultId(k))); d.setAuthTag(tag);
  let plain; try { plain = Buffer.concat([d.update(blob.subarray(20, blob.length - 16)), d.final()]); } catch { throw new Error('The key does not open this cloud copy'); }
  const n = plain.readUInt32BE(0);
  return { meta: JSON.parse(plain.subarray(4, 4 + n).toString('utf8')), db: zlib.gunzipSync(plain.subarray(4 + n)) };
}

function request(method, url, { body = null, token = '', headers: extra = {}, timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), lib = u.protocol === 'http:' ? http : https;
    const headers = { 'User-Agent': 'crft-cloud', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length } : {}), ...extra };
    const req = lib.request(u, { method, headers, timeout }, res => {
      const parts = []; let size = 0;
      res.on('data', d => { size += d.length; if (size > MAX_BYTES + 1e6) res.destroy(new Error('too big')); else parts.push(d); });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts), headers: res.headers }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(body || undefined);
  });
}
const answer = r => { try { return JSON.parse(r.body.toString('utf8')) || {}; } catch { return {}; } };
const answerError = r => { try { const j = JSON.parse(r.body.toString('utf8')); return j.error || `crft.live answered ${r.status}`; } catch { return `crft.live answered ${r.status}`; } };

const pause = () => new Promise(r => setImmediate(r));
/* cloudVault({ db, dataDir, token() -> string, on() -> bool, meta() -> object, branch() -> { name, currency }, numbers, apply(change) -> { ok, message },
   signedOut() (crft.live says this lounge was opened on another PC), log }) */
module.exports = function cloudVault({ db, dataDir, token, on, meta = () => ({}), branch = () => ({}), numbers = null, apply = null, signedOut = () => {}, log = () => {} }) {
  const base = () => (process.env.CRFT_CLOUD_URL || 'https://crft.live').replace(/\/+$/, '');
  // ☁️🖥 the crft server that runs the lounge's cloud copy as the full app (twin.js): it keeps the key, so the owner can use it with this PC off
  const hostBase = () => (process.env.CRFT_HOST_URL || 'https://play.crft.live').replace(/\/+$/, '');
  const keyFile = path.join(dataDir, 'cloud.key'), stateFile = path.join(dataDir, 'cloud-state.json'), snapFile = path.join(dataDir, 'cloud-snapshot.db');
  let state = {}; try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first time */ }
  const saveState = () => { try { fs.writeFileSync(stateFile, JSON.stringify(state)); } catch (e) { log('cloud copy: could not save its state: ' + e.message); } };
  let busy = null, seen = -1, nextTry = 0, timer = null, took = 0;

  const readKey = () => { try { const k = Buffer.from(JSON.parse(fs.readFileSync(keyFile, 'utf8')).k, 'base64url'); return k.length === 32 ? k : null; } catch { return null; } };
  function writeKey(k) { fs.writeFileSync(keyFile, JSON.stringify({ k: k.toString('base64url'), created: new Date().toISOString() })); }
  function key() { let k = readKey(); if (!k) { k = crypto.randomBytes(32); writeKey(k); } return k; }
  const readToken = () => { try { const t = String(token() || '').trim(); return t.includes('.') ? t : ''; } catch { return ''; } };
  const changes = () => { try { return db.prepare('SELECT total_changes() n').get().n; } catch { return 0; } };

  async function upload(why = '') {
    if (busy) return busy;
    busy = (async () => {
      const t = readToken();
      if (!t) throw new Error('This PC is not signed in to a crft account (Settings → crft account), so crft.live can’t tell which lounge the copy belongs to');
      const k = key(), mark = changes(), began = Date.now();
      fs.rmSync(snapFile, { force: true });
      db.exec(`VACUUM INTO '${snapFile.replace(/'/g, "''")}'`); // one complete, consistent file, while the till keeps working
      took = Date.now() - began;
      let bytes; try { bytes = fs.readFileSync(snapFile); } finally { fs.rmSync(snapFile, { force: true }); }
      const packed = await new Promise((ok, no) => zlib.gzip(bytes, { level: 6 }, (e, out) => (e ? no(e) : ok(out)))); // off the main thread: a sale never waits for it
      const blob = lock(k, { v: 1, app: 'play', at: new Date().toISOString(), ...meta() }, packed);
      if (blob.length > MAX_BYTES) throw new Error(`The data is too big for the cloud copy (${Math.round(blob.length / 1048576)} MB)`);
      const r = await request('PUT', `${base()}/api/cloud/vault/${vaultId(k)}`, { body: blob, token: t, headers: { 'X-Crft-Write-Hash': writeHash(k) } });
      if (r.status !== 200) {
        const a = answer(r);
        if (a.moved) signedOut();
        if (a.moved || a.elsewhere) nextTry = Date.now() + 60 * 60 * 1000; // another PC runs this lounge now: nothing from here may replace its copy
        throw Object.assign(new Error(answerError(r)), { ar: a.error_ar });
      }
      seen = mark;
      state = { ...state, ok: true, at: new Date().toISOString(), size: blob.length, error: '', error_ar: '', why };
      saveState();
      await registerHost(k, t);
      await share(k, t).catch(e => { state = { ...state, share_error: String(e.message || e) }; saveState(); log('branch numbers: ' + e.message); }); // the copy itself is safe; the numbers go with the next one
      return status();
    })();
    try { return await busy; }
    catch (e) { state = { ...state, ok: false, tried_at: new Date().toISOString(), error: String(e.message || e), error_ar: e.ar || '' }; saveState(); nextTry = Math.max(nextTry, Date.now() + EVERY); throw e; }
    finally { busy = null; }
  }

  // the branch's key, its name, how it stands now and the days that changed since they were last sent
  async function share(k, t) {
    const id = vaultId(k), post = async days => {
      const body = Buffer.from(JSON.stringify({ key: k.toString('base64url'), app: APP_VERSION, full: state.host === id, now: numbers?.now() || null, ...branch(), days }));
      const r = await request('POST', `${base()}/api/cloud/vault/${id}/branch`, { token: t, body, headers: { 'Content-Type': 'application/json' }, timeout: 30000 });
      if (r.status !== 200) throw new Error(answerError(r));
    };
    const today = new Date().toLocaleDateString('sv'), deep = state.days_checked !== today, sent = { ...state.days };
    let batch = [], marks = {}, posted = false;
    const send = async () => { await post(batch); posted = true; Object.assign(sent, marks); state = { ...state, days: { ...sent }, share_error: '' }; saveState(); batch = []; marks = {}; };
    for (const d of numbers?.wanted(sent, deep) || []) {
      const day = numbers.day(d), mark = crypto.createHash('sha256').update(JSON.stringify(day)).digest('base64url').slice(0, 12);
      if (sent[d] !== mark) { batch.push(day); marks[d] = mark; }
      if (batch.length >= 31) await send();
      await pause(); // a year of days the first time: sales go on between them
    }
    if (batch.length || !posted) await send();
    for (const d of Object.keys(sent).sort().slice(0, -400)) delete sent[d];
    state = { ...state, days: sent, days_checked: today }; saveState();
  }

  // once per key: hand the key to the crft server (signed with this PC's crft account), so it can open the copy as the full app
  async function registerHost(k, t) {
    const id = vaultId(k);
    if (state.host === id || process.env.CRFT_HOST_URL === 'off') return;
    try {
      const r = await request('POST', `${hostBase()}/host/api/register`, { body: Buffer.from(JSON.stringify({ vault: id, key: k.toString('base64url') })), token: t, headers: { 'Content-Type': 'application/json' }, timeout: 20000 });
      if (r.status !== 200) throw new Error(answerError(r));
      state = { ...state, host: id, host_error: '' }; saveState();
    } catch (e) { state = { ...state, host_error: String(e.message || e) }; saveState(); log('cloud copy: the crft server did not take the key yet: ' + e.message); }
  }
  function status() {
    return { on: !!on(), signed_in: !!readToken(), has_key: !!readKey(), last: state.at ? { at: state.at, size: state.size } : null,
      ok: state.ok !== false, error: state.ok === false ? state.error : '', error_ar: state.ok === false ? state.error_ar || '' : '', tried_at: state.tried_at || null, busy: !!busy, full: state.host === (readKey() && vaultId(readKey())) };
  }
  function due() {
    if (!on() || Date.now() < nextTry) return false;
    const last = state.ok && state.at ? Date.parse(state.at) : 0;
    if (Date.now() - last >= DAILY) return true;          // once a day even when nothing changed: the copy on crft.live stays fresh (and kept)
    return changes() !== seen && Date.now() - last >= Math.max(EVERY, took * 600); // a very big lounge is copied less often, so the till never feels it
  }
  // 📝 the owner's changes waiting on crft.live: each applied (or refused) here, answered, then a fresh copy goes up so the phone shows it
  let queueBusy = null, queueAt = 0;
  async function checkQueue() {
    if (queueBusy) return queueBusy;
    queueBusy = (async () => {
      const k = readKey(); if (!k || !apply || !on()) return 0;
      queueAt = Date.now();
      const q = `${base()}/api/cloud/vault/${vaultId(k)}/queue`, headers = { 'X-Crft-Write': writeToken(k) };
      const r = await request('GET', q + '?state=pending&pc=1', { headers, timeout: 20000 }); // pc=1: crft.live notes that the lounge PC is on
      if (r.status !== 200) { if (r.status !== 404) log('owner changes: ' + answerError(r)); return 0; }
      const list = JSON.parse(r.body.toString('utf8')).changes || [];
      let done = 0;
      for (const c of list) {
        // each change is made once: the answer is kept until crft.live has it, so a lost connection never adds a delivery twice
        const kept = (state.answers ||= {});
        let result = kept[c.id];
        if (result === 'started') result = { ok: false, message_en: 'The lounge PC was switched off in the middle of this change. Check whether it is there before making it again.', message_ar: 'جهاز المحل اتقفل وهو بينفّذ التغيير ده. اتأكد هو موجود ولا لأ قبل ما تعمله تاني.' };
        if (!result) {
          kept[c.id] = 'started'; saveState();
          try { result = await apply(openJson(k, Buffer.from(c.data, 'base64')), (state.bases ||= {})); }
          catch (e) { const m = String(e.message || e); result = { ok: false, message_en: m, message_ar: m }; }
        }
        kept[c.id] = result; saveState();
        const a = await request('POST', `${q}/${encodeURIComponent(c.id)}/done`, { headers, body: sealJson(k, { ...result, at: new Date().toISOString() }), timeout: 20000 });
        if (a.status !== 200) { log('owner changes: could not answer ' + c.id + ': ' + answerError(a)); continue; }
        delete kept[c.id]; saveState();
        done++;
      }
      if (done) { seen = -1; await upload('owner changes').catch(e => log('cloud copy: ' + e.message)); }
      return done;
    })();
    try { return await queueBusy; } finally { queueBusy = null; }
  }
  function tick() {
    if (due()) upload('auto').catch(e => log('cloud copy: ' + e.message));
    if (on() && apply && Date.now() - queueAt >= QUEUE_EVERY) checkQueue().catch(e => log('owner changes: ' + e.message));
  }

  return {
    start() { if (!timer) { timer = setInterval(tick, 60 * 1000); timer.unref?.(); setTimeout(tick, 20 * 1000).unref?.(); } return this; },
    stop() { clearInterval(timer); timer = null; },
    tick,
    // before the app closes: send what changed since the last copy (the caller waits a few seconds at most)
    flush() { return on() && readToken() && changes() !== seen ? upload('closing').catch(e => log('cloud copy: ' + e.message)) : Promise.resolve(); },
    uploadNow: () => upload('now'),
    checkQueue,
    status,
    // what the crft server asks for before it takes this lounge's main copy (backend/cloud/main-copy.js)
    papers() { const k = on() || state.at ? readKey() : null; return { key: k && k.toString('base64url'), vault: k && vaultId(k), token: readToken(), host: hostBase() }; },
    vault() { const k = readKey(); return k && vaultId(k); },
    // the account's branches and their numbers, asked with this PC's crft sign-in
    async ask(p) {
      const t = readToken();
      if (!t) throw new Error('This PC is not signed in to a crft account');
      let r;
      try { r = await request('GET', base() + p, { token: t, timeout: 20000 }); } catch { throw Object.assign(new Error('crft.live could not be reached. Check the internet and try again.'), { ar: 'مقدرناش نوصل لـ crft.live. اتأكد من الإنترنت وجرّب تاني.' }); }
      if (r.status !== 200) throw Object.assign(new Error(answerError(r)), { ar: answer(r).error_ar });
      return answer(r);
    },
    async forget(id) { // a branch no PC runs any more
      const r = await request('DELETE', `${base()}/api/cloud/vault/${id}`, { token: readToken(), timeout: 20000 });
      if (r.status !== 200) throw Object.assign(new Error(answerError(r)), { ar: answer(r).error_ar });
    },
    async remove() { // switched off: the copy on crft.live is deleted (the key stays here, so switching on again carries on the same branch)
      const k = readKey(), t = readToken();
      if (!k || !t) return;
      const r = await request('DELETE', `${base()}/api/cloud/vault/${vaultId(k)}`, { token: t });
      if (r.status !== 200 && r.status !== 404) throw new Error(answerError(r));
      state = {}; saveState();
    },
  };
};
module.exports.seal = seal;
module.exports.open = open;
module.exports.vaultId = vaultId;
module.exports.sealJson = sealJson;
module.exports.openJson = openJson;
module.exports.writeToken = writeToken;
module.exports.writeHash = writeHash;
module.exports.request = request;
