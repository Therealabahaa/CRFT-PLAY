'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  cafe = require('./test-cafe');
const today = new Date().toLocaleDateString('sv'),
  month = today.slice(0, 7);
async function setup(t) {
  const { request: call } = await cafe(t);
  await call('PUT', '/api/settings', { language: 'en', auto_print: '0' });
  const { shift } = await call('POST', '/api/shifts/open', {});
  const move = (body, status) =>
    call('POST', '/api/shifts/' + shift.id + '/movement', { reason: 'Test', type: 'out', ...body }, status);
  const list = (m = month) => call('GET', '/api/expenses/month?month=' + m);
  const report = (from = today, to = from) => call('GET', '/api/reports/overview?from=' + from + '&to=' + to);
  const rule = (extra = {}, status) =>
    call(
      'POST',
      '/api/expenses/rules',
      { title: 'Office rent', category: 'Rent', due_day: 31, amount: 100, starts: month, ...extra },
      status
    );
  const enable = () => call('PUT', '/api/settings', { monthly_expenses_on: '1' });
  const pay = (b, extra = {}, status) =>
    call('POST', '/api/expenses', { bill_id: b.id, amount: b.amount, method: 'drawer', ...extra }, status);
  return { call, move, list, report, rule, enable, pay, shift };
}
test('manual cash out, owner withdrawal and transfer move cash, only spending reduces profit', async (t) => {
  const { call, move, list, report, shift } = await setup(t);
  await move({ amount: 5, cash_kind: 'wrong' }, 400);
  await move({ amount: 9, type: 'in' });
  await move({ amount: 20, cash_category: 'Cleaning' });
  await move({ amount: 150, cash_kind: 'owner' });
  await move({ amount: 50, cash_kind: 'safe' });
  const payment = await call('POST', '/api/expenses', { amount: 100, category: 'Rent', method: 'drawer' });
  await call('POST', '/api/expenses', { amount: 12, category: 'Equipment', method: 'bank' });
  const x = await list(),
    r = await report(),
    c = r.current;
  assert.equal(x.entries.length, 5);
  assert.equal(x.entries.filter((e) => e.id === payment.id).length, 1);
  assert.deepEqual(
    [x.operating, x.drawer, c.manual_cash_out, c.cash_out, c.owner_draw, c.safe_transfer, c.net],
    [132, 320, 20, 320, 150, 50, -132]
  );
  const manual = x.entries.find((e) => e.kind === 'manual');
  assert.equal(manual.category, 'Cleaning');
  const path = '/api/shifts/' + shift.id + '/movement/' + manual.move_id;
  await call('PUT', path, { amount: 20, reason: 'Move to safe', cash_kind: 'safe' });
  assert.equal((await report()).current.net, -112);
  await call('DELETE', path);
  assert.equal((await list()).drawer, 300);
});
test('monthly bills are opt-in, carry unpaid balances, and record a single real payment', async (t) => {
  const { call, list, report, rule, enable, pay } = await setup(t);
  await rule({}, 400);
  await enable();
  const id = (await rule()).id;
  let x = await list();
  const bill = x.bills[0];
  assert.deepEqual([bill.amount, x.due, x.drawer, x.operating], [100, 100, 0, 0]);
  assert.equal((await list()).bills[0].id, bill.id);
  await pay(bill, { amount: 99 }, 409);
  const paid = await pay(bill);
  await pay(bill, {}, 409);
  x = await list();
  assert.deepEqual([x.due, x.drawer, x.operating, x.entries.length], [0, 100, 100, 1]);
  assert.equal((await report()).current.net, -100);
  await call('DELETE', '/api/expenses/' + paid.id);
  assert.equal((await list()).due, 100);
  await call('PUT', '/api/expenses/bills/' + bill.id, { amount: 111 });
  assert.equal((await list()).due, 111);
  await call('PUT', '/api/expenses/rules/' + id, { status: 'paused' });
  assert.equal((await list()).rules[0].status, 'paused');
  await call('PUT', '/api/expenses/rules/' + id, { status: 'active' });
  assert.equal((await list()).bills.length, 1);
  await call('PUT', '/api/expenses/rules/' + id, { status: 'ended' });
  await call('PUT', '/api/expenses/bills/' + bill.id, { skip: true });
  x = await list();
  assert.deepEqual([x.due, x.rules.length, x.entries.length], [0, 0, 0]);
});
test('daily allocation rounds cumulatively, covers leap day and never deducts a second time on payment', async (t) => {
  const { call, list, report, rule, enable, pay } = await setup(t);
  await enable();
  await rule({ starts: '2024-02', spread: true });
  const b = (await list('2024-02')).bills[0];
  assert.equal(b.due, '2024-02-29');
  assert.ok((await list()).bills.length > 1);
  await call('PUT', '/api/settings', { monthly_expenses_on: '0' });
  assert.equal((await list('2024-02')).operating, 100);
  const feb = await report('2024-02-01', '2024-02-29');
  assert.equal(feb.current.net, -100);
  const first = (await report('2024-02-01', '2024-02-15')).current.monthly_share;
  const rest = (await report('2024-02-16', '2024-02-29')).current.monthly_share;
  assert.equal(first + rest, 100);
  const before = (await report()).current;
  await pay(b);
  const after = (await report()).current;
  assert.equal(after.net, before.net);
  assert.equal(after.cash_out, 100);
  assert.equal((await list('2024-02')).due, 0);
  assert.equal((await call('GET', '/api/reports/export?format=json&details=1')).overview.monthly_shares.length, 1);
});

test('closed shifts protect linked payments and historical cash out; a failed payment leaves the bill due', async (t) => {
  const { call, list, enable, rule, shift, pay, move } = await setup(t);
  await enable();
  await rule({ due_day: 1 });
  assert.equal((await call('GET', '/api/expenses/reminder')).count, 1);
  const [bill] = (await list()).bills;
  await move({ amount: 5 });
  const id = (await list()).entries[0].move_id;
  const e = await pay(bill);
  assert.equal((await call('GET', '/api/expenses/reminder')).count, 0);
  await call('POST', '/api/shifts/' + shift.id + '/close', { counted_cash: 0 });
  await call('DELETE', '/api/expenses/' + e.id, undefined, 400);
  await call(
    'PUT',
    '/api/shifts/' + shift.id + '/movement/' + id,
    { amount: 5, reason: 'new', cash_kind: 'owner' },
    400
  );
  await rule({ title: 'Internet', amount: 45 });
  const due = (await list()).bills.find((b) => !b.expense_id);
  await pay(due, {}, 400);
  assert.equal((await list()).due, 45);
  await call('GET', '/api/expenses/month?month=2024-14', undefined, 400);
});

test('expenses attribute receipts, drawer entries, edits and monthly bills to the signed-in staff member', async (t) => {
  const { call, move, list, rule, enable, shift } = await setup(t);
  const { id } = await call('POST', '/api/users', { name: 'Salma', role: 'cashier', pin: '2357' });
  const { token } = await call('POST', '/api/login', { user_id: id, pin: '2357' });
  const asSalma = (method, path, body, code = 200) =>
    call(method, path, body, code, { Authorization: 'Bearer ' + token });
  await asSalma('GET', '/api/expenses/month', undefined, 403);
  await call('PUT', '/api/permissions', { roles: { cashier: { expenses: true } } });
  await enable();
  await rule();
  const [b] = (await list()).bills;
  await asSalma('PUT', '/api/expenses/bills/' + b.id, { amount: 125 });
  await asSalma('POST', '/api/expenses', {
    bill_id: b.id,
    amount: 125,
    method: 'drawer',
    user_id: 1,
    recorded_name: 'Owner',
  });
  let x = await list();
  assert.deepEqual(
    [x.rules[0].recorded_name, x.bills[0].scheduled_by, x.bills[0].paid_by, x.bills[0].edited_name],
    ['Owner', 'Owner', 'Salma', 'Salma']
  );
  const e = x.entries.find((e) => e.bill_id === b.id);
  assert.deepEqual(
    [e.staff_id, e.staff, e.drawer_by, e.scheduled_by, e.bill_edited_by],
    [id, 'Salma', 'Salma', 'Owner', 'Salma']
  );
  assert.ok(e.recorded_at && e.scheduled_at && e.drawer_at);
  await move({ amount: 7, reason: 'Cleaning' });
  const manual = (await list()).entries.find((e) => e.kind === 'manual');
  await call('PUT', '/api/shifts/' + shift.id + '/movement/' + manual.move_id, { amount: 8, reason: 'Correction' });
  const revised = (await list()).entries.find((e) => e.kind === 'manual');
  assert.deepEqual([revised.staff, revised.edited_by], ['Owner', 'Owner']);
  assert.ok(revised.edited_at);
  await call('PUT', '/api/permissions', { roles: { cashier: { expenses: true, inventory: true } } });
  const beans = await call('POST', '/api/ingredients', { name: 'Beans', unit: 'g', stock: 0, cost: 0 });
  await call('POST', '/api/suppliers', { name: 'Roastery' });
  const receipt = await call('POST', '/api/purchases', {
    supplier: 'Roastery',
    on_account: true,
    lines: [{ ingredient_id: beans.id, purchase_qty: 1, purchase_unit: 'Bag', size: 500, total_cost: 220 }],
  });
  await asSalma('POST', '/api/payables/pay', { purchase_ids: [receipt.id] });
  const payment = (await list()).entries.find((e) => e.purchase_id === receipt.id);
  assert.deepEqual([payment.received_by, payment.staff, payment.amount], ['Owner', 'Salma', 220]);
  assert.ok(payment.received_at && payment.recorded_at);
  const day = '2025-01-09';
  await asSalma('POST', '/api/expenses', { date: day, category: 'Utilities', amount: 33, method: 'bank' });
  await call('PUT', '/api/users/' + id, { name: 'Salma T.' });
  const old = (await list('2025-01')).entries[0];
  assert.deepEqual([old.date, old.staff, old.staff_id], [day, 'Salma', id]);
  assert.notEqual(old.recorded_at.slice(0, 10), day);
  const exportData = await call('GET', '/api/reports/export?format=json&details=1');
  assert.equal(exportData.overview.expense_entries.find((row) => row.bill_id === b.id).staff, 'Salma');
  assert.equal((await call('GET', '/api/expenses')).find((row) => row.bill_id === b.id).staff, 'Salma');
});
