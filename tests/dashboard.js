'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cafe = require('./test-cafe');

test('Owner totals match Reports and the checker separates past costs from current recipes', async (t) => {
  const { request } = await cafe(t);
  const post = (key, body) => request('POST', '/api/' + key, body);
  const get = (key) => request('GET', '/api/reports/' + key);
  await request('PUT', '/api/settings', { language: 'en', currency: 'EGP', ask_customer_info: '1' });
  const { shift } = await post('shifts/open', {});
  const beans = await post('ingredients', { name: 'Beans', unit: 'g', stock: 500, cost: 2 });
  const milk = await post('ingredients', { name: 'Milk', unit: 'ml', stock: 200, cost: 0 });
  const coffee = await post('items', { name: 'Latte', price: 50 });
  const cake = await post('items', { name: 'Cake', price: 32 });
  const tea = await post('items', { name: 'Tea', price: 23 });
  const recipe = (item, lines) =>
    request('PUT', '/api/items/' + item.id + '/recipe', { mode: 'recipe', lines });
  const bean = (qty) => ({ ingredient_id: beans.id, qty });
  await recipe(coffee, [bean(12), { ingredient_id: milk.id, qty: 10 }]);
  await recipe(tea, [bean(10)]);
  const buyer = { name: 'Mona', phone: '01012345678' };
  const sell = (items) =>
    post('orders', {
      items: items.map((i) => ({ item_id: i.id, qty: 1 })),
      customer_contact: buyer,
      pay: { method: 'cash' },
    });
  const first = await sell([coffee, cake, tea]);
  await sell([tea]);
  const dash = await get('dashboard');
  const actual = (await get('overview')).current;
  for (const field of ['net', 'sales', 'paid_orders', 'waste', 'gross', 'avg'])
    assert.equal(dash.current[field], actual[field], field);
  assert.equal(dash.incomplete, 2);
  assert.equal(dash.current.paid_orders, 2);
  assert.equal(
    dash.trend.reduce((a, b) => a + b.sales, 0),
    128
  );
  await recipe(tea, [bean(15)]);
  const audit = await get('profit-check');
  assert.equal(audit.sales.find((p) => p.name === 'Tea').margin, 13);
  assert.equal(audit.menu.find((p) => p.name === 'Tea').cost, 30);
  assert.equal(audit.menu.find((p) => p.name === 'Tea').margin, -30.4);
  assert.equal(audit.sales.find((p) => p.name === 'Cake').missing, 1);
  assert.deepEqual(audit.sales.find((p) => p.name === 'Latte').ingredients, ['Milk']);
  assert.equal(audit.menu.find((p) => p.name === 'Cake').issue, 'unset');
  const profile = await get('customers/' + first.customer_id);
  assert.equal(profile.favorites[0].name, 'Tea');
  assert.equal(profile.customer.spent, 128);
  assert.equal(profile.orders.length, 2);
  assert.equal(profile.orders[1].items.length, 3);
  await post('shifts/' + shift.id + '/close', { counted_cash: 120 });
  const closed = await get('dashboard');
  assert.equal(closed.current.cash_short, -8);
  assert.equal(closed.prev_from, closed.prev_to);
  assert.ok(closed.prev_to < closed.from);
  const range = await get('dashboard?from=' + closed.prev_from + '&to=' + closed.to);
  assert.equal(range.current.sales, 128);
  assert.equal(
    range.trend.reduce((sum, row) => sum + row.sales, 0),
    128
  );
  const staff = await post('users', { name: 'Till', role: 'cashier', pin: '5555' });
  const { token } = await post('login', { user_id: staff.id, pin: '5555' });
  for (const path of ['dashboard', 'profit-check', 'customers/' + first.customer_id])
    await request('GET', '/api/reports/' + path, undefined, 403, { Authorization: 'Bearer ' + token });
});

test('Profit check uses the recipe per size, costs by kilogram and prices excluding tax', async (t) => {
  const { request } = await cafe(t);
  const post = (key, body) => request('POST', '/api/' + key, body);
  await request('PUT', '/api/settings', { language: 'en', tax_rate: '15', tax_inclusive: '1' });
  const beans = await post('ingredients', { name: 'Beans', unit: 'g', cost: 0.5, stock: 2000 });
  const blend = await post('items', { name: 'Blend', price: 690, by_weight: true });
  const coffee = await post('items', {
    name: 'Coffee',
    price: 23,
    sizes: [
      { name: 'Small', price: 23 },
      { name: 'Large', price: 34.5 },
      { name: 'Extra', price: 46 },
    ],
  });
  const recipe = (item, qty, sizes) =>
    request('PUT', '/api/items/' + item.id + '/recipe', {
      mode: 'recipe',
      lines: [{ ingredient_id: beans.id, qty, sizes }],
    });
  await recipe(blend, 1000);
  await recipe(coffee, 20, { Large: 65, Extra: 0 });
  const { menu, sales } = await request('GET', '/api/reports/profit-check');
  assert.deepEqual(sales, []);
  assert.deepEqual(
    menu.map((p) => [p.name, p.sales, p.cost, p.margin, p.issue]),
    [
      ['Blend (1 kg)', 600, 500, 16.7, ''],
      ['Coffee (Small)', 20, 10, 50, ''],
      ['Coffee (Large)', 30, 32.5, -8.3, ''],
      ['Coffee (Extra)', 40, 0, null, 'empty'],
    ]
  );
});
