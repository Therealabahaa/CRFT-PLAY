'use strict';
// For the screen tests of the Inventory: a till of its own (tests/test-cafe.js), windows on it, and running the test.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'play-screen-'));
Object.assign(process.env, { LOCALAPPDATA: temp, APPDATA: temp, KUR_NO_TG_BOT: '1', KUR_REMOTE_LINK: '' });
delete process.env.KUR_PLAIN;
app.setPath('userData', temp);
app.disableHardwareAcceleration();
const delay = (ms) => new Promise((done) => setTimeout(done, ms)),
  after = [],
  errors = [];

async function till() {
  // only the program of the till runs as Node: with this left on, the windows would not open
  process.env.ELECTRON_RUN_AS_NODE = '1';
  const starting = require('./test-cafe')({ after: (fn) => after.push(fn) });
  delete process.env.ELECTRON_RUN_AS_NODE;
  const shop = await starting;
  return {
    ...shop,
    url: 'http://127.0.0.1:' + shop.port,
    boss: (method, endpoint, body, status) => shop.request(method, '/api/' + endpoint, body, status),
  };
}
// width, height and a name of its own for each window: each one is another person at another screen
const screen = (width, height, name) => {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    webPreferences: { backgroundThrottling: false, session: session.fromPartition(name) },
  });
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' && !/ERR_|status of (400|409)/.test(e.message)) errors.push(e.message);
  });
  const q = JSON.stringify;
  const run = (s) =>
    win.webContents.executeJavaScript(s).catch((e) => {
      throw Error(e.message + ' in ' + s.slice(0, 300));
    });
  const wait = async (s, n = 150) => {
    for (; n; n--) {
      if (await run(s).catch(() => false)) return;
      await delay(80);
    }
    throw Error(
      s +
        '\n' +
        (await run(
          "(document.querySelector('#toasts')?.innerText||'')+'\\n'+document.body.innerText.slice(-1200)"
        ))
    );
  };
  const page = {
    win,
    run,
    wait,
    click: (sel) => run(`document.querySelector(${q(sel)}).click();0`),
    // what is written there, on one line
    text: (sel) => run(`document.querySelector(${q(sel)}).innerText.replace(/\\s+/g,' ').trim()`),
    all: (sel, how = 'x.innerText') =>
      run(`[...document.querySelectorAll(${q(sel)})].map(x=>String(${how}).replace(/\\s+/g,' ').trim())`),
    type: (sel, value) =>
      run(
        `(()=>{const x=document.querySelector(${q(sel)});x.value=${q(String(value))};x.dispatchEvent(new Event('input',{bubbles:true}));x.dispatchEvent(new Event('change',{bubbles:true}));return 0})()`
      ),
    closed: () => wait("!document.querySelector('#modal-root .overlay')"),
    async toasted(s) {
      await wait(`[...document.querySelectorAll('#toasts .toast')].some(x=>x.textContent.includes(${q(s)}))`);
      await run("document.querySelector('#toasts').innerHTML='';0");
    },
    // nothing sticks out at the side; a picture when CRFT_SCREENSHOTS names a folder
    async shot(file) {
      assert.ok(await run('document.documentElement.scrollWidth <= innerWidth + 1'), file + ' is too wide');
      if (!process.env.CRFT_SCREENSHOTS) return;
      await win.webContents.capturePage(); // a hidden window's first picture can be an old one
      await delay(500);
      const picture = (await win.webContents.capturePage()).toPNG();
      fs.writeFileSync(path.join(process.env.CRFT_SCREENSHOTS, file + '.png'), picture);
    },
    async open(url, token, view = '') {
      await win.loadURL(url);
      await run(`sessionStorage.setItem('kurToken',${q(token)});0`);
      await page.go(url, view);
    },
    go: (url, view = '') => win.loadURL(url + '/?' + Math.random() + '#' + view),
    async inventory(url, token) {
      await page.open(url, token);
      await wait("!!state.user&&!!document.querySelector('#main')?.innerText.trim()"); // its first screen is open
      await run("document.querySelector('.modal [data-close]')?.click();go('inventory');0");
      await wait("!!document.querySelector('#stk-rows tr')");
    },
  };
  return page;
};

function run(name, test) {
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    let code = 0;
    try {
      await test();
      assert.deepEqual(errors, []);
      console.log(name + ': the screens work');
    } catch (e) {
      code = 1;
      console.error(e, errors);
    }
    for (const w of BrowserWindow.getAllWindows()) w.destroy();
    for (const fn of after) await fn();
    app.exit(code);
  });
}
module.exports = { till, screen, run };
