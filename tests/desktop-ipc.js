'use strict';

// Record the real preload and main registrations while Electron is still waiting for readiness.
// Only the isolated Node process sees the fake Electron export. No server, UI or driver is started.
require('./isolate');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const methods = {
  printers: [],
  print: [[{ title: 'Test', html: '<p>Tea</p>' }], { printer: 'A', paper: '58' }],
  openFolder: ['folder'],
  pickFolder: [],
  pickDatabase: [],
  autostart: [false],
  openDrawer: ['A'],
  protection: [],
  encrypt: [false],
  ownerRecoveryAvailable: [],
  recoverOwner: [{ action: 'test' }],
  licenseId: [],
  licenseActivate: [''],
  licenseState: [],
  checkUpdates: [],
  licenseLogin: ['', ''],
  licenseChoose: [{ kind: 'keep' }],
  licenseBack: [],
  account: [''],
  accountSwitch: [''],
  accountLogout: ['', '', ''],
};

test('preload and main agree on every channel, parameter and return value', async (t) => {
  assert(!process.versions.electron);
  const app = new EventEmitter();
  const paths = { appData: process.env.APPDATA };
  app.isPackaged = false;
  app.requestSingleInstanceLock = () => true;
  app.setAppUserModelId = () => {};
  app.setPath = (name, value) => {
    paths[name] = value;
  };
  app.getPath = (name) => paths[name];
  app.whenReady = () => new Promise(() => {});
  const handlers = new Map(),
    calls = [];
  const result = Promise.resolve('result');
  let api;
  delete process.env.KUR_PRINT_PDF_DIR;
  const submitted = [];
  const pending = [];
  const timers = [];
  let destroyed = 0;
  class FakePrintWindow {
    constructor(opts) {
      assert.equal(opts.webPreferences.sandbox, true);
      this.webContents = {
        executeJavaScript: async () => true,
        print: (settings, reply) => {
          submitted.push(settings);
          pending.push(reply);
        },
      };
    }
    async loadURL(url) {
      assert(url.startsWith('data:text/html'));
    }
    isDestroyed() {
      return false;
    }
    destroy() {
      destroyed++;
    }
  }
  const electron = {
    BrowserWindow: FakePrintWindow,
    app,
    ipcMain: {
      handle(name, handler) {
        assert(!handlers.has(name), name);
        handlers.set(name, handler);
      },
    },
    contextBridge: {
      exposeInMainWorld(name, value) {
        assert.equal(name, 'kurDesktop');
        assert.equal(api, undefined);
        api = value;
      },
    },
    ipcRenderer: {
      invoke(...args) {
        calls.push(args);
        return result;
      },
    },
  };
  const key = require.resolve('electron');
  const previous = require.cache[key];
  t.after(() => {
    if (previous) require.cache[key] = previous;
    else delete require.cache[key];
  });
  require.cache[key] = { id: key, filename: key, loaded: true, exports: electron };
  delete process.env.KUR_DATA;
  process.env.KUR_DRAWER_FILE = path.join(process.env.LOCALAPPDATA, 'test-drawer');
  require('../main');
  require('../preload');
  const names = Object.keys(methods);
  assert.deepEqual(Object.keys(api), names);
  assert.deepEqual([...handlers.keys()].sort(), names.map((name) => 'kur:' + name).sort());
  for (const [name, args] of Object.entries(methods)) {
    assert.equal(api[name](...args, 'ignored'), result);
    assert.deepEqual(calls.shift(), ['kur:' + name, ...args]);
  }
  assert.equal(calls.length, 0);
  assert.equal(process.env.KUR_DATA, path.join(process.env.APPDATA, 'PlayStation Cyber', 'dev-data'));
  for (const name of ['window-all-closed', 'second-instance']) assert.equal(app.listenerCount(name), 1);
  assert.equal(app.listenerCount('before-quit'), 2); // the last backup, and the last cloud copy
  assert.equal(app.listenerCount('will-quit'), 2);

  const event = {
    sender: {
      getPrintersAsync: async () => [{ name: 'A', displayName: 'Front', isDefault: true }, { name: 'B' }],
    },
  };
  const invoke = (name, ...args) => handlers.get('kur:' + name)(event, ...args);
  assert.equal(await invoke('pickDatabase'), '');
  assert.equal(await invoke('ownerRecoveryAvailable'), false);
  assert.equal(await invoke('recoverOwner', {}), 'unavailable');
  assert.equal(await invoke('licenseActivate', ''), false);
  assert.deepEqual(await invoke('licenseLogin', '', ''), { ok: false });
  assert.equal(await invoke('checkUpdates'), undefined);
  assert.equal(await invoke('openFolder', path.join(process.env.KUR_DATA, '..', 'data-copy')), 'not allowed');
  assert.deepEqual(await invoke('protection'), { available: false });
  assert.deepEqual(await invoke('encrypt', true), { ok: false, error: 'Only in the installed app' });
  assert.equal(await invoke('autostart', true), null);
  assert.deepEqual(await invoke('printers'), [
    { name: 'A', label: 'Front', isDefault: true },
    { name: 'B', label: 'B', isDefault: false },
  ]);
  assert.deepEqual(await invoke('print', []), []);
  for (const [wanted, printer] of [
    ['__ask', 'A'],
    ['B', 'B'],
  ]) {
    assert.deepEqual(await invoke('openDrawer', wanted), { ok: true, printer });
    assert.equal(
      fs.readFileSync(process.env.KUR_DRAWER_FILE, 'utf8'),
      printer + '|1B 70 00 19 FA 1B 70 01 19 FA'
    );
  }
  // Drive the real handlers without ever calling a printer or a print dialog.
  t.mock.method(global, 'setTimeout', (fn, ms) => {
    assert.equal(ms, 45000);
    timers.push(fn);
  });
  const flush = () => new Promise((done) => setImmediate(done));
  const slip = { title: 'Kitchen', html: '<b>Tea</b>' };
  const batch = invoke('print', [slip, slip], { printer: 'B' });
  await flush();
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].deviceName, 'B');
  pending.shift()(false, 'Offline');
  await flush();
  assert.equal(submitted.length, 2);
  pending.shift()(true);
  assert.deepEqual(await batch, [{ ok: false, error: 'Offline' }, { ok: true }]);
  assert.equal(destroyed, 2);
  assert.match(
    fs.readFileSync(path.join(process.env.KUR_DATA, 'logs', 'play.log'), 'utf8'),
    /Kitchen.*Offline/
  );
  const stalled = invoke('print', [slip], { printer: '__ask' });
  await flush();
  assert.equal(submitted[2].silent, false);
  timers.at(-1)();
  assert.match((await stalled)[0].error, /too long to print/);
  pending.shift()(true);
  await flush();
  assert.equal(destroyed, 3);
  assert.equal(submitted.length, 3);
  event.sender.getPrintersAsync = async () => {
    throw Error('Unavailable');
  };
  assert.match((await invoke('print', [slip], { direct: true }))[0].error, /No printer chosen/);
  assert.deepEqual(await invoke('openDrawer'), { ok: false, error: 'Unavailable' });
});
