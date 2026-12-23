'use strict';
// Regressions found in review of the restaurant features: split bills (notes, discount, preview, sizes, numbering), paying a bill that changed on
// another device, held courses (edit / send / checkout), serving a table's round before it is paid, and the service charge in the sales export.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

async function cafe(t, settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-fixes-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  let log = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', text => { log += text; });
  let db;
  t.after(async () => { db?.close(); if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  // remote: = a tablet / phone (prints through the café printer queue, which the test reads straight from the database)
  const as = (token, remote = false) => async (method, endpoint, body, status = 200) => {
    const r = await fetch('http://127.0.0.1:' + port + endpoint, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || ''), ...(remote ? { 'x-crft-remote-link': '1' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, status, method + ' ' + endpoint + ' ' + JSON.stringify(data));
    return data;
  };
  const login = async (user_id, pin, remote = false) => as((await as('')('POST', '/api/login', { user_id, pin })).token, remote);
  const owner = await login(1, '1234');
  await owner('PUT', '/api/settings', { language: 'en', payment_method: { add: 'Card' }, tables_on: '1', waiters_on: '1', ...settings });
  const sql = () => (db ||= new DatabaseSync(path.join(dir, 'play.db')));
  const jobs = orderId => sql().prepare('SELECT copy FROM order_print_jobs WHERE order_id = ? ORDER BY id').all(orderId).map(r => r.copy);
  const cashier = async (name, pin, remote) => login((await owner('POST', '/api/users', { name, role: 'cashier', pin })).id, pin, remote);
  return { owner, login, cashier, sql, jobs };
}
const sumOf = (a, b, k) => Math.round((a[k] + b[k]) * 1000) / 1000;

test('✂ split: the note and item notes stay, the agreed discount is shared out, the preview is what is saved, no ticket is printed', async t => {
  const { owner, cashier, jobs } = await cafe(t, { service_charge: 10, auto_print: '1' });
  const steak = await owner('POST', '/api/items', { name: 'Steak', price: 90 });
  const bread = await owner('POST', '/api/items', { name: 'Bread', price: 10 });
  await owner('POST', '/api/tables/bulk', { count: 1, prefix: 'Table' });
  const [t1] = await owner('GET', '/api/tables');
  const dana = await cashier('Dana', '1111', true);
  const o = await dana('POST', '/api/orders', { items: [{ item_id: steak.id, qty: 2, note: 'well done' }, { item_id: bread.id, qty: 1 }], table_id: t1.id,
    note: 'Severe nut allergy for the whole table', discount_type: 'amount', discount_value: 30, client_ref: 's-1' });
  assert.equal(o.total, 176); // 190 − 30 = 160, + 10% service
  const printed = jobs(o.id).length;
  const steakLine = o.items.find(i => i.name === 'Steak');
  const pv = await dana('POST', `/api/orders/${o.id}/split`, { lines: [{ id: steakLine.id, qty: 1 }], preview: true });
  assert.equal(pv.preview, true);
  assert.equal((await dana('GET', `/api/tables/${t1.id}`)).orders.length, 1, 'a preview saves nothing');
  const a = await dana('POST', `/api/orders/${o.id}/split`, { lines: [{ id: steakLine.id, qty: 1 }] });
  assert.equal(a.split.total, pv.moving.total, 'the preview shows what is saved'); assert.equal(a.order.total, pv.staying.total);
  assert.equal(a.split.note, 'Severe nut allergy for the whole table'); assert.equal(a.order.note, 'Severe nut allergy for the whole table');
  assert.equal(a.split.items[0].note, 'well done', 'a part of a line keeps its own note');
  assert.equal(a.split.split_from, o.id);
  const b = await dana('POST', `/api/orders/${o.id}/split`, { lines: [{ id: steakLine.id, qty: 1 }] });
  const bill = await dana('GET', `/api/tables/${t1.id}`);
  assert.equal(bill.orders.length, 3); assert.equal(bill.total, 176, 'the table still owes what it was told: 176, not 198');
  assert.equal(Math.round(bill.orders.reduce((s, x) => s + x.discount, 0) * 100) / 100, 30);
  assert.equal(jobs(o.id).length, printed); assert.deepEqual(jobs(a.split.id), []); assert.deepEqual(jobs(b.split.id), [], 'splitting prints no ticket');
  const board = await dana('GET', '/api/prep');
  assert.match(board.find(x => x.id === b.split.id).note, /nut allergy/, 'the kitchen board card of the split bill keeps the allergy');
  // partial payment of one check, then the rest: 176 in all
  const p1 = await dana('POST', `/api/tables/${t1.id}/pay`, { method: 'card', order_ids: [a.split.id] });
  const p2 = await dana('POST', `/api/tables/${t1.id}/pay`, { method: 'cash' });
  assert.equal(Math.round((p1.total + p2.total) * 100) / 100, 176);

  // a % discount with service: preview = saved amount (90 − 20% = 72, + 12% = 80.64)
  await owner('PUT', '/api/settings', { service_charge: 12 });
  const o2 = await dana('POST', '/api/orders', { items: [{ item_id: steak.id, qty: 1 }, { item_id: bread.id, qty: 1 }], table_id: t1.id, discount_type: 'percent', discount_value: 20, client_ref: 's-2' });
  const l2 = o2.items.find(i => i.name === 'Steak');
  const pv2 = await dana('POST', `/api/orders/${o2.id}/split`, { lines: [{ id: l2.id, qty: 1 }], preview: true });
  assert.equal(pv2.moving.total, 80.64);
  const s2 = await dana('POST', `/api/orders/${o2.id}/split`, { lines: [{ id: l2.id, qty: 1 }] });
  assert.equal(s2.split.total, 80.64);
  for (const k of ['subtotal', 'discount', 'service', 'tax', 'total']) assert.equal(sumOf(s2.split, s2.order, k), o2[k], k);
});

test('✂ split with tax and a three-decimal currency: every amount adds up to the bill before, through repeated splits', async t => {
  const { owner, cashier, sql } = await cafe(t, { currency: 'KWD', service_charge: 12 });
  sql().prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('tax_rate', '14')").run(); // no screen sets tax: it is stored straight in the database
  // prices picked so that rounding each bill's service and tax on its own leaves a fils over (6.434 before; 6.435 if nothing corrects it)
  const tea = await owner('POST', '/api/items', { name: 'Tea', price: 1.235 });
  const cake = await owner('POST', '/api/items', { name: 'Cake', price: 2.335 });
  await owner('POST', '/api/tables/bulk', { count: 1, prefix: 'Table' });
  const [t1] = await owner('GET', '/api/tables');
  const dana = await cashier('Dana', '1111');
  const o = await dana('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 3 }, { item_id: cake.id, qty: 1 }], table_id: t1.id, discount_type: 'amount', discount_value: 1.001, client_ref: 'k-1' });
  assert.equal(o.total, 6.434);
  const tl = o.items.find(i => i.name === 'Tea');
  const s1 = await dana('POST', `/api/orders/${o.id}/split`, { lines: [{ id: tl.id, qty: 1 }] });
  for (const k of ['subtotal', 'discount', 'service', 'tax', 'total']) assert.equal(sumOf(s1.split, s1.order, k), o[k], 'first split ' + k);
  const s2 = await dana('POST', `/api/orders/${o.id}/split`, { lines: [{ id: tl.id, qty: 1 }] });
  for (const k of ['subtotal', 'discount', 'service', 'tax', 'total']) assert.equal(Math.round((s1.split[k] + s2.split[k] + s2.order[k]) * 1000) / 1000, o[k], 'second split ' + k);
  for (const x of [s1.split, s2.split, s2.order]) assert.equal(x.total, Math.round(x.total * 1000) / 1000, 'three decimals');
  assert.equal((await dana('GET', `/api/tables/${t1.id}`)).total, o.total);
});

test('✂ split part of a Large: size and recipe stay, stock is unchanged, a remake uses 150 ml, a cancelled line gives 150 ml back', async t => {
  const { owner, cashier } = await cafe(t);
  const milk = await owner('POST', '/api/ingredients', { name: 'Milk', unit: 'ml', stock: 10000, cost: 0.01 });
  const latte = await owner('POST', '/api/items', { name: 'Latte', price: 50, sizes: [{ name: 'Small', price: 50, factor: 1 }, { name: 'Large', price: 70, factor: 1.5 }] });
  await owner('PUT', `/api/items/${latte.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: milk.id, qty: 100 }] });
  const water = await owner('POST', '/api/items', { name: 'Water', price: 10 });
  await owner('POST', '/api/tables/bulk', { count: 1, prefix: 'Table' });
  const [t1] = await owner('GET', '/api/tables');
  const dana = await cashier('Dana', '1111');
  const stock = async () => (await owner('GET', '/api/ingredients')).find(g => g.id === milk.id).stock;
  const o = await dana('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 2, size: 'Large', options: [] }, { item_id: water.id, qty: 1 }], table_id: t1.id, client_ref: 'l-1' });
  assert.equal(await stock(), 10000 - 300);
  const line = o.items.find(i => i.item_id === latte.id);
  const s = await dana('POST', `/api/orders/${o.id}/split`, { lines: [{ id: line.id, qty: 1 }] });
  const moved = s.split.items[0];
  assert.equal(moved.size, 'Large'); assert.equal(moved.size_factor, 1.5); assert.equal(moved.unit_price, 70); assert.equal(moved.name, line.name);
  assert.equal(await stock(), 10000 - 300, 'splitting alone leaves the stock as it was');
  await dana('POST', `/api/orders/${s.split.id}/remake`, { reason: 'spilled', lines: [{ order_item_id: moved.id, qty: 1 }] });
  assert.equal(await stock(), 10000 - 450, 'the remake of the split Large uses 150 ml');
  // the Large still on the first bill is cancelled before it is made: 150 ml back
  await dana('PUT', `/api/orders/${o.id}/items`, { items: [{ item_id: water.id, qty: 1 }] });
  assert.equal(await stock(), 10000 - 300);
});

test('✂ overnight split: the separate bill keeps its round’s date and the next number of that day — today’s numbers are not given out twice', async t => {
  const { owner, cashier, sql } = await cafe(t);
  const tea = await owner('POST', '/api/items', { name: 'Tea', price: 10 });
  await owner('POST', '/api/tables/bulk', { count: 1, prefix: 'Table' });
  const [t1] = await owner('GET', '/api/tables');
  const dana = await cashier('Dana', '1111');
  const old = await dana('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 2 }], table_id: t1.id, client_ref: 'n-1' });
  // it was rung up last night (23:00 local, yesterday)
  const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(23, 0, 0, 0);
  const lastNight = d.toISOString().slice(0, 19).replace('T', ' ');
  sql().prepare('UPDATE orders SET created_at = ?, number = 1 WHERE id = ?').run(lastNight, old.id);
  const today1 = await dana('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'cash' }, client_ref: 'n-2' });
  assert.equal(today1.number, 1);
  const s = await dana('POST', `/api/orders/${old.id}/split`, { lines: [{ id: old.items[0].id, qty: 1 }] });
  assert.equal(s.split.created_at, lastNight, 'same round, same day'); assert.equal(s.split.number, 2, 'the next number of last night');
  assert.equal(s.split.split_from, old.id); assert.match(s.split.edit_log, /split from #001/); assert.match(s.order.edit_log, /moved to #002/);
  const today2 = await dana('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'cash' }, client_ref: 'n-3' });
  assert.equal(today2.number, 2, 'today goes on from today’s own numbers');
  const yesterday = new Date(d).toLocaleDateString('sv');
  const list = await owner('GET', `/api/orders?scope=range&from=${yesterday}&to=${yesterday}`);
  assert.deepEqual(list.map(x => x.number).sort(), [1, 2], 'both tickets are found under last night');
});

test('💳 a bill changed on another device while the cashier was paying: nothing is charged; a fresh confirmation pays once', async t => {
  const { owner, cashier, login } = await cafe(t);
  const tea = await owner('POST', '/api/items', { name: 'Tea', price: 20 });
  await owner('POST', '/api/tables/bulk', { count: 1, prefix: 'Table' });
  const [t1] = await owner('GET', '/api/tables');
  const a = await cashier('Amira', '1111');
  const b = await cashier('Basel', '2222'); // another till / cashier changes the bill meanwhile
  const o = await b('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], table_id: t1.id, client_ref: 'r-1' });
  const seenBill = await a('GET', `/api/tables/${t1.id}`); // A opens the bill: 20
  const seen = Object.fromEntries(seenBill.orders.map(x => [x.id, { rev: x.rev, total: x.total }]));
  await b('PUT', `/api/orders/${o.id}/items`, { items: [{ item_id: tea.id, qty: 2 }] }); // B makes it 40
  const err = await a('POST', `/api/tables/${t1.id}/pay`, { method: 'card', order_ids: [o.id], seen }, 409);
  assert.deepEqual(err.changed, [{ id: o.id, number: o.number, was: 20, now: 40 }]); assert.match(err.error, /20 → 40/);
  const still = await a('GET', `/api/tables/${t1.id}`);
  assert.equal(still.orders[0].payment_status, 'unpaid'); assert.equal(still.total, 40, 'nothing was recorded');
  const seen2 = Object.fromEntries(still.orders.map(x => [x.id, { rev: x.rev, total: x.total }]));
  const paid = await a('POST', `/api/tables/${t1.id}/pay`, { method: 'card', order_ids: [o.id], seen: seen2 });
  assert.equal(paid.total, 40);
  await a('POST', `/api/tables/${t1.id}/pay`, { method: 'card', order_ids: [o.id], seen: seen2 }, 409); // a retry after it went through
  const sum = await owner('GET', '/api/orders/summary');
  assert.equal(sum.total, 40, 'paid once');
});

test('⏸ held courses: no ticket when made or changed, one ticket per station when sent (even twice at once), a decision at checkout', async t => {
  const { owner, cashier, jobs } = await cafe(t, { auto_print: '1', business_type: 'restaurant' });
  await owner('PUT', '/api/settings', { stations: [{ name: 'Kitchen', printer: 'K' }, { name: 'Bar', printer: 'B' }] });
  const food = await owner('POST', '/api/categories', { name: 'Food', station: 's1' });
  const drinks = await owner('POST', '/api/categories', { name: 'Drinks', station: 's2' });
  const pasta = await owner('POST', '/api/items', { name: 'Pasta', price: 80, category_id: food.id });
  const juice = await owner('POST', '/api/items', { name: 'Juice', price: 20, category_id: drinks.id });
  await owner('POST', '/api/tables/bulk', { count: 2, prefix: 'Table' });
  const [t1, t2] = await owner('GET', '/api/tables');
  const tab = await cashier('Tala', '1111', true); // a tablet: prints through the café printer queue

  const held = await tab('POST', '/api/orders', { items: [{ item_id: pasta.id, qty: 1 }, { item_id: juice.id, qty: 1 }], table_id: t1.id, hold: true, client_ref: 'h-1' });
  assert.deepEqual(jobs(held.id), [], 'held: nothing printed');
  const ed = await tab('PUT', `/api/orders/${held.id}/items`, { items: [{ item_id: pasta.id, qty: 2 }, { item_id: juice.id, qty: 1 }] });
  assert.equal(ed.prep, 'held'); assert.deepEqual(jobs(held.id), ['customer'], 'a held edit prints the receipt only');
  const [r1, r2] = await Promise.all([1, 2].map(() => tab('POST', `/api/orders/${held.id}/fire`, {}, undefined).catch(e => e)));
  const ok = [r1, r2].filter(r => !(r instanceof Error));
  assert.equal(ok.length, 1, 'a double tap sends once');
  assert.deepEqual(jobs(held.id).sort(), ['customer', 'ticket:s1', 'ticket:s2'], 'one ticket per station');

  // checkout with a held course: refused without a decision, nothing paid
  const starter = await tab('POST', '/api/orders', { items: [{ item_id: juice.id, qty: 1 }], table_id: t2.id, client_ref: 'h-2' });
  const later = await tab('POST', '/api/orders', { items: [{ item_id: pasta.id, qty: 1 }], table_id: t2.id, hold: true, client_ref: 'h-3' });
  const e = await tab('POST', `/api/tables/${t2.id}/pay`, { method: 'cash' }, 409);
  assert.deepEqual(e.held, [later.id]);
  assert.equal((await tab('GET', `/api/tables/${t2.id}`)).orders.length, 2, 'nothing was paid');
  // leave it on the table: pay the other round only
  await tab('POST', `/api/tables/${t2.id}/pay`, { method: 'cash', order_ids: [starter.id] });
  const left = await tab('GET', `/api/tables/${t2.id}`);
  assert.deepEqual(left.orders.map(x => [x.id, x.prep]), [[later.id, 'held']], 'still on the table, still with 🔥 Send now');
  // or send it and pay for it: it goes to the kitchen (board + its station ticket), then is paid
  const before = jobs(later.id).length;
  const p = await tab('POST', `/api/tables/${t2.id}/pay`, { method: 'card', held: 'send' });
  assert.equal(p.sent, 1); assert.equal(p.orders[0].prep, 'waiting');
  assert.deepEqual(jobs(later.id).slice(before), ['ticket:s1']);
  assert.ok((await tab('GET', '/api/prep')).some(x => x.id === later.id), 'on the kitchen board');
});

test('🍽 a table’s round is served before it is paid; a counter order still pays first; the export shows the service charge', async t => {
  const { owner, cashier } = await cafe(t, { service_charge: 10 });
  const steak = await owner('POST', '/api/items', { name: 'Steak', price: 90 });
  await owner('POST', '/api/tables/bulk', { count: 1, prefix: 'Table' });
  const [t1] = await owner('GET', '/api/tables');
  const dana = await cashier('Dana', '1111');
  const o = await dana('POST', '/api/orders', { items: [{ item_id: steak.id, qty: 1 }], table_id: t1.id, client_ref: 'v-1' });
  await dana('POST', `/api/orders/${o.id}/prep`, { prep: 'ready' });
  await dana('POST', `/api/orders/${o.id}/prep`, { prep: 'done' });
  const bill = await dana('GET', `/api/tables/${t1.id}`);
  assert.equal(bill.orders[0].prep, 'done'); assert.equal(bill.orders[0].payment_status, 'unpaid'); assert.equal(bill.total, 99, 'served, still owed');
  assert.ok(!(await dana('GET', '/api/prep')).some(x => x.id === o.id), 'off the kitchen board');
  assert.equal((await owner('GET', '/api/orders/summary')).total, 0, 'serving is not a sale');
  // "All ready handed over" also clears a table's ready round
  const o2 = await dana('POST', '/api/orders', { items: [{ item_id: steak.id, qty: 1 }], table_id: t1.id, client_ref: 'v-2' });
  await dana('POST', `/api/orders/${o2.id}/prep`, { prep: 'ready' });
  assert.equal((await dana('POST', '/api/prep/clear', { which: 'ready' })).cleared, 1);
  // a counter order on the board (a phone / online order waiting to be paid) still has to be paid first
  const away = await dana('POST', '/api/orders', { items: [{ item_id: steak.id, qty: 1 }], client_ref: 'v-3' });
  if (away.payment_status === 'unpaid') {
    await dana('POST', `/api/orders/${away.id}/prep`, { prep: 'ready' });
    assert.match((await dana('POST', `/api/orders/${away.id}/prep`, { prep: 'done' }, 400)).error, /payment/);
    await dana('POST', `/api/orders/${away.id}/cancel`, { mode: 'mistake' }).catch(() => {});
  }
  await dana('POST', `/api/tables/${t1.id}/pay`, { method: 'cash' });
  const ex = await owner('GET', '/api/reports/export?format=json');
  const col = ex.headers.indexOf('Service charge');
  assert.ok(col > 0, 'a labelled service charge column');
  const row = ex.rows.find(r => r[0] === o.number);
  const h = n => row[ex.headers.indexOf(n)];
  assert.equal(h('Service charge'), 9); assert.equal(h('Paid'), 99);
  assert.equal(Math.round((h('Subtotal') - h('Discount') - h('Points discount') + h('Service charge') + h('Tax')) * 100) / 100, h('Paid'), 'the row adds up');
});
