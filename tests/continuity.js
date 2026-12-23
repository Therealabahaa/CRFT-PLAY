'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const cafe = require('./test-cafe');

// Only inspect the disposable test database. Close it before stopping or restarting the server.
function ledger(dir) {
  const db = new DatabaseSync(path.join(dir, 'play.db'), { readOnly: true });
  try {
    const rows = (sql) =>
      db
        .prepare(sql)
        .all()
        .map((row) => Object.values(row));
    return {
      integrity: rows('PRAGMA integrity_check'),
      orders: rows('SELECT id,total,payment_status FROM orders ORDER BY id'),
      payments: rows('SELECT order_id,method,amount FROM order_payments ORDER BY id'),
      stock: rows('SELECT name,stock FROM ingredients ORDER BY id'),
      movements: rows(
        'SELECT order_id,balance_after FROM inventory_log WHERE order_id IS NOT NULL ORDER BY id'
      ),
    };
  } finally {
    db.close();
  }
}

test('a room order sent twice across restarts preserves payment, inventory and drawer balances', async (t) => {
  const { request, start, stop, dir } = await cafe(t);
  await request('PUT', '/api/settings', {
    auto_print: '0',
    tables_on: '1',
    payment_method: { add: 'InstaPay' },
  });
  await request('POST', '/api/shifts/open', {});
  const ingredient = await request('POST', '/api/ingredients', {
    name: 'Beans',
    unit: 'g',
    stock: 100,
    cost: 1,
  });
  const item = await request('POST', '/api/items', { name: 'Coffee', price: 25 });
  await request('PUT', '/api/items/' + item.id + '/recipe', {
    mode: 'recipe',
    lines: [{ ingredient_id: ingredient.id, qty: 10 }],
  });
  await request('POST', '/api/tables/bulk', { count: 1, prefix: 'Room' });
  const [table] = await request('GET', '/api/tables');
  const sale = {
    client_ref: 'room-restart',
    table_id: table.id,
    items: [{ item_id: item.id, qty: 2, note: 'No sugar' }],
  };
  const { id, total } = await request('POST', '/api/orders', sale);
  assert.equal(total, 50);
  const order = '/api/orders/' + id;
  const cash = async () => (await request('GET', '/api/shifts/current')).shift.expected_now;
  const due = async () =>
    (await request('GET', '/api/tables/' + table.id)).orders.map((row) => [row.id, row.owed]);
  await request('POST', order + '/pay', { parts: [{ method: 'cash', amount: 20 }], expected_owed: 50 });
  const partial = await request('GET', order);
  const first = ledger(dir);
  assert.deepEqual(first.stock, [['Beans', 80]]);
  assert.deepEqual(first.movements, [[id, 80]]);
  assert.deepEqual(await due(), [[id, 30]]);
  assert.equal(await cash(), 20);

  await stop();
  await start();
  assert.equal((await request('POST', '/api/orders', sale)).id, id);
  await request('POST', order + '/pay', { method: 'cash', expected_owed: 50 }, 409);
  assert.deepEqual(await request('GET', order), partial);
  assert.deepEqual(ledger(dir), first);
  assert.equal(await cash(), 20);
  assert.deepEqual(await due(), [[id, 30]]);

  await request('POST', order + '/pay', { method: 'instapay', expected_owed: 30 });
  const settled = await request('GET', order);
  assert.equal(settled.payment_method, 'mixed');
  await stop();
  await start();
  await request('POST', order + '/pay', { method: 'cash', expected_owed: 30 }, 400);
  assert.deepEqual(await request('GET', order), settled);
  assert.deepEqual(await due(), []);
  assert.equal(await cash(), 20);
  assert.deepEqual(ledger(dir), {
    integrity: [['ok']],
    orders: [[id, 50, 'paid']],
    payments: [
      [id, 'cash', 20],
      [id, 'instapay', 30],
    ],
    stock: first.stock,
    movements: first.movements,
  });
});
