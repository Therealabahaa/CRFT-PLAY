'use strict';
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const cafe = require('./test-cafe');
async function interruptShop(t) {
  const previous = process.env.NODE_OPTIONS;
  let shop;
  try {
    process.env.NODE_OPTIONS =
      '--require "' + path.join(__dirname, 'fixtures/stop-after-write.js').replaceAll('\\', '/') + '"';
    shop = await cafe(t);
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previous;
  }
  const post = (p, b) => shop.request('POST', '/api/' + p, b);
  await shop.request('PUT', '/api/settings', { language: 'en', auto_print: '0' });
  await post('shifts/open', {});
  const state = () => {
    const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      return Object.fromEntries(
        db
          .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
          .all()
          .map(({ name }) => [name, db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all()])
      );
    } finally {
      db.close();
    }
  };
  const stopDuring = async (sql, endpoint, body) => {
    const marker = path.join(shop.dir, 'stop-after-write.test');
    const before = state();
    fs.writeFileSync(marker, sql, { flag: 'wx' });
    // A closed HTTP socket can precede Windows releasing the child's SQLite handles.
    const exit = shop.waitForExit();
    await assert.rejects(post(endpoint, body), /fetch failed/);
    assert.deepEqual(await exit, [73, null], 'Only reopen the file after the injected exit');
    assert(fs.existsSync(marker + '.reached'), sql);
    assert.deepEqual(state(), before, 'Crash recovery must preserve every table');
    await shop.start();
  };
  return { shop, post, stopDuring, state };
}
test('Interrupted purchase restores stock, costs and supplier records, then retries once', async (t) => {
  const { post, stopDuring, state } = await interruptShop(t);
  await post('suppliers', { name: 'Fixture' });
  const { id } = await post('ingredients', { name: 'Milk', unit: 'ml', stock: 40, cost: 0.5 });
  const purchase = {
    supplier: 'Fixture',
    on_account: true,
    lines: [{ ingredient_id: id, purchase_qty: 1.5, size: 100, total_cost: 60 }],
  };
  await stopDuring('INSERT INTO inventory_log', 'purchases', purchase);
  await post('purchases', purchase);
  const after = state();
  assert.equal(after.ingredients.find((r) => r.id === id).stock, 190);
  assert.equal(
    after.inventory_log.filter((r) => r.ingredient_id === id && r.reason === 'purchase').length,
    1
  );
  assert.equal(after.purchases.filter((r) => r.supplier === 'Fixture').length, 1);
});

test('FIN-003 process exit after cash audit leaves neither count and retry records both', async (t) => {
  const { post, stopDuring, state } = await interruptShop(t);
  const counts = { cash: 123.45, bank: 44.44 };
  await stopDuring('INSERT INTO money_checks', 'money/check', counts);
  const { cash, bank } = await post('money/check', counts);
  assert.deepEqual({ cash, bank }, counts);
  assert.deepEqual(
    state().money_checks.map((r) => [r.kind, r.counted, r.computed, r.user_id]),
    [
      ['cash', 123.45, 0, 1],
      ['bank', 44.44, 0, 1],
    ]
  );
});

test('Exit after salary insert rolls the expense and paid month back together', async (t) => {
  const { post, stopDuring, state, shop } = await interruptShop(t);
  const { id } = await post('users', {
    role: 'staff',
    name: 'Staff',
    pin: String(require('node:crypto').randomInt(100000, 1000000)),
  });
  await shop.request('PUT', '/api/payroll/profile/' + id, { rate: 200.25 });
  const body = { user_id: id, month: '2024-05' };
  await stopDuring('INSERT INTO payroll_runs', 'payroll/pay', body);
  assert.equal((await post('payroll/pay', body)).net, 200.25);
  const { expenses, payroll_runs } = state();
  assert.equal(expenses.length, 1);
  assert.equal(payroll_runs.length, 1);
  assert.equal(expenses[0].id, payroll_runs[0].expense_id);
});
test('Exit during a supplier settlement preserves the unpaid purchase and stock', async (t) => {
  const { post, stopDuring, state } = await interruptShop(t);
  await post('suppliers', { name: 'Fixture' });
  const { id } = await post('ingredients', { name: 'Milk', unit: 'ml', cost: 1 });
  await post('purchases', {
    supplier: 'Fixture',
    on_account: true,
    lines: [{ ingredient_id: id, purchase_qty: 1, size: 100, total_cost: 60 }],
  });
  const body = { purchase_ids: [state().purchases[0].id] };
  await stopDuring('UPDATE purchases SET paid', 'payables/pay', body);
  assert.equal((await post('payables/pay', body)).total, 60);
  assert.equal(state().expenses.length, 1);
});
