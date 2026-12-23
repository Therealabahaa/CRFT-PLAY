'use strict';
// Automatic updates (the same file in crft Café, Play and Store).
//
// When the shop PC has internet, this checks https://downloads.crft.live/updates/<app>.json.
// The file says which version is newest, where its installer is and its SHA-256, and it is
// signed with crft's private key; this app holds only the public key. So an update is only
// ever installed if crft really published it, and only if the downloaded file is exactly
// the one crft signed. No internet: nothing happens, the app works as always.
//
// The owner is asked first ("Update now" / "Later"). Updating runs the installer silently,
// which keeps the data folder (see build/installer.nsh), and opens the app again.
//
// REQUIRED updates: the file also says min_version, the oldest version still allowed to run,
// signed separately (sig2). When this version is older, there is no "Later": mustUpdate()
// shows "Update required" and the update installs. crft.live also refuses to renew the crft
// account of a version that old, so nothing keeps working without the update.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const cp = require('child_process');

const PUBLIC_KEY = crypto.createPublicKey({
  key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from('1dw3KczF3zNr2ydKi0X/V6GOCRihtcsnj9wf37xKTDs=', 'base64')]),
  format: 'der', type: 'spki',
});
const BASE = 'https://downloads.crft.live/';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function b32bytes(text) {
  const s = String(text || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  const out = []; let bits = 0, value = 0;
  for (const c of s) { value = (value << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}

// 1.10.0 is newer than 1.9.3
function isNewer(candidate, current) {
  const a = String(candidate).split('.').map(Number), b = String(current).split('.').map(Number);
  for (let i = 0; i < 3; i++) { const x = a[i] || 0, y = b[i] || 0; if (x !== y) return x > y; }
  return false;
}

function verifyManifest(m, app) {
  if (!m || m.app !== app || !/^\d+\.\d+\.\d+$/.test(m.version || '') || !/^[0-9a-f]{64}$/.test(m.sha256 || '')) return false;
  if (typeof m.url !== 'string' || !m.url.startsWith(BASE) || /[\s"'&|<>^%]/.test(m.url)) return false;
  const msg = Buffer.from(`crft-update-v1|${m.app}|${m.version}|${m.url}|${m.sha256}`);
  try { return crypto.verify(null, msg, PUBLIC_KEY, b32bytes(m.sig)); } catch { return false; }
}

// The oldest version still allowed to run, only if crft signed it (sig2) — else '' (nothing required)
function minVersion(m) {
  const min = String(m && m.min_version || '');
  if (!/^\d+\.\d+\.\d+$/.test(min) || isNewer(min, m.version)) return ''; // never above what is published
  const msg = Buffer.from(`crft-update-v2|${m.app}|${m.version}|${m.url}|${m.sha256}|${min}`);
  try { return crypto.verify(null, msg, PUBLIC_KEY, b32bytes(m.sig2)) ? min : ''; } catch { return ''; }
}

// A second place the same installer is kept (Google Drive, uploaded by tools/release.mjs), used when downloads.crft.live can't be reached.
// Not signed itself: the file still has to match the signed sha256, so a mirror can only be slow or missing, never different.
const MIRROR_HOSTS = ['drive.usercontent.google.com', 'drive.google.com'];
const REDIRECT_HOSTS = /(^|\.)(googleusercontent\.com|google\.com)$/;
const mirrorsOf = (m) => (Array.isArray(m && m.mirrors) ? m.mirrors : []).filter((u) => { try { const x = new URL(u); return x.protocol === 'https:' && MIRROR_HOSTS.includes(x.hostname); } catch { return false; } }).slice(0, 3);

function get(url, onResponse, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'crft-updater' }, timeout: 20000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && hops < 5) { // Google Drive answers with a redirect
        res.resume();
        let next; try { next = new URL(res.headers.location, url); } catch { return reject(new Error('bad redirect')); }
        if (next.protocol !== 'https:' || !REDIRECT_HOSTS.test(next.hostname)) return reject(new Error('redirect to ' + next.hostname));
        return get(next.href, onResponse, hops + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      if (hops && /text\/html/i.test(res.headers['content-type'] || '')) { res.resume(); return reject(new Error('Google Drive sent a page, not the file')); }
      onResponse(res, resolve, reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}

async function latest(app) {
  const text = await get(`${BASE}updates/${app}.json`, (res, resolve, reject) => {
    let s = ''; res.setEncoding('utf8');
    res.on('data', (d) => { s += d; if (s.length > 20000) res.destroy(new Error('too big')); });
    res.on('end', () => resolve(s)); res.on('error', reject);
  });
  const m = JSON.parse(text);
  return verifyManifest(m, app) ? m : null;
}

async function download(m) {
  const dir = path.join(os.tmpdir(), 'crft-update');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, path.basename(new URL(m.url).pathname));
  if (fs.existsSync(file) && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === m.sha256) return file; // already downloaded earlier
  const part = file + '.part';
  let last = null;
  for (const url of [m.url, ...mirrorsOf(m)]) { // crft.live first, then the Google Drive copy
    try {
      await get(url, (res, resolve, reject) => {
        const hash = crypto.createHash('sha256'), out = fs.createWriteStream(part);
        res.on('data', (d) => hash.update(d));
        res.pipe(out);
        out.on('finish', () => (hash.digest('hex') === m.sha256 ? resolve() : reject(new Error('The download did not match crft\'s signature.'))));
        res.on('error', reject); out.on('error', reject);
      });
      fs.renameSync(part, file);
      return file;
    } catch (e) { last = e; try { fs.rmSync(part, { force: true }); } catch { /* next try overwrites it */ } }
  }
  throw last;
}

// Runs the installer once this app has really closed (it saves a backup and closes the database first, which can take longer than
// a few seconds on a big database), then opens the app again. Waits at most 2 minutes; the installer closes whatever is left.
function install(installer, exe, pid) {
  const script = path.join(path.dirname(installer), 'crft-update.cmd');
  const wait = Number.isInteger(pid) && pid > 0 ? [
    'set n=0',
    ':wait',
    `tasklist /FI "PID eq ${pid}" /NH 2>nul | find " ${pid} " >nul || goto go`,
    'set /a n+=1',
    'if %n% geq 120 goto go',
    'timeout /t 1 /nobreak >nul',
    'goto wait',
    ':go',
  ] : [];
  fs.writeFileSync(script, [
    '@echo off',
    ...wait,
    'timeout /t 2 /nobreak >nul',
    `"${installer}" /S`,
    `start "" "${exe}"`,
    '',
  ].join('\r\n'));
  cp.spawn('cmd.exe', ['/c', script], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

/* start({ app: 'cafe', name: 'crft Play', version, exe, ask(m) -> Promise<boolean>, mustUpdate(m) -> Promise,
           canUpdate(m) -> Promise<{ entitled, updates_until } | null>, outOfPlan(m, info) -> Promise, quit(), log })
   Checks 15 seconds after start, then every hour. Updates are bought: before offering an optional one,
   canUpdate asks crft.live whether this PC's updates cover it; if they ended, outOfPlan says a new version
   is out (once per version per run) and nothing is installed. `ask` offers an update ("Update now" /
   "Later"); `mustUpdate` says a required one (a free critical fix) is installing (no "Later"). check() also
   runs at once when crft.live answers a renewal with "update required". */
function start({ app, name, version, exe, pid, ask, mustUpdate, canUpdate, outOfPlan, quit, log = () => {} }) {
  let busy = false, offered = '', retry = null;
  async function check() {
    if (busy) return; busy = true;
    let required = false;
    try {
      const m = await latest(app);
      if (!m || !isNewer(m.version, version)) return;
      required = isNewer(minVersion(m) || '0.0.0', version); // this version is older than the oldest allowed
      if (!required && offered === m.version) return; // an optional update is offered once per version per run
      if (!required && canUpdate) { // bought updates: is this one theirs?
        const c = await canUpdate(m);
        if (!c || c.entitled !== true) {
          if (c && c.entitled === false) { offered = m.version; log(`${name} ${m.version} is out; this PC's updates ended ${c.updates_until}`); if (outOfPlan) await outOfPlan(m, c); }
          return; // no answer (offline): ask again next time
        }
      }
      const file = await download(m);
      offered = m.version;
      if (required && mustUpdate) await mustUpdate(m);
      else if (!(await ask(m))) return;
      log(`Updating ${name} to ${m.version}${required ? ' (required)' : ''}`); install(file, exe, pid); quit();
    } catch (e) {
      log('Update check: ' + (e && e.message || e)); // offline, or the server is down: try again later
      if (required) { clearTimeout(retry); retry = setTimeout(check, 5 * 60 * 1000); retry.unref?.(); } // a required one: soon
    } finally { busy = false; }
  }
  setTimeout(check, 15 * 1000).unref?.();
  setInterval(check, 60 * 60 * 1000).unref?.(); // a required update reaches every open copy within the hour
  return { check };
}

module.exports = { start, isNewer, verifyManifest, minVersion, mirrorsOf, download, _install: install };
