'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cafe = require('./test-cafe');

test('POS contact collection is optional, atomic and groups repeat purchases by phone', async (t) => {
  const { request: call, stop, start } = await cafe(t);
  const settings = (patch) => call('PUT', '/api/settings', patch);
  const report = (query = '') => call('GET', '/api/reports/customers' + query);
  const customers = () => call('GET', '/api/customers');
  assert.notEqual((await settings({ language: 'en', currency: 'EGP' })).ask_customer_info, '1');
  const { id } = await call('POST', '/api/items', { name: 'Coffee', price: 50 });
  await call('POST', '/api/shifts/open', {});
  const sale = (extra, status) =>
    call(
      'POST',
      '/api/orders',
      { items: [{ item_id: id, qty: 1 }], pay: { method: 'cash' }, ...extra },
      status
    );
  const mona = { customer_contact: { name: 'Mona', phone: '٠١٠١٢٣٤٥٦٧٨' } };
  assert.equal((await sale(mona)).customer_id, null);
  await settings({ ask_customer_info: '1' });
  await sale({}, 400);
  await sale({ customer_contact: { name: 'Mona', phone: 'invalid' } }, 400);
  await sale({ customer_contact: { name: '  ', phone: '01234567890' } }, 400);
  await sale({ ...mona, expected_total: 500 }, 409);
  assert.equal((await sale({ ...mona, customer_declined: true })).customer_id, null);
  assert.equal((await customers()).length, 0);

  const first = await sale({ ...mona, client_ref: 'contact-test-first' });
  assert.ok(first.customer_id);
  assert.equal((await sale({ ...mona, client_ref: 'contact-test-first' })).id, first.id);
  const repeat = { customer_contact: { name: 'Mona', phone: '+20 101 234 5678' } };
  assert.equal((await call('POST', '/api/pos/customer-match', repeat.customer_contact)).name, 'Mona');
  const second = await sale({ ...repeat, items: [{ item_id: id, qty: 2 }] });
  assert.equal(second.customer_id, first.customer_id);
  await sale({ ...repeat, pay: undefined });
  const other = await sale({
    customer_contact: { name: 'Omar', phone: '01111111111' },
    items: [{ item_id: id, qty: 4 }],
  });
  const ranked = (await report()).customers;
  const suggest = async (query) => (await call('POST', '/api/pos/customer-match', { query })).matches;
  assert.deepEqual(await suggest('o'), [
    { name: 'Omar', phone: '01111111111', purchases: 1 },
    { name: 'Mona', phone: '01012345678', purchases: 2 },
  ]);
  assert.equal((await suggest('٠١'))[0].name, 'Mona');
  assert.equal((await suggest('+20 1012'))[0].name, 'Mona');
  assert.equal((await suggest('4567'))[0].name, 'Mona');
  assert.deepEqual(
    ranked.map((r) => [r.name, r.purchases, r.spent]),
    [
      ['Mona', 2, 150],
      ['Omar', 1, 200],
    ]
  );
  assert.ok(ranked[0].last_purchase);
  assert.equal((await report('?sort=spent')).customers[0].id, other.customer_id);
  assert.equal((await report('?q=Mona')).customers.length, 1);
  assert.equal((await report('?q=010123')).customers.length, 1);
  await call('POST', '/api/orders/' + second.id + '/cancel', {
    reason: 'Return',
    lines: [{ id: second.items[0].id, qty: 1 }],
  });
  assert.equal((await report('?q=Mona')).customers[0].spent, 100);
  await call('POST', '/api/orders/' + first.id + '/cancel', { mode: 'return', reason: 'Returned' });
  const adjusted = (await report('?q=Mona')).customers[0];
  assert.deepEqual([adjusted.purchases, adjusted.spent], [1, 50]);
  const profile = await report('/' + first.customer_id);
  assert.equal(profile.customer.spent, 50);
  assert.equal(profile.orders.length, 1);
  assert.equal(profile.orders[0].items[0].qty, 1);
  assert.equal(profile.favorites[0].qty, 1);
  await stop();
  await start();
  assert.equal((await call('GET', '/api/me')).settings.ask_customer_info, '1');
  assert.equal((await customers()).length, 2);
  await settings({ ask_customer_info: '0' });
  await call('POST', '/api/pos/customer-match', { query: 'Mo' }, 403);
  assert.equal((await sale({})).customer_id, null);
  assert.equal((await customers()).length, 2);
});

test('Suggestions distinguish namesakes, normalize Arabic and limit the results', async (t) => {
  const { request: call } = await cafe(t);
  await call('PUT', '/api/settings', { ask_customer_info: '1', currency: 'EGP' });
  const add = (name, phone) => call('POST', '/api/customers', { name, phone });
  const search = async (query) => (await call('POST', '/api/pos/customer-match', { query })).matches;
  await add('أَحمَد', '+20 101 222 3333');
  await add('احمد', '01123456789');
  await add('Ahmad', '');
  await add('Aya', '01220100123');
  assert.ok((await search('2010')).some((c) => c.name === 'Aya'));
  assert.deepEqual(
    (await search('احم')).map((c) => c.phone),
    ['01012223333', '01123456789']
  );
  assert.deepEqual(await search('Ahm'), []);
  assert.deepEqual(await search('  '), []);
  for (let i = 0; i < 9; i++) await add('Mona ' + i, '0100000000' + i);
  await add('Mona', '01222222222');
  const result = await search('mONA');
  assert.equal(result.length, 8);
  assert.equal(result[0].name, 'Mona');
});

test('Delivery can skip the customer profile and the customer ranking requires report access', async (t) => {
  const { request: call } = await cafe(t);
  await call('PUT', '/api/settings', {
    language: 'en',
    currency: 'EGP',
    ask_customer_info: '1',
    own_delivery_on: '1',
  });
  const { id } = await call('POST', '/api/items', { name: 'Tea', price: 30 });
  await call('POST', '/api/shifts/open', {});
  const delivery = {
    type: 'delivery',
    items: [{ item_id: id, qty: 1 }],
    delivery: { name: 'Amal', phone: '01222222222', address: 'Street 5', fee: 0 },
  };
  const privateOrder = await call('POST', '/api/orders', { ...delivery, customer_declined: true });
  assert.equal(privateOrder.customer_id, null);
  assert.equal((await call('GET', '/api/customers')).length, 0);
  const order = await call('POST', '/api/orders', delivery);
  assert.ok(order.customer_id);
  await call('POST', '/api/orders', {
    ...delivery,
    delivery: { ...delivery.delivery, phone: '+20 1222222222', address: 'Street 7' },
  });
  const addresses = await call('GET', '/api/dispatch/addresses?phone=01222222222');
  assert.deepEqual(
    addresses.map((row) => row.address),
    ['Street 7', 'Street 5']
  );
  assert.deepEqual(await call('GET', '/api/dispatch/addresses?phone=0122222'), []);
  const user = await call('POST', '/api/users', { name: 'Till', role: 'cashier', pin: '4321' });
  const session = await call('POST', '/api/login', { user_id: user.id, pin: '4321' });
  const headers = { Authorization: 'Bearer ' + session.token };
  await call('GET', '/api/reports/customers', undefined, 403, headers);
  const match = await call(
    'POST',
    '/api/pos/customer-match',
    { phone: delivery.delivery.phone },
    200,
    headers
  );
  assert.deepEqual(match, { name: 'Amal' });
});
