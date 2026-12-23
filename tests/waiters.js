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

test('waiters, table on a tab, who took the order, cashier sees the open shift only', async t => {
  const { owner, login } = await cafe(t);
  await owner('PUT', '/api/settings', { language: 'en', payment_method: { add: 'Card' } });
  const latte = await owner('POST', '/api/items', { name: 'Latte', price: 50 });
  const cake = await owner('POST', '/api/items', { name: 'Cake', price: 30 });
  await owner('POST', '/api/tables/bulk', { count: 3, prefix: 'Table' });
  const [t1, t2, t3] = await owner('GET', '/api/tables');
  const cashierId = (await owner('POST', '/api/users', { name: 'Dana', role: 'cashier', pin: '1111' })).id;
  const waiterId = (await owner('POST', '/api/users', { name: 'Sami', role: 'waiter', pin: '2222' })).id;

  // ---- an earlier shift, sold by the cashier, then closed ----
  let dana = await login(cashierId, '1111'); // signing in starts her shift
  const old = await dana('POST', '/api/orders', { items: [{ item_id: cake.id, qty: 1 }], pay: { method: 'cash' }, client_ref: 'old-1' });
  const firstShift = (await dana('GET', '/api/shifts/current')).shift;
  await owner('POST', `/api/shifts/${firstShift.id}/close`, { counted_cash: 30 });

  // ---- waiters: refused until the owner switches them on (and table service with them) ----
  assert.ok(!(await owner('GET', '/api/login-info')).staff.some(u => u.id === waiterId), 'not on the sign-in list while switched off');
  await login(waiterId, '2222', 403);
  await owner('PUT', '/api/settings', { waiters_on: '1' });
  await login(waiterId, '2222', 403); // table service is still off
  await owner('PUT', '/api/settings', { tables_on: '1' });
  assert.ok((await owner('GET', '/api/login-info')).staff.some(u => u.id === waiterId));
  const sami = await login(waiterId, '2222');
  const me = await sami('GET', '/api/me');
  assert.equal(me.user.role, 'waiter');
  assert.ok((await owner('GET', '/api/clock')).find(p => p.id === waiterId).in_since, 'signing in on the tablet clocks the waiter in');

  // what a waiter can see: the menu and the tables — not money, shifts, tabs or sales
  assert.equal((await sami('GET', '/api/menu')).items.length, 2);
  assert.equal((await sami('GET', '/api/tables')).length, 3);
  for (const [m, url] of [['GET', '/api/orders'], ['GET', '/api/orders/summary'], ['GET', '/api/shifts/current'], ['GET', '/api/accounts'], ['GET', `/api/orders/${old.id}`],
    ['POST', `/api/orders/${old.id}/pay`], ['POST', `/api/tables/${t1.id}/pay`], ['POST', `/api/tables/${t1.id}/move`], ['POST', `/api/orders/${old.id}/cancel`], ['GET', '/api/reports/overview'], ['GET', '/api/prep']])
    await sami(m, url, m === 'GET' ? undefined : {}, 403);

  // no shift open → the waiter is told to ask the cashier
  const noShift = await sami('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], table_id: t1.id, client_ref: 'w-0' }, 400);
  assert.match(noShift.error, /no open shift/);

  dana = await login(cashierId, '1111'); // a new shift
  const shift = (await dana('GET', '/api/shifts/current')).shift;
  assert.notEqual(shift.id, firstShift.id);

  // a waiter's order must go to a table; payment, tab and discount are ignored
  await sami('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], client_ref: 'w-1' }, 400);
  const w1 = await sami('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 2 }], table_id: t1.id, note: 'no sugar', discount_type: 'percent', discount_value: 50, pay: { method: 'cash' }, account_id: 1, client_ref: 'w-2' });
  assert.equal(w1.payment_status, 'unpaid'); assert.equal(w1.account_id, null); assert.equal(w1.discount, 0); assert.equal(w1.total, 100);
  assert.equal(w1.table_name, 'Table 1'); assert.equal(w1.note, 'no sugar');
  assert.equal(w1.user_id, waiterId); assert.equal(w1.staff_name, 'Sami'); assert.equal(w1.staff_role, 'waiter');
  assert.equal((await sami('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 2 }], table_id: t1.id, client_ref: 'w-2' })).id, w1.id, 'a double tap sends it once');
  const bill = await sami('GET', `/api/tables/${t1.id}`);
  assert.equal(bill.total, 100); assert.equal(bill.orders[0].staff_name, 'Sami');

  // the cashier takes the payment: the order still says who took it, and who was paid
  const paid = await dana('POST', `/api/tables/${t1.id}/pay`, { method: 'card' });
  assert.equal(paid.orders[0].staff_name, 'Sami'); assert.equal(paid.orders[0].cashier_name, 'Dana');

  // ---- 🧾 a table's bill put on a tab, under a name typed at the till ----
  const a1 = await dana('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], table_id: t2.id, client_ref: 'd-1' });
  const a2 = await sami('POST', '/api/orders', { items: [{ item_id: cake.id, qty: 1 }], table_id: t2.id, client_ref: 'w-3' });
  await dana('POST', `/api/tables/${t2.id}/pay`, { method: 'tab' }, 400); // no name
  await dana('POST', `/api/tables/${t2.id}/pay`, { method: 'tab', tab_name: '   ' }, 400);
  const onTab = await dana('POST', `/api/tables/${t2.id}/pay`, { method: 'tab', tab_name: 'Mr Karim', order_ids: [a1.id, a2.id] });
  assert.equal(onTab.tab.name, 'Mr Karim'); assert.equal(onTab.tab.opened, true); assert.equal(onTab.total, 80); assert.equal(onTab.left, 0); assert.equal(onTab.payroll, false);
  assert.ok(onTab.orders.every(o => o.payment_status === 'unpaid' && o.account_name === 'Mr Karim' && o.table_name === 'Table 2'));
  let tables = await dana('GET', '/api/tables');
  assert.equal(tables.find(x => x.id === t2.id).open_orders, 0, 'the table is free again');
  await dana('GET', `/api/tables/${t2.id}`).then(b => assert.equal(b.orders.length, 0));
  await dana('POST', `/api/tables/${t2.id}/move`, { to: t3.id }, 400); // nothing left on it to move
  const karim = (await dana('GET', '/api/accounts')).find(a => a.name === 'Mr Karim');
  assert.equal(karim.balance, 80); assert.equal(karim.open_orders, 2);

  // the same name again (any case) adds to that tab instead of opening a second one
  const b1 = await dana('POST', '/api/orders', { items: [{ item_id: cake.id, qty: 1 }], table_id: t3.id, client_ref: 'd-2' });
  const again = await dana('POST', `/api/tables/${t3.id}/pay`, { method: 'tab', tab_name: 'mr karim' });
  assert.equal(again.tab.id, karim.id); assert.equal(again.tab.opened, false);
  assert.equal((await dana('GET', '/api/accounts')).find(a => a.id === karim.id).balance, 110);

  // a cashier's own tab: taken off their pay at once, like any staff tab drink
  const c1 = await dana('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], table_id: t3.id, client_ref: 'd-3' });
  const danaTab = (await dana('GET', '/api/accounts')).find(a => a.name === 'Dana');
  const staff = await dana('POST', `/api/tables/${t3.id}/pay`, { method: 'tab', account_id: danaTab.id });
  assert.equal(staff.payroll, true); assert.equal(staff.orders[0].payment_method, 'payroll'); assert.equal(c1.id, staff.orders[0].id);

  // nothing left open on a table: the shift can close even with Mr Karim's tab unpaid; it is settled later from Tabs
  const sum = (await owner('GET', `/api/shifts/${shift.id}`));
  // (Dana's own drink went off her pay, not into the drawer, so like any staff tab drink it is not part of the shift's takings)
  assert.deepEqual(sum.taken_by.map(p => [p.name, p.role, p.orders, p.sales]), [['Sami', 'waiter', 1, 100]], 'who took the paid orders of this shift');

  // ---- a cashier's Sales screen: the open shift only (paid on it, or rung up since it began and not paid yet) ----
  const mine = await dana('GET', '/api/orders?scope=day');
  const ids = mine.map(o => o.id);
  assert.ok(!ids.includes(old.id), 'the earlier shift is not shown to a cashier');
  for (const o of [w1, a1, a2, b1, c1]) assert.ok(ids.includes(o.id), 'order of this shift shown: #' + o.number);
  assert.equal(mine.find(o => o.id === w1.id).staff_name, 'Sami'); assert.equal(mine.find(o => o.id === w1.id).cashier_name, 'Dana');
  assert.ok(!(await dana('GET', '/api/orders?scope=day&date=2000-01-01')).some(o => o.id === old.id), 'a cashier cannot pick another day');
  assert.equal((await dana('GET', '/api/orders/summary?scope=day')).total, undefined, 'cashiers don’t see the shift’s money unless the owner allows it');
  await owner('PUT', '/api/permissions', { roles: { cashier: { expected_cash: true } } });
  assert.equal((await dana('GET', '/api/orders/summary?scope=day')).total, 150, 'shift total: Table 1 paid by card (100) + Dana’s own drink off her pay (50)');
  assert.ok((await owner('GET', '/api/orders?scope=day')).some(o => o.id === old.id), 'the owner still sees the whole day');

  await owner('POST', `/api/shifts/${shift.id}/close`, {});
  assert.deepEqual(await dana('GET', '/api/orders?scope=day'), [], 'no shift open: a cashier sees nothing');

  const settled = await owner('POST', `/api/accounts/${karim.id}/settle`, { order_ids: [a1.id, a2.id, b1.id], method: 'cash' }, 400); // needs an open shift to take cash
  assert.match(settled.error, /shift/i);

  // ---- Reports: who took the orders ----
  const rep = await owner('GET', '/api/reports/overview');
  const sam = rep.takers.find(p => p.name === 'Sami');
  assert.equal(sam.role, 'waiter'); assert.equal(sam.orders, 1); assert.equal(sam.tables, 1);

  // switching waiters off signs nobody new in on a tablet
  await owner('PUT', '/api/settings', { waiters_on: '0' });
  await login(waiterId, '2222', 403);
  await sami('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], table_id: t1.id, client_ref: 'w-9' }, 403);
});

test('☕ an order the barista has started is locked: taking off or cancelling needs approval and is waste; a waiter can’t change an order once it is sent', async t => {
  const { owner, login } = await cafe(t);
  await owner('PUT', '/api/settings', { language: 'en', tables_on: '1', waiters_on: '1' });
  const milk = await owner('POST', '/api/ingredients', { name: 'Milk', unit: 'ml', stock: 2000, cost: 0.05 });
  const latte = await owner('POST', '/api/items', { name: 'Latte', price: 50 });
  await owner('PUT', `/api/items/${latte.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: milk.id, qty: 200 }] });
  const cake = await owner('POST', '/api/items', { name: 'Cake', price: 30 });
  await owner('POST', '/api/tables/bulk', { count: 2, prefix: 'Table' });
  const [t1, t2] = await owner('GET', '/api/tables');
  const dana = await login((await owner('POST', '/api/users', { name: 'Dana', role: 'cashier', pin: '1111' })).id, '1111');
  const sami = await login((await owner('POST', '/api/users', { name: 'Sami', role: 'waiter', pin: '2222' })).id, '2222');
  const rami = await login((await owner('POST', '/api/users', { name: 'Rami', role: 'waiter', pin: '3333' })).id, '3333');
  const stock = async () => (await owner('GET', '/api/ingredients')).find(g => g.id === milk.id).stock;
  const waste = async orderId => (await owner('GET', `/api/inventory/movements?type=waste&ingredient_id=${milk.id}`)).filter(l => l.order_id === orderId).reduce((a, l) => a - l.change, 0);
  const lattes = n => [{ item_id: latte.id, qty: n }];

  // ---- once a waiter sends an order it has gone to the barista: only the cashier changes it ----
  const w = await sami('POST', '/api/orders', { items: lattes(2), table_id: t1.id, client_ref: 's-1' });
  assert.equal(w.prep, 'waiting'); assert.equal(await stock(), 1600);
  await rami('PUT', `/api/orders/${w.id}/items`, { items: lattes(1) }, 403); // not Rami's
  assert.match((await sami('PUT', `/api/orders/${w.id}/items`, { items: lattes(1) }, 400)).error, /gone to the barista/);
  const ch = await dana('PUT', `/api/orders/${w.id}/items`, { items: [...lattes(1), { item_id: cake.id, qty: 1 }] });
  assert.equal(ch.total, 80, 'one latte + cake');
  assert.equal(await stock(), 1800, 'not made yet: the latte taken off goes back to the stock'); assert.equal(await waste(w.id), 0);

  // ---- the barista starts it: now it is locked ----
  await dana('POST', `/api/orders/${w.id}/prep`, { prep: 'preparing' });
  const locked = await sami('PUT', `/api/orders/${w.id}/items`, { items: lattes(2) }, 400);
  assert.match(locked.error, /gone to the barista/);
  // adding is free for the cashier
  await dana('PUT', `/api/orders/${w.id}/items`, { items: [...lattes(2), { item_id: cake.id, qty: 1 }] });
  assert.equal(await stock(), 1600);
  // taking off needs the owner or a manager
  const off = { items: [...lattes(1), { item_id: cake.id, qty: 1 }] };
  assert.match((await dana('PUT', `/api/orders/${w.id}/items`, off, 403)).error, /already being made/);
  await dana('PUT', `/api/orders/${w.id}/items`, { ...off, approver_id: 1, approver_pin: '0000' }, 401);
  const ok = await dana('PUT', `/api/orders/${w.id}/items`, { ...off, approver_id: 1, approver_pin: '1234' });
  assert.equal(ok.total, 80);
  assert.equal(await stock(), 1600, 'the latte taken off was made: it does not go back to the stock');
  assert.ok(Math.abs(await waste(w.id) - 200) < 0.001, 'it is recorded as waste on this order');
  // the owner takes off without asking anyone
  await owner('PUT', `/api/orders/${w.id}/items`, { items: [{ item_id: cake.id, qty: 1 }] });
  assert.equal(await stock(), 1600); assert.ok(Math.abs(await waste(w.id) - 400) < 0.001);

  // ---- cancelling ----
  const fresh = await dana('POST', '/api/orders', { items: lattes(1), table_id: t2.id, client_ref: 'd-1' });
  await dana('POST', `/api/orders/${fresh.id}/cancel`, { mode: 'mistake' }); // not started: straight away, stock back
  assert.equal(await stock(), 1600); assert.equal(await waste(fresh.id), 0);
  const made = await dana('POST', '/api/orders', { items: lattes(1), table_id: t2.id, client_ref: 'd-2' });
  await dana('POST', `/api/orders/${made.id}/prep`, { prep: 'preparing' });
  assert.match((await dana('POST', `/api/orders/${made.id}/cancel`, { mode: 'mistake' }, 403)).error, /already being made/);
  await dana('POST', `/api/orders/${made.id}/cancel`, { mode: 'mistake', approver_id: 1, approver_pin: '1234' });
  assert.equal(await stock(), 1400, 'made then cancelled: the milk is gone');
  assert.ok(Math.abs(await waste(made.id) - 200) < 0.001, 'and recorded as waste');
  assert.equal((await owner('GET', `/api/orders/${made.id}`)).status, 'cancelled');
});
