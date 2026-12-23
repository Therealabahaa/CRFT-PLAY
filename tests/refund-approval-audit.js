'use strict';

// AUD-001 acceptance. Use only the synthetic shops created by test-cafe.
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomInt } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function rows(dir) {
  const db = new DatabaseSync(path.join(dir, 'play.db'), { readOnly: true });
  try {
    return db
      .prepare("SELECT * FROM login_log WHERE action = 'approve return' ORDER BY id")
      .all()
      .map((r) => ({ ...r }));
  } finally {
    db.close();
  }
}

async function shop(t) {
  const cafe = await require('./test-cafe')(t);
  const { request } = cafe;
  await request('PUT', '/api/settings', { language: 'en', auto_print: '0' });
  await request('POST', '/api/shifts/open', {});
  const tea = await request('POST', '/api/items', { name: 'Tea', price: 23 });
  const pin = String(randomInt(100000, 1000000));
  const till = await request('POST', '/api/users', { name: 'Till', role: 'cashier', pin });
  const { token } = await request('POST', '/api/login', { user_id: till.id, pin });
  const cashier = (method, url, body, status = 200) =>
    request(method, '/api/' + url, body, status, { Authorization: 'Bearer ' + token });
  const sale = async (qty = 2) =>
    cashier('POST', 'orders', { items: [{ item_id: tea.id, qty }], pay: { method: 'cash' } });
  return { ...cafe, cashier, sale, tea };
}

// A wrong password never contains these digits by chance: the owner's is 1234.
const wrongPin = () => String(randomInt(100000, 1000000));

test('AUD-001 a refused return approval stays in the sign-in log without the password', async (t) => {
  const { cashier, sale, dir, request } = await shop(t);
  const order = await sale();
  const wrong = wrongPin();
  const refused = await cashier(
    'POST',
    'orders/' + order.id + '/cancel',
    { mode: 'return', reason: 'Cold', approver_id: 1, approver_pin: wrong },
    401
  );
  assert.match(refused.error, /Wrong password/);
  const logged = rows(dir);
  // Before the fix the row was rolled back with the refused return.
  assert.deepEqual(
    logged.map((r) => [r.user_id, r.action, r.success, r.reason]),
    [[1, 'approve return', 0, 'Wrong password']]
  );
  assert.ok(!JSON.stringify(logged).includes(wrong), 'the attempted password is not stored');
  assert.ok(!JSON.stringify(logged).includes('1234'), 'the real password is not stored');
  // The refused return changed nothing on the sale.
  const after = await request('GET', '/api/orders/' + order.id);
  assert.equal(after.payment_status, 'paid');
  assert.equal(after.status, order.status);
  const approved = await cashier('POST', 'orders/' + order.id + '/cancel', {
    mode: 'return',
    reason: 'Cold',
    approver_id: 1,
    approver_pin: '1234',
  });
  assert.equal(approved.refunded_by, 'Till (approved by Owner)');
  assert.deepEqual(
    rows(dir).map((r) => [r.success, r.reason]),
    [
      [0, 'Wrong password'],
      [1, ''],
    ]
  );
});

test('AUD-001 a refused approval for taking money off a paid order is kept too', async (t) => {
  const { cashier, sale, dir, tea } = await shop(t);
  const order = await sale(2);
  // A lower total on a paid order gives money back, so a cashier needs approval.
  const body = { items: [{ item_id: tea.id, qty: 1 }], approver_id: 1, approver_pin: wrongPin() };
  await cashier('PUT', 'orders/' + order.id + '/items', body, 401);
  assert.deepEqual(
    rows(dir).map((r) => [r.action, r.success, r.reason]),
    [['approve return', 0, 'Wrong password']]
  );
});

test('AUD-001 the lockout after five wrong passwords is enforced and logged', async (t) => {
  const { cashier, sale, dir, request, stop, start } = await shop(t);
  const order = await sale();
  const attempt = (pin, status) =>
    cashier(
      'POST',
      'orders/' + order.id + '/cancel',
      { mode: 'return', reason: 'Cold', approver_id: 1, approver_pin: pin },
      status
    );
  for (let n = 0; n < 5; n++) await attempt(wrongPin(), 401);
  // Even the right password waits out the minute, and the refused attempt is logged.
  await attempt('1234', 429);
  assert.deepEqual(
    rows(dir).map((r) => r.reason),
    [...Array(5).fill('Wrong password'), 'Too many wrong attempts']
  );
  assert.equal((await request('GET', '/api/orders/' + order.id)).payment_status, 'paid');
  // Characterizes the remaining part of AUD-001: the count is kept in memory, so a restart clears it.
  // Keeping it across restarts needs a separately approved change (see docs/aud-001-lockout-proposal.md).
  await stop();
  await start();
  await attempt(wrongPin(), 401);
});
