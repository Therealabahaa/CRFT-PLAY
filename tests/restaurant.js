'use strict';
// 🍽 Waiters on tablets, a table's bill put on a tab (🧾 Pay later), who took each order, and a cashier's Sales screen showing only the open shift.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

async function cafe(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-waiters-'));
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


test('🍽 restaurant: shop type and its words, service charge on table orders, kitchen & bar tickets, split a bill by item', async t => {
  const { owner, login } = await cafe(t);
  await owner('PUT', '/api/settings', { language: 'en', payment_method: { add: 'Card' }, tables_on: '1', waiters_on: '1' });

  // ---- shop type ----
  assert.equal((await owner('GET', '/api/me')).settings.business_type, 'cafe');
  await owner('PUT', '/api/settings', { business_type: 'diner' }, 400);
  await owner('PUT', '/api/settings', { business_type: 'restaurant' });

  // ---- kitchen & bar stations, and a category printing at one ----
  await owner('PUT', '/api/settings', { stations: [{ name: 'Kitchen', printer: 'EPSON-K' }, { name: 'kitchen' }] }, 400); // same name twice
  let s = await owner('PUT', '/api/settings', { stations: [{ name: 'Kitchen', printer: 'EPSON-K' }, { name: 'Bar', printer: 'EPSON-B' }, { name: '  ' }] });
  const st = JSON.parse(s.stations);
  assert.deepEqual(st.map(x => [x.id, x.name, x.printer]), [['s1', 'Kitchen', 'EPSON-K'], ['s2', 'Bar', 'EPSON-B']]);
  const food = await owner('POST', '/api/categories', { name: 'Food', station: 's1' });
  const drinks = await owner('POST', '/api/categories', { name: 'Drinks', station: 's2' });
  const misc = await owner('POST', '/api/categories', { name: 'Misc', station: 'nope' });
  const cats = (await owner('GET', '/api/menu')).categories;
  assert.deepEqual([food, drinks, misc].map(c => cats.find(x => x.id === c.id).station), ['s1', 's2', '']);

  const beef = await owner('POST', '/api/ingredients', { name: 'Beef', unit: 'g', stock: 5000, cost: 0.4 });
  const burger = await owner('POST', '/api/items', { name: 'Burger', price: 200, category_id: food.id });
  await owner('PUT', `/api/items/${burger.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: beef.id, qty: 150 }] });
  const cola = await owner('POST', '/api/items', { name: 'Cola', price: 40, category_id: drinks.id });
  const water = await owner('POST', '/api/items', { name: 'Water', price: 20, category_id: misc.id });
  const stock = async () => (await owner('GET', '/api/ingredients')).find(g => g.id === beef.id).stock;

  // ---- service charge: on dine-in orders, fixed when the order is made ----
  await owner('PUT', '/api/settings', { service_charge: 50 }, 400);
  await owner('PUT', '/api/settings', { service_charge: 12 });
  await owner('POST', '/api/tables/bulk', { count: 2, prefix: 'Table' });
  const [t1] = await owner('GET', '/api/tables');
  const dana = await login((await owner('POST', '/api/users', { name: 'Dana', role: 'cashier', pin: '1111' })).id, '1111');
  const away = await dana('POST', '/api/orders', { items: [{ item_id: burger.id, qty: 1 }], pay: { method: 'cash' }, client_ref: 'a-1' });
  assert.equal(away.service, 0); assert.equal(away.total, 200, 'no service charge on takeaway');
  const o = await dana('POST', '/api/orders', { items: [{ item_id: burger.id, qty: 2 }, { item_id: cola.id, qty: 2 }, { item_id: water.id, qty: 1 }], table_id: t1.id, client_ref: 'a-2' });
  assert.equal(o.service_rate, 12); assert.equal(o.subtotal, 500); assert.equal(o.service, 60); assert.equal(o.total, 560);
  assert.deepEqual(o.items.map(i => i.station), ['s1', 's2', '']);
  await owner('PUT', '/api/settings', { service_charge: 10 });
  const edited = await dana('PUT', `/api/orders/${o.id}/items`, { items: [{ item_id: burger.id, qty: 2 }, { item_id: cola.id, qty: 2 }, { item_id: water.id, qty: 2 }] });
  assert.equal(edited.service_rate, 12, 'an order keeps the % it was made with'); assert.equal(edited.total, roundTo(520 * 1.12));
  assert.equal(await stock(), 5000 - 150 * 3);

  // ---- the tickets: one per station, each with only its own lines; the rest on the main ticket ----
  const slips = require('../public/order-slips');
  const settings = { ...s, language: 'en', currency: 'EGP', paper: '80', ticket_printer: 'MAIN', printer: 'RECEIPTS' };
  const jobs = slips.ticketJobs(edited, settings);
  assert.deepEqual(jobs.map(j => [j.copy, j.printer]), [['ticket:s1', 'EPSON-K'], ['ticket:s2', 'EPSON-B'], ['ticket', 'MAIN']]);
  assert.match(jobs[0].doc.html, /KITCHEN/); assert.match(jobs[0].doc.html, /Burger/); assert.doesNotMatch(jobs[0].doc.html, /Cola|Water/);
  assert.match(jobs[2].doc.html, /KITCHEN TICKET/, 'a restaurant’s main ticket says kitchen, not barista'); assert.match(jobs[2].doc.html, /Water/);
  assert.match(slips.render(edited, 'customer', settings).html, /Service \(12%\)/);
  assert.equal(slips.ticketJobs(edited, { ...settings, stations: '' }).length, 1, 'no stations: one ticket, as before');

  // ---- ✂ split by item: one burger and one cola go on a separate bill ----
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
  const waiterErr = await login((await owner('POST', '/api/users', { name: 'Sami', role: 'waiter', pin: '2222' })).id, '2222')
    .then(w => w('POST', `/api/orders/${sp.split.id}/split`, { lines: [] }, 403));
  assert.ok(waiterErr.error);

  // ---- the shop's words in messages, and the report ----
  const w2 = await dana('POST', '/api/orders', { items: [{ item_id: water.id, qty: 1 }], table_id: t1.id, client_ref: 'a-3' });
  await dana('POST', `/api/orders/${w2.id}/prep`, { prep: 'preparing' });
  assert.match((await dana('POST', `/api/orders/${w2.id}/cancel`, { mode: 'mistake' }, 403)).error, /already being made/);
  const rep = await owner('GET', '/api/reports/overview');
  assert.equal(rep.totals?.service ?? rep.service ?? rep.current?.service, roundTo(280 * 0.12));

  // ---- 👥 guests and ⏸ courses: the mains are rung up now and sent to the kitchen later ----
  const [, t2] = await owner('GET', '/api/tables');
  const starters = await dana('POST', '/api/orders', { items: [{ item_id: water.id, qty: 4 }], table_id: t2.id, guests: 4, client_ref: 'c-1' });
  assert.equal(starters.guests, 4); assert.equal(starters.prep, 'waiting');
  const mains = await dana('POST', '/api/orders', { items: [{ item_id: burger.id, qty: 4 }], table_id: t2.id, hold: true, client_ref: 'c-2' });
  assert.equal(mains.prep, 'held'); assert.equal(mains.guests, 0);
  let board = await dana('GET', '/api/prep');
  assert.ok(board.some(x => x.id === starters.id) && !board.some(x => x.id === mains.id), 'a held course is not on the board');
  const tile = (await dana('GET', '/api/tables')).find(x => x.id === t2.id);
  assert.equal(tile.guests, 4); assert.equal(tile.held, 1);
  assert.equal((await dana('GET', `/api/tables/${t2.id}`)).guests, 4);
  // a held course is not started: a waiter can still change their own; anyone on the floor can send it
  const sami = await login((await owner('GET', '/api/users')).find(u => u.name === 'Sami').id, '2222');
  const wHeld = await sami('POST', '/api/orders', { items: [{ item_id: cola.id, qty: 1 }], table_id: t2.id, hold: true, client_ref: 'c-3' });
  assert.equal((await sami('PUT', `/api/orders/${wHeld.id}/items`, { items: [{ item_id: cola.id, qty: 2 }] })).subtotal, 80);
  const fired = await sami('POST', `/api/orders/${wHeld.id}/fire`, {});
  assert.equal(fired.prep, 'waiting');
  await sami('POST', `/api/orders/${wHeld.id}/fire`, {}, 400); // already sent
  await dana('POST', `/api/orders/${mains.id}/fire`, {});
  board = await dana('GET', '/api/prep');
  assert.ok(board.some(x => x.id === mains.id), 'sent: on the board now');
  await dana('POST', `/api/tables/${t2.id}/pay`, { method: 'cash' });
  const rep2 = await owner('GET', '/api/reports/overview');
  const cur = rep2.totals ?? rep2.current ?? rep2;
  assert.equal(cur.guests, 4); assert.ok(cur.per_guest > 0);

  // removing a station puts its categories back on the main ticket printer
  await owner('PUT', '/api/settings', { stations: [st[1]] });
  const after = (await owner('GET', '/api/menu')).categories;
  assert.equal(after.find(x => x.id === food.id).station, ''); assert.equal(after.find(x => x.id === drinks.id).station, 's2');
});
function roundTo(v) { return Math.round(v * 100) / 100; }

test('Counter order type determines service, sales filters, receipts and report totals', async t => {
  const { owner } = await cafe(t);
  const settings = await owner('PUT', '/api/settings', { language: 'en', business_type: 'both', tables_on: '0', service_charge: 10 });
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
  const platform = await owner('POST', '/api/talabat/platforms', { name: 'Express', commission: 10 });
  const delivery = await sell({ channel: 'talabat', platform_id: platform.id, pay: { method: 'talabat' } });
  assert.deepEqual([dine.service, dine.total, away.service, away.total, delivery.service], [9, 99, 0, 100, 0]);
  const slips = require('../public/order-slips');
  for (const [o, kind, label] of [[dine, 'dine_in', 'Dine in'], [away, 'takeaway', 'Takeaway'], [delivery, 'talabat', 'Delivery']]) {
    for (const which of ['receipt', 'ticket']) assert.ok(slips.render(o, which, settings).inner.includes(label), which + ' ' + label);
    const q = '?scope=day&channel=' + kind;
    assert.deepEqual((await owner('GET', '/api/orders' + q)).map(row => row.id), [o.id]);
    assert.equal((await owner('GET', '/api/orders/summary' + q)).total, o.total);
  }
  const report = await owner('GET', '/api/reports/overview');
  assert.equal(report.mix.find(row => row.k === 'dine_in').service, 9);
  assert.equal(report.mix.length, 3);
  await owner('PUT', '/api/settings', { service_charge: 20 });
  const edited = await owner('PUT', '/api/orders/' + dine.id + '/items', { items: [{ item_id: tea.id, qty: 2 }] });
  assert.equal(edited.service_rate, 10);

  // In table mode the table selection overrides the saved self-service default and stale till choices.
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
