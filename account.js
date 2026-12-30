'use strict';
// Signing in with a crft account (the same file in crft Café, Play and Store).
//
// crft makes the account at crft.live/admin and gives it this system — bought once, with updates until a
// date. The owner signs in once on the activation screen; crft.live answers with a TOKEN signed by crft
// (checked in license.js, which holds only the public key). The token is saved where an activation key
// would be. A bought system doesn't end; the token must only be renewed by its "check by" date (a month
// ahead), which keepFresh() does by itself whenever the PC is online. The password is never saved on the PC.
const https = require('https');
const fs = require('fs');

function post(path, body) {
  return new Promise((resolve) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = https.request({ host: 'crft.live', path, method: 'POST', timeout: 20000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'User-Agent': 'crft-app' } }, (res) => {
      let s = ''; res.setEncoding('utf8');
      res.on('data', (d) => { s += d; });
      res.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch { /* not JSON */ } resolve({ status: res.statusCode, ...j }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 0, ok: false,
      error: 'No internet connection, or crft.live could not be reached. Connect the PC to the internet and try again.',
      error_ar: 'مفيش إنترنت، أو crft.live مش متاح. وصّل الجهاز بالإنترنت وجرّب تاني.' }));
    req.write(data);
    req.end();
  });
}

// This app's version, sent with every sign-in and renewal: crft.live refuses versions older than the
// newest required release (an "update required" answer, with the download link).
function appVersion() {
  try { const { app } = require('electron'); if (app && typeof app.getVersion === 'function') return app.getVersion(); } catch { /* not in Electron */ }
  for (const p of ['./package.json', '../package.json']) { try { return require(p).version; } catch { /* next */ } }
  return '';
}

// plan_token: this build reads the bundle (license.js), so crft.live answers with a token that carries it
// more: { branch: '<id>' } opens that branch of the account on this PC, { branch: 'new' } starts another one (desktop/branch-setup.js)
const activate = (app, machine, username, password, label, more = {}) => post('/api/app/activate', { app, machine, username, password, label, ...more, version: appVersion(), plan_token: true });
// the branches the account has, before signing in: nothing is registered
// (with open: '<id>' also that branch's key, so its copy can be opened and checked here before anything moves)
const branches = (app, machine, username, password, open) => post('/api/app/branches', { app, machine, username, password, open, version: appVersion() });
const refresh = (app, machine, token) => post('/api/app/refresh', { app, machine, token, version: appVersion(), plan_token: true });
// Updates are bought: may this PC install `version`? { ok, entitled, updates_until } — an activation key (not an
// account) bought before accounts existed gets every update.
async function canUpdate(app, machine, saved, version) {
  if (!isToken(saved)) return { ok: true, entitled: true };
  const r = await post('/api/app/can-update', { app, machine, token: String(saved).trim(), version });
  return r.status ? r : null; // null = no answer (offline): ask again later
}
const isToken = (text) => String(text || '').trim().includes('.');

/* keepFresh({ app, machineId(), file, log, onUpdateRequired(answer), onRevoked(answer) }): while the app runs, renews
   the saved token 5 seconds after start and then every hour, if the saved licence is a token (an activation key
   needs nothing). A refusal (account deleted or switched off, PC removed, subscription or trial ended - crft.live
   answers 403 with its own refusal, not a Cloudflare error page) is asked again a minute later; refused twice in a row, the sign-in is removed from this PC (kept
   as license.key.revoked) and onRevoked is called, so the app stops now instead of when the token runs out.
   No internet, or crft.live having trouble (no answer, 5xx), changes nothing: the token keeps working until its
   "check by" date. "Too old" (426) calls onUpdateRequired, so the update is offered right away. */
// valid(token): only a token that checks out for this PC replaces the saved one (a bad answer must never lock the shop out early).
function keepFresh({ app, machineId, file, log = () => {}, valid = () => true, onRenewed = () => {}, onUpdateRequired = () => {}, onRevoked = () => {} }) {
  let refused = 0;
  async function once() {
    let saved = '';
    try { saved = fs.readFileSync(file, 'utf8').trim(); } catch { return; }
    if (!isToken(saved)) return;
    const r = await refresh(app, machineId(), saved);
    if (r.ok && r.token && !valid(r.token)) log('crft account: the renewed token was not valid for this PC - kept the old one');
    else if (r.ok && r.token) { refused = 0; fs.writeFileSync(file, r.token); onRenewed(r); }
    else if (r.status === 403 && r.ok === false && r.error) { // a refusal written by crft.live itself
      refused += 1;
      log(`crft account: refused (${refused}) - ${r.error || ''}`);
      if (refused < 2) { setTimeout(once, 60 * 1000).unref?.(); return; }
      try { fs.renameSync(file, file + '.revoked'); } catch { /* already gone */ }
      onRevoked(r);
    } else if (r.status) { log('crft account: ' + (r.error || r.status)); if (r.update_required) onUpdateRequired(r); }
  }
  setTimeout(once, 5 * 1000).unref?.();
  setInterval(once, 60 * 60 * 1000).unref?.();
  return { once };
}

// This request verifies an existing device without changing its licence or consuming an activation.
const verifyCafeOwner = (machine, token, username, password) =>
  post('/api/app/verify-cafe-owner', { machine, token, username, password });

module.exports = { activate, branches, verifyCafeOwner, refresh, canUpdate, keepFresh, isToken };
