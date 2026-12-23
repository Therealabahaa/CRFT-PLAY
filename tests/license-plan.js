'use strict';
// The bundle in a crft account's token (license.js): a v2 token carries it, signed; a v1 token (from before bundles) and an
// activation key include everything. Uses a throwaway key — license.js is loaded with it in place of crft's.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : '  → ' + extra}`); };

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
const src = fs.readFileSync(path.join(__dirname, '..', 'license.js'), 'utf8');
const real = '1LsQnh16qFIzce1/8VJlwq9gqW4uCNK9EupJc9XCLRM=';
if (!src.includes(real)) throw new Error('the subscription public key moved in license.js');
const tmp = path.join(os.tmpdir(), `crft-license-test-${process.pid}.js`);
fs.writeFileSync(tmp, src.replace(real, pub).replace(/require\('\.\/([a-z-]+)(\.js)?'\)/g, (m, f) => `require(${JSON.stringify(path.join(__dirname, '..', f))})`));
const L = require(tmp);
fs.unlinkSync(tmp);

const MACHINE = '1A2B-3C4D-5E6F-7A8B';
const token = (payload) => Buffer.from(payload).toString('base64url') + '.' + crypto.sign(null, Buffer.from(payload), privateKey).toString('base64url');
const later = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);

console.log('\nThe bundle in the token (license.js)');
for (const plan of ['starter', 'pro', 'max']) {
  const st = L.status(MACHINE, token(`crft-sub-v2|${L.APP}|${MACHINE}|7|2099-01-01|${later}|${plan}`));
  check(`a v2 token on ${plan} opens the app, on ${plan}`, st.ok && st.plan === plan, JSON.stringify(st));
}
const v1 = L.status(MACHINE, token(`crft-sub-v1|${L.APP}|${MACHINE}|7|2099-01-01|${later}`));
check('a v1 token (from before bundles) still opens it, with everything', v1.ok && v1.plan === 'max', JSON.stringify(v1));
const odd = L.status(MACHINE, token(`crft-sub-v2|${L.APP}|${MACHINE}|7|2099-01-01|${later}|gold`));
check('an unknown bundle counts as the smallest (never more)', odd.ok && odd.plan === 'starter', JSON.stringify(odd));
const forged = token(`crft-sub-v2|${L.APP}|${MACHINE}|7|2099-01-01|${later}|starter`).split('.');
const edited = Buffer.from(`crft-sub-v2|${L.APP}|${MACHINE}|7|2099-01-01|${later}|max`).toString('base64url') + '.' + forged[1];
check('a token edited from starter to max is refused (the bundle is signed)', !L.status(MACHINE, edited).ok);

console.log('\nThe kind of place in the token: lounge / restaurant / both');
for (const type of ['cafe', 'restaurant', 'both']) {
  const st = L.status(MACHINE, token(`crft-sub-v2|${L.APP}|${MACHINE}|7|2099-01-01|${later}|pro|${type}`));
  check(`a Pro ${type} token opens the app as ${type}`, st.ok && st.plan === 'pro' && st.type === type, JSON.stringify(st));
}
const noType = L.status(MACHINE, token(`crft-sub-v2|${L.APP}|${MACHINE}|7|2099-01-01|${later}|max`));
check('a token from before plan types is a lounge plan', noType.ok && noType.plan === 'max' && noType.type === 'cafe', JSON.stringify(noType));
check('an unknown kind counts as lounge (never more)', L.status(MACHINE, token(`crft-sub-v2|${L.APP}|${MACHINE}|7|2099-01-01|${later}|max|everything`)).type === 'cafe');
check('a v1 token is a lounge plan', v1.type === 'cafe');
const placeTok = token(`crft-sub-v2|${L.APP}|${MACHINE}|7|2099-01-01|${later}|pro|cafe`).split('.');
check('a token edited from lounge to both is refused (the kind is signed)', !L.status(MACHINE, Buffer.from(`crft-sub-v2|${L.APP}|${MACHINE}|7|2099-01-01|${later}|pro|both`).toString('base64url') + '.' + placeTok[1]).ok);

console.log(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
