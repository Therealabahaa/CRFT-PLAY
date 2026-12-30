'use strict';
// The windows of the main-copy screen tests (main-copy-ui.js), and running one of them.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'lounge-main-ui-')));
app.disableHardwareAcceleration();
const errors = [];
const screen = (width, partition) => {
  const win = new BrowserWindow({
    show: false,
    width,
    height: 900,
    webPreferences: { backgroundThrottling: false, session: session.fromPartition(partition) },
  });
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' && !/ERR_|503|502|401/.test(e.message)) errors.push(e.message);
  });
  const run = (s) => win.webContents.executeJavaScript(s);
  const wait = async (s, n = 150) => {
    for (; n; n--) {
      if (await run(s).catch(() => false)) return;
      await delay(80);
    }
    throw Error(s + '\n' + (await run('document.body.innerText.slice(0, 1500)')));
  };
  return {
    win,
    run,
    wait,
    click: (sel) => run(`document.querySelector(${JSON.stringify(sel)}).click()`),
    text: (sel) => run(`document.querySelector(${JSON.stringify(sel)}).innerText`),
    async shot(name) {
      assert.ok(await run('document.documentElement.scrollWidth <= innerWidth + 1'), name + ' is too wide');
      if (!process.env.CRFT_SCREENSHOTS) return;
      await win.webContents.capturePage(); // a hidden window's first picture can be an old one
      await delay(500);
      fs.writeFileSync(
        path.join(process.env.CRFT_SCREENSHOTS, name + '.png'),
        (await win.webContents.capturePage()).toPNG()
      );
    },
    async open(url, token) {
      await win.loadURL(url);
      if (token) await run(`sessionStorage.setItem('kurToken',${JSON.stringify(token)})`);
      await win.loadURL(url + '/?' + Math.random() + '#settings');
    },
  };
};

function run(name, test, after) {
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    let code = 0;
    try {
      await test();
      console.log(name + ': the screens work');
    } catch (e) {
      code = 1;
      console.error(e);
    }
    for (const w of BrowserWindow.getAllWindows()) w.destroy();
    for (const fn of after) await fn();
    app.exit(code);
  });
}
module.exports = { run, screen, errors };
