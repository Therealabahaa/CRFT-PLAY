'use strict';
// Three real programs for the main-copy tests: a stand-in crft.live, the crft server (cloud-host, with the lounge's main copy) and the lounge's PC. The
// internet is a line between them that a test can cut, or that loses one answer. SHOW_LOGS=1 prints what they said.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');
const { outline, schemaOf } = require('../backend/sync/rows');

const freePort = () =>
  new Promise((ok) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
const until = async (what, fn, ms = 20000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await delay(80)) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
  }
  assert.fail(`timed out: ${what} (${last?.message || JSON.stringify(last)})`);
};

// the internet between the lounge and the crft server
async function wire(to) {
  const lines = new Set();
  let cut = false,
    eatAnswer = 0; // let the request through, lose the answer
  const server = net.createServer((a) => {
    if (cut) return a.destroy();
    const b = net.connect(to, '127.0.0.1');
    for (const s of [a, b]) {
      lines.add(s);
      s.on('error', () => {});
      s.on('close', () => {
        lines.delete(s);
        a.destroy();
        b.destroy();
      });
    }
    a.on('data', (d) => {
      if (eatAnswer && d.includes(eatAnswer)) a.lost = true;
      b.write(d);
    });
    b.on('data', (d) => {
      if (a.lost) {
        cut = true;
        eatAnswer = 0;
        for (const s of lines) s.destroy();
      } else a.write(d);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    cut() {
      cut = true;
      for (const s of lines) s.destroy();
    },
    back() {
      cut = false;
      eatAnswer = 0;
    },
    loseAnswerOf(text) {
      eatAnswer = text;
    },
    isCut: () => cut,
    close: () => {
      for (const s of lines) s.destroy();
      server.close();
    },
  };
}

// onlyPc: settings for the lounge's PC alone (its own clock, its PlayStations)
async function world(t, name, { onlyPc = {}, ...env } = {}) {
  const crft = require('./fake-crft')();
  crft.server.listen(0, '127.0.0.1');
  await once(crft.server, 'listening');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lounge-main-' + name + '-')),
    procs = new Set(),
    logs = [];
  async function start(file, env, ready) {
    const p = spawn(
      process.versions.electron ? 'node' : process.execPath,
      [path.join(__dirname, '..', file)],
      {
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let log = '';
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (log += d));
    procs.add(p);
    logs.push([file, () => log]);
    for (let i = 0; !log.includes(ready) && i < 400 && p.exitCode === null; i++) await delay(50);
    assert.ok(log.includes(ready), log);
    return {
      p,
      log: () => log,
      async kill() {
        procs.delete(p);
        if (p.exitCode !== null || p.signalCode) return;
        const gone = once(p, 'exit');
        p.kill('SIGKILL');
        await gone;
      },
    };
  }
  const hostPort = await freePort(),
    H = (crft.host = `http://127.0.0.1:${hostPort}`),
    hostData = path.join(dir, 'host'),
    startHost = () =>
      start(
        'cloud-host/host.js',
        {
          HOST_PORT: String(hostPort),
          HOST_DATA: hostData,
          HOST_URL: H,
          HOST_KEEP_MS: '500',
          CRFT_CLOUD_URL: crft.url(),
          CRFT_REMOTE_URL: 'http://127.0.0.1:9',
          CRFT_MENU_URL: 'http://127.0.0.1:9',
          KUR_NO_TG_BOT: '1',
          ...env,
        },
        'crft host'
      );
  let host = await startHost();
  const line = await wire(hostPort);
  t.after(async () => {
    if (process.env.SHOW_LOGS) for (const [n, l] of logs) console.log('---- ' + n + '\n' + l().slice(-6000));
    for (const f of process.env.SHOW_LOGS ? fs.globSync(hostData + '/lounges/*/main/data/logs/kur.log') : [])
      console.log('---- main copy\n' + fs.readFileSync(f, 'utf8').slice(-6000));
    if (process.env.KEEP_MAIN)
      fs.cpSync(path.join(hostData, 'lounges'), process.env.KEEP_MAIN, { recursive: true }); // to look at afterwards
    line.close();
    for (const p of procs) {
      if (p.exitCode !== null || p.signalCode) continue;
      const gone = once(p, 'exit');
      p.kill('SIGKILL');
      await gone;
    }
    crft.server.close();
    for (let i = 0; i < 40; i++) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch {
        await delay(250);
      }
    }
  });
  const call = (base, headers = {}) =>
    async function (method, endpoint, token, body, status = 200) {
      const r = await fetch(base + endpoint, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || ''), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
      const j = await r.json();
      assert.equal(r.status, status, `${method} ${endpoint} ${JSON.stringify(j)}`);
      return j;
    };
  // prepare: puts the lounge on this PC and signs it in, as the sign-in screen does
  async function pc(id, prepare = null) {
    const home = path.join(dir, id, 'home'),
      data = path.join(dir, id, 'data'),
      port = await freePort();
    fs.mkdirSync(path.join(home, 'PlayStation Cyber'), { recursive: true });
    const key = path.join(home, 'PlayStation Cyber', 'license.key');
    if (prepare) await prepare(data, key);
    else fs.writeFileSync(key, crft.signIn(id));
    const own = {
      PORT: String(port),
      KUR_DATA: data,
      KUR_LAN: '1',
      KUR_TEST_REMOTE: '1',
      LOCALAPPDATA: home,
      CRFT_CLOUD_URL: crft.url(),
      CRFT_HOST_URL: line.url,
      KUR_NO_TG_BOT: '1',
      KUR_TILL_RETRY: '150',
      CRFT_REMOTE_URL: 'http://127.0.0.1:9',
      CRFT_MENU_URL: 'http://127.0.0.1:9',
      ...env,
      ...onlyPc,
    };
    const it = {
      own,
      data,
      url: `http://127.0.0.1:${port}`,
      api: call(`http://127.0.0.1:${port}`),
      tablet: call(`http://127.0.0.1:${port}`, { 'x-test-remote': '1' }),
    };
    it.start = async () => (it.run = await start('server.js', own, 'is running'));
    it.login = async (pin = '1234', user_id = 1) =>
      (it.token = (await it.api('POST', '/api/login', '', { user_id, pin })).token);
    it.state = async () => await it.api('GET', '/api/cloud/main', it.token);
    await it.start();
    return it;
  }
  return {
    crft,
    dir,
    H,
    hostData,
    line,
    call,
    pc,
    host: () => host,
    said: () =>
      fs
        .globSync(hostData + '/lounges/*/main/data/logs/kur.log')
        .map((f) => fs.readFileSync(f, 'utf8'))
        .join(''),
    async restartHost() {
      await host.kill();
      host = await startHost();
    },
    mainDb: (vault) => path.join(hostData, 'lounges', vault, 'main', 'data', 'play.db'),
  };
}
const online = (pc) => until('the PC is a till again', async () => (await pc.state()).online);
const offline = (pc) => until('the PC works alone', async () => !(await pc.state()).online);
function sameEverywhere(pc, mainFile) {
  const a = new DatabaseSync(path.join(pc.data, 'play.db'), { readOnly: true }),
    b = new DatabaseSync(mainFile, { readOnly: true });
  try {
    const left = outline(a),
      right = outline(b);
    const schema = schemaOf(a);
    for (const t of [
      'orders',
      'order_items',
      'order_payments',
      'ingredients',
      'inventory_log',
      'items',
      'settings',
      'shifts',
      'customers',
      'users',
      'cafe_tables',
      'play_sessions',
      'play_segments',
      'reservations',
    ]) {
      const all = (d) =>
        JSON.stringify(
          d
            .prepare(
              `SELECT * FROM ${t} ${t === 'settings' ? "WHERE key NOT LIKE 'backup_copy%'" : ''} ORDER BY ${schema[t].pk[0]}`
            )
            .all()
        );
      if (all(a) !== all(b)) {
        const there = JSON.parse(all(b)).map((r) => JSON.stringify(r));
        const odd = JSON.parse(all(a))
          .map((r) => JSON.stringify(r))
          .filter((r) => !there.includes(r));
        const here = JSON.parse(all(a)).map((r) => JSON.stringify(r)),
          more = there.filter((r) => !here.includes(r));
        return `${t} differs: here ${odd.slice(0, 3)}, there ${more.slice(0, 3)}`.slice(0, 900);
      }
    }
    for (const t of Object.keys(right))
      if (left[t] !== right[t]) return `${t}: ${left[t]} here, ${right[t]} there`;
    return '';
  } finally {
    a.close();
    b.close();
  }
}
const same = (w, pc, vault) =>
  until('both copies hold the same', () => {
    const off = sameEverywhere(pc, w.mainDb(vault));
    if (off) throw new Error(off);
    return true;
  });

// a lounge with one drink that takes 10 g of beans, already moved to the crft server
async function lounge(t, name, settings = {}, env = {}) {
  const w = await world(t, name, env),
    pc = await w.pc('PC-A');
  await pc.login();
  await pc.api('PUT', '/api/settings', pc.token, {
    language: 'en',
    cafe_name: 'Always Lounge',
    tax_rate: '0',
    ...settings,
  });
  const { payment_methods } = await pc.api('PUT', '/api/settings', pc.token, {
      payment_method: { add: 'Bank card' },
    }),
    card = payment_methods.find((m) => m.name === 'Bank card').id;
  const latte = await pc.api('POST', '/api/items', pc.token, { name: 'Latte', price: 50 }),
    beans = await pc.api('POST', '/api/ingredients', pc.token, {
      name: 'Beans',
      unit: 'g',
      stock: 100000,
      cost: 1,
    });
  await pc.api('PUT', `/api/items/${latte.id}/recipe`, pc.token, {
    mode: 'recipe',
    lines: [{ ingredient_id: beans.id, qty: 10 }],
  });
  const { vault } = await pc.api('PUT', '/api/cloud', pc.token, { on: true });
  await pc.api('POST', '/api/cloud/main', pc.token, { on: true });
  await online(pc);
  const { url, pin } = await pc.api('POST', '/api/tablets', pc.token, {});
  const c = await fetch(w.H + '/host/api/tablet', {
      method: 'POST',
      body: JSON.stringify({ code: url.split('/t/')[1], pin, name: 'Tablet' }),
    }),
    tab = w.call(w.H, { Cookie: c.headers.get('set-cookie').split(';')[0] }),
    tt = (await tab('POST', '/api/login', '', { user_id: 1, pin: '1234' })).token;
  const as = (call, token) => (m, p, b, s) => call(m, p, token, b, s),
    on = { pc: as(pc.api, pc.token), tab: as(tab, tt) },
    // somebody else signed in there
    signIn = async (side, user_id, pin) => {
      const call = side === 'pc' ? pc.api : tab;
      return as(call, (await call('POST', '/api/login', '', { user_id, pin })).token);
    };
  return {
    w,
    pc,
    card,
    vault,
    latte,
    beans,
    on,
    signIn,
    same: () => same(w, pc, vault),
    online: () => online(pc),
    offline: () => offline(pc),
    look: (sql, ...args) => {
      const d = new DatabaseSync(w.mainDb(vault), { readOnly: true });
      try {
        return d.prepare(sql).all(...args);
      } finally {
        d.close();
      }
    },
  };
}

// a lounge with n rooms at 60 an hour, a shift open, and the ways the tests use it
async function rooms(t, name, n, env = {}) {
  const c = await lounge(t, name, { tables_on: '1', play_round_to: '5' }, env),
    { pc, tab } = c.on;
  const ids = [];
  for (let i = 1; i <= n; i++)
    ids.push((await pc('POST', '/api/rooms', { name: 'Room ' + i, kind: 'PS5', rate: 60 })).id);
  await pc('POST', '/api/shifts/open', {});
  const r = {
    c,
    pc,
    tab,
    ids,
    // the price goes up in fives: two minutes less here is the round price, however long the test takes
    start: (who, room, minutes = 0, more = {}) =>
      who('POST', `/api/rooms/${room}/start`, {
        ...(minutes ? { started_at: Date.now() - (minutes - 2) * 60000 } : {}),
        ...more,
      }),
    stop: (who, room) => who('POST', `/api/rooms/${room}/stop`, {}).then((x) => x.order),
    pay: (who, order, method = 'cash') => who('POST', `/api/orders/${order.id}/pay`, { method }),
    drink: (who, room, qty = 1) =>
      who('POST', '/api/orders', { type: 'dine_in', table_id: room, items: [{ item_id: c.latte.id, qty }] }),
    live: (room) =>
      c.look("SELECT * FROM play_sessions WHERE table_id = ? AND status != 'ended' ORDER BY id", room),
    clocks: (room) => c.look('SELECT * FROM play_sessions WHERE table_id = ? ORDER BY id', room),
    parts: (id) => c.look('SELECT * FROM play_segments WHERE session_id = ? ORDER BY start_at', id),
    // the bills of a room: [total, paid or not]
    bills: (room) =>
      c
        .look("SELECT total, payment_status s FROM orders WHERE table_id = ? AND status != 'cancelled' ORDER BY id", room)
        .map((x) => [Math.round(x.total), x.s]),
    notes: async () => (await pc('GET', '/api/me')).till_notes.map((x) => x.text),
    seen: () => pc('POST', '/api/till-notes/seen', {}),
    async apart(work) {
      c.w.line.cut();
      await c.offline();
      await work();
      c.w.line.back();
      await c.online();
      await c.same();
      r.sound();
    },
    // what must hold whatever happened
    sound() {
      assert.deepEqual(
        c.look("SELECT table_id FROM play_sessions WHERE status != 'ended' GROUP BY table_id HAVING COUNT(*) > 1"),
        [],
        'one clock in a room'
      );
      assert.deepEqual(
        c.look(
          `SELECT s.id FROM play_sessions s WHERE (SELECT COUNT(*) FROM play_segments g WHERE g.session_id = s.id AND g.end_at IS NULL) != (s.status = 'active')`
        ),
        [],
        'a clock that goes on has one open period, the others none'
      );
      assert.deepEqual(
        c.look(
          'SELECT a.id FROM play_segments a JOIN play_segments b ON a.session_id = b.session_id AND a.id < b.id WHERE a.start_at < COALESCE(b.end_at, 9e15) AND b.start_at < COALESCE(a.end_at, 9e15) AND a.start_at != a.end_at AND b.start_at != b.end_at'
        ),
        [],
        'no time twice in one clock'
      );
      assert.deepEqual(
        c.look(
          "SELECT s.id FROM play_sessions s LEFT JOIN orders o ON o.id = s.order_id WHERE s.status = 'ended' AND s.cancelled = '' AND s.amount > 0 AND o.id IS NULL"
        ),
        [],
        'time that costs money is on a bill'
      );
      assert.deepEqual(
        c.look('SELECT order_id FROM play_sessions WHERE order_id IS NOT NULL GROUP BY order_id HAVING COUNT(*) > 1'),
        [],
        'a bill is for one clock'
      );
      assert.deepEqual(
        c.look(
          `SELECT o.id FROM orders o JOIN order_items i ON i.order_id = o.id WHERE o.status != 'cancelled' AND i.name LIKE 'Playtime%' AND NOT EXISTS (SELECT 1 FROM play_sessions s WHERE s.order_id = o.id)`
        ),
        [],
        'and playtime on a bill has its clock'
      );
      assert.deepEqual(c.look('PRAGMA foreign_key_check'), []);
      assert.ok(!/with care/.test(c.w.said()), 'the careful way failed');
      const sold = c.look(
        "SELECT COALESCE(SUM(i.qty), 0) n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.status != 'cancelled' AND i.item_id IS NOT NULL"
      )[0].n;
      assert.equal(c.look('SELECT stock FROM ingredients WHERE id = ?', c.beans.id)[0].stock, 100000 - 10 * sold);
    },
  };
  return r;
}

// remote.crft.live and crft.live/api/menu, as far as the lounge sees them: which sign-in keeps the line, and requests of customers down it
async function site(t) {
  const lines = new Map(),
    published = [],
    asks = new Map();
  let n = 0;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const d of req) raw += d;
    const b = raw ? JSON.parse(raw) : {};
    if (req.url === '/api/menu/publish') published.push(b);
    res.end(JSON.stringify({ ok: true, url: 'https://crft.live/m/' + b.slug }));
  });
  server.on('upgrade', (req, s) => {
    const token = req.headers['sec-websocket-protocol'].split(',')[1].trim(),
      accept = crypto
        .createHash('sha1')
        .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');
    s.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: crft-agent\r\n\r\n`
    );
    lines.set(token, s);
    s.on('error', () => {});
    s.on('close', () => lines.get(token) === s && lines.delete(token));
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length > 6) {
        let len = buf[1] & 127,
          at = 2;
        if (len === 126) [len, at] = [buf.readUInt16BE(2), 4];
        else if (len === 127) [len, at] = [Number(buf.readBigUInt64BE(2)), 10];
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4),
          text = Buffer.from(buf.subarray(at + 4, at + 4 + len).map((x, i) => x ^ mask[i % 4])).toString();
        const code = buf[0] & 15;
        buf = buf.subarray(at + 4 + len);
        if (code !== 1 || !text.startsWith('{')) continue;
        const m = JSON.parse(text),
          a = asks.get(m.id);
        if (m.t === 'head') a.status = m.status;
        if (m.t === 'chunk') a.parts.push(Buffer.from(m.data, 'base64'));
        if (m.t === 'end' || m.t === 'err')
          a.done({ status: a.status || 0, body: Buffer.concat(a.parts).toString() });
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const s of lines.values()) s.destroy();
    server.closeAllConnections();
    server.close();
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    lines,
    published,
    guest: (urlPath, body) =>
      new Promise((done) => {
        const id = ++n,
          data = Buffer.from(
            JSON.stringify({
              t: 'req',
              id,
              guest: '203.0.113.7',
              path: urlPath,
              method: body ? 'POST' : 'GET',
              headers: { 'content-type': 'application/json' },
              body: body && Buffer.from(JSON.stringify(body)).toString('base64'),
            })
          );
        asks.set(id, { parts: [], done });
        const head = Buffer.alloc(4);
        head[0] = 0x81;
        head[1] = 126;
        head.writeUInt16BE(data.length, 2);
        [...lines.values()].at(-1).write(Buffer.concat([head, data]));
      }),
  };
}

module.exports = { world, lounge, rooms, site, until, online, offline, same };
