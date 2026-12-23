'use strict';
const assert = require('node:assert/strict');

// Separate copy of the protected catalog snapshot. It already has one occupied and one free table.
module.exports = async function compareOrders(call, { busy, free, product }, checkpoint) {
  const read = (url, role) => call('GET', url, undefined, role);
  const table = await read('tables/' + busy, 'waiter');
  const id = table.orders[0].id;
  const url = 'orders/' + id;
  const item = { item_id: product, qty: 1 };
  const original = await read(url);
  assert.equal(original.table_id, busy);
  for (const role of ['owner', 'cashier', 'waiter', 'guest']) {
    for (const path of [
      'orders',
      'orders?scope=range&from=2024-02-28&to=2024-03-01',
      'orders/summary',
      'kitchen',
      url,
      'dispatch',
      'delivery/unpaid',
    ])
      await read(path, role);
  }
  const before = checkpoint();
  for (const [method, path, body, role] of [
    ['POST', 'orders', { items: [item], expected_total: 99999 }],
    ['POST', 'orders', { items: [item], pay: { parts: [{ method: 'cash', amount: 99999 }] } }],
    ['POST', 'orders', { items: [item] }, 'waiter'],
    ['POST', 'orders', { items: [item], type: 'delivery', delivery: { address: '' } }],
    ['POST', 'orders', { items: [] }],
    ['POST', 'orders', { items: [{ item_id: 999999 }] }],
    ['POST', url + '/status', { status: 'invalid' }],
    ['POST', url + '/status', { status: 'completed' }, 'waiter'],
    ['PUT', url + '/items', { items: [{ item_id: 999999 }] }],
    ['PUT', url + '/items', { items: [item] }, 'waiter'],
    ['POST', url + '/items', { items: [] }],
    ['PATCH', url, { type: 'delivery' }],
    ['POST', url + '/remake', { reason: 'spilled', lines: [{ order_item_id: 99999, qty: 1 }] }],
    ['POST', url + '/cancel', { mode: 'mistake' }, 'waiter'],
    ['POST', url + '/fire', {}],
    ['POST', 'tables/' + busy + '/move', { to: busy }],
    ['POST', 'tables/' + busy + '/move', { to: free }, 'waiter'],
    ['POST', 'tables/' + free + '/move', { to: busy }],
    ['POST', 'dispatch/' + id, { action: 'send' }],
    ['GET', 'orders/999999'],
  ]) {
    const result = await call(method, path, body, role);
    assert.ok(result.error, method + ' ' + path);
    assert.deepEqual(checkpoint(), before, method + ' ' + path + ' persisted data');
  }
  await call('POST', url + '/cancel', { preview: true, mode: 'return' });
  assert.deepEqual(checkpoint(), before);
  const moved = await call('POST', 'tables/' + busy + '/move', { to: free });
  assert.equal(moved.moved, 1);
  const changed = await call('POST', url + '/status', { status: 'preparing' }, 'cashier');
  assert.equal(changed.status, 'preparing');
  assert.equal(changed.table_id, free);
  assert.equal(changed.user_id, original.user_id);
  const transferred = checkpoint();
  for (const path of [
    'tables/' + busy,
    'tables/' + free,
    url,
    'orders/summary',
    'orders?scope=all',
    'kitchen',
  ])
    await read(path);
  await call('PUT', 'settings', { language: 'ar' });
  await read(url);
  await read('orders/summary');
  assert.ok((await call('POST', 'orders', { items: [] })).error);
  assert.ok((await call('POST', url + '/remake', {})).error);
  assert.ok((await call('POST', 'tables/' + busy + '/move', { to: free })).error);
  return transferred;
};
