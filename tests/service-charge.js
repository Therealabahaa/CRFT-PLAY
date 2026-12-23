'use strict';
// The service charge on dine-in (room and table) orders, one bill split by item, and what the reports make of them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

async function cafe(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'service-charge-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  let log = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', text => { log += text; });
  t.after(async () => { if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  const as = token => async (method, endpoint, body, status = 200) => {
    const r = await fetch('http://127.0.0.1:' + port + endpoint, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, status, method + ' ' + endpoint + ' ' + JSON.stringify(data));
    return data;
  };
  const login = async (user_id, pin, status = 200) => {
    const r = await as('')('POST', '/api/login', { user_id, pin }, status);
    return status === 200 ? as(r.token) : r;
  };
  return { owner: await login(1, '1234'), login };
}
const roundTo = v => Math.round(v * 100) / 100;

test('service charge on table orders, and a bill split by item', async t => {
  const { owner, login } = await cafe(t);
  await owner('PUT', '/api/settings', { language: 'en', payment_method: { add: 'Card' }, tables_on: '1', waiters_on: '1' });
  const beef = await owner('POST', '/api/ingredients', { name: 'Beef', unit: 'g', stock: 5000, cost: 0.4 });
  const burger = await owner('POST', '/api/items', { name: 'Burger', price: 200 });
  await owner('PUT', `/api/items/${burger.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: beef.id, qty: 150 }] });
  const cola = await owner('POST', '/api/items', { name: 'Cola', price: 40 });
  const water = await owner('POST', '/api/items', { name: 'Water', price: 20 });
  const stock = async () => (await owner('GET', '/api/ingredients')).find(g => g.id === beef.id).stock;

  // on dine-in orders only, fixed when the order is made
  await owner('PUT', '/api/settings', { service_charge: 50 }, 400);
  const s = await owner('PUT', '/api/settings', { service_charge: 12 });
  await owner('POST', '/api/tables/bulk', { count: 2, prefix: 'Table' });
  const [t1] = await owner('GET', '/api/tables');
  const dana = await login((await owner('POST', '/api/users', { name: 'Dana', role: 'cashier', pin: '1111' })).id, '1111');
  const away = await dana('POST', '/api/orders', { items: [{ item_id: burger.id, qty: 1 }], pay: { method: 'cash' }, client_ref: 'a-1' });
  assert.equal(away.service, 0); assert.equal(away.total, 200, 'no service charge at the counter');
  const o = await dana('POST', '/api/orders', { items: [{ item_id: burger.id, qty: 2 }, { item_id: cola.id, qty: 2 }, { item_id: water.id, qty: 1 }], table_id: t1.id, client_ref: 'a-2' });
  assert.equal(o.service_rate, 12); assert.equal(o.subtotal, 500); assert.equal(o.service, 60); assert.equal(o.total, 560);
  await owner('PUT', '/api/settings', { service_charge: 10 });
  const edited = await dana('PUT', `/api/orders/${o.id}/items`, { items: [{ item_id: burger.id, qty: 2 }, { item_id: cola.id, qty: 2 }, { item_id: water.id, qty: 2 }] });
  assert.equal(edited.service_rate, 12, 'an order keeps the % it was made with'); assert.equal(edited.total, roundTo(520 * 1.12));
  assert.equal(await stock(), 5000 - 150 * 3);
  const slips = require('../public/order-slips');
  assert.match(slips.render(edited, 'customer', { ...s, language: 'en', currency: 'EGP', paper: '80' }).html, /Service \(12%\)/);

  // ✂ split by item: one burger and one cola go on a separate bill
  const line = n => edited.items.find(i => i.name === n);
  await dana('POST', `/api/orders/${o.id}/split`, { lines: edited.items.map(i => ({ id: i.id, qty: i.qty })) }, 400); // everything = nothing left
  await dana('POST', `/api/orders/${o.id}/split`, { lines: [] }, 400);
  const sp = await dana('POST', `/api/orders/${o.id}/split`, { lines: [{ id: line('Burger').id, qty: 1 }, { id: line('Cola').id, qty: 2 }] });
  assert.equal(sp.split.table_id, t1.id); assert.equal(sp.split.service_rate, 12); assert.equal(sp.split.payment_status, 'unpaid');
  assert.equal(sp.split.subtotal, 280); assert.equal(sp.split.total, roundTo(280 * 1.12));
  assert.equal(sp.order.subtotal, 240); assert.equal(sp.order.total, roundTo(240 * 1.12));
  assert.equal(sp.split.user_id, o.user_id, 'the split bill was still taken by the same person');
  assert.equal(await stock(), 5000 - 450, 'splitting makes nothing again');
  const bill = await dana('GET', `/api/tables/${t1.id}`);
  assert.equal(bill.orders.length, 2); assert.equal(bill.total, roundTo(520 * 1.12));
  // the guest pays only the separate bill; then cancelling the rest gives its burger back to the stock (its stock moved with it)
  await dana('POST', `/api/tables/${t1.id}/pay`, { method: 'card', order_ids: [sp.split.id] });
  await dana('POST', `/api/orders/${o.id}/cancel`, { mode: 'mistake' });
  assert.equal(await stock(), 5000 - 150 * 2, 'one burger left on the paid bill, plus the counter order');
  const sami = await login((await owner('POST', '/api/users', { name: 'Sami', role: 'waiter', pin: '2222' })).id, '2222');
  await sami('POST', `/api/orders/${sp.split.id}/split`, { lines: [] }, 403);

  // an order already being made is not cancelled by the till, and the report has the service charge
  const w2 = await dana('POST', '/api/orders', { items: [{ item_id: water.id, qty: 1 }], table_id: t1.id, client_ref: 'a-3' });
  await dana('POST', `/api/orders/${w2.id}/prep`, { prep: 'preparing' });
  assert.match((await dana('POST', `/api/orders/${w2.id}/cancel`, { mode: 'mistake' }, 403)).error, /already being made/);
  assert.equal((await owner('GET', '/api/reports/overview')).current.service, roundTo(280 * 0.12));
});

test('Counter order type determines service, sales filters, receipts and report totals', async t => {
  const { owner } = await cafe(t);
  const settings = await owner('PUT', '/api/settings', { language: 'en', tables_on: '0', service_charge: 10 });
  await owner('POST', '/api/shifts/open', {});
  assert.equal(settings.counter_type, 'ask');
  await owner('PUT', '/api/settings', { counter_type: 'invalid' }, 400);
  assert.equal((await owner('PUT', '/api/settings', { counter_type: 'takeaway' })).counter_type, 'takeaway');
  const tea = await owner('POST', '/api/items', { name: 'Tea', price: 100 });
  const items = [{ item_id: tea.id, qty: 1 }], pay = { method: 'cash' };
  const sell = props => owner('POST', '/api/orders', { items, pay, ...props });
  await owner('POST', '/api/orders', { items, pay, type: 'invalid' }, 400);
  const dine = await sell({ type: 'dine_in', discount_value: 10 });
  const away = await sell({ type: 'takeaway' });
  assert.deepEqual([dine.service, dine.total, away.service, away.total], [9, 99, 0, 100]);
  for (const [o, kind] of [[dine, 'dine_in'], [away, 'takeaway']]) {
    const q = '?scope=day&channel=' + kind;
    assert.deepEqual((await owner('GET', '/api/orders' + q)).map(row => row.id), [o.id]);
    assert.equal((await owner('GET', '/api/orders/summary' + q)).total, o.total);
  }
  const report = await owner('GET', '/api/reports/overview');
  assert.equal(report.mix.find(row => row.k === 'dine_in').service, 9);
  assert.equal(report.mix.length, 2);
  await owner('PUT', '/api/settings', { service_charge: 20 });
  const edited = await owner('PUT', '/api/orders/' + dine.id + '/items', { items: [{ item_id: tea.id, qty: 2 }] });
  assert.equal(edited.service_rate, 10);

  // with tables (rooms), the one chosen decides, whatever the till last sold as
  await owner('PUT', '/api/settings', { tables_on: '1', counter_type: 'dine_in' });
  for (const props of [{}, { type: 'dine_in' }]) {
    const counter = await sell(props);
    assert.deepEqual([counter.type, counter.service, counter.total], ['takeaway', 0, 100]);
  }
  await owner('POST', '/api/tables/bulk', { count: 1, prefix: 'Table' });
  const [table] = await owner('GET', '/api/tables');
  const seated = await owner('POST', '/api/orders', { items, table_id: table.id, type: 'takeaway' });
  assert.deepEqual([seated.type, seated.service, seated.total, seated.payment_status], ['dine_in', 20, 120, 'unpaid']);
});
