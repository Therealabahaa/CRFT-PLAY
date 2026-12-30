'use strict';
// Run with electron tests/signin-ui.js. The real app (main.js) on a lounge of its own: the crft account in the owner's Settings and nowhere
// else, in both languages, going to the branch list and back, logging out; and free staff drinks from anything on the menu.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.env.SIGNIN_UI) {
  // the app is started twice on the same lounge
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lounge-signin-ui-'));
  const step = (n) =>
    require('node:child_process').spawnSync(process.execPath, [__filename], {
      env: { ...process.env, SIGNIN_UI: home, SIGNIN_STEP: n },
      stdio: 'inherit',
      timeout: 50000,
    }).status;
  const code = step('1') || step('2');
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exit(code === 0 ? 0 : 1);
}
const temp = process.env.SIGNIN_UI;
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
for (const p of ['appData', 'userData']) app.setPath(p, path.join(temp, p));
app.disableHardwareAcceleration();
Object.assign(process.env, {
  LOCALAPPDATA: path.join(temp, 'local'),
  APPDATA: path.join(temp, 'appData'),
  KUR_DATA: path.join(temp, 'data'),
  KUR_PORT: String(41000 + Math.floor(Math.random() * 8000)),
  KUR_LAN: '',
  KUR_NO_TG_BOT: '1',
  CRFT_CLOUD_URL: 'http://127.0.0.1:9',
  CRFT_HOST_URL: 'off',
  CRFT_REMOTE_URL: 'http://127.0.0.1:9',
  CRFT_MENU_URL: 'http://127.0.0.1:9',
});
fs.mkdirSync(process.env.KUR_DATA, { recursive: true });
const licence = path.join(temp, 'local', 'PlayStation Cyber', 'license.key');

// this PC's sign-in and crft.live's answers, made up
const lic = require('../license'),
  account = require('../account');
lic.readToken = (t) =>
  String(t).startsWith('acct.') ? { app: 'play', account: 7, plan: t.split('.')[1] } : null;
account.verifyLoungeOwner = async (_m, _t, _u, p) =>
  p === 'right'
    ? { ok: true, status: 200 }
    : {
        ok: false,
        status: 403,
        error: 'Wrong username or password.',
        error_ar: 'اسم المستخدم أو كلمة المرور غلط.',
      };
const signedIn = (plan) => {
  fs.mkdirSync(path.dirname(licence), { recursive: true });
  fs.writeFileSync(licence, `acct.${plan}.x`);
};
if (process.env.SIGNIN_STEP !== '2') signedIn('max');
require('../main.js');
const asked = path.join(app.getPath('userData'), 'crft-account'); // main.js chose the folder; it reads this once the app is ready
if (process.env.SIGNIN_STEP === '2') fs.writeFileSync(asked, 'switch');
let reopened = 0;
global.kurRestart = () => reopened++; // the app would close and open again

const until = async (fn, what) => {
  for (let n = 0; n < 200; n++) {
    const got = await Promise.resolve(fn()).catch(() => null);
    if (got) return got;
    await delay(60);
  }
  throw Error(what);
};
let win;
const errors = [];
const run = (s) => win.webContents.executeJavaScript(s);
const wait = async (s) =>
  until(() => run(s), s).catch(async (e) => {
    throw Error(e.message + '\n' + (await run('document.body.innerText.slice(0, 900)')));
  });
const click = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).click()`);
const text = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).innerText`);
const shot = async (name) => {
  if (!process.env.CRFT_SCREENSHOTS) return;
  await delay(400);
  await win.webContents.capturePage();
  fs.writeFileSync(
    path.join(process.env.CRFT_SCREENSHOTS, name + '.png'),
    (await win.webContents.capturePage()).toPNG()
  );
};
const windowAt = (what) =>
  until(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(what)), what);
const lounge = async () => {
  win = await windowAt('http://127.0.0.1');
  win.webContents.on('console-message', (e) => e.level === 'error' && errors.push(e.message));
  await wait("!!document.querySelector('#si-pw')");
  assert.ok(
    !/crft account|حساب crft/i.test(await run('document.body.innerText')),
    'nothing about the account here'
  );
};
// signs in as this person, then Settings → CRFT account (the owner only)
const signIn = async (id, pin) => {
  await run(
    `(async()=>{const r=await api('/api/login','POST',{user_id:${id},pin:'${pin}'});sessionStorage.setItem('kurToken',r.token);location.reload()})();0`
  );
  await delay(500);
  await wait("!!document.querySelector('.nav,nav') && !!state.user");
  await run("document.querySelector('#save-currency')?.click()");
  await wait("!document.querySelector('#save-currency')");
  await run("document.querySelectorAll('.overlay').forEach(o => o._close?.())");
};
const accountPage = async () => {
  await signIn(1, 'owner-pass');
  await run("go('settings');0");
  await wait("!!document.querySelector('[data-stab=account]')");
  await click('[data-stab=account]');
  await wait("!!document.querySelector('#crft-account-here:not([hidden]) #acc-switch')");
};
const leaveToSignIn = async () => {
  await run('sessionStorage.clear();location.reload();0');
  await delay(500);
  await lounge();
};
const owner = (more = '') =>
  run(
    `(async()=>{const r=await api('/api/login','POST',{user_id:1,pin:'owner-pass'});state.token=r.token;${more}})()`
  );
const api = (method, url, body) =>
  run(`api(${JSON.stringify(url)}, ${JSON.stringify(method)}, ${JSON.stringify(body)})`);

async function branches() {
  // opened again to switch branch: the crft sign-in, with a way back to the lounge
  win = await windowAt('license.html');
  await wait("document.querySelector('#title').textContent === 'Switch branch'");
  assert.equal(await run("document.querySelector('#tolounge').hidden"), false);
  assert.ok(!fs.existsSync(asked), 'asked once');
  await shot('switch-signin');
  await click('#tolounge');
  await lounge();
}

async function test() {
  await lounge();
  await run(
    "(async()=>{const r=await api('/api/login','POST',{user_id:1,pin:'1234'});state.token=r.token;await api('/api/me/pin','POST',{current_pin:'1234',new_pin:'owner-pass'});state.token=(await api('/api/login','POST',{user_id:1,pin:'owner-pass'})).token;await api('/api/settings','PUT',{language:'en',cafe_name:'Corner',branch_name:'Corner'})})()"
  );
  await run('location.reload()');
  await delay(500);
  await lounge();
  await shot('signin-no-account');
  // nobody signed in, or somebody who is not the owner: the app itself says no
  assert.equal(await run('kurDesktop.account()'), null);
  await owner();
  const mona = await api('POST', '/api/users', { name: 'Mona', role: 'cashier', pin: '5678' });
  await signIn(mona.id, '5678');
  assert.equal(await run('kurDesktop.account(state.token)'), null);
  assert.deepEqual(await run('kurDesktop.accountSwitch(state.token)'), { ok: false });
  assert.deepEqual(await run("kurDesktop.accountLogout(state.token,'beans','right')"), { ok: false });
  assert.equal(reopened, 0);
  await owner();
  const boss = await api('POST', '/api/users', { name: 'Omar', role: 'admin', pin: '4321' });
  await signIn(boss.id, '4321');
  await run("go('settings');0");
  await wait("!!document.querySelector('[data-stab=general]')");
  assert.equal(await run("!!document.querySelector('[data-stab=account],#crft-account-here')"), false);
  assert.equal(await run('kurDesktop.account(state.token)'), null);
  // the owner; not on the account yet: it says what to do first
  await accountPage();
  assert.match(await text('#crft-account-here'), /Corner\s+Max plan/);
  assert.equal(await run("document.querySelector('#acc-switch').disabled"), true);
  assert.match(await text('#crft-account-here'), /first switch on Settings/);
  // on the account, but it cannot be reached: nothing changes
  await owner();
  await run("api('/api/cloud','PUT',{on:true})");
  await accountPage();
  await wait("!!document.querySelector('#acc-switch:not(:disabled)')");
  await shot('account');
  await click('#acc-switch');
  await wait("document.querySelector('#acc-status').classList.contains('bad')");
  assert.match(await text('#acc-status'), /nothing was changed/);
  assert.equal(await run("document.querySelector('#acc-switch').disabled"), false);
  assert.equal(reopened, 0);
  const save = Object.getOwnPropertyDescriptor(global.kurLounge, 'save');
  global.kurLounge.save = async () => {};
  await click('#acc-switch');
  await until(() => reopened === 1, 'opened again');
  assert.equal(fs.readFileSync(asked, 'utf8'), 'switch');
  assert.ok(fs.existsSync(licence), 'still signed in');
  fs.rmSync(asked);
  // logging out
  const leave = async (p) => {
    await run(
      `const f=document.querySelector('#acc-form');f.elements.username.value='beans';f.elements.password.value='${p}'`
    );
    await click('#acc-yes');
  };
  await accountPage();
  await click('#acc-out');
  await shot('account-out');
  await leave('wrong');
  await wait("document.querySelector('#acc-status').innerText.includes('Wrong')");
  assert.ok(fs.existsSync(licence));
  await run('delete window.f');
  await run("document.querySelector('#acc-form').elements.password.value='right'");
  await click('#acc-yes');
  await until(() => reopened === 2, 'opened again');
  assert.equal(fs.readFileSync(asked, 'utf8'), 'out');
  assert.ok(!fs.existsSync(licence) && fs.existsSync(licence + '.signed-out'));
  fs.rmSync(asked);
  Object.defineProperty(global.kurLounge, 'save', save);

  // a smaller plan in Arabic, then an activation key: no account, no button
  signedIn('pro');
  await run(
    "(async()=>{const r=await api('/api/login','POST',{user_id:1,pin:'owner-pass'});state.token=r.token;await api('/api/settings','PUT',{language:'ar'})})()"
  );
  await leaveToSignIn();
  await shot('signin-no-account-ar');
  await accountPage();
  await wait("document.querySelector('#crft-account-here').innerText.includes('Max')");
  assert.ok(!/Switch|Log out|Open on|plan/.test(await text('#crft-account-here')), 'all in Arabic');
  await shot('account-ar');
  fs.writeFileSync(licence, 'ABCDEFGH');
  assert.equal((await run('kurDesktop.account(state.token)')).kind, 'key');
  signedIn('max');

  const bad = errors.filter((e) => !/favicon|401|50[0-9]|404/.test(e));
  assert.deepEqual(bad, [], 'errors in the page');
}

app
  .whenReady()
  .then(process.env.SIGNIN_STEP === '2' ? branches : test)
  .then(
    () => {
      console.log('PASS sign-in screens');
      return 0;
    },
    (e) => {
      console.error(e);
      return 1;
    }
  )
  .then((code) => app.exit(code));
