'use strict';
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

// Independent successful writes generate new tracking tokens, timestamps and localized edit-log text.
// Compare stable order fields, every payment and item, and eight affected tables after each step.
// The fixed snapshot scenarios separately compare raw response hashes and all tables.
module.exports = async function compareWrites(call, items, file) {
  const request = async (method, path, body) => {
    const result = await call(method, path, body);
    assert.equal(result.error, undefined, path + ' ' + result.error);
    responses.push(signature(result));
    return result;
  };
  function signature(o) {
    const fields = [
      'id',
      'type',
      'table_id',
      'status',
      'prep',
      'payment_status',
      'paid_total',
      'paid_so_far',
      'owed',
      'subtotal',
      'discount',
      'tax',
      'total',
      'delivery_fee',
      'payment_method',
      'user_id',
      'cashier_id',
      'shift_id',
      'channel',
      'returned',
      'difference',
    ];
    return [
      fields.map((k) => o[k]),
      o.items?.map(({ item_id, qty, unit_price, size, options }) => [
        item_id,
        qty,
        unit_price,
        size,
        options,
      ]),
      o.payments?.map(({ method, amount, fee_rate, tip }) => [method, amount, fee_rate, tip]),
      o.delivery?.stage,
      o.delivery?.cod,
      o.moved,
      o.split && signature(o.split),
    ];
  }
  const post = (url, b) => request('POST', url, b);
  const basket = (n) => ({ items: [{ item_id: items.product, qty: n }] });
  const cash = { method: 'cash' };
  const cases = [],
    responses = [];
  const state = () => {
    const con = new DatabaseSync(file, { readOnly: true });
    try {
      const tables = [
        'orders',
        'order_items',
        'inventory_log',
        'order_payments',
        'dispatches',
        'ingredients',
        'customers',
        'remakes',
      ];
      const out = {};
      for (const table of tables) {
        const cols = con
          .prepare('pragma table_info(' + table + ')')
          .all()
          .map((c) => c.name)
          .filter((k) => !/_at$|^(token|edit_log|created|date|time)$/.test(k));
        out[table] = con
          .prepare('SELECT ' + cols.map((k) => '"' + k + '"').join(',') + ' FROM ' + table)
          .all();
      }
      return out;
    } finally {
      con.close();
    }
  };
  const record = () => cases.push(state());
  const o = await post('orders', { ...basket(2), pay: cash, client_ref: 'create-once' });
  assert.equal(o.paid_total, 70);
  record();
  assert.equal((await post('orders', { ...basket(2), pay: cash, client_ref: 'create-once' })).id, o.id);
  record();
  const url = 'orders/' + o.id;
  const edit = await request('PUT', url + '/items', basket(1));
  assert.equal(edit.difference, -35);
  record();
  await post(url + '/remake', { reason: 'spilled', lines: [{ order_item_id: edit.items[0].id, qty: 1 }] });
  record();
  await post(url + '/cancel', { mode: 'mistake', reason: 'verify' });
  record();
  const tbl = await post('orders', { ...basket(3), table_id: items.free });
  const split = await post('orders/' + tbl.id + '/split', { lines: [{ id: tbl.items[0].id, qty: 1 }] });
  assert.equal(split.split.total, 35);
  record();
  await post('tables/' + items.free + '/move', { to: items.busy });
  record();
  await request('PUT', 'settings', { own_delivery_on: '1' });
  const delivery = await post('orders', {
    ...basket(1),
    type: 'delivery',
    delivery: { phone: '01000000000', address: 'Test street', name: 'Customer', fee: 5 },
  });
  record();
  const dispatch = 'dispatch/' + delivery.id;
  await post('orders/' + delivery.id + '/prep', { prep: 'ready' });
  for (const action of ['send', 'failed', 'retry', 'send', 'deliver']) {
    await post(dispatch, { action });
    record();
  }
  await post(dispatch, { action: 'collect', expected: 40, amount: 7.01 });
  record();
  const final = await post(dispatch, { action: 'collect', expected: 32.99, amount: 32.99 });
  record();
  assert.equal(final.payment_status, 'paid');
  return { responses, cases };
};
