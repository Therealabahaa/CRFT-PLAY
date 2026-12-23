'use strict';
// 👑 Who can do what (Settings → Owner): the owner switches abilities on and off per role (manager, cashier, waiter) and can give cashiers
// some manager areas. Everything starts as crft always worked; what is switched off is refused by the server, not only hidden.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

async function cafe(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-perms-'));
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
  const login = async (user_id, pin) => as((await as('')('POST', '/api/login', { user_id, pin })).token);
  return { owner: await login(1, '1234'), login };
}

test('who can do what: defaults, taking abilities away, giving cashiers manager areas, blind count', async t => {
  const { owner, login } = await cafe(t);
  await owner('PUT', '/api/settings', { language: 'en', tables_on: '1', waiters_on: '1' });
  const latte = await owner('POST', '/api/items', { name: 'Latte', price: 50 });
  await owner('POST', '/api/tables/bulk', { count: 2, prefix: 'Table' });
  const [t1, t2] = await owner('GET', '/api/tables');
  const cashierId = (await owner('POST', '/api/users', { name: 'Dana', role: 'cashier', pin: '1111' })).id;
  const waiterId = (await owner('POST', '/api/users', { name: 'Sami', role: 'waiter', pin: '2222' })).id;
  const managerId = (await owner('POST', '/api/users', { name: 'Mona', role: 'admin', pin: '3333' })).id;

  // ---- the defaults are how crft always worked ----
  let p = await owner('GET', '/api/permissions');
  assert.equal(p.roles.cashier.sales, true);
  assert.equal(p.roles.cashier.give_discounts, true);
  assert.equal(p.roles.cashier.reports, false, 'manager areas start off for cashiers');
  assert.equal(p.roles.cashier.payroll, false, 'payroll starts off for cashiers (the owner may tick it)');
  assert.equal(p.roles.waiter.move_tables, false);
  assert.equal(p.roles.waiter.sales, false, 'the Sales list starts off for waiters (the owner may tick it)');
  assert.ok(Object.values(p.roles.admin).every(Boolean), 'managers start with everything');
  assert.ok(p.abilities.some(a => a.key === 'expected_cash'));

  const dana = await login(cashierId, '1111');
  assert.equal((await dana('GET', '/api/me')).user.perms.sales, true, 'the screens get the role’s ticks');
  await dana('GET', '/api/orders');
  await dana('GET', '/api/expenses', undefined, 403);
  await dana('GET', '/api/reports/overview', undefined, 403);
  // cashiers don't see the shift's money unless the owner ticks it: a blind count, and the Sales list without its total
  assert.equal(p.roles.cashier.expected_cash, false);
  let shift = (await dana('GET', '/api/shifts/current')).shift;
  assert.equal(shift.blind, true); assert.equal(shift.expected_now, undefined); assert.equal(shift.totals.revenue, undefined);
  await dana('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], pay: { method: 'cash' }, client_ref: 'blind1' });
  const sum = await dana('GET', '/api/orders/summary?scope=day');
  assert.equal((await dana('GET','/api/orders/summary?scope=day&method=cash')).breakdown,undefined);
  await dana('GET','/api/reports/payments?method=cash',undefined,403);
  assert.equal(sum.paid, 1); assert.equal(sum.total, undefined); assert.equal(sum.by_method, undefined);
  await owner('PUT', '/api/permissions', { roles: { cashier: { expected_cash: true } } });
  shift = (await dana('GET', '/api/shifts/current')).shift;
  assert.equal(typeof shift.expected_now, 'number');
  assert.equal((await dana('GET', '/api/orders/summary?scope=day')).total, 50);

  // ---- the owner gives cashiers Expenses and Reports — and, being the owner's choice, even Staff and Settings ----
  await owner('PUT', '/api/permissions', { roles: { cashier: { expenses: true, reports: true, staff: true, settings: true } } });
  p = await owner('GET', '/api/permissions');
  assert.equal(p.roles.cashier.expenses, true);
  assert.equal(p.roles.cashier.staff, true);
  await dana('GET', '/api/expenses');
  await dana('GET', '/api/reports/overview');
  await dana('GET', '/api/users');
  await dana('PUT', '/api/settings', { receipt_footer: 'Mine' });
  await owner('PUT', '/api/permissions', { roles: { cashier: { staff: false, settings: false } } });
  await dana('GET', '/api/users', undefined, 403);
  await dana('PUT', '/api/settings', { cafe_name: 'Mine' }, 403);
  await dana('GET', '/api/payroll', undefined, 403);

  // ---- …and takes everyday abilities away ----
  const disc = await dana('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], discount_type: 'amount', discount_value: 5, client_ref: 'd1' });
  await owner('PUT', '/api/permissions', { roles: { cashier: { sales: false, cancel_orders: false, give_discounts: false, open_drawer: false, drawer_moves: false, expected_cash: false } } });
  const r403 = await dana('GET', '/api/orders', undefined, 403);
  assert.match(r403.error, /not allowed this for your role/);
  await dana('GET', '/api/orders/summary', undefined, 403);
  await dana('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], discount_type: 'amount', discount_value: 5, client_ref: 'd2' }, 403);
  const plain = await dana('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], discount_type: 'amount', discount_value: 0, client_ref: 'd3' });
  await dana('PUT', `/api/orders/${disc.id}/items`, { items: [{ item_id: latte.id, qty: 2 }], discount_type: 'amount', discount_value: 5 }); // the discount already there stays
  await dana('PUT', `/api/orders/${plain.id}/items`, { items: [{ item_id: latte.id, qty: 1 }], discount_type: 'amount', discount_value: 3 }, 403);
  await dana('POST', `/api/orders/${plain.id}/cancel`, { mode: 'mistake' }, 403);
  await dana('POST', '/api/drawer/open', {}, 403);
  await dana('POST', `/api/shifts/${shift.id}/movement`, { type: 'in', amount: 10, reason: 'change' }, 403);
  await owner('POST', `/api/orders/${plain.id}/cancel`, { mode: 'mistake' }); // the owner can always

  // ---- blind count: no expected cash, no money totals; the difference is still worked out for the owner ----
  const blind = (await dana('GET', '/api/shifts/current')).shift;
  assert.equal(blind.blind, true);
  assert.equal(blind.expected_now, undefined);
  assert.equal(blind.totals.revenue, undefined);
  assert.equal(blind.totals.transfers, undefined);
  assert.equal(blind.totals.orders, 1); // paid orders only: the cash Latte from the start (the two above are unpaid)
  const closed = (await dana('POST', `/api/shifts/${shift.id}/close`, { counted_cash: 90 })).shift;
  assert.equal(closed.blind, true);
  assert.equal(closed.difference, undefined);
  assert.equal(closed.transfer_counts,undefined);
  const real = await owner('GET', `/api/shifts/${shift.id}`);
  assert.equal(real.expected_cash, 50, 'only the first Latte was paid in cash: the other orders are unpaid or cancelled');
  assert.equal(real.difference, 40);

  // ---- waiters: moving a table is off until the owner ticks it ----
  const sami = await login(waiterId, '2222');
  await owner('POST', '/api/shifts/open', {});
  await sami('POST', '/api/orders', { type: 'dine_in', table_id: t1.id, items: [{ item_id: latte.id, qty: 1 }], client_ref: 'w1' });
  await sami('POST', `/api/tables/${t1.id}/move`, { to: t2.id }, 403);
  await owner('PUT', '/api/permissions', { roles: { waiter: { move_tables: true } } });
  await sami('POST', `/api/tables/${t1.id}/move`, { to: t2.id });

  // ---- managers: the same table, the old switches still work ----
  const mona = await login(managerId, '3333');
  await owner('PUT', '/api/permissions', { perms: { expenses: false }, roles: { admin: { cancel_orders: false } } });
  await mona('GET', '/api/expenses', undefined, 403);
  const mo = await mona('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], client_ref: 'm1' });
  await mona('POST', `/api/orders/${mo.id}/cancel`, { mode: 'mistake' }, 403);
  p = await owner('GET', '/api/permissions');
  assert.equal(p.perms.expenses, false);
  assert.equal(p.roles.admin.cancel_orders, false);
  assert.equal(p.roles.admin.reports, true, 'what was not sent is kept');
  assert.equal(p.roles.cashier.expenses, true, 'saving managers does not touch cashiers');
});
