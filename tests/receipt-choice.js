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
  await settings({ language: 'en', auto_print: '1' });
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
  await settings({ auto_print: '0' });
  const manual = await sell();
  assert.deepEqual(await copies(manual), []);
  await receipt(manual);
  assert.deepEqual(await copies(manual), ['customer']);
  await settings({ auto_print: '1', ask_receipt: '0' });
  assert.deepEqual(await copies(await sell()), ['customer', 'ticket']);
});
