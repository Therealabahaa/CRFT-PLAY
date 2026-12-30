'use strict';

// The figures behind the Inventory pages: what to buy, deliveries and prices, what the counts found and what was wasted.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { DatabaseSync } = require('node:sqlite'),
  cafe = require('./test-cafe');
const day = (n = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toLocaleDateString('sv');
};

async function setup(t) {
  const shop = await cafe(t);
  const call = (method, url, body, status) => shop.request(method, '/api/' + url, body, status);
  await call('PUT', 'settings', { language: 'en', auto_print: '0' });
  await call('POST', 'shifts/open', {});
  const item = async (name, unit, more = {}) =>
    (await call('POST', 'ingredients', { name, unit, cost: 0, stock: 0, ...more })).id;
  await call('POST', 'suppliers', { name: 'Roastery' });
  const buy = async (lines, more = {}) =>
    (
      await call('POST', 'purchases', {
        pay_method: 'cash',
        lines: lines.map(([ingredient_id, purchase_qty, total_cost, size = 1000]) => ({
          ingredient_id,
          purchase_qty,
          total_cost,
          size,
        })),
        ...more,
      })
    ).id;
  const sql = (text) => {
    const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
    try {
      return /^select/i.test(text) ? db.prepare(text).all() : db.exec(text);
    } finally {
      db.close();
    }
  };
  // everything recorded so far happened this many days earlier
  const earlier = (days) =>
    sql(`UPDATE inventory_log SET created_at = datetime(created_at, '-${days} days');
      UPDATE purchases SET date = date(date, '-${days} days'), created_at = datetime(created_at, '-${days} days');
      UPDATE stock_counts SET created_at = datetime(created_at, '-${days} days')`);
  const waste = (ingredient_id, qty, category = 'expired') =>
    call('POST', 'inventory/waste', { ingredient_id, qty, category });
  const count = (lines, category = 'counting') =>
    call('POST', 'inventory/count', {
      category,
      lines: lines.map(([ingredient_id, counted]) => ({ ingredient_id, counted })),
    });
  return { shop, call, item, buy, sql, earlier, waste, count };
}
const pick = (o, ...keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

test('what to buy covers the days asked for, in amounts a supplier sells', async (t) => {
  const { call, item, buy, earlier, waste } = await setup(t);
  const beans = await item('Beans', 'g', { min_stock: 500 }),
    cups = await item('Cups', 'pcs', { purchase_size: 50, purchase_unit: 'Pack' }),
    salt = await item('Salt', 'g', { min_stock: 100 }),
    syrup = await item('Syrup', 'ml'),
    plenty = await item('Sugar', 'g', { min_stock: 100 });
  const category_id = (await call('POST', 'categories', { name: 'Drinks' })).id,
    latte = (await call('POST', 'items', { name: 'Latte', price: 50, category_id })).id;
  await call('PUT', `items/${latte}/recipe`, {
    mode: 'recipe',
    lines: [
      { ingredient_id: beans, qty: 100 },
      { ingredient_id: cups, qty: 1 },
    ],
  });
  await buy([[beans, 5, 1000]], { supplier: 'Roastery' });
  await buy([
    [cups, 1, 100, 50],
    [plenty, 10, 300],
  ]);
  earlier(20); // known for longer than the 14 days the average looks at
  await buy([[beans, 1, 250]]); // dearer, and nobody said who sold it
  await call('POST', 'orders', { items: [{ item_id: latte, qty: 28 }], pay: { method: 'cash' } });
  await waste(beans, 1000); // thrown away is not used: it does not raise what is needed

  const need = async (days) => {
    const r = await call('GET', 'inventory/to-buy?days=' + days);
    assert.equal(r.days, days);
    return Object.fromEntries(r.items.map((g) => [g.name, g]));
  };
  const week = await need(7);
  // 2800 g sold in 14 days = 200 a day: 7 × 200 + 500 − 2200 in stock < 0, so a week needs nothing
  assert.deepEqual(Object.keys(week).sort(), ['Salt', 'Syrup']);
  // out of stock: salt up to its warn level; syrup has none and is not used, so it is on the list with no amount
  assert.deepEqual(pick(week.Salt, 'qty', 'status', 'daily_use'), { qty: 100, status: 'out', daily_use: 0 });
  assert.deepEqual(pick(week.Syrup, 'qty', 'status'), { qty: 0, status: 'out' });
  const month = await need(30);
  // 30 × 200 + 500 − 2200 = 4300 → 4500 at what the last delivery cost, from the last supplier that was named
  assert.deepEqual(pick(month.Beans, 'qty', 'status', 'daily_use', 'price', 'supplier'), {
    qty: 4500,
    status: 'soon',
    daily_use: 200,
    price: 0.25,
    supplier: 'Roastery',
  });
  // 30 × 2 − 22 = 38 cups → one whole pack
  assert.equal(month.Cups.qty, 50);
  assert.ok(!month.Sugar);
  // the same average is what "Lasts about" shows
  const list = await call('GET', 'ingredients');
  assert.equal(list.find((g) => g.id === beans).daily_use, 200);
  assert.equal(list.find((g) => g.id === syrup).daily_use, 0);
});

test('an item added this week is averaged over the days since, and batches count as use', async (t) => {
  const { call, item, buy, earlier } = await setup(t);
  const milk = await item('Milk', 'ml'),
    foam = (await call('POST', 'ingredients', { name: 'Foam', unit: 'ml', cost: 0, stock: 0 })).id;
  await buy([[milk, 20, 400]]);
  await call('PUT', `ingredients/${foam}/batch`, {
    enabled: true,
    yield: 1000,
    components: [{ ingredient_id: milk, qty: 2000 }],
  });
  await call('POST', `ingredients/${foam}/produce`, { batches: 2 });
  earlier(4);
  const g = (await call('GET', 'ingredients')).find((x) => x.id === milk);
  assert.ok(Math.abs(g.daily_use - 1000) < 1, `4000 ml in 4 days: ${g.daily_use}`);
  const { items } = await call('GET', 'inventory/to-buy?days=20');
  assert.equal(items.find((x) => x.id === milk).qty, 4000);
  assert.ok(!items.some((x) => x.id === foam), 'what is made here is not bought');
});

test('deliveries and prices: what was bought, what is owed, and what got dearer', async (t) => {
  const { call, item, buy, earlier } = await setup(t);
  const beans = await item('Beans', 'g'),
    milk = await item('Milk', 'ml');
  const first = await buy([[beans, 2, 400]], { supplier: 'Roastery' });
  earlier(10);
  const second = await buy(
    [
      [beans, 1, 250],
      [milk, 10, 300],
    ],
    { supplier: 'Roastery', on_account: true }
  );
  await call('POST', 'payables/pay', { purchase_ids: [second], amount: 150, owed: 550, method: 'cash' });
  const third = await buy([[milk, 10, 270]]);

  const all = await call('GET', `inventory/deliveries?from=${day(30)}&to=${day()}`);
  assert.deepEqual(pick(all, 'count', 'bought', 'owed'), { count: 3, bought: 1220, owed: 400 });
  assert.deepEqual(
    all.rows.map((p) => [p.id, p.supplier, p.total_cost, p.owed, p.paid]),
    [
      [third, '', 270, 0, true],
      [second, 'Roastery', 550, 400, false],
      [first, 'Roastery', 400, 0, true],
    ]
  );
  assert.deepEqual(
    all.rows.map((p) => p.lines.map((l) => [l.name, l.percent])),
    [
      [['Milk', -10]],
      [
        ['Beans', 25],
        ['Milk', null],
      ],
      [['Beans', null]],
    ]
  );
  assert.deepEqual(all.suppliers, [
    { name: 'Roastery', n: 2, bought: 950, owed: 400 },
    { name: '', n: 1, bought: 270, owed: 0 },
  ]);
  // the totals are of everything in the dates, however many are shown, and of one supplier when one is picked
  const short = await call('GET', `inventory/deliveries?from=${day(30)}&to=${day()}&limit=1`);
  assert.deepEqual([short.rows.length, short.count, short.bought], [1, 3, 1220]);
  const one = await call('GET', `inventory/deliveries?from=${day(30)}&to=${day()}&supplier=Roastery`);
  assert.deepEqual([one.rows.length, one.count, one.bought, one.owed], [2, 2, 950, 400]);
  assert.equal((await call('GET', `inventory/deliveries?from=${day()}&to=${day()}&supplier=`)).count, 1);

  const prices = await call('GET', 'inventory/prices');
  assert.deepEqual(
    prices.map((g) => [g.name, g.price, g.was, g.percent, g.times, g.supplier, g.date]),
    [
      ['Beans', 0.25, 0.2, 25, 2, 'Roastery', day()],
      ['Milk', 0.027, 0.03, -10, 2, '', day()],
    ]
  );
  // the average cost is what the stock is valued at; it is not the last price
  assert.ok(Math.abs(prices[0].cost - 650 / 3000) < 1e-4);
  assert.deepEqual(
    prices[0].list.map((d) => [d.purchase_id, d.qty, d.cost]),
    [
      [second, 1000, 250],
      [first, 2000, 400],
    ]
  );
});

test('counts and waste in money, and the figures on top of the Stock page', async (t) => {
  const { call, item, buy, earlier, waste, count } = await setup(t);
  const beans = await item('Beans', 'g'),
    milk = await item('Milk', 'ml'),
    cups = await item('Cups', 'pcs');
  await buy(
    [
      [beans, 10, 2000],
      [milk, 10, 300],
      [cups, 100, 100, 1],
    ],
    { supplier: 'Roastery', on_account: true }
  );
  await waste(milk, 1000);
  earlier(40); // too old for the last 30 days
  await count([
    [beans, 9500], // 500 missing at 0.2 = 100
    [milk, 9100], // 100 more at 0.03 = 3
  ]);
  await waste(milk, 2000, 'spillage');
  await waste(milk, 100, 'expired');
  await waste(beans, 50, 'expired');
  await call('POST', 'inventory/adjust', { ingredient_id: cups, change: -4, category: 'unknown' });

  const top = await call('GET', 'inventory/overview');
  assert.deepEqual(top, {
    owed: 2400,
    suppliers: 1,
    days: 30,
    losses: { waste: 73, missing: 104, found: 3 },
    lots: 0,
  });

  const c = await call('GET', `inventory/counted?from=${day(29)}&to=${day()}`);
  assert.deepEqual([c.missing, c.found, c.counts.length], [100, 3, 1]);
  assert.deepEqual(
    c.counts[0].lines.map((l) => [l.name, l.system, l.counted, l.difference, l.value]),
    [
      ['Beans', 10000, 9500, -500, -100],
      ['Milk', 9000, 9100, 100, 3],
    ]
  );
  assert.equal(c.counts[0].user_name.length > 0, true);
  assert.deepEqual(
    c.items.map((g) => [g.name, !!g.last]),
    [
      ['Beans', true],
      ['Cups', false],
      ['Milk', true],
    ]
  );
  assert.equal((await call('GET', `inventory/counted?from=${day(60)}&to=${day(30)}`)).counts.length, 0);

  const w = await call('GET', `inventory/wasted?from=${day(29)}&to=${day()}`);
  assert.deepEqual([w.total, w.count, w.rows.length, w.used], [73, 3, 3, 0]);
  assert.deepEqual(
    w.reasons.map((r) => [r.category, r.n, r.cost]),
    [
      ['spillage', 1, 60],
      ['expired', 2, 13],
    ]
  );
  assert.deepEqual(
    w.items.map((g) => [g.name, g.qty, g.cost, g.n]),
    [
      ['Milk', 2100, 63, 2],
      ['Beans', 50, 10, 1],
    ]
  );
  // it is the waste the Reports tab shows for the same dates
  const report = await call('GET', `reports/overview?from=${day(29)}&to=${day()}`);
  assert.equal(report.current.waste, w.total);
});

test('an attendant sees none of these pages', async (t) => {
  const { shop, call } = await setup(t);
  const { id } = await call('POST', 'users', { name: 'Salma', role: 'cashier', pin: '7788' });
  const { token } = await call('POST', 'login', { user_id: id, pin: '7788' });
  for (const page of ['overview', 'to-buy', 'deliveries', 'prices', 'counted', 'wasted'])
    await shop.request('GET', '/api/inventory/' + page, undefined, 403, { Authorization: 'Bearer ' + token });
});
