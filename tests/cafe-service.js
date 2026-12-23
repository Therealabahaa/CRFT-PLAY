'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cafe = require('./test-cafe');
const pricing = require('../public/cafe-pricing');
const slips = require('../public/order-slips');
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

test('verified leftovers offset recipe cost once and never record a purchase', async (t) => {
  const { settings, call, coffee, sell, stock, report } = await setup(t);
  const initial = (await call('GET', '/api/me')).settings;
  for (const key of ['own_delivery_on', 'captains_on', 'packaging_on', 'offers_on', 'variance_on'])
    assert.equal(initial[key], '0');
  await call('GET', '/api/inventory/portions', undefined, 403);
  await settings({ variance_on: '1', block_when_out: '1', count_at_close: [coffee] });
  await sell(10);
  const get = async () => (await call('GET', '/api/inventory/portions')).find((g) => g.id === coffee);
  const count = (g, counted, code) =>
    call('POST', '/api/inventory/portions', { lines: [{ ...g, expected: g.stock, counted }] }, code);
  const g = await get();
  assert.equal(g.stock, 0);
  await sell(1, {}, 400);
  await count(g, 10);
  await count(g, 10, 409);
  assert.equal(await stock(coffee), 10);
  await sell(1);
  assert.equal(await stock(coffee), 0);
  const r = await report();
  assert.equal(r.current.gross, 450);
  assert.equal(r.current.cogs, 100);
  assert.equal(r.current.stock_purchases, 0);
  assert.equal(r.current.variance, 10);
  const x = r.stock_report.items.find((i) => i.id === coffee);
  assert.equal(x.opening, 100);
  assert.deepEqual(
    [x.bought, x.used, x.used_cost, x.profit, x.diff, x.adjusted_profit, x.closing],
    [0, 110, 110, 440, 10, 450, 0]
  );
  assert.equal(r.checks[0].expected, 0);
  assert.equal(r.checks[0].counted, 10);
  assert.equal(r.checks[0].value, 10);
  assert.equal(r.checks[0].actor, 'Owner');
  assert.equal(r.portions[0].expected, 110);
  const shift = (await call('GET', '/api/shifts/current')).shift;
  await call('POST', '/api/shifts/' + shift.id + '/close', {}, 409);
  await count(await get(), 0);
  await call('POST', '/api/shifts/' + shift.id + '/close', {});
  await settings({ variance_on: '0' });
  assert.equal((await report()).current.gross, 450);
});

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
test('one stock item can be used in a recipe and as packaging on the same returned line', async (t) => {
  const { settings, id, coffee, call, report, sell } = await setup(t);
  await settings({ packaging_on: '1' });
  await call('PUT', '/api/items/' + id + '/packaging', { rules: [{ ingredient_id: coffee, qty: 2, use: 'both' }] });
  const o = await sell(2);
  await call('POST', '/api/orders/' + o.id + '/cancel', {
    mode: 'return',
    reason: 'one drink',
    lines: [{ id: o.items[0].id, qty: 1 }],
  });
  const x = (await report()).stock_report.items.find((i) => i.id === coffee);
  assert.deepEqual(
    [x.units, x.used, x.used_cost, x.packed_qty, x.products[0].used, x.profit, x.waste, x.closing],
    [1, 12, 12, 2, 10, 38, 12, 76]
  );
});
test('negative stock can be reconciled to zero before a more expensive delivery', async (t) => {
  const { settings, coffee, call, sell, stock, report } = await setup(t);
  await settings({ variance_on: '1' });
  await sell(11);
  const g = (await call('GET', '/api/inventory/portions')).find((x) => x.id === coffee);
  assert.equal(g.stock, -10);
  await call('POST', '/api/inventory/portions', { lines: [{ ...g, expected: -10, counted: 0 }] });
  await call('POST', '/api/purchases', {
    lines: [{ ingredient_id: coffee, purchase_unit: 'Bag', purchase_qty: 1, size: 100, total_cost: 200 }],
  });
  assert.equal(await stock(coffee), 100);
  assert.equal((await report()).current.gross, 450);
});

test('packaging per unit, shared bags, mixed service, cancellations and opt-out', async (t) => {
  const { id, settings, ingredient, call, sell, stock, report } = await setup(t);
  const cup = await ingredient('Cup', 2, 5),
    bag = await ingredient('Bag', 1, 2);
  await settings({ packaging_on: '1', block_when_out: '1' });
  await call('PUT', '/api/items/' + id + '/packaging', {
    price: 55,
    rules: [
      { ingredient_id: cup, qty: 1, use: 'both' },
      { ingredient_id: bag, qty: 1, use: 'both', once: true },
    ],
  });
  const o = await sell(1, {
    type: 'dine_in',
    items: [
      { item_id: id, qty: 1 },
      { item_id: id, qty: 2, to_go: true },
      { item_id: id, to_go: true },
    ],
  });
  assert.equal(o.total, 215);
  assert.equal(await stock(cup), 2);
  assert.equal(await stock(bag), 1);
  assert.equal((await report()).current.cogs, 47);
  await call('PUT', '/api/orders/' + o.id + '/items', {
    items: [
      { item_id: id, qty: 1 },
      { item_id: id, qty: 3, to_go: true },
    ],
  });
  assert.equal(await stock(bag), 1);
  assert.equal(await stock(cup), 2);
  await sell(3, {}, 400);
  await call('POST', '/api/orders/' + o.id + '/cancel', { mode: 'mistake', reason: 'Mistake' });
  assert.equal(await stock(cup), 5);
  assert.equal(await stock(bag), 2);
  await settings({ packaging_on: '0' });
  assert.equal((await sell(1)).total, 50);
  assert.equal(await stock(cup), 5);
});

test('kitchen notices survive reload, respect held or served orders and print even while automatic printing is off', async (t) => {
  const { settings, call, sell, id } = await setup(t);
  const notices = () => call('GET', '/api/prep/cancellations');
  const cancel = (o) => call('POST', '/api/orders/' + o.id + '/cancel', { mode: 'mistake', reason: 'Duplicate' });
  const first = await cancel(await sell(1));
  assert.equal(first.kitchen_notice.printing, true);
  await call('POST', '/api/prep/cancellations/' + first.kitchen_notice.id + '/ack', {});
  await settings({ business_type: 'restaurant', tables_on: '1' });
  await call('POST', '/api/tables/bulk', { count: 1, prefix: 'Table' });
  const [table] = await call('GET', '/api/tables');
  const held = await call('POST', '/api/orders', { table_id: table.id, hold: true, items: [{ item_id: id, qty: 1 }] });
  assert.equal((await cancel(held)).kitchen_notice, undefined);
  assert.deepEqual((await call('GET', '/api/orders/' + held.id + '/print')).map(j => j.copy), ['customer']);
  const served = await sell(1);
  await call('POST', '/api/orders/' + served.id + '/prep', { prep: 'done' });
  await cancel(served);
  assert.deepEqual(await notices(), []);
  const open = await call('POST', '/api/orders', { table_id: table.id, items: [{ item_id: id, qty: 1 }] });
  const done = await cancel(open);
  assert.equal(done.kitchen_notice.printing, true);
  assert.deepEqual((await call('GET', '/api/orders/' + open.id + '/print')).map(j => j.copy), ['customer','ticket']);
  const [n] = await notices();
  assert.equal(n.table_name, table.name);
  assert.equal(n.cancellation, 'full');
  assert.equal(n.number, open.number);
  assert.equal((await notices()).length, 1);
  assert.ok(!JSON.stringify(n).includes('price'));
  assert.ok(slips.ticketJobs(done, { language: 'ar' })[0].doc.inner.includes('إلغاء الطلب بالكامل'));
  await call('POST', '/api/prep/cancellations/' + n.id + '/ack', {});
  assert.deepEqual(await notices(), []);
  const original = await call('POST', '/api/orders', { table_id: table.id, items: [{ item_id: id, qty: 2 }] });
  const { split } = await call('POST', '/api/orders/' + original.id + '/split', {
    lines: [{ id: original.items[0].id, qty: 1 }],
  });
  await cancel(split);
  const [stopped] = await notices();
  assert.deepEqual([stopped.parent, stopped.cancellation, stopped.items[0].qty], [original.number, 'partial', 1]);
  const beans = (await call('GET', '/api/reports/overview')).stock_report.items.find((i) => i.name === 'Beans');
  // The served drink was already made. Only the unserved split is restored.
  assert.deepEqual([beans.opening, beans.used, beans.issued, beans.waste, beans.closing], [100, 0, 10, 10, 80]);
});
test('partial return and full cancellation send only committed quantities to each station, once', async (t) => {
  const app = await cafe(t, 'printer'),
    call = app.request;
  await call('PUT', '/api/settings', {
    business_type: 'restaurant',
    language: 'en',
    printer: 'Test till',
    auto_print: '0',
    stations: [
      { name: 'Kitchen', printer: 'Test food' },
      { name: 'Bar', printer: 'Test drink' },
    ],
  });
  const items = [];
  for (const [name, station] of [
    ['Soup', 's1'],
    ['Coffee', 's2'],
  ]) {
    const cat = await call('POST', '/api/categories', { name, station });
    const item = await call('POST', '/api/items', { name, category_id: cat.id, price: 35 });
    items.push({ item_id: item.id, qty: 2, note: 'no <extra>' });
  }
  await call('POST', '/api/shifts/open', {});
  const sale = await call('POST', '/api/orders', { items, pay });
  const post = (body, status) =>
    call('POST', '/api/orders/' + sale.id + '/cancel', body, status, { 'x-crft-remote-link': '1' });
  const part = { lines: [{ id: sale.items[1].id, qty: 1 }], reason: 'test' };
  await post({ ...part, preview: true });
  await post({ lines: [{ id: sale.items[0].id, qty: 3 }] }, 400);
  assert.deepEqual(await call('GET', '/api/prep/cancellations'), []);
  assert.deepEqual(await call('GET', '/api/orders/' + sale.id + '/print'), []);
  await post(part);
  await call('POST', '/api/orders/' + sale.id + '/cancel', { mode: 'mistake', reason: 'double' });
  await post({ mode: 'mistake', reason: 'double' }, 400);
  const alerts = await call('GET', '/api/prep/cancellations');
  assert.deepEqual(
    alerts.map((a) => [a.cancellation, a.items.map((i) => i.qty)]),
    [
      ['full', [2, 1]],
      ['partial', [1]],
    ]
  );
  await app.recovery({ startPrinting: true });
  let jobs;
  for (let i = 0; i < 30; i++) {
    jobs = await app.recovery({ jobs: true });
    if (jobs.length >= 5) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.deepEqual(
    jobs.map((j) => j.opts.printer),
    ['Test drink', 'Test till', 'Test food', 'Test drink', 'Test till']
  );
  assert.match(jobs[0].html, /CANCEL LISTED ITEMS ONLY/);
  assert.match(jobs[0].html, /1 × Coffee/);
  assert.match(jobs[0].html, /no &lt;extra&gt;/);
  assert.doesNotMatch(jobs[0].html, /Soup|EGP|35\.00/);
  assert.match(jobs[2].html, /ORDER CANCELLED/);
  assert.doesNotMatch(jobs[2].html, /Coffee/);
  assert.match(jobs[3].html, /1 × Coffee/);
  assert.match(jobs[1].html, /Refunded/);
  assert.match(jobs[1].html, /1 × Coffee/);
  assert.doesNotMatch(jobs[1].html, /Soup/);
  assert.match(jobs[4].html, /ORDER CANCELLED/);
  assert.match(jobs[4].html, /double/);
});
test('edits and remakes automatically print one receipt and route each kitchen change to its station', async t => {
  const app = await cafe(t, 'printer'), call = app.request;
  await call('PUT', '/api/settings', {
    language: 'en', currency: 'EGP', auto_print: '0', printer: '__ask',
    stations: [{ name: 'Kitchen', printer: 'Food' }, { name: 'Bar', printer: 'Drinks' }],
  });
  const items = [];
  for (const [name, station] of [['Pasta', 's1'], ['Tea', 's2']]) {
    const cat = await call('POST', '/api/categories', { name, station });
    const item = await call('POST', '/api/items', { name, category_id: cat.id, price: 20 });
    items.push({ item_id: item.id, qty: 1 });
  }
  await call('POST', '/api/shifts/open', {});
  const sale = await call('POST', '/api/orders', { items, pay });
  const path = '/api/orders/' + sale.id;
  const edit = await call('PUT', path + '/items', { items: [{ ...items[1], qty: 2 }] });
  const remake = await call('POST', path + '/remake', {
    lines: [{ order_item_id: edit.items[0].id, qty: 1 }], reason: 'other', note: 'cold <tea>',
  }, 200, { 'x-crft-remote-link': '1' });
  assert.equal((await call('GET', path)).paid_total, 40);
  await app.recovery({ startPrinting: true });
  let jobs;
  for (let i = 0; i < 40; i++) {
    jobs = await app.recovery({ jobs: true });
    if (jobs.length >= 5) break;
    await new Promise(r => setTimeout(r, 30));
  }
  assert.deepEqual(jobs.map(j => j.opts.printer), ['Food', '', 'Drinks', '', 'Drinks']);
  assert.match(jobs[0].html, /CANCEL LISTED ITEMS ONLY/);
  assert.match(jobs[0].html, /1 × Pasta/);
  for (const j of jobs.slice(1, 3)) {
    assert.match(j.html, /CHANGED ORDER/);
    assert.match(j.html, /2 × Tea/);
    assert.doesNotMatch(j.html, /Pasta/);
  }
  for (const j of jobs.slice(3)) {
    assert.match(j.html, /REMAKE/);
    assert.match(j.html, /1 × Tea/);
    assert.match(j.html, /cold &lt;tea&gt;/);
    assert.doesNotMatch(j.html, /Pasta|EGP 40/);
  }
  assert.match(jobs[3].html, /EGP 0.00/);
  // The fixture fails the first bar ticket. A later successful remake must have its own status.
  const statuses = async o => (await call('GET', path + '/print?jobs=' + o.print_jobs.join(','))).map(j => j.status);
  assert.deepEqual(await statuses(edit), ['sent', 'sent', 'failed']);
  assert.deepEqual(await statuses(remake), ['sent', 'sent']);
});
test('own delivery tracks the driver independently from cash paid into the drawer', async (t) => {
  const { call, settings, sell, report } = await setup(t);
  const delivery = {
    name: 'Ahmed',
    phone: '010 12345678',
    driver: 'Ali',
    address: '12 Road <4>',
    zone: 'East',
    fee: 1,
  };
  const order = { type: 'delivery', delivery, pay: null };
  await sell(1, order, 403);
  const s = await settings({
    own_delivery_on: '1',
    service_charge: '10',
    shift_payments: '1',
    delivery_zones: [{ name: 'East', fee: 25, cost: 8 }],
  });
  await sell(1, { ...order, delivery: { ...delivery, address: '' } }, 400);
  const o = await sell(1, order);
  assert.equal(o.service, 0);
  assert.equal(o.total, 75);
  assert.equal(o.payment_status, 'unpaid');
  const draft = slips.render(o, 'customer', s).inner;
  assert.match(draft, /Road &lt;4&gt;/);
  assert.match(draft, /Unpaid/);
  assert.match(draft, /Amount due/);
  const path = '/api/dispatch/' + o.id;
  assert.equal((await call('GET', '/api/dispatch/addresses?phone=01012345678'))[0].name, 'Ahmed');
  const step = (action, extra, status) => call('POST', path, { action, ...extra }, status);
  await call('POST', '/api/orders/' + o.id + '/prep', { prep: 'ready' });
  await step('send', { driver: 'Ali' });
  await step('failed');
  await step('retry');
  await step('send', { driver: 'Ali' });
  await step('deliver');
  const cash = async () => (await call('GET', '/api/shifts/current')).shift.expected_now;
  assert.equal(await cash(), 0);
  assert.equal((await step('collect', { amount: 25, expected: 75 })).owed, 50);
  assert.equal(await cash(), 25);
  const partial = await report();
  assert.equal(partial.current.sales, 0);
  assert.equal(partial.driverCash[0].received, 25);
  assert.equal(partial.with_driver, 50);
  assert.equal(partial.pipeline[0].owed, 50);
  assert.equal(partial.openBills[0].received, 25);
  assert.equal(partial.outstanding, 50);
  assert.equal(partial.events.filter((e) => e.action === 'failed').length, 1);
  const driver = (await call('GET', '/api/dispatch')).drivers[0];
  assert.equal(driver.collected, 75);
  assert.equal(driver.settled, 25);
  await step('collect', { amount: 25, expected: 75 }, 409);
  assert.equal((await step('collect', { amount: 50, expected: 50 })).payment_status, 'paid');
  assert.equal(await cash(), 75);
  const r = await report();
  assert.equal(r.drivers[0].cost, 8);
  assert.equal(r.current.delivery_fees, 25);
  assert.equal(r.with_driver, 0);
  assert.equal(r.driverCash[0].received, 75);
  assert.equal(r.pipeline.length, 0);
  assert.equal(r.deliveries[0].stage, 'delivered');
  assert.equal(r.current.net, 57);
  assert.equal(r.mix[0].k, 'delivery');
  const prepaid = await sell(1, { ...order, pay });
  assert.equal(prepaid.payment_method, 'cash');
  assert.equal((await settings({ own_delivery_on: '0' })).delivery_pending, false);
  await call('POST', '/api/orders/' + prepaid.id + '/prep', { prep: 'ready' });
  await call('POST', '/api/dispatch/' + prepaid.id, { action: 'send', driver: 'Ali' });
  await call('POST', '/api/dispatch/' + prepaid.id, { action: 'deliver' });
  assert.equal((await call('GET', '/api/me')).settings.delivery_pending, false);
});

test('delivery areas can be prepared before enabling delivery and restricted to the saved fees', async t => {
  const { settings, call, sell, report } = await setup(t);
  const route = '/api/settings';
  const zones = [{ name: 'Downtown', fee: 20, cost: 7 }, { name: 'Nearby', fee: 0, cost: 1 }];
  await call('PUT', route, { delivery_zones_only: '1' }, 400);
  await settings({ delivery_zones: zones, previous_zones: [] });
  await call('PUT', route, { delivery_zones: [], previous_zones: [] }, 409);
  assert.deepEqual((await call('GET', '/api/service-options')).zones, zones);
  const s = await settings({ own_delivery_on: '1', delivery_zones_only: '1' });
  assert.deepEqual(s.delivery_zones, zones.map(({ name, fee }) => ({ name, fee })));
  await call('PUT', route, { delivery_zones: [] }, 400);
  const send = (zone, status) => sell(1, { type: 'delivery', delivery: {
    phone: '01012345678', name: 'Ali', address: 'Main street', fee: 9, zone,
  } }, status);
  await send('', 400);
  await send('Outside', 400);
  assert.equal((await send('Downtown')).total, 70);
  assert.equal((await send('Nearby')).total, 50);
  assert.equal((await report()).current.driver_costs, 8);
  await settings({ own_delivery_on: '0' });
  await send('Downtown', 403);
  await settings({ own_delivery_on: '1', delivery_zones_only: '0' });
  assert.equal((await send('')).total, 59);
  assert.equal((await send('Downtown')).total, 70);
});

test('delivery can be sent without a driver for cash on delivery and enabled prepaid methods', async t => {
  const { settings, call, sell } = await setup(t);
  const order = { type: 'delivery', delivery: { name: 'Ali', phone: '01012345678', address: 'Main street', fee: 5 } };
  await settings({ own_delivery_on: '1' });
  await sell(1, { ...order, type: 'takeaway' }, 400);
  await sell(1, { ...order, type: 'dine_in' }, 400);
  await sell(1, { ...order, pay: { method: 'card' } }, 400);
  for (const name of ['Card', 'InstaPay', 'Vodafone Cash', 'Wallet']) await settings({ payment_method: { add: name } });
  const methods = (await call('GET', '/api/me')).settings.payment_methods.filter(m => m.active);
  for (const method of ['', 'cash', ...methods.map(m => m.id)]) {
    const o = await sell(1, { ...order, pay: method ? { method } : null });
    assert.equal(o.delivery.driver, '');
    assert.equal(o.payment_status, method ? 'paid' : 'unpaid');
    if (method) assert.equal(o.payment_method, method);
    await call('POST', '/api/orders/' + o.id + '/prep', { prep: 'ready' });
    await call('POST', '/api/orders/' + o.id + '/prep', { prep: 'done' });
    if (!method) {
      await call('PATCH', '/api/orders/' + o.id, { type: 'takeaway' }, 409);
      const r = await call('GET', '/api/reports/overview');
      assert.equal(r.pipeline[0].owed, o.total);
      const paid = await call('POST', '/api/orders/' + o.id + '/pay', pay);
      assert.equal((await call('GET', '/api/reports/overview')).pipeline.length, 0);
      assert.equal(paid.payment_method, 'cash');
    }
  }
});

test('POS collects only the remaining delivery balance, once, even when new deliveries are disabled', async t => {
  const { settings, sell, call } = await setup(t);
  const order = { type: 'delivery', delivery: { name: 'Amal', phone: '01012345678', address: 'Main street', fee: 5 } };
  await settings({ own_delivery_on: '1', payment_method: { add: 'InstaPay' } });
  const paid = await sell(1, { ...order, pay: { method: 'instapay' } });
  const open = await sell(1, { ...order, pay: null });
  const cancelled = await sell(1, { ...order, pay: null });
  await call('POST', '/api/orders/' + cancelled.id + '/cancel', { mode: 'mistake' });
  await settings({ own_delivery_on: '0' });
  const path = '/api/orders/' + open.id + '/pay';
  const list = () => call('GET', '/api/delivery/unpaid');
  const cash = async () => (await call('GET', '/api/shifts/current')).shift.expected_now;
  assert.equal(paid.payment_status, 'paid');
  assert.equal(await cash(), 0);
  assert.deepEqual((await list()).map(x => [x.id, x.owed]), [[open.id, 55]]);
  await call('POST', path, { parts: [{ method: 'cash', amount: 20 }], expected_owed: 55 });
  assert.equal((await list())[0].owed, 35);
  await call('POST', path, { method: 'cash', expected_owed: 55 }, 409);
  assert.equal(await cash(), 20);
  const result = await call('POST', path, { method: 'instapay', expected_owed: 35 });
  assert.equal(result.payment_status, 'paid');
  assert.equal(result.payment_method, 'mixed');
  assert.equal(await cash(), 20);
  await call('POST', path, { method: 'cash', expected_owed: 35 }, 400);
  assert.equal((await call('GET', '/api/delivery/unpaid?count=1')).count, 0);
  assert.deepEqual(await list(), []);
});

test('captain without tablet is remembered on open tables, with cashier unchanged', async (t) => {
  const { call, settings, sell, report } = await setup(t);
  const { id } = await call('POST', '/api/users', { name: 'Sami', role: 'waiter', pin: '2222' });
  await settings({ captains_on: '1', tables_on: '1', captain_required: '1', waiters_on: '0', captain_percent: 5 });
  await call('POST', '/api/tables', { name: 'Table 1' });
  const table_id = (await call('GET', '/api/tables'))[0].id;
  const round = { table_id, pay: null };
  await sell(1, round, 400);
  const a = await sell(1, { ...round, captain_id: id });
  const b = await sell(1, round);
  assert.equal(b.captain_name, 'Sami');
  assert.equal(a.user_id, 1);
  await call('POST', '/api/tables/' + table_id + '/pay', { order_ids: [a.id, b.id], method: 'cash' });
  const r = await report();
  assert.equal(r.captains[0].orders, 2);
  assert.equal(r.captains[0].visits, 1);
  assert.equal(r.captains[0].sales, 100);
  assert.equal(r.captains[0].earned, 5);
  assert.equal(r.staff[0].id, 1);
  await settings({ captain_percent: 0 });
  const captain = (await call('GET', '/api/payroll')).employees.find((p) => p.id === id);
  assert.equal(captain.captain_pay, 5);
  assert.equal(captain.net, 5);
  await sell(1, round, 400);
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

test('size-specific packing, service on the dine-in portion and a negative variance', async (t) => {
  const { settings, ingredient, call, id, coffee, sell, stock, report } = await setup(t);
  await settings({ packaging_on: '1', variance_on: '1', offers_on: '1', service_charge: '10' });
  const cup = await ingredient('Large cup', 3, 2);
  await call('PUT', '/api/items/' + id, {
    name: 'Coffee',
    price: 50,
    sizes: [
      { name: 'Small', price: 50 },
      { name: 'Large', price: 70 },
    ],
  });
  await call('PUT', '/api/items/' + id + '/packaging', {
    rules: [{ ingredient_id: cup, size: 'Large', use: 'both', qty: 1 }],
  });
  const offer = { name: 'To go', types: ['takeaway'], items: [id], days: [], kind: 'percent', value: 10 };
  await call('POST', '/api/items/offers', offer);
  const sale = await sell(1, {
    type: 'dine_in',
    items: [
      { item_id: id, size: 'Small' },
      { item_id: id, size: 'Large', to_go: true },
      { item_id: id, size: 'Small', to_go: true },
    ],
  });
  assert.equal(sale.discount, 12);
  assert.equal(sale.service, 5);
  assert.equal(sale.total, 163);
  assert.equal(await stock(cup), 1);
  const g = (await call('GET', '/api/inventory/portions')).find((x) => x.id === coffee);
  await call('POST', '/api/inventory/portions', { lines: [{ ...g, expected: g.stock, counted: g.stock - 5 }] });
  const before = (await report()).current;
  assert.equal(before.variance, -5);
  await call('POST', '/api/inventory/count', {
    category: 'counting',
    lines: [{ ingredient_id: coffee, counted: g.stock }],
  });
  assert.equal((await report()).current.gross, before.gross);
});

test('cashiers cannot change measured costs or bypass captain selection', async (t) => {
  const { settings, call, id } = await setup(t);
  const staff = await call('POST', '/api/users', { name: 'Till', role: 'cashier', pin: '2345' });
  const shift = (await call('GET', '/api/shifts/current')).shift;
  await call('POST', '/api/shifts/' + shift.id + '/close', {});
  const token = (await call('POST', '/api/login', { user_id: staff.id, pin: '2345' })).token;
  const till = (url, body, code = 403) => call('POST', url, body, code, { Authorization: 'Bearer ' + token });
  await settings({ variance_on: '1', captains_on: '1', captain_required: '1' });
  await till('/api/inventory/portions', { lines: [] });
  await till('/api/orders', { type: 'dine_in', captain_id: staff.id, items: [{ item_id: id, qty: 1 }], pay }, 400);
});

test('delegated menu and settings access preserve packaging without exposing payroll', async (t) => {
  const { settings, call, ingredient, id } = await setup(t);
  await settings({ packaging_on: '1', captain_percent: 5 });
  const cup = await ingredient('Cup', 1, 5);
  await call('PUT', '/api/items/' + id + '/packaging', {
    rules: [{ ingredient_id: cup, qty: 1, use: 'both' }],
  });
  const user = await call('POST', '/api/users', { name: 'Till', role: 'cashier', pin: '2345' });
  const signIn = async () => {
    const { token } = await call('POST', '/api/login', { user_id: user.id, pin: '2345' });
    return (url, code) => call('GET', url, undefined, code, { Authorization: 'Bearer ' + token });
  };
  const get = await signIn();
  const pack = async (read) => (await read('/api/menu?all=1')).items.find((i) => i.id === id).packaging;
  assert.equal(await pack(get), undefined);
  await get('/api/service-options', 403);
  await call('PUT', '/api/permissions', { roles: { cashier: { menu: true, settings: true } } });
  const supervisor = await signIn();
  assert.equal((await pack(supervisor))[0].ingredient_id, cup);
  assert.equal((await supervisor('/api/service-options')).rate, undefined);
});

test('paid offer and manual savings reconcile across split payments, product costs, shifts, and the export', async (t) => {
  const { settings, id, call, ingredient, sell, report } = await setup(t);
  await settings({ offers_on: '1', packaging_on: '1', payment_method: { add: 'Card' } });
  const cup = await ingredient('Cup', 2, 30);
  await call('PUT', '/api/items/' + id + '/packaging', { rules: [{ ingredient_id: cup, qty: 1, use: 'both' }] });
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
  assert.deepEqual([c.packaging, c.cogs, c.gross, r.staff[0].manual], [6, 36, 79, 15]);
  assert.deepEqual([o.orders, o.qty, o.before, o.saving, o.sales, o.cost, o.profit], [1, 2, 100, 20, 80, 24, 56]);
  assert.equal(r.offer_items[0].item, 'Coffee');
  assert.equal(r.products[0].profit, 79);
  assert.equal(r.categories[0].sales, 115);
  assert.equal(r.packing[0].qty, 3);
  assert.equal((await call('GET', '/api/shifts/current')).shift.totals.breakdown.offer_saving, 20);
  await call('POST', '/api/items/offers', { id: offer.id, remove: true });
  await settings({ offers_on: '0', packaging_on: '0' });
  const x = await call('GET', '/api/reports/export?format=json&details=1');
  const row = x.rows.find((v) => v[0] === sale.number),
    value = (k) => row[x.headers.indexOf(k)];
  assert.deepEqual(
    [value('Offers'), value('Menu offer savings'), value('Packaging included in cost'), value('Net sales')],
    ['Winter', 20, 4, 80]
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
  const { settings, id, call, ingredient, sell, report } = await setup(t);
  await settings({ offers_on: '1', packaging_on: '1' });
  const g = await ingredient('Lid', 1, 30);
  await call('PUT', '/api/items/' + id + '/packaging', { rules: [{ ingredient_id: g, qty: 1, use: 'both' }] });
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
  assert.equal(r.current.waste, 11);
  assert.equal(r.products[0].profit, 68);
  const beans = r.stock_report.items.find((i) => i.name === 'Beans');
  assert.deepEqual([beans.used, beans.cost, beans.profit], [20, 22, 68]);
  assert.equal(r.stock_report.items.find((i) => i.name === 'Lid').profit, null);
  assert.equal(r.packing[0].qty, 2);
  assert.equal(r.events[0].before_value - r.events[0].after_value, 45);
  await cancel({ reason: 'Full return' });
  const final = await report();
  assert.equal(final.current.sales, 0);
  assert.equal(final.current.offer_saving, 0);
  assert.equal(final.current.refunds_amount, 90);
  assert.equal(final.offers.length, 0);
  assert.equal(final.stock_report.items.find((i) => i.name === 'Beans').profit, null);
  assert.equal(final.packing.length, 0);
  assert.equal(final.exceptions[0].promo_saving, 10);
  assert.equal(final.events[0].action, 'refund');
});

test('two offers on one receipt, included tax, service and mixed packed items tie to the original bill', async (t) => {
  const { settings, id, call, ingredient, sell, report } = await setup(t);
  await settings({ offers_on: '1', packaging_on: '1', service_charge: '10', tax_rate: '14', tax_inclusive: '1' });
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
  const sale = await sell(1, { type: 'dine_in', items: [{ item_id: id }, { item_id: tea, qty: 2, to_go: true }] });
  const r = await report(),
    c = r.current;
  const cents = (n) => Math.round(n * 100);
  assert.equal(c.offer_orders, 1);
  assert.equal(r.offers.length, 2);
  assert.equal(cents(r.offers.reduce((n, p) => n + p.saving, 0)), cents(sale.discount));
  assert.equal(r.modes.length, 2);
  assert.equal(cents(c.before_discounts - c.discounts + c.service - c.included_tax), cents(c.sales));
  assert.equal(cents(c.net_items), cents(r.products.reduce((n, p) => n + p.sales, 0)));
  assert.equal(c.included_tax, sale.tax);
  assert.equal(cents(c.sales), cents(sale.paid_total - sale.tax));
  assert.equal(cents(c.net), cents(c.sales - 16));
});
