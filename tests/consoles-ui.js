'use strict';
// 🎮 Settings → PlayStation control and what the till shows of it, in a real window, with a pretend PlayStation
// (tests/fake-playstation.js). Run with electron tests/consoles-ui.js.
const { app, BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fakePlayStation = require('./fake-playstation');
const { parts } = require('../backend/lounge/playstation/protocol');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'play-consoles-ui-'));
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
app.setPath('userData', temp);
app.disableHardwareAcceleration();
let child, db;

async function test() {
  const port = 49000 + Math.floor(Math.random() * 600); // Windows keeps 49664 and up for itself
  const url = 'http://127.0.0.1:' + port;
  const tv = await fakePlayStation({ address: '127.0.20.2', id: 'AA01', name: 'PS5-101', on: true });
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    LOCALAPPDATA: temp,
    APPDATA: temp,
    KUR_DATA: temp,
    PORT: String(port),
    KUR_LAN: '',
    KUR_REMOTE_LINK: '',
    KUR_NO_TG_BOT: '1',
    KUR_PS_TEST: JSON.stringify({
      extra: ['127.0.20.2'],
      near: false,
      pace: { tick: 150, look: 300, listen: 250, wake: 1500, rest: 1200, alone: 700, again: 60000, setup: 0 },
    }),
  };
  delete env.KUR_PLAIN;
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let n = 0; n < 150; n++) {
    if (child.exitCode !== null) throw Error('Test server exited');
    if (await fetch(url + '/api/login-info').then((r) => r.ok).catch(() => false)) break; // prettier-ignore
    await delay(100);
  }
  const win = new BrowserWindow({ show: false, width: 1366, height: 768, webPreferences: { backgroundThrottling: false } }); // prettier-ignore
  const errors = [];
  win.webContents.on('console-message', (d) => {
    if (d.level === 'error' && !/status of (400|502)/.test(d.message)) errors.push(d.message); // a refused code is a 502, on purpose
  });
  const run = (s) =>
    win.webContents.executeJavaScript(s).catch((err) => {
      throw Error(err.message + ' in ' + s.slice(0, 200));
    });
  const wait = async (s) => {
    for (let n = 0; n < 120; n++) {
      if (await run(s)) return;
      await delay(80);
    }
    throw Error(s + ' … ' + (await run('document.body.innerText')).slice(-500));
  };
  const click = async (sel) => {
    await wait(`(b=>b&&b.getClientRects().length>0&&!b.disabled)(document.querySelector(${JSON.stringify(sel)}))`);
    await run(`document.querySelector(${JSON.stringify(sel)}).click()`);
    await delay(60);
  };
  const type = (sel, value) =>
    run(
      `(()=>{const i=document.querySelector(${JSON.stringify(sel)});i.value=${JSON.stringify(value)};i.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
  const has = (sel, words) =>
    wait(`(document.querySelector(${JSON.stringify(sel)})?.innerText||'').includes(${JSON.stringify(words)})`);
  const shot = async (name) => {
    if (!process.env.CRFT_SCREENSHOTS) return;
    await win.webContents.capturePage(); // the first picture of a hidden window can be an old one
    await delay(250);
    const png = (await win.webContents.capturePage()).toPNG();
    fs.writeFileSync(path.join(process.env.CRFT_SCREENSHOTS, name + '.png'), png);
  };
  const api = (p, method, body) =>
    run(`api(${JSON.stringify(p)},${JSON.stringify(method || 'GET')},${JSON.stringify(body)})`);
  const until = async (what, check) => {
    for (let n = 0; n < 150; n++) {
      if (await check()) return;
      await delay(60);
    }
    throw Error('never happened: ' + what);
  };
  const tidy = async (where) => {
    // nothing wider than the screen, and the window's buttons in sight
    assert.ok((await run('document.documentElement.scrollWidth - innerWidth')) <= 1, where + ' is too wide');
    const footer = await run(
      "(f=>!f||f.getBoundingClientRect().bottom<=innerHeight+1)(document.querySelector('.overlay .modal-f'))"
    );
    assert.ok(footer, where + ': the buttons are out of sight');
  };

  await win.loadURL(url);
  await run(
    `api('/api/login','POST',{user_id:1,pin:'1234'}).then(r=>{sessionStorage.setItem('kurToken',r.token);state.token=r.token})`
  );
  await api('/api/settings', 'PUT', { language: 'en', currency: 'EGP', auto_print: '0', play_sound: '0' });
  await api('/api/shifts/open', 'POST', {});
  const one = (await api('/api/rooms', 'POST', { name: 'Room 1', kind: 'PS5', rate: 60 })).id;
  await api('/api/rooms', 'POST', { name: 'Room 2', kind: 'PS4', rate: 40 });
  await api('/api/rooms', 'POST', { name: 'Billiards', kind: 'billiards', rate: 40 });

  // ---- off to begin with; one switch opens the rest
  const settings = async (lang, size = '') => {
    await win.loadURL(url + '/?test=' + lang + size + '#settings');
    await click('[data-stab=consoles]');
  };
  await settings('en');
  assert.equal(await run("document.querySelector('[data-ps=ps_control]').checked"), false);
  assert.equal(await run("document.querySelector('#ps-rooms').hidden && document.querySelector('#ps-more').hidden"), true); // prettier-ignore
  await shot('consoles-off-en');
  await click('[data-ps=ps_control]');
  await wait("document.querySelectorAll('.ps-row').length === 2");
  assert.equal((await api('/api/me')).settings.ps_control, '1');
  await click('[data-ps=ps_time_up_off]');
  await until('the choice is saved', async () => (await api('/api/me')).settings.ps_time_up_off === '0');
  await click('[data-ps=ps_time_up_off]');
  await until('the choice is saved', async () => (await api('/api/me')).settings.ps_time_up_off === '1');
  console.log('PASS off until it is switched on, and only PlayStation rooms are listed');

  // ---- linking: a sign-in address that is wrong, then a wrong code, then the right one
  await click(`[data-link="${one}"]`);
  await wait("!!document.querySelector('.ps-found')");
  assert.equal(await run("document.querySelector('#ps-code').hidden"), true, 'the account first');
  assert.match(await run("document.querySelector('#ps-open').href"), /^https:\/\/[a-z.]*sonyentertainmentnetwork\.com\//);
  await type('[name=address]', 'hello');
  await click('#ps-paste');
  await has('.ps-wrong', 'Copy the whole address');
  assert.equal(await run("document.querySelector('#ps-ok').disabled"), true);
  await tidy('linking');
  await shot('link-sign-in-en');
  await run("document.querySelector('.overlay')._close()");

  db = new DatabaseSync(path.join(temp, 'play.db'));
  db.exec('PRAGMA busy_timeout = 4000');
  const account = parts.accountNumber('4242424242424242');
  db.prepare("INSERT INTO psn_accounts(id, name, added_at) VALUES (?, 'arena', 1)").run(account); // signed in on PlayStation's page
  await settings('en', '2');
  await click(`[data-link="${one}"]`);
  await wait("document.querySelector('[name=which]')?.checked && !document.querySelector('#ps-code').hidden");
  assert.equal(await run("document.querySelector('#ps-ok').disabled"), true, 'the code first');
  tv.showCode('13374201', account);
  await type('[name=pin]', '١١١١ ٢٢٢٢');
  assert.equal(await run("document.querySelector('[name=pin]').value"), '1111 2222');
  await click('#ps-ok');
  await has('.ps-wrong', 'did not accept the code');
  await tidy('linking');
  await shot('link-code-en');
  await type('[name=pin]', '1337 4201');
  await click('#ps-ok');
  await wait("!document.querySelector('.overlay')");
  await has('.ps-row', 'PS5-101');
  await until('it is on with no clock, so it is turned off', () => !tv.on);
  await has('.ps-row', 'Off');
  await shot('consoles-on-en');
  await click(`[data-try="${one}"]`);
  await until('it turns on from Settings', () => tv.on);
  console.log('PASS linking a PlayStation and trying it');

  // ---- the till: nothing extra while all is well, the 5 minutes, the end, and one that does not answer
  await until('off again', () => !tv.on);
  await win.loadURL(url + '/?test=till#tables');
  const card = `[data-room="${one}"]`;
  await wait(`!!document.querySelector('${card}')`);
  await api(`/api/rooms/${one}/start`, 'POST', { planned_minutes: 60 });
  await until('on with the clock', () => tv.on);
  await run('loungeUI.watch()');
  await wait(`!!document.querySelector('${card} .lg-clock') && !document.querySelector('${card} .lg-ps')`);
  const ago = (minutes) =>
    db.prepare('UPDATE play_segments SET start_at = start_at - ? WHERE end_at IS NULL').run(Math.round(minutes * 60000));
  ago(55.2);
  await run('loungeUI.watch()');
  await wait("document.body.innerText.includes('Room 1: 5 minutes left')");
  await shot('five-minutes-en');
  ago(5);
  await until('off at the end of the time', () => !tv.on);
  await wait("document.body.innerText.includes('the PlayStation is off and the clock stopped')");
  await has(card, 'Time is up');
  assert.doesNotMatch(await run('document.body.innerText'), /Room 1: time is up/, 'told once');
  await click(card);
  await wait("!!document.querySelector('#lc-resume')");
  assert.doesNotMatch(await run("document.querySelector('.lg-panel').innerText"), /Paused/);
  await tidy('the room');
  await shot('time-up-en');
  await run("document.querySelector('.overlay')._close()");
  tv.silent = true;
  await api(`/api/rooms/${one}/change`, 'POST', { planned_minutes: 120 });
  await wait("document.body.innerText.includes('Room 1: the PlayStation didn’t turn on')");
  await has(card, 'PlayStation');
  assert.equal((await api('/api/rooms')).rooms.find((r) => r.id === one).session.status, 'active', 'the clock goes on');
  await click(card);
  await wait("!!document.querySelector('#lc-ps')");
  await tidy('the room');
  await shot('no-answer-en');
  tv.silent = false;
  await click('#lc-ps');
  await until('on when asked again', () => tv.on);
  await run("document.querySelectorAll('.overlay').forEach(o=>o._close())");
  await wait(`!document.querySelector('${card} .lg-ps')`);
  await api(`/api/rooms/${one}/pause`, 'POST', {});
  await until('off while paused', () => !tv.on);
  console.log('PASS the till: 5 minutes, the end of the time, and a PlayStation that does not answer');

  // ---- Arabic, and a phone
  await api('/api/settings', 'PUT', { language: 'ar' });
  for (const [size, width, height] of [
    ['pc', 1366, 768],
    ['phone', 400, 800],
  ]) {
    win.setSize(width, height);
    await settings('ar', size);
    await has('.ps-row', 'PS5-101');
    const english = (await run("document.querySelector('[data-spage=consoles]').innerText")).replace(/PS[45](-101)?|Room \d/g, ''); // prettier-ignore
    assert.doesNotMatch(english, /[A-Za-z]{3}/);
    await tidy('Settings in Arabic');
    await shot('consoles-ar-' + size);
    await click('[data-link]');
    await wait("document.querySelector('.ps-found, #ps-again')");
    await tidy('linking in Arabic');
    await shot('link-ar-' + size);
    await run("document.querySelector('.overlay')._close()");
  }
  await click('[data-off]');
  await wait("!!document.querySelector('.overlay .modal-f .btn:not([data-close])')");
  await run("[...document.querySelectorAll('.overlay .modal-f .btn')].pop().click()");
  await wait("!document.querySelector('[data-off]')");
  assert.deepEqual(errors, []);
  console.log('PASS in Arabic, on a phone, and unlinking');
  await tv.close();
}

app
  .whenReady()
  .then(test)
  .then(
    () => 0,
    (err) => {
      console.error(err);
      return 1;
    }
  )
  .then((code) => {
    db?.close();
    child?.kill();
    app.exit(code);
  });
