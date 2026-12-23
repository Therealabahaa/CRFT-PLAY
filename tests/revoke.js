// account.js keepFresh: a sign-in crft.live refuses twice in a row (account deleted / switched off, PC removed, trial or
// subscription ended) is removed from the PC at once; no internet or a crft.live hiccup never removes it.
// crft.live is faked here - nothing is sent.   node tests/revoke.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { EventEmitter } = require('events');

let answers = []; // what the fake crft.live answers next: { status, body } or 'offline'
https.request = (_opts, onRes) => {
  const req = new EventEmitter();
  req.write = () => {}; req.destroy = () => {};
  req.end = () => setImmediate(() => {
    const a = answers.shift() || 'offline';
    if (a === 'offline') return req.emit('error', new Error('offline'));
    const res = new EventEmitter(); res.statusCode = a.status; res.setEncoding = () => {};
    onRes(res); res.emit('data', a.body === null ? '<html>Access denied</html>' : JSON.stringify(a.body || {})); res.emit('end');
  });
  return req;
};
const account = require('../account.js');

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : '  → ' + extra}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crft-revoke-'));
const file = path.join(dir, 'license.key');
const REFUSED = { status: 403, body: { ok: false, error: 'This account no longer exists. Contact crft.', error_ar: 'الحساب ده مبقاش موجود.' } };
const fresh = (n) => ({ status: 200, body: { ok: true, token: 'new.token' + n, today: '2026-11-17' } });

(async () => {
  const run = () => { let revoked = null, renewed = null; const k = account.keepFresh({ app: 'cafe', machineId: () => 'AAAA-BBBB-CCCC-DDDD', file,
    onRevoked: (r) => { revoked = r; }, onRenewed: (r) => { renewed = r; } }); return { k, get revoked() { return revoked; }, get renewed() { return renewed; } }; };

  console.log('\nRefused by crft.live');
  fs.writeFileSync(file, 'old.token');
  answers = [REFUSED, REFUSED];
  let t = run();
  await t.k.once();
  check('one refusal is not enough (asked again a minute later)', !t.revoked && fs.existsSync(file));
  await t.k.once();
  check('a second refusal in a row removes the sign-in', !!t.revoked && !fs.existsSync(file));
  check('…kept aside as license.key.revoked', fs.readFileSync(file + '.revoked', 'utf8') === 'old.token');
  check('…and the app is told why (English and Arabic)', /no longer exists/.test(t.revoked.error) && !!t.revoked.error_ar);

  console.log('\nA renewal in between resets the count');
  fs.writeFileSync(file, 'old.token');
  answers = [REFUSED, fresh(1), REFUSED];
  t = run();
  await t.k.once(); await t.k.once(); await t.k.once();
  check('refused, renewed, refused: still signed in', !t.revoked && fs.readFileSync(file, 'utf8') === 'new.token1');
  check('…the renewal passes crft.live\'s date on (for the clock check)', t.renewed && t.renewed.today === '2026-11-17');

  console.log('\nNever removed for');
  for (const [name, a] of [['no internet', 'offline'], ['crft.live having trouble (503)', { status: 503 }], ['too many tries (429)', { status: 429 }], ['a Cloudflare error page (403, not a refusal written by crft.live)',{ status: 403, body: null }], ['an update required (426)', { status: 426, body: { update_required: true } }]]) {
    fs.writeFileSync(file, 'old.token');
    answers = [a, a, a];
    t = run();
    await t.k.once(); await t.k.once(); await t.k.once();
    check(name, !t.revoked && fs.readFileSync(file, 'utf8') === 'old.token');
  }

  console.log('\nAn activation key (no account)');
  fs.writeFileSync(file, 'ABCD2345ABCD2345');
  answers = [REFUSED, REFUSED];
  t = run();
  await t.k.once(); await t.k.once();
  check('is never sent to crft.live, so never removed', !t.revoked && answers.length === 2);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
