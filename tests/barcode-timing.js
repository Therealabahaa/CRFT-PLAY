'use strict';

// INV-001 acceptance: a scan into the delivery cost field restores the cost and opens the chooser, also past the old 60 ms limit.
// Run with node -r ./tests/isolate.js tests/barcode-timing.js. tests/barcode-scanning.js covers more pauses, the till and typed prices.
const assert = require('node:assert/strict');

function scan(gap) {
  const field = document.querySelector('#pl [data-f=cost]');
  const input = (value) => {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  input('300');
  field.focus();
  const keys = [...'21001', 'Enter'];
  for (const [i, key] of keys.entries()) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    // Control only the event timestamps, independently of OS scheduling and browser load.
    Object.defineProperty(event, 'timeStamp', { value: 1000 + i + (i >= 2 ? gap - 1 : 0) });
    field.dispatchEvent(event);
    if (key !== 'Enter') input(field.value + key);
  }
  return { cost: field.value, chooser: !!document.querySelector('[data-g]') };
}

async function observe(app) {
  const { BrowserWindow } = require('electron');
  const { setTimeout: delay } = require('node:timers/promises');
  const { TEST_PORT, TEST_TOKEN } = process.env;
  assert.match(TEST_PORT, /^\d+$/);
  app.setPath('userData', process.env.LOCALAPPDATA);
  app.disableHardwareAcceleration();
  await app.whenReady();
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  const run = (script) => win.webContents.executeJavaScript(script);
  const url = 'http://127.0.0.1:' + TEST_PORT;
  await win.loadURL(url);
  await run("sessionStorage.setItem('kurToken'," + JSON.stringify(TEST_TOKEN) + ')');
  for (const gap of [1, 60, 61, 84, 150]) {
    await win.loadURL(url + '/?test=en&gap=' + gap + '#pos');
    for (let n = 0; n < 100 && !(await run("!!document.querySelector('#pos-items .tile')")); n++) await delay(50);
    assert.ok(
      await run("!!document.querySelector('#pos-items .tile')"),
      await run('document.body.innerText.slice(-180)')
    );
    await run('loadIngs().then(()=>receiveModal(activeIngs().find(g=>g.name==="Water").id))');
    const result = await run('(' + scan.toString() + ')(' + gap + ')');
    console.log(gap + ' ms', result);
    assert.deepEqual(result, { cost: '300', chooser: true });
  }
}

if (process.versions.electron) {
  const { app } = require('electron');
  observe(app).then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    }
  );
} else {
  const test = require('node:test');
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  require('./isolate');
  test('Receive stock keeps the cost and opens the chooser when a scanner pauses mid-code', async (t) => {
    const { request, token, port } = await require('./test-cafe')(t);
    await request('PUT', '/api/settings', { barcode_sales: '1', language: 'en' });
    await request('POST', '/api/shifts/open', {});
    for (const name of ['Water', 'Soda'])
      await request('POST', '/api/items', {
        name,
        barcode: '21001',
        price: 10,
        unit_cost: 3,
        opening_qty: 50,
      });
    const purchases = await request('GET', '/api/purchases');
    const env = { ...process.env, TEST_PORT: String(port), TEST_TOKEN: token() };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(require('electron'), [__filename], {
      env,
      timeout: 45000,
      windowsHide: true,
    });
    t.diagnostic(stdout.trim());
    assert.deepEqual(await request('GET', '/api/purchases'), purchases);
  });
}
