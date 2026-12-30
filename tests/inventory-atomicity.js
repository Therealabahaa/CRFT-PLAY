'use strict';

// Standalone acceptance gate. Triggers are installed only in test-cafe's disposable SQLite file.
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const cafe = require('./test-cafe');

const stockWrites = [
  'UPDATE OF stock ON ingredients',
  'INSERT ON inventory_log',
  'UPDATE OF remaining ON stock_lots',
];

function snapshot(db, id) {
  const get = (sql) => db.prepare(sql).get(id);
  const totals = {
    stock: get('SELECT stock FROM ingredients WHERE id=?').stock,
    ledger: get('SELECT SUM(change) qty FROM inventory_log WHERE ingredient_id=? AND untracked=0').qty,
    lot: get('SELECT SUM(remaining) qty FROM stock_lots WHERE ingredient_id=?').qty,
  };
  const hashes = {};
  for (const { name } of db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
    .all()) {
    const rows = db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all();
    hashes[name] = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  }
  return { totals, hashes };
}

for (const operation of ['count', 'adjust', 'waste']) {
  test('A rejected ' + operation + ' leaves the complete inventory transaction unchanged', async (t) => {
    const shop = await cafe(t);
    const post = (p, b, status = 200) => shop.request('POST', '/api/' + p, b, status);
    await shop.request('PUT', '/api/settings', { language: 'en', auto_print: '0' });
    await post('shifts/open', {});
    await post('suppliers', { name: 'Fixture supplier' });
    const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
    try {
      const failures = [];
      for (const [index, event] of stockWrites.entries()) {
        const { id } = await post('ingredients', {
          name: operation + ' ' + index,
          unit: 'g',
          stock: 0,
          cost: 0.25,
        });
        const line = { ingredient_id: id, purchase_qty: 2.5, size: 4, total_cost: 2.5, expiry: '2035-01-01' };
        await post('purchases', { supplier: 'Fixture supplier', lines: [line] });
        const before = snapshot(db, id);
        assert.deepEqual(before.totals, { stock: 10, ledger: 10, lot: 10 });
        const bodies = {
          count: { category: 'counting', lines: [{ ingredient_id: id, counted: 8.75, expected: 10 }] },
          adjust: { ingredient_id: id, category: 'counting', change: -1.25 },
          waste: { ingredient_id: id, category: 'spillage', qty: 1.25 },
        };
        db.exec(
          'CREATE TRIGGER inject_inventory_fault BEFORE ' +
            event +
            " BEGIN SELECT RAISE(ABORT,'injected inventory fault'); END"
        );
        try {
          const response = await post('inventory/' + operation, bodies[operation], 500);
          assert.equal(response.error, 'Server error');
        } finally {
          db.exec('DROP TRIGGER inject_inventory_fault');
        }
        const after = snapshot(db, id);
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        const changed = Object.keys(before.hashes).filter((k) => after.hashes[k] !== before.hashes[k]);
        t.diagnostic(
          JSON.stringify({ operation, event, before: before.totals, after: after.totals, changed })
        );
        if (changed.length) failures.push({ event, changed, after: after.totals });
      }
      assert.deepEqual(failures, [], 'No committed changes allowed on HTTP 500');
    } finally {
      db.close();
    }
  });
}

test('Multi-lot retries, stale counts, concurrent waste and restart preserve stock and purchase cost', async (t) => {
  const shop = await cafe(t);
  const post = (p, b, status = 200) => shop.request('POST', '/api/' + p, b, status);
  await shop.request('PUT', '/api/settings', { language: 'en', auto_print: '0' });
  await post('shifts/open', {});
  await post('suppliers', { name: 'Test' });
  const { id } = await post('ingredients', { name: 'Retry', unit: 'kg', stock: 0, cost: 0.25 });
  const line = { ingredient_id: id, purchase_qty: 1.25, size: 2, total_cost: 5 };
  const goods = {
    supplier: 'Test',
    on_account: true,
    lines: [
      { ...line, expiry: '2035-01-01' },
      { ...line, total_cost: 10, expiry: '2035-01-02' },
    ],
  };
  const file = path.join(shop.dir, 'play.db');
  const db = new DatabaseSync(file);
  try {
    const abort = async (event, path, body) => {
      db.exec('CREATE TRIGGER fail_late BEFORE ' + event + " BEGIN SELECT RAISE(ABORT,'test fault'); END");
      try {
        const state = snapshot(db, id);
        await post(path, body, 500);
        assert.deepEqual(snapshot(db, id), state, event);
      } finally {
        db.exec('DROP TRIGGER fail_late');
      }
    };
    for (const event of [
      'INSERT ON purchases',
      'INSERT ON purchase_items',
      'UPDATE OF cost ON ingredients',
      'INSERT ON inventory_log',
      'INSERT ON stock_lots',
      'UPDATE OF total_cost ON purchases',
    ])
      await abort(event, 'purchases', goods);
    await post('purchases', goods);
    const adjust = { ingredient_id: id, category: 'counting', change: -2.75 };
    await abort(
      'UPDATE OF remaining ON stock_lots WHEN OLD.id=(SELECT max(id) FROM stock_lots)',
      'inventory/adjust',
      adjust
    );
    await post('inventory/adjust', adjust);
    const waste = { ingredient_id: id, qty: 0.125, category: 'spillage' };
    await abort('INSERT ON inventory_log', 'inventory/waste', waste);
    await Promise.all(Array.from({ length: 4 }, () => post('inventory/waste', waste)));
    const count = { category: 'counting', lines: [{ ingredient_id: id, expected: 1.75, counted: 1.625 }] };
    await post('inventory/count', count);
    await post('inventory/count', count, 409);
    assert.deepEqual(snapshot(db, id).totals, { stock: 1.625, ledger: 1.625, lot: 1.625 });
    assert.equal(db.prepare('SELECT cost FROM ingredients WHERE id=?').get(id).cost, 3);
    assert.deepEqual(
      db
        .prepare('SELECT unit_cost FROM inventory_log WHERE ingredient_id=? ORDER BY id')
        .all(id)
        .map((r) => r.unit_cost),
      [2, 4, 3, 3, 3, 3, 3, 3]
    );
    assert.deepEqual(
      db
        .prepare('SELECT remaining FROM stock_lots WHERE ingredient_id=? ORDER BY expires')
        .all(id)
        .map((r) => r.remaining),
      [0, 1.625]
    );
  } finally {
    db.close();
  }
  await shop.stop();
  await assert.rejects(shop.request('GET', '/api/ingredients'), /fetch failed/);
  await shop.start();
  const reopened = new DatabaseSync(file, { readOnly: true });
  try {
    assert.deepEqual(snapshot(reopened, id).totals, { stock: 1.625, ledger: 1.625, lot: 1.625 });
  } finally {
    reopened.close();
  }
});
