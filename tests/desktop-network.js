'use strict';
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const http = require('node:http');
const { Readable } = require('node:stream');
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('synthetic relay failures, expiry, reconnect, heartbeat, interrupted and duplicate requests', async (t) => {
  process.env.CRFT_REMOTE_URL = 'http://127.0.0.1:1';
  const checks = [],
    sockets = [],
    requests = [],
    scheduled = [],
    logs = [];
  const session = require('node:crypto').randomUUID() + '.test';
  let now = 10000000;
  t.mock.method(Date, 'now', () => now);
  for (const name of ['setTimeout', 'setInterval'])
    t.mock.method(global, name, (fn, ms) => {
      scheduled.push({ fn, ms });
      return { unref() {} };
    });
  const fire = (ms) => scheduled.findLast((t) => t.ms === ms).fn();
  class Socket {
    constructor(url, protocols) {
      assert.equal(url, 'ws://127.0.0.1:1/__crft/agent');
      assert.deepEqual(protocols, ['crft-agent', session]);
      sockets.push(this);
      this.messages = [];
    }
    send(m) {
      this.messages.push(m);
    }
    close() {
      this.onclose({ code: 1006 });
    }
    receive(data) {
      this.onmessage({ data: JSON.stringify(data) });
    }
  }
  const original = global.WebSocket;
  global.WebSocket = Socket;
  t.after(() => {
    global.WebSocket = original;
  });
  t.mock.method(http, 'request', (target, opts, cb) => {
    const req = new EventEmitter();
    req.destroy = (e) => {
      req.destroyed = true;
      if (e) req.emit('error', e);
    };
    if (target instanceof URL) {
      assert.equal(target.pathname, '/__crft/agent-check');
      assert.equal(opts.timeout, 15000);
      req.end = (body) => {
        assert.equal(JSON.parse(body).token, session);
        checks.push({
          req,
          answer: (status, reply) => {
            const r = Readable.from([JSON.stringify(reply)]);
            r.statusCode = status;
            cb(r);
          },
        });
      };
    } else {
      assert.equal(target.host, '127.0.0.1');
      req.end = () => requests.push(req);
    }
    return req;
  });
  const link = require('../remote-link')({
    port: () => 41000,
    token: () => session,
    enabled: () => true,
    owner: () => true,
    log: (m) => logs.push(m),
  });
  fire(3000);
  fire(5000);
  assert.equal(checks.length, 1);
  checks[0].req.emit('timeout');
  await flush();
  assert.match(link.status().error, /internet/);
  now += 9999;
  fire(5000);
  assert.equal(checks.length, 1);
  now++;
  fire(5000);
  checks[1].answer(503, { ok: false, error: 'down' });
  await flush();
  assert.equal(link.status().error, 'down');
  now += 20000;
  fire(5000);
  checks[2].answer(401, { ok: false, error: 'expired' });
  await flush();
  assert.equal(link.status().error, 'expired');
  now += 599999;
  fire(5000);
  assert.equal(checks.length, 3);
  now++;
  fire(5000);
  checks[3].answer(200, { ok: true });
  await flush();
  const socket = sockets[0];
  socket.onopen();
  assert(link.status().connected);
  const message = { t: 'req', id: 5, path: '/api/public/info' };
  socket.receive(message);
  socket.receive({ t: 'cancel', id: 5 });
  assert(requests[0].destroyed);
  socket.receive(message);
  fire(25000);
  assert.deepEqual(socket.messages, ['ping']);
  now += 71000;
  fire(25000);
  assert(!link.status().connected);
  assert(requests[1].destroyed);
  assert.equal(logs.length, 1);
  now += 10000;
  fire(5000);
  checks[4].answer(200, { ok: true });
  await flush();
  sockets[1].onopen();
  assert(link.status().connected);
  link.now();
  link.now();
  assert.equal(checks.length, 5);
  sockets[1].close();
  link.now();
  assert.equal(checks.length, 6);
  link.stopPolling();
  checks[5].answer(200, { ok: true });
  await flush();
  assert.equal(sockets.length, 2);
  assert.equal(link.status().connected, false);
});

test('Telegram failure is logged and a subsequent notification succeeds', async (t) => {
  process.env.KUR_NO_TG_BOT = '1';
  const errors = [];
  const db = new (require('node:sqlite').DatabaseSync)(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE notifications(id INTEGER PRIMARY KEY, kind,recipient,text,ok,error)');
  let send,
    offline = true;
  t.mock.method(global, 'fetch', async () => {
    if (offline) throw Error('offline');
    return { ok: true, json: async () => ({ ok: true }) };
  });
  require('../telegram')({
    db,
    route(method, name, auth, handler) {
      if (name === '/api/whatsapp/test') send = handler;
    },
    waReady: () => true,
    waConfig: () => ({}),
    getSettings: () => ({ cafe_name: 'Example' }),
    logError: (...args) => errors.push(args),
  });
  assert.deepEqual((await send()).results, [{ owner: 'Telegram', ok: false, error: 'offline' }]);
  offline = false;
  assert.deepEqual((await send()).results, [{ owner: 'Telegram', ok: true }]);
  assert.deepEqual(
    db
      .prepare('SELECT ok,error FROM notifications ORDER BY id')
      .all()
      .map((r) => [r.ok, r.error]),
    [
      [0, 'offline'],
      [1, null],
    ]
  );
  assert.equal(errors.length, 1);
});
