'use strict';
// Run with electron tests/cloud-ui.js. ☁️ The cloud screens, in both languages, against a stand-in crft.live: the one-time question, Settings →
// Cloud & branches, Reports → All branches, the "what should this PC open?" sign-in screen, and the bar of the cloud copy.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const vault = require('../cloud-vault.js');
const crft = require('./fake-crft')({ pcs: 2 });

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'lounge-cloud-ui-'));
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const today = () => new Date().toLocaleDateString('sv');
app.setPath('userData', path.join(temp, 'profile'));
app.disableHardwareAcceleration();
const children = [];

async function server(name, licence, extra = {}) {
  const s = net.createServer();
  await new Promise((done) => s.listen(0, '127.0.0.1', done));
  const port = s.address().port, home = path.join(temp, name), url = 'http://127.0.0.1:' + port;
  await new Promise((done) => s.close(done));
  fs.mkdirSync(path.join(home, 'PlayStation Cyber'), { recursive: true });
  fs.writeFileSync(path.join(home, 'PlayStation Cyber', 'license.key'), licence);
  const child = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LOCALAPPDATA: home, APPDATA: home, KUR_DATA: path.join(home, 'data'), PORT: String(port), KUR_LAN: '', KUR_REMOTE_LINK: '', KUR_NO_TG_BOT: '1',
      CRFT_CLOUD_URL: crft.url(), CRFT_HOST_URL: 'off', ...extra } });
  children.push(child);
  for (let n = 0; n < 100; n++) {
    if (child.exitCode !== null) throw Error('Test server exited');
    if (await fetch(url + '/api/login-info').then((r) => r.ok).catch(() => false)) break;
    await delay(100);
  }
  return url;
}

async function test() {
  await new Promise((done) => crft.server.listen(0, '127.0.0.1', done));
  process.env.CRFT_CLOUD_URL = crft.url();
  const url = await server('pc', crft.signIn('PC-A'));
  const win = new BrowserWindow({ show: false, width: 1240, height: 900, webPreferences: { backgroundThrottling: false } });
  const errors = [];
  win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
  let view = win;
  const run = (s) => view.webContents.executeJavaScript(s);
  const wait = async (s) => {
    for (let n = 0; n < 90; n++) { if (await run(s)) return; await delay(80); }
    throw Error(s + '\n' + (await run('document.body.innerText.slice(0, 1200)')));
  };
  const shot = async (name) => {
    if (!process.env.CRFT_SCREENSHOTS) return;
    await delay(500);
    fs.writeFileSync(path.join(process.env.CRFT_SCREENSHOTS, name + '.png'), (await view.webContents.capturePage()).toPNG());
  };
  const text = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).innerText`);
  const click = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).click()`);
  const fits = async (what) => assert.ok(await run('document.documentElement.scrollWidth <= innerWidth + 1'), what + ' is wider than the screen');

  await win.loadURL(url);
  await run(`(async()=>{const r=await api('/api/login','POST',{user_id:1,pin:'1234'});sessionStorage.setItem('kurToken',r.token);state.token=r.token;
    await api('/api/me/pin','POST',{current_pin:'1234',new_pin:'owner-pass'});
    await api('/api/settings','PUT',{currency:'EGP',cafe_name:'Beans',language:'en'});
    const i=await api('/api/items','POST',{name:'Latte',price:80});await api('/api/shifts/open','POST',{});
    await api('/api/orders','POST',{items:[{item_id:i.id,qty:3}],pay:{method:'cash'}})})()`);

  // asked once, honestly; "not now" is remembered
  await win.loadURL(url + '/?1#settings');
  await wait("!!document.querySelector('#ck-yes')");
  assert.match(await text('.modal'), /crft’s server is able to open it/);
  await shot('cloud-ask');
  await click('#ck-no');
  await win.loadURL(url + '/?2#settings');
  await wait("!!document.querySelector('[data-stab=cloud]')");
  assert.equal(await run("!!document.querySelector('#ck-yes')"), false);

  // Settings → Cloud & branches: off, then on
  await click('[data-stab=cloud]');
  await wait("!!document.querySelector('#cl-on')");
  await shot('cloud-off');
  await click('#cl-on');
  await wait("!!document.querySelector('.cx-list')");
  assert.equal(crft.vaults.size, 1);
  await run("document.querySelector('#cl-branch').value='Zamalek';document.querySelector('#cl-name button').click()");
  await wait("document.querySelector('.cx-list')?.innerText.includes('Zamalek')");
  assert.equal(await run("!!document.querySelector('#cl-report')"), false, 'one branch: nothing to compare');

  // a second branch, and one that no PC runs any more
  const k = Buffer.alloc(32, 3), gone = Buffer.alloc(32, 4), id = vault.vaultId(k), goneId = vault.vaultId(gone);
  const row = (key, name, more) => ({ bytes: Buffer.alloc(10), at: Date.now() - 4 * 60000, seen: Date.now(), machine: 'PC-B', key: key.toString('base64url'), name, currency: 'EGP', app: '1.0.0', days: new Map(), ...more });
  crft.vaults.set(id, row(k, 'Maadi', { now: { shift: { by: 'Mona', taken: 1250, orders: 9, since: new Date().toISOString() } },
    days: new Map([[today(), { day: today(), sums: { sales: 1250, orders: 9, net: 310.5, expenses: 400, purchases: 200, discounts: 20 }, detail: { methods: [{ id: 'cash', name: 'Cash', orders: 9, amount: 1250 }], items: [{ name: 'Flat white', qty: 12, sales: 1100 }], cashiers: [{ name: 'Mona', orders: 9, sales: 1250 }] } }]]) }));
  crft.vaults.set(goneId, row(gone, 'Old kiosk', { machine: '', at: Date.now() - 9 * 86400000 }));

  for (const lang of ['en', 'ar']) {
    await run(`api('/api/settings','PUT',{language:'${lang}'})`);
    if (lang === 'ar') win.setSize(820, 900);
    await win.loadURL(url + `/?${lang}#settings`);
    await wait("!!document.querySelector('[data-stab=cloud]')");
    await click('[data-stab=cloud]');
    await wait("document.querySelectorAll('.cx-list > div').length === 3");
    await run("for (const d of document.querySelectorAll('#cloud-page details')) d.open = true");
    await fits('the page');
    await shot('cloud-page-' + lang);
    await run('window.scrollTo(0, 9999)');
    await shot('cloud-page-2-' + lang);

    await click('#cl-report');
    await wait("!!document.querySelector('#br-table')");
    const body = await text('#rep-body');
    assert.match(body, /Maadi/); assert.match(body, /1,?490/, 'both branches together: ' + body);
    assert.equal(await run("document.querySelector('#rp-export').hidden"), true);
    await fits('the report');
    await wait("getComputedStyle(document.querySelector('#rep-body')).opacity === '1'");
    await shot('branches-' + lang);
    await run(`document.querySelector('[data-branch="${id}"]').click()`);
    await wait("!!document.querySelector('#br-back')");
    assert.match(await text('#rep-body'), /Flat white/);
    await shot('branch-detail-' + lang);
    await click('#br-back');
    await wait("!!document.querySelector('#br-table')");
    await click('[data-section=overview]');
    await wait("!document.querySelector('#br-table') && document.querySelector('#rep-body').innerText.length > 50 && !document.querySelector('#rp-export').hidden");
    await win.loadURL(url + `/?r${lang}#reports`);
    await wait("!!document.querySelector('[data-section=branches]')");
  }
  // the branch with no PC can be removed
  await run(`api('/api/settings','PUT',{language:'en'})`);
  await win.loadURL(url + '/?gone#settings');
  await wait("!!document.querySelector('[data-stab=cloud]')");
  await click('[data-stab=cloud]');
  await wait("!!document.querySelector('[data-gone]')");
  await click('[data-gone]');
  await wait("!!document.querySelector('.modal .btn.primary, .modal .btn.danger')");
  await run("[...document.querySelectorAll('.modal button')].find(b => b.textContent.trim() === 'Remove').click()");
  await wait("document.querySelectorAll('.cx-list > div').length === 2");
  assert.ok(!crft.vaults.has(goneId));

  // the cloud copy of the lounge: no selling screens, no pages about the lounge PC, and the bar
  const cloud = await server('twin', 'x', { KUR_TWIN: '1', KUR_TWIN_JOURNAL: path.join(temp, 'journal.db') });
  await win.loadURL(cloud);
  await run(`(async()=>{const r=await api('/api/login','POST',{user_id:1,pin:'1234'});state.token=r.token;await api('/api/me/pin','POST',{current_pin:'1234',new_pin:'owner-pass'});await api('/api/settings','PUT',{language:'en'});sessionStorage.setItem('kurToken',r.token)})()`);
  await win.loadURL(cloud + '/?t#pos');
  await wait("!!document.querySelector('.nav a')");
  await run(`window.fetch = (f => (u, o) => String(u).startsWith('/host/api/status') ? Promise.resolve(new Response(JSON.stringify({ copy_at: Date.now() - 180000, pc_seen_at: Date.now(), now: Date.now(), waiting: 1,
    recent: [{ id: 2, created_at: '2027-01-01 10:00:00', user_name: 'Owner', label_en: 'Menu item changed', label_ar: 'x', state: 'sent' }, { id: 1, created_at: '2027-01-01 09:00:00', user_name: 'Owner', label_en: 'Expense added', label_ar: 'x', state: 'done', result: { ok: false, message_en: 'refused: changed at the lounge', message_ar: 'x' } }] }))) : f(u, o))(window.fetch); Twin.bar()`);
  await wait("document.querySelector('#twin-bar')?.innerText.includes('Cloud copy')");
  const nav = await run("[...document.querySelectorAll('.nav a')].map(a => a.dataset.view)");
  for (const v of ['pos', 'shift', 'tables', 'board', 'clock']) assert.ok(!nav.includes(v), v + ' is not in the cloud copy');
  assert.ok(nav.includes('menu') && nav.includes('reports'));
  assert.notEqual(await run('location.hash'), '#pos');
  await run("document.querySelector('#save-currency')?.click()");
  await click('#twin-bar button');
  await wait("document.body.innerText.includes('refused: changed at the lounge')");
  await shot('twin');
  await win.loadURL(cloud + '/?s#settings');
  await wait("!!document.querySelector('[data-stab=general]')");
  assert.deepEqual(await run("['cloud','data','devices','connections'].filter(k => document.querySelector(`[data-stab=${k}]`))"), []);

  // the sign-in screen on a new PC, through the app's own preload
  const key = path.join(temp, 'new-pc.key');
  const setup = require('../desktop/branch-setup')({ dataDir: path.join(temp, 'new-pc'), machine: () => 'PC-N', account: crft.account, licence: { valid: () => true, save: (token) => fs.writeFileSync(key, token) } });
  ipcMain.handle('kur:licenseState', () => ({}));
  ipcMain.handle('kur:licenseLogin', (_e, u, p) => setup.signIn(u, p, 'New PC'));
  ipcMain.handle('kur:licenseChoose', async (_e, pick) => { await delay(150); return setup.choose(pick); });
  view = new BrowserWindow({ show: false, width: 520, height: 600, webPreferences: { preload: path.join(__dirname, '../preload.js'), contextIsolation: true, nodeIntegration: false } });
  await view.loadFile(path.join(__dirname, '../public/license.html'));
  const signIn = (p) => run(`user.value='beans';pass.value='${p}';document.querySelector('#signin').click()`);
  await signIn('wrong');
  await wait("document.querySelector('#lerr').innerText.includes('Wrong')");
  await signIn('right');
  await wait("!!document.querySelector('#choose:not([hidden]) .card')");
  await fits('the sign-in screen');
  await shot('choose');
  const zamalek = [...crft.vaults].find(([, v]) => v.name === 'Zamalek')[0];
  assert.match(await text('#choose'), /Zamalek[\s\S]*Maadi|Maadi[\s\S]*Zamalek/);
  await click('#new');
  await wait("!!document.querySelector('#nname')");
  await shot('choose-new');
  await click('#no');
  await wait("!!document.querySelector('#b0')");
  await run("[...document.querySelectorAll('.card')].find(c => c.innerText.includes('Zamalek')).querySelector('button').click()");
  await wait("document.querySelector('#yes')");
  assert.match(await text('#choose'), /on right now/);
  await shot('choose-sure');
  await click('#yes');
  await wait("!!document.querySelector('#working')");
  for (let n = 0; n < 60 && !fs.existsSync(key); n++) await delay(100);
  assert.ok(fs.existsSync(key), 'signed in');
  assert.equal(crft.vaults.get(zamalek).machine, 'PC-N');
  assert.ok(fs.existsSync(path.join(temp, 'new-pc', 'import-pending.db')));
  const bad = errors.filter((e) => !/favicon|401|502|404/.test(e));
  assert.deepEqual(bad, [], 'errors in the page');
  console.log('PASS cloud screens');
}
app.whenReady().then(test).then(() => 0, (e) => { console.error(e); return 1; }).then(async (code) => {
  for (const c of children) if (c.exitCode === null) { const gone = new Promise((r) => c.once('exit', r)); c.kill(); await gone; }
  crft.server.closeAllConnections(); crft.server.close();
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the profile is still open */ }
  app.exit(code);
});
