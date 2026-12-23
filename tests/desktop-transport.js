'use strict';
// Stub the spooler boundary. No child processes, printers or Windows settings are touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const cp = require('node:child_process');
const flush = () => new Promise((done) => setImmediate(done));
test('raw spool jobs serialize across helper termination, restart and timeout', async (t) => {
  const app = new EventEmitter();
  const key = require.resolve('electron');
  require.cache[key] = { id: key, filename: key, loaded: true, exports: { app, ipcMain: { handle() {} } } };
  t.after(() => {
    delete require.cache[key];
  });
  const procs = [],
    written = [],
    timers = [];
  process.env.KUR_DRAWER_FILE = 'simulation';
  t.mock.method(cp, 'spawn', (cmd, args, opts) => {
    assert.equal(cmd, 'powershell.exe');
    assert(opts.windowsHide);
    const p = new EventEmitter();
    p.stdin = { write: (s) => written.push(s) };
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    p.kill = () => {
      p.killed = true;
    };
    procs.push(p);
    return p;
  });
  t.mock.method(global, 'setTimeout', (fn, ms) => {
    timers.push({ fn, ms });
    return 0;
  });
  const { registerDrawer, drawerSend } = require('../desktop/printer-transport');
  registerDrawer();
  const send = (name) => drawerSend(name, Buffer.from('abc'));
  const first = send('Kitchen'),
    second = send('Counter');
  await flush();
  assert.equal(procs.length, 1);
  procs[0].stdout.emit('data', 'REA');
  procs[0].stdout.emit('data', 'DY\r\n');
  await flush();
  assert.deepEqual(written, ['YWJj|Kitchen\n']);
  procs[0].stdout.emit('data', 'RESULT|OK\n');
  assert.equal(await first, 'OK');
  await flush();
  assert.equal(written[1], 'YWJj|Counter\n');
  procs[0].emit('exit');
  assert.match(await second, /printing helper stopped/);
  const retry = send('Counter');
  await flush();
  assert.equal(procs.length, 2);
  procs[1].stdout.emit('data', 'READY\n');
  await flush();
  assert.equal(written[2], 'YWJj|Counter\n');
  procs[1].stdout.emit('data', 'RESULT|OK\n');
  assert.equal(await retry, 'OK');
  const timeout = send('Kitchen');
  await flush();
  assert.deepEqual(
    timers.map((x) => x.ms),
    [25000, 30000, 25000, 30000, 25000, 30000, 25000, 30000]
  );
  timers.at(-1).fn();
  assert.equal(await timeout, 'The printer did not answer');
  app.emit('will-quit');
  assert.equal(procs[1].killed, true);
});
