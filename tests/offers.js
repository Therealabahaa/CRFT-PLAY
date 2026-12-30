'use strict';
// 🏷 menu offers, what they save in the reports and the export, and the monthly stock report beside them.
const test = require('node:test');
const assert = require('node:assert/strict');
const cafe = require('./test-cafe');
const pricing = require('../public/catalog/offer-pricing');
const pay = { method: 'cash' };

async function setup(t) {
  const { request: call } = await cafe(t);
  const settings = (body) => call('PUT', '/api/settings', body);
  await settings({ language: 'en', auto_print: '0', counter_type: 'takeaway' });
  const { id } = await call('POST', '/api/items', { name: 'Coffee', price: 50 });
  const ingredient = async (name, cost, stock, unit = 'pcs') =>
    (await call('POST', '/api/ingredients', { name, unit, cost, stock })).id;
  const coffee = await ingredient('Beans', 1, 100, 'g');
  await call('PUT', '/api/items/' + id + '/recipe', { mode: 'recipe', lines: [{ ingredient_id: coffee, qty: 10 }] });
  await call('POST', '/api/shifts/open', {});
  const sell = (qty, extra = {}, code) =>
    call('POST', '/api/orders', { items: [{ item_id: id, qty }], pay, ...extra }, code);
  const stock = async (gid) => (await call('GET', '/api/ingredients')).find((g) => g.id === gid).stock;
  const report = () => call('GET', '/api/reports/overview');
  return { settings, id, call, ingredient, coffee, sell, stock, report };
}

test('monthly stock report separates deliveries, credit, historical costs and overlapping ingredient sales', async (t) => {
  const { id, call, ingredient, sell, report } = await setup(t);
  const roast = await ingredient('Roast beans', 0, 0, 'g'),
    milk = await ingredient('Milk', 0, 0, 'ml');
  const line = (ingredient_id, purchase_qty, size, total_cost) => ({
    ingredient_id,
    purchase_qty,
    purchase_unit: 'Bag',
    size,
    total_cost,
  });
  for (const name of ['West', 'East']) await call('POST', '/api/suppliers', { name });
  await call('POST', '/api/purchases', {
    supplier: 'West',
    lines: [line(roast, 3, 2000, 600), line(milk, 2, 1000, 40)],
  });
  await call('PUT', '/api/items/' + id + '/recipe', {
    mode: 'recipe',
    lines: [
      { ingredient_id: roast, qty: 10 },
      { ingredient_id: milk, qty: 100 },
    ],
  });
  await sell(2, { discount_type: 'amount', discount_value: 10 });
  await call('POST', '/api/purchases', { supplier: 'East', on_account: true, lines: [line(roast, 8, 500, 800)] });
  const r = await report(),
    s = r.stock_report;
  const row = (stock) => stock.items.find((i) => i.id === roast);
  const x = row(s);
  assert.deepEqual(
    [s.bought_items, s.bills, s.value, s.outstanding, r.current.stock_purchases],
    [2, 2, 1440, 800, 640]
  );
  assert.deepEqual(
    [x.bought, x.spend, x.avg_price, x.price_unit, x.outstanding, x.closing],
    [10000, 1400, 140, 'kg', 800, 9980]
  );
  assert.deepEqual(
    [x.orders, x.units, x.used, x.used_cost, x.discount, x.sales, x.cost, x.profit],
    [1, 2, 20, 2, 10, 90, 6, 84]
  );
  assert.equal(x.products[0].profit, 84);
  assert.equal(s.items.find((i) => i.id === milk).profit, 84);
  assert.equal(r.current.gross, 84);
  assert.deepEqual(
    x.receipts.map((v) => v.supplier),
    ['East', 'West']
  );
  await call('POST', '/api/payables/pay', { purchase_ids: [x.receipts[0].id] });
  const now = (await report()).stock_report;
  assert.deepEqual([now.bills, now.value, now.outstanding, row(now).bought], [2, 1440, 0, 10000]);
  assert.deepEqual((await call('GET', '/api/reports/export?format=json&details=1')).overview.stock_report, now);
  assert.deepEqual((await call('GET', '/api/reports/details?summary=1')).overview.stock_report, now);
  const old = await call('GET', '/api/reports/overview?from=2000-01-01&to=2000-01-31');
  assert.equal(old.stock_report.value, 0);
  assert.deepEqual(old.stock_report.items, []);
});

test('offers are automatic, scheduled by local time, non-stacking and preserved on edits', async (t) => {
  const { settings, sell, call, id, report } = await setup(t);
  await settings({ offers_on: '1', max_discount: '5' });
  const offer = { name: 'Morning', items: [id], types: ['dine_in'], kind: 'percent', days: [], value: 30 };
  await call('POST', '/api/items/offers', { ...offer, start: '25:00' }, 400);
  await call('POST', '/api/items/offers', { ...offer, value: 40, from: '2099-01-01' });
  await call('POST', '/api/items/offers', offer);
  assert.equal((await sell(1)).total, 50);
  const o = await sell(2, { type: 'dine_in', discount_type: 'percent', discount_value: 10 });
  assert.equal(o.total, 70);
  assert.equal(o.items[0].offer_name, 'Morning');
  assert.equal((await report()).offers[0].saving, 30);
  await settings({ offers_on: '0' });
  assert.equal((await sell(1, { type: 'dine_in' })).total, 50);
  const edited = await call('PUT', '/api/orders/' + o.id + '/items', { items: [{ item_id: id, qty: 3 }] });
  assert.equal(edited.total, 105);
  const rule = { ...offer, days: [1], start: '08:00', end: '12:00', enabled: true };
  assert.equal(pricing.active([rule], new Date(2026, 0, 5, 11, 59)).length, 1);
  assert.equal(pricing.active([rule], new Date(2026, 0, 5, 12, 0)).length, 0);
});

test('offer types, shared quantities, extras, prices and manual discount priority', () => {
  const items = [
    { item_id: 1, qty: 3, unit: 60, extras: 10 },
    { item_id: 2, qty: 1, unit: 30 },
    { item_id: 2, qty: 1, unit: 5, staff: true },
  ];
  const rule = { types: ['takeaway'], items: [1, 2], min: 0, name: 'A', id: 'test' };
  const saving = (kind, value, extra = {}, manual = 0) =>
    pricing.evaluate([{ ...rule, kind, value, ...extra }], items, 'takeaway', (n) => Math.round(n * 100) / 100, manual)
      .saving;
  assert.equal(saving('free', 2), 30);
  const overlapping = (value) =>
    pricing.evaluate(
      [
        { ...rule, kind: 'free', value: 2 },
        { ...rule, kind: 'percent', value },
      ],
      items,
      'takeaway',
      Math.round
    ).saving;
  assert.equal(overlapping(10), 30);
  assert.equal(overlapping(20), 36);
  assert.equal(saving('combo', 60), 20);
  assert.equal(saving('percent', 10), 18);
  assert.equal(saving('fixed', 10), 40);
  assert.equal(saving('price', 40), 30);
  assert.equal(saving('basket', 50, { min: 181 }), 0);
  assert.equal(saving('basket', 50, { min: 180 }), 50);
  assert.equal(saving('basket', 50, {}, 65), 0);
  assert.equal(saving('percent', 10, { types: ['dine_in'] }), 0);
});

test('paid offer and manual savings reconcile across split payments, product costs, shifts, and the export', async (t) => {
  const { settings, id, call, sell, report } = await setup(t);
  await settings({ offers_on: '1', payment_method: { add: 'Card' } });
  const [offer] = await call('POST', '/api/items/offers', {
    name: 'Winter',
    kind: 'percent',
    items: [id],
    types: ['takeaway'],
    value: 20,
    days: [],
  });
  const sale = await sell(2, {
    pay: {
      parts: [
        { method: 'cash', amount: 45 },
        { method: 'card', amount: 35 },
      ],
    },
  });
  await sell(1, { discount_type: 'amount', discount_value: 15 });
  const r = await report(),
    o = r.offers[0],
    c = r.current;
  assert.deepEqual(
    [c.before_discounts, c.offer_orders, c.discounted_orders, c.offer_saving, c.manual_saving, c.discounts, c.sales],
    [150, 1, 2, 20, 15, 35, 115]
  );
  assert.deepEqual([c.cogs, c.gross, r.staff[0].manual], [30, 85, 15]);
  assert.deepEqual([o.orders, o.qty, o.before, o.saving, o.sales, o.cost, o.profit], [1, 2, 100, 20, 80, 20, 60]);
  assert.equal(r.offer_items[0].item, 'Coffee');
  assert.equal(r.products[0].profit, 85);
  assert.equal(r.categories[0].sales, 115);
  assert.equal((await call('GET', '/api/shifts/current')).shift.totals.breakdown.offer_saving, 20);
  await call('POST', '/api/items/offers', { id: offer.id, remove: true });
  await settings({ offers_on: '0' });
  const x = await call('GET', '/api/reports/export?format=json&details=1');
  const row = x.rows.find((v) => v[0] === sale.number),
    value = (k) => row[x.headers.indexOf(k)];
  assert.deepEqual(
    [value('Offers'), value('Offer savings'), value('Net sales')],
    ['Winter', 20, 80]
  );
  assert.equal(x.lines.length, 2);
  assert.equal(x.overview.current.offer_saving, 20);
  const pdf = await call('GET', '/api/reports/details?summary=1');
  assert.equal(pdf.overview.offers[0].saving, 20);
  assert.equal((await report()).offers[0].saving, 20);
  const past = await call('GET', '/api/reports/overview?from=2001-01-01&to=2001-01-02');
  assert.equal(past.current.offer_saving, 0);
  assert.deepEqual(past.offers, []);
  assert.deepEqual(past.products, []);
});

test('a returned item reduces an offer once, restoring and remaking costs stay separate from paid sales', async (t) => {
  const { settings, id, call, sell, report } = await setup(t);
  await settings({ offers_on: '1' });
  await call('POST', '/api/items/offers', {
    name: 'Special',
    kind: 'fixed',
    items: [id],
    types: ['takeaway'],
    value: 5,
    days: [],
  });
  const sale = await sell(3);
  const cancel = (body) => call('POST', '/api/orders/' + sale.id + '/cancel', body);
  const body = { reason: 'Return', lines: [{ id: sale.items[0].id, qty: 1 }] };
  await cancel({ ...body, preview: true });
  assert.equal((await report()).events.length, 0);
  await cancel(body);
  const r = await report();
  assert.equal(r.current.offer_saving, 10);
  assert.equal(r.current.sales, 90);
  assert.equal(r.current.waste, 10);
  assert.equal(r.products[0].profit, 70);
  const beans = r.stock_report.items.find((i) => i.name === 'Beans');
  assert.deepEqual([beans.used, beans.cost, beans.profit], [20, 20, 70]);
  assert.equal(r.events[0].before_value - r.events[0].after_value, 45);
  await cancel({ reason: 'Full return' });
  const final = await report();
  assert.equal(final.current.sales, 0);
  assert.equal(final.current.offer_saving, 0);
  assert.equal(final.current.refunds_amount, 90);
  assert.equal(final.offers.length, 0);
  assert.equal(final.stock_report.items.find((i) => i.name === 'Beans').profit, null);
  assert.equal(final.exceptions[0].promo_saving, 10);
  assert.equal(final.events[0].action, 'refund');
});

test('two offers on one receipt, included tax and service tie to the original bill', async (t) => {
  const { settings, id, call, ingredient, sell, report } = await setup(t);
  await settings({ offers_on: '1', service_charge: '10', tax_rate: '14', tax_inclusive: '1' });
  const tea = (await call('POST', '/api/items', { name: 'Tea', price: 21.75 })).id;
  const bag = await ingredient('Tea bag', 3, 20);
  await call('PUT', '/api/items/' + tea + '/recipe', { mode: 'recipe', lines: [{ ingredient_id: bag, qty: 1 }] });
  for (const [name, target] of [
    ['Coffee deal', id],
    ['Tea deal', tea],
  ])
    await call('POST', '/api/items/offers', {
      name,
      kind: 'percent',
      items: [target],
      types: ['takeaway', 'dine_in'],
      value: 13,
      days: [],
    });
  const sale = await sell(1, { type: 'dine_in', items: [{ item_id: id }, { item_id: tea, qty: 2 }] });
  const r = await report(),
    c = r.current;
  const cents = (n) => Math.round(n * 100);
  assert.equal(c.offer_orders, 1);
  assert.equal(r.offers.length, 2);
  assert.equal(cents(r.offers.reduce((n, p) => n + p.saving, 0)), cents(sale.discount));
  assert.equal(cents(c.before_discounts - c.discounts + c.service - c.included_tax), cents(c.sales));
  assert.equal(cents(c.net_items), cents(r.products.reduce((n, p) => n + p.sales, 0)));
  assert.equal(c.included_tax, sale.tax);
  assert.equal(cents(c.sales), cents(sale.paid_total - sale.tax));
  assert.equal(cents(c.net), cents(c.sales - 16));
});
