'use strict';

// Inventory → Count stock: what is missing or extra goes into the profit when the count says so, and only then. The profit report, the
// shift and the list of counts all show the same money.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  cafe = require('./test-cafe');
const today = new Date().toLocaleDateString('sv');

async function setup(t) {
  const shop = await cafe(t);
  const call = (method, url, body, status) => shop.request(method, '/api/' + url, body, status);
  await call('PUT', 'settings', { language: 'en', auto_print: '0' });
  const { shift } = await call('POST', 'shifts/open', { opening_cash: 0 });
  await call('POST', 'suppliers', { name: 'Delta' });
  const category_id = (await call('POST', 'categories', { name: 'Drinks' })).id;
  const cola = (await call('POST', 'ingredients', { name: 'Cola', unit: 'pcs', cost: 0, stock: 0 })).id;
  const item_id = (await call('POST', 'items', { name: 'Cola', price: 25, category_id })).id;
  await call('PUT', `items/${item_id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: cola, qty: 1 }] });
  const buy = (purchase_qty, total_cost) =>
    call('POST', 'purchases', {
      supplier: 'Delta',
      pay_method: 'cash',
      lines: [{ ingredient_id: cola, purchase_qty, size: 1, total_cost }],
    });
  const sell = (qty) => call('POST', 'orders', { items: [{ item_id, qty }], pay: { method: 'cash' } });
  const stock = async () => (await call('GET', 'ingredients')).find((g) => g.id === cola);
  const count = async (counted, profit, status) =>
    call(
      'POST',
      'inventory/count',
      {
        category: 'counting',
        profit,
        lines: [{ ingredient_id: cola, expected: (await stock()).stock, counted }],
      },
      status
    );
  const report = async () => (await call('GET', `reports/overview?from=${today}&to=${today}`)).current;
  const totals = async () => (await call('GET', 'shifts/current')).shift.totals;
  return { shop, call, shift, cola, buy, sell, stock, count, report, totals };
}

test('a count that goes into the profit moves it by what the difference is worth at the average cost', async (t) => {
  const { call, buy, sell, stock, count, report, totals, cola } = await setup(t);
  await buy(100, 1000); // 10 each
  await buy(100, 1400); // 14 each: 12 on average
  assert.equal((await stock()).cost, 12);
  await sell(10);
  let r = await report();
  assert.deepEqual([r.sales, r.cogs, r.variance, r.gross], [250, 120, 0, 130]);

  // 5 missing: 60 less profit
  const missing = await count(185, true);
  assert.deepEqual([missing.profit, missing.lines[0].difference, missing.lines[0].cost], [true, -5, -60]);
  r = await report();
  assert.deepEqual([r.sales, r.cogs, r.variance, r.gross], [250, 180, -60, 70]);
  assert.deepEqual([(await stock()).stock, (await stock()).cost], [185, 12]); // the average cost does not change
  let s = await totals();
  assert.deepEqual([s.sales, s.cogs, s.variance, s.gross], [250, 180, -60, 70]);

  // 2 found again: 24 back
  await count(187, true);
  r = await report();
  assert.deepEqual([r.cogs, r.variance, r.gross], [156, -36, 94]);
  s = await totals();
  assert.deepEqual([s.cogs, s.variance, s.gross], [156, -36, 94]);

  // a number that was only typed wrong before stays out of it
  await count(180, false);
  assert.deepEqual(await report(), r);
  const { counts, missing: lost, found } = await call('GET', `inventory/counted?from=${today}&to=${today}`);
  assert.deepEqual(
    counts.map((c) => [c.profit, c.lines[0].difference, c.lines[0].value]),
    [
      [false, -7, -84],
      [true, 2, 24],
      [true, -5, -60],
    ]
  );
  assert.deepEqual([lost, found], [144, 24]);
  const whole = await call('GET', `reports/overview?from=${today}&to=${today}`);
  assert.equal(whole.stock_report.items.find((i) => i.id === cola).variance, -36);
  assert.equal(whole.current.net, 94);
});

test('the next count starts with the last answer, and an older till that sends none leaves the profit alone', async (t) => {
  const { call, buy, count, report } = await setup(t);
  await buy(100, 1000);
  const answer = async () => (await call('GET', 'me')).settings.count_profit;
  assert.equal(await answer(), '0');
  await count(99, true);
  assert.equal(await answer(), '1');
  await count(98); // no answer at all
  assert.deepEqual([await answer(), (await report()).variance], ['1', -10]);
  await count(97, false);
  assert.deepEqual([await answer(), (await report()).variance], ['0', -10]);
});

test('a delivery corrected afterwards changes what a count that is in the profit was worth', async (t) => {
  const { call, cola, buy, count, report, stock } = await setup(t);
  const { id } = await buy(100, 1000);
  await new Promise((r) => setTimeout(r, 1100)); // the count comes a second later
  await count(90, true); // 10 missing
  assert.equal((await report()).variance, -100);
  const d = await call('GET', 'purchases/' + id);
  // only 95 came: 5 were missing, not 10
  await call('PUT', 'purchases/' + id, {
    version: d.version,
    supplier: 'Delta',
    pay_method: 'cash',
    lines: [{ ingredient_id: cola, purchase_qty: 95, size: 1, total_cost: 950 }],
  });
  assert.deepEqual([(await stock()).stock, (await stock()).cost, (await report()).variance], [90, 10, -50]);
});
