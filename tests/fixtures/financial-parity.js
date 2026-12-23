'use strict';

const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// Run transactions once using the protected version. Neither comparison server posts a sale.
async function seedFinancial(t, source, snapshot) {
  const cafe = await require(path.join(source, 'tests/test-cafe.js'))(t);
  const { request, port } = cafe;
  const post = (resource, body) => request('POST', '/api/' + resource, body);
  const put = (resource, body) => request('PUT', '/api/' + resource, body);
  await put('settings', {
    language: 'en',
    auto_print: '0',
    own_delivery_on: '1',
    staff_drinks_on: '1',
    tabs_on: '1',
    delivery_zones: [{ name: 'East', fee: 7.25, cost: 2.5 }],
    payment_method: { add: 'Card' },
  });
  await put('settings', { card_fee: '2.75' });
  const pin = String(randomInt(100000, 1000000));
  const clerk = await post('users', { role: 'cashier', name: 'سلمى', pin });
  const tokens = { owner: cafe.token(), cashier: (await post('login', { user_id: clerk.id, pin })).token };
  if (!(await request('GET', '/api/shifts/current')).shift) await post('shifts/open', {});
  const beans = await post('ingredients', { name: 'Beans', unit: 'g', stock: 1000, cost: 0.37 });
  const coffee = await post('items', { name: 'قهوة', price: 33.33 });
  await put('items/' + coffee.id + '/recipe', {
    mode: 'recipe',
    lines: [{ ingredient_id: beans.id, qty: 7.25 }],
  });
  const water = await post('items', { name: 'Water', price: 10 });
  await put('items/' + water.id + '/ready', { bought: 50, total_paid: 117.5 });
  const order = (item, qty, options = {}) =>
    post('orders', { items: [{ item_id: item.id, qty }], ...options });
  const cash = { pay: { method: 'cash' } };
  const split = await order(coffee, 3, {
    pay: {
      parts: [
        { method: 'cash', amount: 33.33 },
        { method: 'card', amount: 66.66 },
      ],
    },
  });
  assert.equal(split.payment_status, 'paid');
  const tab = await post('accounts', { name: 'Customer tab' });
  await order(water, 3, { account_id: tab.id });
  await post('accounts/' + tab.id + '/settle', { amount: 7.01, method: 'cash' });
  assert.equal((await request('GET', '/api/accounts/' + tab.id)).balance, 22.99);
  const returned = await order(coffee, 1, cash);
  await post('orders/' + returned.id + '/cancel', { mode: 'return', reason: 'Test return' });
  const cancelled = await order(water, 1);
  await post('orders/' + cancelled.id + '/cancel', { mode: 'mistake', reason: 'Test cancellation' });
  assert.equal((await request('GET', '/api/orders/' + cancelled.id)).status, 'cancelled');
  await post('inventory/waste', { ingredient_id: beans.id, qty: 2.25, category: 'spillage' });
  const rule = await post('staff-drinks/rules', { user_id: clerk.id, item_id: coffee.id, qty: 2, days: 3 });
  await post('staff-drinks', { user_id: clerk.id, rule_id: rule.id, qty: 1, client_ref: 'historical-drink' });
  await post('expenses', { amount: 9.37, category: 'Equipment', method: 'bank' });
  await put('settings', { tax_rate: '15', tax_inclusive: '0' });
  const discounted = await order(coffee, 2, { ...cash, discount_type: 'percent', discount_value: 12.5 });
  await put('settings', { tax_inclusive: '1' });
  const delivery = await order(water, 2, {
    type: 'delivery',
    delivery: { phone: '01000000000', name: 'Test', address: 'Test street', zone: 'East', fee: 7.25 },
    pay: { method: 'card' },
  });
  // Change the current recipe after selling to exercise historical cost snapshots.
  await put('items/' + coffee.id + '/recipe', {
    mode: 'recipe',
    lines: [{ ingredient_id: beans.id, qty: 12 }],
  });
  const { shift } = await request('GET', '/api/shifts/current');
  await cafe.stop();
  const db = new DatabaseSync(path.join(cafe.dir, 'play.db'));
  try {
    dateHistory(db, shift, split.id, discounted.id, delivery.id);
    db.prepare('VACUUM INTO ?').run(snapshot);
  } finally {
    db.close();
  }
  return { tokens, port, finance: { shiftId: shift.id, accountId: tab.id } };
}

// Only the disposable seed is open here. Use local midnight, just as the reports do.
function dateHistory(db, shift, split, discounted, delivery) {
  const stamp = (local) => new Date(local).toISOString().slice(0, 19).replace('T', ' ');
  const before = stamp('2024-02-29T23:59:59'),
    midnight = stamp('2024-03-01T00:00:00');
  const late = stamp('2024-03-01T00:10:00');
  db.prepare(
    'UPDATE shifts SET opened_at=?,closed_at=?,expected_cash=?,counted_cash=?,difference=0,closed_by=user_id WHERE id=?'
  ).run(
    stamp('2024-02-29T22:00:00'),
    stamp('2024-03-01T02:00:00'),
    shift.expected_now,
    shift.expected_now,
    shift.id
  );
  const update = db.prepare(
    'UPDATE orders SET created_at=?,paid_at=CASE WHEN paid_at IS NOT NULL THEN ? END WHERE id=?'
  );
  for (const { id } of db.prepare('SELECT id FROM orders').all()) {
    const time =
      id === split
        ? before
        : id === discounted
          ? midnight
          : id === delivery
            ? late
            : stamp('2024-02-29T23:30:00');
    update.run(time, time, id);
  }
  db.exec(`UPDATE order_payments SET paid_at=(SELECT COALESCE(paid_at,created_at) FROM orders WHERE id=order_payments.order_id);
 UPDATE purchases SET date='2024-02-29';
 UPDATE expenses SET date='2024-02-29';`);
  db.prepare(
    'UPDATE inventory_log SET created_at=COALESCE((SELECT created_at FROM orders WHERE id=inventory_log.order_id),?)'
  ).run(before);
  db.prepare('UPDATE staff_drinks SET created_at=?').run(before);
  db.prepare('UPDATE shift_moves SET created_at=?').run(before);
  db.prepare('UPDATE attendance SET clock_in=?,clock_out=?').run(
    stamp('2024-02-29T22:00:00'),
    stamp('2024-03-01T02:00:00')
  );
}
const periods = {
  leapDay: 'from=2024-02-29&to=2024-02-29',
  nextDay: 'from=2024-03-01&to=2024-03-01',
  week: 'from=2024-02-26&to=2024-03-03',
  february: 'from=2024-02-01&to=2024-02-29',
  march: 'from=2024-03-01&to=2024-03-31',
  empty: 'from=2024-01-01&to=2024-01-31',
};
async function financialReports(call, { shiftId, accountId }, fin001Fixed = true) {
  const get = (resource, role) => call('GET', resource, undefined, role);
  const week = periods.week;
  const totals = {};
  for (const [name, range] of Object.entries(periods)) {
    const report = await get('reports/overview?' + range);
    assert.ok(report.current, name);
    totals[name] = report.current;
  }
  const account = await get('accounts/' + accountId);
  const shift = await get('shifts/' + shiftId);
  const cash = await get('reports/payments?method=cash&' + week);
  const card = await get('reports/payments?method=card&' + week);
  const details = await get('reports/details?summary=1&' + week);
  const market = await get('reports/market?' + week);
  const money = await get('money');
  for (const url of [
    'expenses?' + periods.empty,
    'accounts',
    'payables',
    'talabat',
    'talabat?platform_id=99999',
    'shifts?' + periods.empty,
    'shifts/99999',
    'reports/export?format=json&details=1&' + week,
    'reports/lines?' + week,
    'reports/person?id=1&' + week,
    'reports/person?' + week,
    'reports/payments?method=missing',
    'reports/payments',
    'orders/summary?scope=range&' + week,
  ])
    await get(url);
  for (const role of ['cashier', 'guest']) {
    for (const url of [
      'accounts',
      'accounts/' + accountId,
      'shifts?' + week,
      'reports/overview?' + week,
      'reports/payments?method=cash&' + week,
      'expenses?' + week,
      'money',
      'reports/export?format=json&' + week,
    ])
      await get(url, role);
  }
  // Pin values from the protected application. Never use tolerances for money.
  const expected = {
    before_discounts: 186.65,
    discounts: 8.33,
    tax: 12.3,
    included_tax: 3.55,
    paid: 194.32,
    sales: 182.02,
    cogs: 18.11,
    gross: 163.91,
    net: 143.26,
    refunds: 1,
    refunds_amount: 33.33,
    waste: 3.52,
    delivery_fees: 7.25,
    driver_costs: 2.5,
    staff_drinks: 1,
    staff_drink_cost: 2.68,
    payment_fees: 2.58,
    op_expenses: 9.37,
    stock_purchases: 117.5,
    paid_orders: 3,
    orders: 4,
    missing_costs: 0,
  };
  for (const [field, value] of Object.entries(expected)) assert.equal(totals.week[field], value, field);
  assert.deepEqual(
    Object.values(totals).map((row) => row.sales),
    [99.99, 82.03, 182.02, 99.99, 82.03, 0]
  );
  assert.equal(account.balance, 22.99);
  // FIN-001: before the Phase 8 fix the summary used the full order total even after partial settlement.
  assert.equal(money.tabs_owed, fin001Fixed ? 22.99 : 30);
  const tabs = (await get('reports/overview?' + week)).tabs;
  assert.equal(tabs.outstanding, fin001Fixed ? 22.99 : 30);
  const owing = (await get('reports/details?' + week)).tabs_owed;
  assert.equal(
    owing.reduce((s, a) => s + a.amount, 0),
    fin001Fixed ? 22.99 : 30
  );
  assert.equal(shift.totals.parts_open, 7.01);
  assert.equal(shift.totals.revenue, 194.32);
  assert.equal(shift.totals.gross, 163.91);
  assert.deepEqual(cash.totals, { amount: 100.41, tips: 0, sales: 91.66, fees: 0 });
  assert.deepEqual(card.totals, { amount: 93.91, tips: 0, sales: 90.36, fees: 2.58 });
  assert.equal(details.refunds.length, 1);
  assert.deepEqual(
    market.profit.map((r) => r.margin),
    [144.91, 15.3]
  );
  for (const range of [periods.leapDay, periods.nextDay]) {
    const shifts = await get('shifts?' + range);
    assert.deepEqual(
      shifts.map((s) => s.id),
      [shiftId]
    );
  }
  assert.equal((await get('shifts/last')).id, shiftId);
  assert.equal((await get('expenses?' + week)).length, 2);
  assert.ok((await get('reports/export?' + week)).includes('قهوة'));
  return totals;
}

// A second currency exercises thousandths and a partially received platform settlement.
async function seedPrecision(t, source, snapshot) {
  const cafe = await require(path.join(source, 'tests/test-cafe.js'))(t);
  const { request, port } = cafe;
  const post = (endpoint, data) => request('POST', '/api/' + endpoint, data);
  await request('PUT', '/api/settings', { language: 'en', currency: 'JOD', auto_print: '0' });
  const platform = await post('talabat/platforms', { name: 'North', commission: 10 });
  const item = await post('items', { name: 'Coffee', price: 2.875 });
  const supply = await post('ingredients', { name: 'Milk', unit: 'ml', stock: 50, cost: 0.011 });
  await request('PUT', '/api/items/' + item.id + '/recipe', {
    mode: 'recipe',
    lines: [{ ingredient_id: supply.id, qty: 10 }],
  });
  await post('shifts/open', {});
  await post('orders', {
    channel: 'talabat',
    platform_id: platform.id,
    items: [{ item_id: item.id, qty: 1 }],
    client_ref: 'precision',
    pay: { method: 'talabat' },
  });
  await post('talabat/payouts', { platform_id: platform.id, amount: 2.586, client_ref: 'partial' });
  await post('purchases', {
    on_account: true,
    supplier: 'Test supplier',
    lines: [{ ingredient_id: supply.id, purchase_qty: 1, size: 500, total_cost: 11.125 }],
  });
  const tokens = { owner: cafe.token() };
  await cafe.stop();
  const db = new DatabaseSync(path.join(cafe.dir, 'play.db'));
  try {
    db.prepare('VACUUM INTO ?').run(snapshot);
  } finally {
    db.close();
  }
  return { tokens, port, finance: { platform: platform.id } };
}

async function precisionReports(call, { platform }) {
  const get = (url) => call('GET', url);
  const account = await get('talabat?platform_id=' + platform);
  const payables = await get('payables');
  const money = await get('money');
  const { current } = await get('reports/overview');
  const payments = await get('reports/payments?method=talabat');
  await get('reports/export?format=json&details=1');
  assert.equal(account.total.balance, 0.001);
  assert.equal(payables.total, 11.125);
  assert.equal(current.commission, 0.288);
  assert.equal(current.sales, 2.875);
  assert.equal(money.talabat_owed, 0.001);
  assert.equal(money.suppliers_owed, 11.125);
  return { account, payables, money, current, payments };
}

module.exports = { seedFinancial, financialReports, seedPrecision, precisionReports };
