'use strict';
// 🍽 Table service: orders sent to a table unpaid, the table's bill, moving, paying all or part, and what it does to the shift.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

async function cafe(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-tables-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  let token, log = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', text => { log += text; });
  t.after(async () => { if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  async function call(method, endpoint, body, status = 200) {
    const r = await fetch('http://127.0.0.1:' + port + endpoint, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, status, method + ' ' + endpoint + ' ' + JSON.stringify(data));
    return data;
  }
  token = (await call('POST', '/api/login', { user_id: 1, pin: '1234' })).token;
  return call;
}

test('table service: send rounds to a table, move it, pay part then the rest', async t => {
  const call = await cafe(t);
  await call('PUT', '/api/settings', { language: 'en', payment_method: { add: 'Card' } });
  const latte = await call('POST', '/api/items', { name: 'Latte', price: 50 });
  const cake = await call('POST', '/api/items', { name: 'Cake', price: 30 });
  const shift = (await call('POST', '/api/shifts/open', {})).shift;

  // off by default: an order can't be sent to a table
  const { added } = await call('POST', '/api/tables/bulk', { count: 3, prefix: 'Table' });
  assert.equal(added, 3);
  assert.equal((await call('POST', '/api/tables/bulk', { count: 3, prefix: 'Table' })).added, 0, 'names already there are skipped');
  await call('POST', '/api/tables', { name: 'table 2' }, 400); // same name, any case
  const [t1, t2, t3] = await call('GET', '/api/tables');
  await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], table_id: t1.id }, 400);
  await call('PUT', '/api/settings', { tables_on: '1' });
  assert.equal((await call('GET', '/api/me')).settings.tables_on, '1');

  // two rounds on table 1: each its own unpaid dine-in order
  const r1 = await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 2 }], table_id: t1.id, client_ref: 'tbl-1' });
  const again = await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 2 }], table_id: t1.id, client_ref: 'tbl-1' });
  assert.equal(again.id, r1.id, 'a double-click sends it once');
  const r2 = await call('POST', '/api/orders', { items: [{ item_id: cake.id, qty: 1 }], table_id: t1.id, client_ref: 'tbl-2' });
  assert.equal(r1.payment_status, 'unpaid'); assert.equal(r1.type, 'dine_in'); assert.equal(r1.table_name, 'Table 1');
  let tables = await call('GET', '/api/tables');
  assert.deepEqual(tables.map(x => [x.open_orders, x.total]), [[2, 130], [0, 0], [0, 0]]);

  // what can't be a table order
  await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], table_id: t1.id, pay: { method: 'cash' } }, 400);
  await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], table_id: 9999 }, 400);

  // not counted as sales yet, and the shift can't close with a table still to pay
  assert.equal((await call('GET', '/api/orders/summary?scope=day')).total, 0);
  const refused = await call('POST', `/api/shifts/${shift.id}/close`, {}, 409);
  assert.match(refused.error || JSON.stringify(refused), /Table 1/);
  await call('DELETE', '/api/tables/' + t1.id, undefined, 400); // open bill

  // the guests move to table 2 (which then has a bill of its own too: one bill)
  await call('POST', '/api/orders', { items: [{ item_id: cake.id, qty: 1 }], table_id: t2.id });
  await call('POST', `/api/tables/${t1.id}/move`, { to: t2.id });
  await call('POST', `/api/tables/${t1.id}/move`, { to: t3.id }, 400); // nothing left to move
  const bill = await call('GET', '/api/tables/' + t2.id);
  assert.equal(bill.orders.length, 3); assert.equal(bill.total, 160);

  // pay one round by card, then the rest in cash
  const part = await call('POST', `/api/tables/${t2.id}/pay`, { order_ids: [r1.id], method: 'card' });
  assert.equal(part.total, 100); assert.equal(part.left, 2);
  await call('POST', `/api/tables/${t2.id}/pay`, { order_ids: [r1.id], method: 'cash' }, 409); // already paid: the bill changed (409 = the till reloads it)
  const rest = await call('POST', `/api/tables/${t2.id}/pay`, { method: 'cash' });
  assert.equal(rest.total, 60); assert.equal(rest.left, 0);
  assert.ok(rest.orders.every(o => o.payment_status === 'paid' && o.shift_id === shift.id));
  tables = await call('GET', '/api/tables');
  assert.ok(tables.every(x => x.open_orders === 0));
  const sum = await call('GET', '/api/orders/summary?scope=day');
  assert.equal(sum.total, 160); assert.equal(sum.by_method.card, 100); assert.equal(sum.by_method.cash, 60);

  // a table with history is taken off the list (its name stays on old sales); an unused one is deleted
  await call('DELETE', '/api/tables/' + t2.id);
  await call('DELETE', '/api/tables/' + t3.id);
  assert.deepEqual((await call('GET', '/api/tables')).map(x => x.name), ['Table 1']);
  assert.equal((await call('GET', '/api/orders/' + r2.id)).table_name, 'Table 2');

  // all paid: the shift closes
  await call('POST', `/api/shifts/${shift.id}/close`, {});
});
