// licence-guard.js: a crft account (subscription or free trial) can't be stretched by turning the PC's clock back.
//   node tests/clock.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const licenceGuard = require('../licence-guard.js');

let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : '  → ' + extra}`); };
const day = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crft-clock-'));
const files = [path.join(dir, 'a', 'last-seen.txt'), path.join(dir, 'b', 'seen.dat')];
let st = { ok: true, kind: 'account', endsOn: day(5), daysLeft: 5 };
const g = licenceGuard({ files, status: () => st });

console.log('\nThe newest date seen');
check('a new PC opens (nothing seen yet)', g.state().ok);
g.markSeen();
check('today is kept, in both places', files.every((f) => fs.readFileSync(f, 'utf8') === day(0)));
check('it still opens today', g.state().ok);

console.log('\nThe clock turned back');
fs.writeFileSync(files[0], day(10)); fs.writeFileSync(files[1], day(10)); // as if the app ran 10 days from now, then the clock went back
const s = g.state();
check('a date 10 days behind one already seen is refused', !s.ok && s.reason === 'clock' && s.lastSeen === day(10), JSON.stringify(s));
fs.unlinkSync(files[0]);
check('…deleting one of the two files does not help', g.state().reason === 'clock');
g.markSeen();
check('…and the deleted copy is put back', fs.readFileSync(files[0], 'utf8') === day(10));
fs.writeFileSync(files[0], day(1)); fs.writeFileSync(files[1], day(1));
check('one day of slack (time zones): a day behind still opens', g.state().ok);

console.log('\ncrft.live\'s real date');
g.markReal(day(30)); // the PC says today, crft.live says 30 days later: the PC's clock was turned back before going online
check('a PC whose clock was turned back before signing in is caught', g.state().reason === 'clock');
g.markReal(day(0));
check('a correct clock opens again', g.state().ok);
g.markReal(undefined);
check('an answer without a date keeps the PC\'s date', fs.readFileSync(files[0], 'utf8') === day(0));

console.log('\nWhat it never touches');
fs.writeFileSync(files[0], day(10)); fs.writeFileSync(files[1], day(10));
st = { ok: true, kind: 'key' };
check('an activation key (no end date) is not affected', g.state().ok);
st = { ok: false, kind: 'account', reason: 'ended', endsOn: day(-1) };
check('an ended subscription stays "ended"', g.state().reason === 'ended');

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
