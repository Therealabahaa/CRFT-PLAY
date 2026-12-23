'use strict';
require('./isolate');
const { DatabaseSync, backup } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const { seed, populate, profile, measure, order } = require('./query-profile');
const { createHash } = require('node:crypto');
async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function run(t, products, orders) {
  const shop = await seed(t);
  const file = path.join(shop.dir, 'play.db'),
    snapshot = file + '.snapshot',
    restore = file + '.restored';
  const result = { products, orders };
  const db = new DatabaseSync(file);
  try {
    populate(db, products, orders);
    db.exec(
      'UPDATE ingredients SET is_prepared=1 WHERE id%5=0; INSERT INTO batch_components SELECT id,id-1,1 FROM ingredients WHERE is_prepared=1'
    );
    result.plans = await profile(db, 3);
    result.backup = await measure(1, () => backup(db, snapshot));
  } finally {
    db.close();
  }
  result.bytes = fs.statSync(file).size;
  result.restore = await measure(1, () => fs.copyFileSync(snapshot, restore));
  assert.equal(await digest(snapshot), await digest(restore));
  const copy = new DatabaseSync(restore, { readOnly: true });
  try {
    assert.equal(copy.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.equal(copy.prepare('SELECT count(*) n FROM orders').get().n, orders);
    assert.equal(copy.prepare('SELECT SUM(amount) total FROM order_payments').get().total, orders * 25);
  } finally {
    copy.close();
  }
  result.start = await measure(1, () => shop.start({ startupPolls: 3000 }));
  const get = (p) => shop.request('GET', '/api/' + p);
  const history = '?from=2023-01-01&to=2023-01-01';
  for (const [key, p] of Object.entries({
    menu: 'menu',
    inventory: 'ingredients',
    sales: 'reports/lines' + history,
    profit: 'reports/overview' + history,
    financial: 'reports/payments' + history + '&method=cash',
    shifts: 'shifts' + history,
  })) {
    let r;
    result[key] = await measure(3, async () => {
      r = await get(p);
    });
    if (key === 'inventory') assert.equal(r.length, products);
    if (key === 'menu') {
      assert.equal(r.items.length, products);
      result.search = await measure(9, () => assert(r.items.filter((x) => x.name.includes('999')).length));
      const target = r.items.at(-1).barcode;
      result.barcode = await measure(9, () => assert(r.items.find((x) => x.barcode === target)));
    }
    if (key === 'profit') {
      const n = orders / 1000;
      const { sales, cogs, net } = r.current;
      assert.deepEqual({ sales, cogs, net }, { sales: 25 * n, cogs: n, net: 24 * n });
      result.exact = { sales, cogs, net };
    }
  }
  result.checkout = await measure(3, () => shop.request('POST', '/api/orders', order));
  await shop.stop();
  const final = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(
      final.prepare('SELECT SUM(amount) total FROM order_payments').get().total,
      (orders + 3) * 25
    );
    assert.equal(
      final.prepare('SELECT SUM(stock) total FROM ingredients').get().total,
      products * 100000 - orders - 3
    );
  } finally {
    final.close();
  }
  result.driverPeakKiB = process.resourceUsage().maxRSS;
  t.diagnostic(JSON.stringify(result));
}
for (const [products, orders] of [
  [1000, 10000],
  [10000, 100000],
  [50000, 1000000],
]) {
  if (products === 1000 || process.env.CRFT_FULL_SCALE === '1')
    test('synthetic checkout and history ' + orders, (t) => run(t, products, orders));
}
