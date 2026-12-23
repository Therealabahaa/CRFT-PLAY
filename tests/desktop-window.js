'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const http = require('node:http');

test('window options, external links, zoom, recovery and readiness retry contract', (t) => {
  const wc = new EventEmitter(),
    win = new EventEmitter();
  const events = [],
    timeouts = [];
  const later = (fn, ms) => timeouts.push({ fn, ms });
  t.mock.method(global, 'setTimeout', later);
  const key = require.resolve('electron');
  const electron = {
    BrowserWindow: { getAllWindows: () => [win, { destroy: () => events.push('close') }] },
    Menu: { setApplicationMenu: (value) => events.push(value) },
    shell: { openExternal: (url) => events.push(url) },
    app: { quit: () => events.push('quit') },
  };
  require.cache[key] = { id: key, filename: key, loaded: true, exports: electron };
  t.after(() => {
    delete require.cache[key];
  });
  Object.assign(wc, {
    setWindowOpenHandler: (fn) => (wc.open = fn),
    setVisualZoomLevelLimits: (a, b) => events.push([a, b]),
    setZoomLevel: (n) => events.push(n),
  });
  Object.assign(win, {
    webContents: wc,
    loadURL: (url) => events.push(url),
    maximize: () => events.push('maximize'),
    show: () => events.push('show'),
    isDestroyed: () => false,
  });
  const { configureWindow, windowOptions } = require('../desktop/till-window');
  const root = path.resolve(__dirname, '..');
  assert.deepEqual(windowOptions(root).webPreferences, {
    preload: path.join(root, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
  });
  const base = 'http://127.0.0.1:43210';
  configureWindow(win, 43210);
  win.emit('ready-to-show');
  wc.emit('did-finish-load');
  assert.deepEqual(events.splice(0), [null, base, [1, 1], 'maximize', 'show', 'close', 0]);
  wc.emit('will-navigate', { preventDefault: () => events.push('block') }, 'https://example.invalid/');
  assert.deepEqual(wc.open({ url: base }), { action: 'deny' });
  assert.deepEqual(events.splice(0), ['block', 'https://example.invalid/']);
  wc.emit('did-fail-load', null, -3, '', '', true);
  wc.emit('did-fail-load', null, -2, '', '', false);
  wc.emit('render-process-gone');
  wc.emit('did-fail-load', null, -2, '', '', true);
  assert.deepEqual(
    timeouts.map((x) => x.ms),
    [500, 1000]
  );
  timeouts.shift().fn();
  win.isDestroyed = () => true;
  timeouts.shift().fn();
  assert.deepEqual(events.splice(0), [base]);
  const { waitForServer } = require('../desktop/local-server');
  let reply, request;
  t.mock.method(http, 'get', (opts, cb) => {
    assert.deepEqual(opts, { port: 43210, path: '/api/public/info' });
    reply = cb;
    request = new EventEmitter();
    return request;
  });
  waitForServer(43210, () => events.push('ready'));
  request.emit('error');
  assert.equal(timeouts[0].ms, 150);
  timeouts.shift().fn();
  reply({ resume: () => events.push('drain') });
  assert.deepEqual(events.splice(0), ['drain', 'ready']);
  waitForServer(43210, () => assert.fail());
  for (let i = 0; i <= 81; i++) {
    request.emit('error');
    if (i <= 80) timeouts.shift().fn();
  }
  assert.deepEqual(events, ['quit']);
});
