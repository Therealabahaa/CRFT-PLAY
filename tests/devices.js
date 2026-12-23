'use strict';
// 🔗 Linked devices: a tablet on the lounge Wi-Fi sees nothing (not even the staff names) until it is linked with a one-time code made on the lounge PC.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

test('a tablet must be linked before it can open anything', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-devices-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  let log = '';
  // KUR_TEST_REMOTE: a request with x-test-remote: 1 is treated as coming from the network (it can only make a request stricter)
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max', KUR_NO_TG_BOT: '1', KUR_TEST_REMOTE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', text => { log += text; });
  t.after(async () => { if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);

  const call = async ({ token = '', device = '', remote = false } = {}, method, endpoint, body, status = 200) => {
    const r = await fetch('http://127.0.0.1:' + port + endpoint, { method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...(device ? { 'X-Crft-Device': device } : {}), ...(remote ? { 'x-test-remote': '1' } : {}) } });
    const data = await r.json();
    assert.equal(r.status, status, method + ' ' + endpoint + ' ' + JSON.stringify(data));
    return data;
  };
  const owner = (await call({}, 'POST', '/api/login', { user_id: 1, pin: '1234' })).token;
  await call({ token: owner }, 'PUT', '/api/settings', { language: 'en', tables_on: '1', waiters_on: '1' });
  const waiterId = (await call({ token: owner }, 'POST', '/api/users', { name: 'Sami', role: 'waiter', pin: '2222' })).id;

  // an unlinked tablet: no staff names, no sign-in, nothing — even with a valid sign-in token
  const tablet = { remote: true };
  for (const [m, e, b] of [['GET', '/api/login-info'], ['GET', '/api/staff'], ['POST', '/api/login', { user_id: waiterId, pin: '2222' }], ['GET', '/api/me']]) {
    const r = await call({ ...tablet, token: e === '/api/me' ? owner : '' }, m, e, b, 403);
    assert.equal(r.device_link, true);
  }
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/events?token=${owner}`, { headers: { 'x-test-remote': '1' } })).status, 403);
  await call(tablet, 'GET', '/api/public/info'); // the lounge name, for the link screen
  await call(tablet, 'GET', '/api/devices', undefined, 403);
  await call(tablet, 'POST', '/api/devices/code', undefined, 403);
  await call({ ...tablet, device: 'made-up-key' }, 'GET', '/api/login-info', undefined, 403);

  // no code made yet, then a code: wrong tries, then the right one
  await call(tablet, 'POST', '/api/devices/link', { code: '123456', name: 'Tablet 1' }, 400);
  const { code } = await call({ token: owner }, 'POST', '/api/devices/code');
  assert.match(code, /^\d{6}$/);
  await call(tablet, 'POST', '/api/devices/link', { code, name: '' }, 400);
  const wrong = code === '000000' ? '111111' : '000000';
  await call(tablet, 'POST', '/api/devices/link', { code: wrong, name: 'Tablet 1' }, 400);
  await call({}, 'POST', '/api/devices/link', { code, name: 'PC' }, 400); // the lounge PC itself is never linked
  const linked = await call(tablet, 'POST', '/api/devices/link', { code, name: 'Tablet 1' });
  assert.equal(linked.name, 'Tablet 1');
  await call(tablet, 'POST', '/api/devices/link', { code, name: 'Tablet 2' }, 400); // one code, one device

  // the linked tablet works: the waiter signs in and sees the tables
  const dev = { remote: true, device: linked.key };
  const info = await call(dev, 'GET', '/api/login-info');
  assert.ok(info.staff.some(s => s.name === 'Sami'));
  const waiter = (await call(dev, 'POST', '/api/login', { user_id: waiterId, pin: '2222' })).token;
  await call({ ...dev, token: waiter }, 'GET', '/api/me');
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/events?token=${waiter}&device=${linked.key}`, { headers: { 'x-test-remote': '1' } }).then(r => { const s = r.status; r.body.cancel(); return s; })), 200);

  // 5 wrong tries throw a code away
  await call({ ...dev, token: owner }, 'POST', '/api/devices/code', {}, 403);
  await call({ ...dev, token: owner }, 'DELETE', '/api/devices/' + linked.id, undefined, 403);
  await call({ ...dev, token: owner }, 'PUT', '/api/settings', { remote_access: '1' }, 403);
  const c2 = (await call({ token: owner }, 'POST', '/api/devices/code')).code;
  const bad = c2 === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await call(tablet, 'POST', '/api/devices/link', { code: bad, name: 'X' }, 400);
  await call(tablet, 'POST', '/api/devices/link', { code: c2, name: 'X' }, 400);

  // the owner sees it and unlinks it: locked out at once, even while signed in
  const list = await call({ token: owner }, 'GET', '/api/devices');
  assert.deepEqual(list.devices.map(d => [d.name, d.linked_by]), [['Tablet 1', 'Owner']]);
  assert.ok(list.devices[0].last_seen);
  assert.equal((await call({ ...dev, token: waiter }, 'GET', '/api/devices', undefined, 403)).device_link, undefined); // a waiter can't manage devices
  await call({ token: owner }, 'DELETE', '/api/devices/' + linked.id);
  assert.equal((await call({ ...dev, token: waiter }, 'GET', '/api/me', undefined, 403)).device_link, true);
});
