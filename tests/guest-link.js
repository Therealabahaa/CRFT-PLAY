'use strict';
// The line to crft.live (remote-link.js) carries two kinds of requests: the owner's own browser ("open from home") and customers' phone pages
// from crft.live/m/<lounge>. These checks feed requests through it exactly as crft.live sends them, against a real crft Play on an empty database.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

test('customers reach only the phone pages; the owner only while "open from home" is on', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-guest-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const s of [server.stdout, server.stderr]) s.on('data', d => { log += d; });
  t.after(async () => { server.kill(); await once(server, 'exit').catch(() => {}); fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 80; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  const call = async (method, url, body, token) => (await fetch(`http://127.0.0.1:${port}${url}`, { method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) })).json();
  const token = (await call('POST', '/api/login', { user_id: 1, pin: '1234' })).token;
  const photo = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
  await call('POST', '/api/items', { name: 'Latte', price: 50, photo }, token);
  await call('PUT', '/api/settings', { online_menu: '1', online_slug: 'guest-test', phone_orders: '1', service_charge: 10 }, token);
  await call('POST', '/api/shifts/open', {}, token); // phone orders are taken only while a shift is open

  let owner = false, id = 0;
  const link = require('../remote-link.js')({ port: () => port, token: () => '', enabled: () => false, owner: () => owner });
  // one request down the line → { status, headers, body } as the PC answers it
  const ask = (m) => new Promise(resolve => {
    const out = { parts: [] };
    link.handle({ send: text => {
      const x = JSON.parse(text);
      if (x.t === 'head') Object.assign(out, { status: x.status, headers: x.headers });
      if (x.t === 'chunk') out.parts.push(Buffer.from(x.data, 'base64'));
      if (x.t === 'end' || x.t === 'err') resolve({ status: out.status ?? 0, headers: out.headers || {}, body: Buffer.concat(out.parts).toString() });
    } }, { id: ++id, method: 'GET', headers: {}, ...m });
  });

  const menu = await ask({ path: '/guest/menu.json', guest: '203.0.113.7' });
  assert.equal(menu.status, 200, menu.body);
  assert.equal(JSON.parse(menu.body).items[0].name, 'Latte');
  const hash = JSON.parse(menu.body).items[0].photo;
  assert.match(hash, /^[a-f0-9]{32}$/);
  const image = () => ask({ path: '/guest?photo=' + hash, guest: '203.0.113.7' });
  assert.equal((await image()).headers['content-type'], 'image/webp');
  assert.equal((await call('GET', '/api/items/1/photo', undefined, token)).photo, photo);
  await call('PUT', '/api/items/1', { active: false }, token);
  assert.equal((await image()).status, 404);
  await call('PUT', '/api/items/1', { active: true }, token);
  assert.equal((await image()).status, 200);
  assert.ok((await call('PUT', '/api/items/1', { photo: 'invalid' }, token)).error);
  assert.equal((await image()).status, 200);
  const page = await ask({ path: '/guest?t=3', guest: '203.0.113.7', headers: { accept: 'text/html' } });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'] || '', /script-src 'nonce-/, 'the phone page keeps its script lock');
  const order = await ask({ path: '/guest/order', method: 'POST', guest: '203.0.113.7', headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify({ device: 'd'.repeat(32), phone: '01011112222', name: 'Sara', type: 'dine_in', items: [{ item_id: 1, qty: 1 }] })).toString('base64') });
  assert.equal(order.status, 200, order.body);

  // a guest can't climb out of the phone pages, and the owner's sign-in is never passed along for one
  for (const p of ['/api/me', '/api/public/info', '/guest/../api/me', '/guest/%2e%2e/api/me', '/guests', '/guest/..%2fapi/me', '/index.html']) {
    const r = await ask({ path: p, guest: '203.0.113.7', headers: { authorization: 'Bearer ' + token } });
    assert.equal(r.status, 404, `${p} → ${r.status} ${r.body}`);
  }
  const phoneOrders = await call('GET', '/api/phone-orders', undefined, token);
  assert.equal(phoneOrders.length, 1);
  assert.equal(phoneOrders[0].type, 'dine_in');
  assert.equal(phoneOrders[0].total, 55);
  const accepted = await call('POST', '/api/orders', { phone_order_id: phoneOrders[0].id, type: 'takeaway', items: [{ item_id: 1, qty: 1 }] }, token);
  assert.equal(accepted.type, 'dine_in');
  assert.equal(accepted.total, 55);
  await call('PUT', '/api/items/1', { photo: null }, token);
  assert.equal((await image()).status, 404);
  assert.equal((await call('GET', '/api/items/1/photo', undefined, token)).photo, null);

  // the owner's own requests: refused while "open from home" is off, even though the line is up for the phone pages
  const off = await ask({ path: '/api/public/info' });
  assert.equal(off.status, 403);
  assert.match(JSON.parse(off.body).error, /switched off/);
  owner = true;
  assert.equal((await ask({ path: '/api/public/info' })).status, 200);
  // and a request that is not marked as a guest's can't reach the phone pages pretending to be one
  assert.equal((await ask({ path: '/guest/menu.json' })).status, 404);
});
