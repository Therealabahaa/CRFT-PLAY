'use strict';

// Force the problematic interleaving without sleeping or opening a listening socket.
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');

test('LIFE-001: stop both remote polls before database closure', (t) => {
  Object.assign(process.env, {
    KUR_DATA: path.join(process.env.LOCALAPPDATA, 'shop'),
    KUR_LAN: '',
    KUR_PLAN: 'max',
    KUR_REMOTE_LINK: '',
    KUR_NO_TG_BOT: '1',
    CRFT_REMOTE_URL: 'http://127.0.0.1:1',
  });
  const polls = [];
  t.mock.method(http.Server.prototype, 'listen', function () {
    return this;
  });
  for (const name of ['setTimeout', 'setInterval']) {
    const schedule = global[name];
    t.mock.method(global, name, (fn, ms, ...args) => {
      if (fn.name === 'tick' && new Error().stack.includes('remote-link.js')) {
        const handle = { fn, ms, unref() {} };
        polls.push(handle);
        return handle;
      }
      return schedule(fn, ms, ...args);
    });
  }
  const cleared = [];
  for (const name of ['clearTimeout', 'clearInterval']) {
    const clear = global[name];
    t.mock.method(global, name, (h) => {
      if (polls.includes(h)) cleared.push([name, h.ms]);
      else clear(h);
    });
  }
  require('../server');
  assert.deepEqual(
    polls.map((p) => p.ms),
    [3000, 5000]
  );
  for (const p of polls) assert.doesNotThrow(p.fn);
  global.kurBackupNow();
  global.kurCloseDb();
  for (const p of polls) assert.doesNotThrow(p.fn);
  assert.deepEqual(cleared, [
    ['clearTimeout', 3000],
    ['clearInterval', 5000],
  ]);
  const db = new DatabaseSync(path.join(process.env.KUR_DATA, 'play.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    db.close();
  }
});
