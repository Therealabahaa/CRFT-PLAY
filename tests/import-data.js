'use strict';
/* "Open a data file…" (Settings → Data & backup): a play.db brought from another PC (here: downloaded, with its -wal beside it, because it was
   copied while crft Play was still open there) is checked, shown, and used after a restart — and what was on this PC is kept as a backup.
   Two crft Play copies on empty databases in tests/tmp; the desktop app's restart is faked.   node -r ./tests/isolate.js tests/import-data.js */
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(require('node:os').tmpdir(), 'crft-play-tests', 'import-' + crypto.randomBytes(4).toString('hex'));
const OLD = path.join(TMP, 'old-pc'), NEW = path.join(TMP, 'new-pc'), DOWNLOADS = path.join(TMP, 'Downloads');
const PORT = 41000 + Math.floor(Math.random() * 400), API = `http://127.0.0.1:${PORT}`;
const RESTART = path.join(TMP, 'fake-restart.js'), RESTARTED = path.join(TMP, 'restarted');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0, passed = 0, server = null;
const check = (name, ok, detail = '') => { if (ok) { passed++; console.log('  ✓ ' + name); } else { failed++; console.log('  ✗ ' + name + (detail ? '  →  ' + detail : '')); } };
async function api(method, p, body, token) {
  const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null; try { data = await r.json(); } catch { /* empty */ }
  return { status: r.status, data };
}
async function start(dir, desktop) {
  const args = [...(desktop ? ['--require', RESTART] : []), path.join(ROOT, 'server.js')];
  server = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, KUR_DATA: dir, PORT: String(PORT), KUR_LAN: '', RESTARTED }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 80 && !/is running/.test(log); i++) await sleep(250);
  if (!/is running/.test(log)) throw new Error('crft Play did not start: ' + log.slice(-400));
  const login = await api('POST', '/api/login', { user_id: 1, pin: '1234' });
  return login.data?.token;
}
const stop = async () => { if (!server || server.exitCode !== null) return; const s = server; s.kill(); for (let i = 0; i < 40 && s.exitCode === null; i++) await sleep(100); };

async function main() {
  for (const d of [OLD, NEW, DOWNLOADS]) fs.mkdirSync(d, { recursive: true });
  // the desktop app's restart, faked: say so and stop (the test starts crft Play again)
  fs.writeFileSync(RESTART, `global.kurRestart = () => { require('fs').writeFileSync(process.env.RESTARTED, 'yes'); process.exit(0); };\n`);

  console.log('\nThe old PC');
  let T = await start(OLD, false);
  await api('PUT', '/api/settings', { cafe_name: 'Old PC Lounge' }, T);
  const item = await api('POST', '/api/items', { name: 'Old PC Latte', price: 50 }, T);
  check('a lounge with its own name and menu', item.status === 200, JSON.stringify(item.data));
  server.kill('SIGKILL'); await sleep(500); // still open when copied: the latest changes are only in play.db-wal
  for (const f of ['play.db', 'play.db-wal']) if (fs.existsSync(path.join(OLD, f))) fs.copyFileSync(path.join(OLD, f), path.join(DOWNLOADS, f));
  const downloaded = path.join(DOWNLOADS, 'play.db'), before = fs.readFileSync(downloaded);

  console.log('\nThe new PC (browser only): refused');
  T = await start(NEW, false);
  let r = await api('POST', '/api/data/import', { file: downloaded }, T);
  check('outside the desktop app it is refused', r.status === 400, JSON.stringify(r));
  await stop();

  console.log('\nThe new PC (desktop app)');
  T = await start(NEW, true);
  await api('PUT', '/api/settings', { cafe_name: 'New PC Lounge' }, T);
  r = await api('POST', '/api/data/import', { file: downloaded });
  check('signed out: refused', r.status === 401 || r.status === 403, String(r.status));
  const text = path.join(DOWNLOADS, 'notes.db'); fs.writeFileSync(text, 'this is not a database, just some text that is long enough '.repeat(200));
  r = await api('POST', '/api/data/import', { file: text }, T);
  check('a file that is not a database is refused', r.status === 400 && /not crft Play data/.test(r.data?.error), JSON.stringify(r.data));
  r = await api('POST', '/api/data/import', { file: path.join(NEW, 'play.db') }, T);
  check('the data it is already using is refused', r.status === 400, JSON.stringify(r.data));
  r = await api('POST', '/api/data/import', { file: path.join(DOWNLOADS, 'missing.db') }, T);
  check('a file that is not there is refused', r.status === 400, JSON.stringify(r.data));
  r = await api('POST', '/api/data/import/apply', {}, T);
  check('nothing chosen yet: "apply" is refused', r.status === 400, JSON.stringify(r.data));

  r = await api('POST', '/api/data/import', { file: downloaded }, T);
  check('the downloaded play.db is checked and described', r.status === 200 && r.data?.theirs?.cafe_name === 'Old PC Lounge' && r.data?.theirs?.items >= 1, JSON.stringify(r.data));
  check('…next to what is on this PC now', r.data?.ours?.cafe_name === 'New PC Lounge', JSON.stringify(r.data?.ours));
  check('…the downloaded file itself is untouched', fs.readFileSync(downloaded).equals(before) && !fs.existsSync(downloaded + '-shm'));
  check('…and nothing is switched yet', !fs.existsSync(path.join(NEW, 'import-pending.db')) && (await api('GET', '/api/public/info')).data?.name === 'New PC Lounge');

  r = await api('POST', '/api/data/import/apply', {}, T);
  check('"Open this data": what was here is saved as a before-import backup', r.status === 200 && /^before-import-/.test(r.data?.backup) && fs.existsSync(path.join(NEW, 'backups', r.data.backup)), JSON.stringify(r.data));
  for (let i = 0; i < 40 && server.exitCode === null; i++) await sleep(100);
  check('…and crft Play restarts', fs.existsSync(RESTARTED) && server.exitCode !== null);

  console.log('\nAfter the restart');
  T = await start(NEW, true);
  check('the old PC\'s staff sign in', !!T);
  check('the lounge is the old PC\'s', (await api('GET', '/api/public/info')).data?.name === 'Old PC Lounge');
  const menu = await api('GET', '/api/menu', undefined, T);
  check('…with its menu, including what was only in its -wal file', (menu.data?.items || []).some(i => i.name === 'Old PC Latte'), JSON.stringify(menu.data).slice(0, 200));
  check('no leftover import files', !['import-pending.db', 'import-staged.db', 'import-check.db'].some(f => fs.existsSync(path.join(NEW, f))));
  const backup = fs.readdirSync(path.join(NEW, 'backups')).find(f => f.startsWith('before-import-'));
  const { DatabaseSync } = require('node:sqlite');
  const b = new DatabaseSync(path.join(NEW, 'backups', backup), { readOnly: true });
  check('the before-import backup really holds the new PC\'s earlier data', b.prepare(`SELECT value FROM settings WHERE key = 'cafe_name'`).get()?.value === 'New PC Lounge');
  b.close();
}

main().catch(e => { failed++; console.log('  ✗ ' + (e.stack || e)); }).finally(async () => {
  await stop();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
