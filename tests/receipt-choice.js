'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cafe = require('./test-cafe');

test('Linked POS skips only automatic customer copies when the cashier chooses receipts', async (t) => {
  const { request, start, stop } = await cafe(t);
  const remote = { 'x-crft-remote-link': '1' };
  const post = (path, body) => request('POST', '/api/' + path, body, 200, remote);
  const settings = (patch) => request('PUT', '/api/settings', patch);
  const copies = async ({ id }) =>
    (await request('GET', '/api/orders/' + id + '/print')).map((j) => j.copy).sort();
  const receipt = (order) => post('orders/' + order.id + '/print', { which: 'customer' });
  await settings({ language: 'en', auto_print: '1', own_delivery_on: '1' });
  const item = await post('items', { name: 'Tea', price: 25 });
  await post('shifts/open', {});
  const pay = { method: 'cash' };
  const sell = (extra = {}) => post('orders', { items: [{ item_id: item.id, qty: 1 }], pay, ...extra });
  assert.deepEqual(await copies(await sell()), ['customer', 'ticket']);
  await settings({ ask_receipt: '1' });
  await stop();
  await start();
  assert.equal((await request('GET', '/api/me')).settings.ask_receipt, '1');
  const order = await sell();
  assert.deepEqual(await copies(order), ['ticket']);
  await receipt(order);
  assert.deepEqual(await copies(order), ['customer', 'ticket']);
  const delivery = await sell({
    type: 'delivery',
    delivery: { name: 'Amal', phone: '01012345678', address: 'Street 7', fee: 0 },
    pay: null,
  });
  assert.deepEqual(await copies(delivery), ['ticket']);
  await post('orders/' + delivery.id + '/pay', pay);
  assert.deepEqual(await copies(delivery), ['ticket']);
  await settings({ auto_print: '0' });
  const manual = await sell();
  assert.deepEqual(await copies(manual), []);
  await receipt(manual);
  assert.deepEqual(await copies(manual), ['customer']);
  await settings({ auto_print: '1', ask_receipt: '0' });
  assert.deepEqual(await copies(await sell()), ['customer', 'ticket']);
});

test('Supermarket checkout has no automatic slip when the receipt is optional', async (t) => {
  const { request } = await cafe(t);
  await request('PUT', '/api/settings', { business_type: 'supermarket', auto_print: '1', ask_receipt: '1' });
  await request('POST', '/api/shifts/open', {});
  const item = await request('POST', '/api/items', {
    name: 'Water',
    price: 10,
    opening_qty: 3,
    unit_cost: 5,
  });
  const order = await request(
    'POST',
    '/api/orders',
    {
      items: [{ item_id: item.id, qty: 1 }],
      pay: { method: 'cash' },
    },
    200,
    { 'x-crft-remote-link': '1' }
  );
  assert.deepEqual(await request('GET', '/api/orders/' + order.id + '/print'), []);
});
