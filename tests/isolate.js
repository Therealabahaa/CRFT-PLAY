// Loaded before every test (node -r ./test/isolate.js): the test gets its own empty LOCALAPPDATA / APPDATA, so a real
// crft sign-in on this PC (its bundle, its dates) can never change what a test sees - and no test writes beside it.
process.env.KUR_PLAIN = '1'; // the till's own defaults, not a new lounge's (tests/lounge.js switches this off)
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crft-test-home-'));
process.env.LOCALAPPDATA = path.join(dir, 'Local');
process.env.APPDATA = path.join(dir, 'Roaming');
fs.mkdirSync(process.env.LOCALAPPDATA, { recursive: true });
fs.mkdirSync(process.env.APPDATA, { recursive: true });
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
