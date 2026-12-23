'use strict';
// Required updates (updater.js): min_version only counts when crft signed it (sig2), and makes an older
// version "required". Uses a throwaway key made here — updater.js is loaded with this key in place of crft's.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : '  → ' + extra}`); };

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pubB64 = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
const src = fs.readFileSync(path.join(__dirname, '..', 'updater.js'), 'utf8');
const real = src.match(/Buffer\.from\('([A-Za-z0-9+/=]{44})', 'base64'\)/)[1];
const tmp = path.join(os.tmpdir(), `crft-updater-test-${process.pid}.js`);
fs.writeFileSync(tmp, src.replace(real, pubB64));
const U = require(tmp);
fs.unlinkSync(tmp);

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const toKey = (sig) => { let bits = 0, v = 0, out = ''; for (const b of sig) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(v << (5 - bits)) & 31]; return out.match(/.{1,5}/g).join('-'); };
const sign = (text) => toKey(crypto.sign(null, Buffer.from(text), privateKey));
const v1 = (m) => `crft-update-v1|${m.app}|${m.version}|${m.url}|${m.sha256}`;
const v2 = (m) => `crft-update-v2|${m.app}|${m.version}|${m.url}|${m.sha256}|${m.min_version || ''}`;
const base = { app: 'cafe', version: '1.4.0', url: 'https://downloads.crft.live/crft-play-setup-1.4.0.exe', sha256: 'a'.repeat(64) };
const signed = (extra) => { const m = { ...base, ...extra }; m.sig = sign(v1(m)); m.sig2 = sign(v2(m)); return m; };

console.log('\nRequired updates (updater.js)');
const m = signed({ min_version: '1.4.0' });
check('an update file signed by crft is accepted', U.verifyManifest(m, 'cafe'));
check('its signed minimum version is read', U.minVersion(m) === '1.4.0', U.minVersion(m));
check('1.3.0 is older than the minimum → the update is required', U.isNewer(U.minVersion(m) || '0.0.0', '1.3.0'));
check('1.4.0 itself is not required to update', !U.isNewer(U.minVersion(m) || '0.0.0', '1.4.0'));
check('a minimum changed after signing is ignored (nobody can lock shops out)', U.minVersion({ ...m, min_version: '1.4.0', sig2: signed({ min_version: '1.3.5' }).sig2 }) === '');
check('a minimum without sig2 is ignored', U.minVersion({ ...m, sig2: undefined }) === '');
check('a minimum above the published version is ignored', U.minVersion(signed({ min_version: '9.9.9' })) === '');
check('an update file with no minimum requires nothing', U.minVersion(signed({})) === '');
check('the old signature still works for apps from before required updates', U.verifyManifest({ ...m, sig2: undefined }, 'cafe'));
check('an update file signed with another key is refused', !U.verifyManifest({ ...m, sig: toKey(crypto.sign(null, Buffer.from(v1(m)), crypto.generateKeyPairSync('ed25519').privateKey)) }, 'cafe'));

console.log('\nThe version sent to crft.live (account.js)');
const sent = [];
const https = require('https');
const orig = https.request;
https.request = (opts, cb) => { const req = new (require('events'))(); req.write = (d) => sent.push(JSON.parse(d)); req.end = () => {}; req.destroy = () => {}; return req; };
const A = require('../account.js');
A.refresh('cafe', '1A2B-3C4D-5E6F-7A8B', 'x.y'); A.activate('cafe', '1A2B-3C4D-5E6F-7A8B', 'u', 'p', 'PC');
A.canUpdate('cafe', '1A2B-3C4D-5E6F-7A8B', 'x.y', '1.5.0');
const keyAnswer = A.canUpdate('cafe', '1A2B-3C4D-5E6F-7A8B', 'ABCDE-FGHIJ', '1.5.0'); // an old activation key, not an account
https.request = orig;
const version = require('../package.json').version;
check('renewing says this app\'s version', sent[0] && sent[0].version === version, JSON.stringify(sent[0]));
check('signing in says it too', sent[1] && sent[1].version === version, JSON.stringify(sent[1]));

console.log('\nBought updates (account.js canUpdate)');
check('the updater asks crft.live about the exact version it would install', sent[2] && sent[2].version === '1.5.0' && sent[2].token === 'x.y', JSON.stringify(sent[2]));
keyAnswer.then((r) => {
  check('an activation key bought before accounts gets every update, without asking', r.entitled === true && sent.length === 3, JSON.stringify(r));
  console.log(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
return;

console.log(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
