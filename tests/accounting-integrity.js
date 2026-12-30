'use strict';
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const cafe = require('./test-cafe');

async function ledger(t) {
  let db;
  t.after(() => db?.close());
  const shop = await cafe(t);
  const request = (method, url, body, status, headers) =>
    shop.request(method, '/api/' + url, body, status, headers);
  const post = (url, body, status, headers) => request('POST', url, body, status, headers);
  await request('PUT', 'settings', { language: 'en' });
  await post('shifts/open', {});
  db = new DatabaseSync(path.join(shop.dir, 'play.db'));
  function state() {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    return Object.fromEntries(
      [
        'payroll_runs',
        'payroll_items',
        'expenses',
        'shift_moves',
        'purchases',
        'orders',
        'order_payments',
        'inventory_log',
        'ingredients',
        'money_checks',
      ].map((table) => [table, db.prepare('SELECT * FROM ' + table).all()])
    );
  }
  async function faults(events, attempt) {
    const before = state();
    for (const event of events) {
      db.exec(
        'CREATE TRIGGER stop_write BEFORE ' +
          event +
          " BEGIN SELECT RAISE(ABORT,'injected financial fault'); END"
      );
      try {
        await attempt();
      } finally {
        db.exec('DROP TRIGGER stop_write');
      }
      assert.deepEqual(state(), before, event);
    }
  }
  async function race(url, body) {
    const send = async () => {
      const response = await fetch('http://127.0.0.1:' + shop.port + '/api/' + url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + shop.token() },
        body: JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    };
    const pair = await Promise.all([send(), send()]);
    pair.sort((a, b) => a.status - b.status);
    assert.deepEqual(
      pair.map((x) => x.status),
      [200, 400]
    );
    return pair[0].data;
  }
  return { request, post, state, faults, race };
}
test('Pay and reopen close the month exactly once, preserving the original snapshot', async (t) => {
  const { request, post, state, faults, race } = await ledger(t);
  const pin = String(randomInt(100000, 1000000));
  const { id } = await post('users', { role: 'cashier', name: 'Clerk', pin });
  const { token } = await post('login', { user_id: id, pin });
  const body = { user_id: id, month: '2024-05', method: 'transfer' };
  await request('PUT', 'payroll/profile/' + id, { rate: 1000, allowance: 50, insurance: 10 });
  for (const [kind, amount] of [
    ['bonus', 12.31],
    ['advance', 22.18],
    ['overtime', 5.13],
    ['penalty', 3.25],
  ]) {
    await post('payroll/items', { ...body, kind, amount, date: '2024-05-31' });
  }
  await post('payroll/pay', body, 403, { Authorization: 'Bearer ' + token });
  await faults(['INSERT ON expenses', 'INSERT ON payroll_runs'], () => post('payroll/pay', body, 500));
  const result = await race('payroll/pay', body);
  assert.equal(result.net, 1032.01);
  const paid = state();
  assert.equal(paid.payroll_runs.length, 1);
  assert.equal(paid.expenses.length, 1);
  const [run] = paid.payroll_runs,
    [expense] = paid.expenses;
  assert.deepEqual(
    [run.net, run.paid_by, expense.amount, expense.method, expense.user_id, expense.payroll_id, expense.id],
    [1032.01, 1, 1032.01, 'bank', 1, id, run.expense_id]
  );
  assert(paid.payroll_items.every((x) => x.created_by === 1));
  await request('PUT', 'payroll/profile/' + id, { rate: 2123 });
  await post('payroll/items', { ...body, kind: 'bonus', amount: 55 }, 400);
  await request('DELETE', 'expenses/' + expense.id, undefined, 400);
  assert.deepEqual(state(), paid);
  await faults(['DELETE ON expenses', 'DELETE ON payroll_runs'], () => post('payroll/reopen', body, 500));
  await post('payroll/reopen', body);
  assert.equal(state().expenses.length, 0);
  assert.equal(state().payroll_runs.length, 0);
  const line = paid.payroll_items[0];
  await faults(['DELETE ON payroll_items'], () =>
    request('DELETE', 'payroll/items/' + line.id, undefined, 500)
  );
  await request('DELETE', 'payroll/items/' + line.id);
  assert.equal(state().payroll_items.length, 3);
});
test('Expense and drawer entry are recorded and reversed together', async (t) => {
  const { request, post, state, faults } = await ledger(t);
  const body = { category: 'Rent', amount: 123.45, method: 'drawer' };
  await faults(['INSERT ON expenses', 'INSERT ON shift_moves'], () => post('expenses', body, 500));
  const { id } = await post('expenses', body);
  const paid = state();
  assert.equal(paid.expenses[0].amount, 123.45);
  assert.equal(paid.shift_moves[0].expense_id, id);
  await faults(['DELETE ON shift_moves', 'DELETE ON expenses'], () =>
    request('DELETE', 'expenses/' + id, undefined, 500)
  );
  await request('DELETE', 'expenses/' + id);
  assert.equal(state().expenses.length, 0);
  assert.equal(state().shift_moves.length, 0);
});
test('Supplier batch settlement, duplicate ids and changing the source of funds', async (t) => {
  const { post, state, faults, race } = await ledger(t);
  const { id } = await post('ingredients', { name: 'Beans', unit: 'g', cost: 2 });
  await post('suppliers', { name: 'Test' });
  for (const total_cost of [21.12, 31.13])
    await post('purchases', {
      supplier: 'Test',
      on_account: true,
      lines: [{ ingredient_id: id, purchase_qty: 1, size: 100, total_cost }],
    });
  const initial = state();
  const [a, b] = initial.purchases.map((r) => r.id);
  const body = { purchase_ids: [a, b, a], method: 'transfer' };
  await faults(['UPDATE ON purchases WHEN NEW.id=' + b, 'INSERT ON expenses WHEN NEW.purchase_id=' + b], () =>
    post('payables/pay', body, 500)
  );
  await post('payables/pay', { purchase_ids: [a, 999999] }, 400);
  assert.deepEqual(state(), initial);
  assert.equal((await race('payables/pay', body)).total, 52.25);
  const paid = state();
  assert.deepEqual(
    paid.expenses.map((x) => [x.purchase_id, x.amount, x.user_id]),
    [
      [a, 21.12, 1],
      [b, 31.13, 1],
    ]
  );
  assert.deepEqual(paid.inventory_log, initial.inventory_log);
  const endpoint = 'purchases/' + a + '/from-drawer';
  await faults(['UPDATE ON expenses', 'INSERT ON shift_moves'], () => post(endpoint, {}, 500));
  await post(endpoint, {});
  await post(endpoint, {}, 400);
  assert.equal(state().shift_moves.length, 1);
});
