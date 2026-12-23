'use strict';
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
module.exports = async function compareAccounting(call, file, { employee }) {
  const db = new DatabaseSync(file, { readOnly: true });
  const cases = [];
  // Timestamps created by these calls are wall-clock values. Preserve fixture timestamps,
  // salary snapshots, signed amounts, offsets, dates, foreign keys and serialized fields.
  const timestamp = (obj, k) => {
    if (!obj[k]) return;
    assert.match(obj[k], /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    obj[k] = '<generated>';
  };
  const records = (table) => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all();
  const checkpoint = () => {
    const values = {};
    for (const table of [
      'expenses',
      'payroll_profiles',
      'payroll_items',
      'payroll_runs',
      'purchases',
      'shift_moves',
    ]) {
      const rows = records(table);
      for (const r of rows) {
        if (table !== 'purchases') timestamp(r, 'created_at');
        if (['purchases', 'payroll_runs'].includes(table)) timestamp(r, 'paid_at');
        if (table === 'payroll_runs') assert.equal(JSON.parse(r.snapshot).net, r.net);
      }
      values[table] = rows;
    }
    cases.push(values);
  };
  try {
    const profile = 'payroll/profile/' + employee;
    const who = { user_id: employee, month: '2024-05', method: 'transfer' };
    const detail = (month) => 'payroll/detail?month=' + month + '&user_id=' + employee;
    const post = (url, body) => call('POST', url, body);
    await call('PUT', profile, { rate: 1000, allowance: 50, insurance: 10 });
    await call('GET', detail('2024-02'));
    for (const [kind, amount] of [
      ['advance', 22.18],
      ['overtime', 5.13],
      ['bonus', 12.31],
      ['penalty', 3.25],
    ]) {
      const result = await post('payroll/items', { ...who, kind, amount, date: '2024-05-31' });
      assert(result.id);
    }
    const live = await call('GET', detail(who.month));
    assert.deepEqual([live.gross, live.net, live.deductions], [1067.44, 1032.01, 25.43]);
    checkpoint();
    assert.equal((await post('payroll/pay', who)).net, 1032.01);
    assert((await post('payroll/pay', who)).error);
    await call('PUT', profile, { rate: 2400 });
    const frozen = db
      .prepare('SELECT * FROM payroll_runs WHERE user_id=? AND month=?')
      .get(employee, who.month);
    assert.equal(JSON.parse(frozen.snapshot).net, 1032.01);
    assert.equal((await call('GET', detail('2024-06'))).net, 2400);
    checkpoint();
    assert((await post('payroll/reopen', who)).ok);
    checkpoint();
    const expense = await post('expenses', { category: 'Rent', amount: 123.45, method: 'drawer' });
    assert(expense.id);
    checkpoint();
    assert((await call('DELETE', 'expenses/' + expense.id)).ok);
    checkpoint();
    const purchase = records('purchases').find((r) => !r.paid && r.total_cost === 42);
    const ids = { purchase_ids: [purchase.id, purchase.id], method: 'transfer' };
    assert.equal((await post('payables/pay', ids)).total, 42);
    assert((await post('payables/pay', ids)).error);
    checkpoint();
    await call('GET', 'money');
    await call('GET', 'payables');
    return { cases };
  } finally {
    db.close();
  }
};
