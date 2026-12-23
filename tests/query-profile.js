'use strict';
require('./isolate');
const { DatabaseSync } = require('node:sqlite');

const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const order = { items: [{ item_id: 1, qty: 1 }], pay: { method: 'cash' } };
async function seed(t) {
  const shop = await require('./test-cafe')(t);
  await shop.request('POST', '/api/shifts/open', {});
  await shop.request('POST', '/api/ingredients', { name: 'Beans', unit: 'g', stock: 100000, cost: 1 });
  await shop.request('POST', '/api/items', { name: 'Tea', price: 25 });
  await shop.request('PUT', '/api/items/1/recipe', { mode: 'recipe', lines: [{ ingredient_id: 1, qty: 1 }] });
  await shop.request('POST', '/api/orders', order);
  await shop.stop();
  return shop;
}

function populate(db, products, orders) {
  const days = 1000,
    perDay = orders / days;
  function copy(table, n, values, where = 'id=1') {
    const cols = db
      .prepare('PRAGMA table_info(' + table + ')')
      .all()
      .map((r) => r.name);
    const expr = cols.map((k) => values[k] ?? 'src.' + k);
    db.exec(
      'WITH RECURSIVE seq(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM seq WHERE i<' +
        n +
        ') INSERT INTO ' +
        table +
        '(' +
        cols +
        ') SELECT ' +
        expr +
        ' FROM ' +
        table +
        ' src CROSS JOIN seq WHERE ' +
        where
    );
  }
  const day = "datetime('2022-01-01 08:00', '+'||(i-2)||' days')";
  const shift = '2+(i-2)/' + perDay;
  const stamp =
    "datetime('2022-01-01 09:00', '+'||((" +
    shift +
    ")-2)||' days', '+'||((i-2)%" +
    perDay +
    ")||' seconds')";
  const id = '1+(i-1)%' + products;
  const name = "'Tea '||(" + id + ')';
  db.exec('BEGIN');
  db.exec("UPDATE items SET name='Tea 1',barcode='80000001'; UPDATE order_items SET name='Tea 1'");
  copy('items', products, { id: 'i', name, barcode: '80000000+i' });
  copy('ingredients', products, { id: 'i', name: "'Beans '||i", stock: '100000' });
  copy('recipes', products, { item_id: 'i', ingredient_id: 'i' }, 'item_id=1');
  copy('shifts', days + 1, {
    id: 'i',
    opened_at: day,
    closed_at: 'datetime(' + day + ",'+8 hours')",
    expected_cash: '25*min(' + perDay + ',' + orders + '-1-(i-2)*' + perDay + ')',
    counted_cash: '25*min(' + perDay + ',' + orders + '-1-(i-2)*' + perDay + ')',
    difference: '0',
    closed_by: '1',
  });
  db.exec(
    'INSERT INTO attendance(user_id,clock_in,clock_out) SELECT user_id,opened_at,closed_at FROM shifts WHERE id>1'
  );
  copy('orders', orders, {
    id: 'i',
    number: 'i',
    token: "printf('%016x',i)",
    created_at: stamp,
    paid_at: stamp,
    shift_id: shift,
  });
  copy('order_items', orders, { id: 'i', order_id: 'i', item_id: id, name });
  // The existing order trigger mirrors each cash payment.
  assert.equal(db.prepare('SELECT SUM(amount) total FROM order_payments').get().total, 25 * orders);
  db.exec("UPDATE inventory_log SET created_at='2021-12-31' WHERE id=1");
  copy('inventory_log', products, { id: 'i+1', ingredient_id: 'i' });
  copy(
    'inventory_log',
    orders,
    {
      id: 'i+' + products,
      ingredient_id: id,
      order_item_id: 'i',
      order_id: 'i',
      created_at: stamp,
      shift_id: shift,
      balance_after: '99999-(i-1)/' + products + '+CASE WHEN (' + id + ')=1 THEN 1 ELSE 0 END',
      ref: "'Order '||i",
    },
    'id=2'
  );
  db.exec(
    'UPDATE ingredients SET stock=100000-' +
      orders / products +
      ';UPDATE inventory_log SET balance_after=100000-' +
      orders / products +
      ' WHERE id=2;COMMIT'
  );
  assert.deepEqual([...db.prepare('PRAGMA foreign_key_check').iterate()], []);
  assert.equal(db.prepare('SELECT SUM(paid_total) total FROM orders').get().total, 25 * orders);
  assert.equal(
    db.prepare('SELECT SUM(change) stock FROM inventory_log').get().stock,
    products * 100000 - orders
  );
}
const queries = {
  name: "SELECT id FROM items WHERE name LIKE '%999%' ORDER BY name",
  barcode: "SELECT id FROM items WHERE barcode='80000999'",
  codes: "SELECT id, barcode, more_barcodes FROM items WHERE barcode <> ''",
  range: "SELECT SUM(paid_total) FROM orders WHERE paid_at >= '2023-01-01' AND paid_at < '2023-02-01'",
  join: "SELECT SUM(l.qty) FROM order_items l JOIN orders o ON o.id=l.order_id WHERE o.paid_at >= '2023-01-01' AND o.paid_at < '2023-02-01'",
  stock:
    "SELECT ingredient_id id, SUM(change) c FROM inventory_log WHERE untracked = 0 AND created_at >= '2023-01-01' GROUP BY ingredient_id",
  cost: "SELECT order_item_id,SUM(-change*unit_cost) cost FROM inventory_log WHERE reason IN ('sale','sale_reversal') GROUP BY order_item_id",
  shifts:
    "SELECT id FROM shifts WHERE date(opened_at,'localtime') <= '2023-01-31' AND (closed_at IS NULL OR date(closed_at,'localtime') >= '2023-01-01') ORDER BY id DESC LIMIT 300",
};
async function measure(n, fn) {
  const samples = [];
  for (let i = 0; i < n; i++) {
    const start = performance.now();
    await fn();
    samples.push(+(performance.now() - start).toFixed(3));
  }
  return samples.sort((a, b) => a - b);
}
async function profile(db, n) {
  const results = {};
  for (const [key, sql] of Object.entries(queries)) {
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + sql)
      .all()
      .map((x) => x.detail);
    const stmt = db.prepare(sql);
    let count;
    const times = await measure(n, () => {
      count = 0;
      for (const row of stmt.iterate()) count++;
    });
    results[key] = { plan, times, count };
  }
  return results;
}
module.exports = { seed, populate, profile, measure, order };
if (require.main === module)
  test('read plans on a disposable multi-year ledger', async (t) => {
    const shop = await seed(t);
    const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
    try {
      populate(db, 1000, 10000);
      t.diagnostic(JSON.stringify(await profile(db, 7)));
    } finally {
      db.close();
    }
  });
