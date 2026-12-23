'use strict';
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');

// The approved INV-002 fix adds exactly two transaction pairs to the old traces.
// Mark the movement read and the final stock-alert read in each of those requests.
const key = (op, sql) => op + ' ' + createHash('sha256').update(sql).digest('hex');
const first = key('prepare', 'SELECT stock, cost, key_item, product_id FROM ingredients WHERE id = ?');
const last = key(
  'get',
  'SELECT name, stock, min_stock, active, alert_state, kur_stocked(key_item, is_prepared, on_demand, product_id) AS stocked FROM ingredients WHERE id = ?'
);
async function compareStock(call, file, trace, legacy) {
  const db = new DatabaseSync(file, { readOnly: true });
  const cases = [],
    markers = [];
  const post = async (url, body) => {
    const start = trace().length;
    const result = await call('POST', url, body);
    assert.equal(result.error, undefined, url);
    if (legacy && ['inventory/adjust', 'inventory/waste'].includes(url)) {
      const requests = trace().slice(start);
      const i = requests.indexOf(first),
        j = requests.indexOf(last);
      assert(i >= 0 && j > i);
      // kur_stocked runs this nested settings read before stockAlert returns.
      const mode = "SELECT value FROM settings WHERE key = 'stock_tracking'";
      assert.deepEqual(requests.slice(j + 1, j + 3), [key('prepare', mode), key('get', mode)]);
      markers.push([start + i, key('exec', 'BEGIN')], [start + j + 3, key('exec', 'COMMIT')]);
    }
    return result;
  };
  try {
    const { id } = await post('ingredients', { name: 'Parity stock', unit: 'g', stock: 0, cost: 2 });
    const state = (expected) => {
      const current = db.prepare('SELECT stock,cost FROM ingredients WHERE id=?').get(id);
      assert.equal(current.stock, expected);
      cases.push({
        current,
        ledger: db
          .prepare(
            'SELECT change,reason,category,unit_cost,balance_after,untracked,user_id FROM inventory_log WHERE ingredient_id=? ORDER BY id'
          )
          .all(id),
        lots: db.prepare('SELECT * FROM stock_lots WHERE ingredient_id=? ORDER BY id').all(id),
        items: db.prepare('SELECT * FROM purchase_items WHERE ingredient_id=? ORDER BY id').all(id),
        counts: db.prepare('SELECT * FROM stock_count_items WHERE ingredient_id=? ORDER BY count_id').all(id),
      });
    };
    await post('purchases', {
      supplier: 'Parity supplier',
      on_account: true,
      lines: [
        {
          ingredient_id: id,
          purchase_unit: 'kg',
          purchase_qty: 1.125,
          size: 1000,
          total_cost: 112.5,
          expiry: '2035-01-01',
        },
      ],
    });
    state(1125);
    // Receiving validates positive units. A negative quantity is not an existing supplier return API.
    const rejected = await call('POST', 'purchases', {
      supplier: 'Parity supplier',
      on_account: true,
      lines: [{ ingredient_id: id, purchase_qty: -1, size: 1, total_cost: 0 }],
    });
    assert.ok(rejected.error);
    state(1125);
    assert.deepEqual(cases.at(-1), cases.at(-2));
    await post('inventory/adjust', { ingredient_id: id, category: 'counting', change: -0.625 });
    state(1124.375);
    await post('inventory/waste', { ingredient_id: id, category: 'spillage', qty: 1.25 });
    state(1123.125);
    await post('inventory/count', {
      category: 'counting',
      lines: [{ ingredient_id: id, counted: 1120.0625, expected: 1123.125 }],
    });
    state(1120.0625);
    assert.deepEqual(
      cases.at(-1).ledger.map((r) => r.unit_cost),
      [0.1, 0.1, 0.1, 0.1]
    );
    assert.equal(cases.at(-1).lots[0].remaining, 1120.0625);
    await call('GET', 'inventory/reconcile');
    const sql = trace();
    assert.equal(markers.length, legacy ? 4 : 0);
    for (const [index, statement] of markers.reverse()) sql.splice(index, 0, statement);
    return { managed: { cases }, sql };
  } finally {
    db.close();
  }
}
module.exports = compareStock;
