'use strict';
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');

test('table sales and ingredient usage across six shifts and repeated server restarts', async (t) => {
  const shop = await require('./test-cafe')(t);
  const post = (url, body = {}) => shop.request('POST', '/api/' + url, body);
  const get = (url) => shop.request('GET', '/api/' + url);
  await shop.request('PUT', '/api/settings', { tables_on: '1', auto_print: '0' });
  await post('tables/bulk', { count: 4, prefix: 'Table' });
  const tables = await get('tables');
  const ingredient = await post('ingredients', { name: 'Beans', unit: 'g', stock: 1000, cost: 1 });
  const item = await post('items', { name: 'Coffee', price: 25 });
  await shop.request('PUT', '/api/items/' + item.id + '/recipe', {
    mode: 'recipe',
    lines: [{ ingredient_id: ingredient.id, qty: 2 }],
  });
  const staff = [];
  for (let i = 0; i < 2; i++) {
    const pin = String(randomInt(100000, 1000000));
    const { id } = await post('users', { name: 'Operator ' + i, role: 'cashier', pin });
    staff.push({ user_id: id, pin });
  }
  for (let round = 0; round < 6; round++) {
    const { token } = await post('login', staff[round % 2]);
    const headers = { Authorization: 'Bearer ' + token };
    const cashier = (url, body) => shop.request('POST', '/api/' + url, body, 200, headers);
    const shift = (await get('shifts/current')).shift || (await cashier('shifts/open', {})).shift;
    for (let i = 0; i < 20; i++) {
      const sale = {
        items: [{ item_id: item.id, qty: 1 }],
        table_id: tables[i % 4].id,
        client_ref: 'stable-' + round + '-' + i,
      };
      const order = await cashier('orders', sale);
      assert.equal((await cashier('orders', sale)).id, order.id);
      await cashier('orders/' + order.id + '/pay', { method: 'cash' });
    }
    const closed = (await post('shifts/' + shift.id + '/close', { counted_cash: 500, counted_card: 0 }))
      .shift;
    assert.deepEqual([closed.expected_cash, closed.difference], [500, 0]);
    await get('reports/overview');
    await shop.stop();
    const db = new DatabaseSync(path.join(shop.dir, 'play.db'), { readOnly: true });
    try {
      const scalar = (sql) => Object.values(db.prepare(sql).get())[0];
      const count = 20 * (round + 1);
      assert.equal(scalar('SELECT count(*) FROM orders'), count);
      assert.equal(scalar('SELECT count(*) FROM order_payments'), count);
      assert.equal(scalar('SELECT sum(amount) FROM order_payments'), 25 * count);
      assert.equal(scalar('SELECT stock FROM ingredients WHERE id=' + ingredient.id), 1000 - 2 * count);
      assert.equal(scalar('SELECT count(*) FROM inventory_log WHERE order_id IS NOT NULL'), count);
      assert.equal(scalar('PRAGMA integrity_check'), 'ok');
    } finally {
      db.close();
    }
    if (round < 5) await shop.start();
  }
});
