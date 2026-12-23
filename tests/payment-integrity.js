'use strict';
// Local-only payment, refund and shift integrity tests. Never supply an installed shop directory.
// Test-only SQLite triggers stop a chosen write; every rejected request must leave every table unchanged.
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { randomInt, createHash } = require('node:crypto');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const cafe = require('./test-cafe');

const telegramPreload = path.join(__dirname, 'fixtures/order-offline.js');

function openFixture(shop) {
  const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
  db.exec('PRAGMA busy_timeout = 10000');
  const rows = (sql, ...args) => db.prepare(sql).all(...args);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const state = (skip = []) =>
    Object.fromEntries(
      rows("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
        .filter(({ name }) => !skip.includes(name))
        .map(({ name }) => [
          name,
          createHash('sha256')
            .update(JSON.stringify(rows('SELECT * FROM "' + name.replaceAll('"', '""') + '"')))
            .digest('hex'),
        ])
    );
  const integrity = () => assert.equal(one('PRAGMA integrity_check').integrity_check, 'ok');
  // One injected fault at a time. The trigger exists only in this disposable database.
  async function abortAt(event, attempt, when = '') {
    db.exec(
      'CREATE TRIGGER inject_payment_fault BEFORE ' +
        event +
        (when ? ' WHEN ' + when : '') +
        " BEGIN SELECT RAISE(ABORT,'injected payment test fault'); END"
    );
    try {
      const before = state();
      const result = await attempt();
      assert.equal(result.error, 'Server error', event + ' ' + JSON.stringify(result));
      assert.deepEqual(state(), before, event);
      integrity();
    } finally {
      db.exec('DROP TRIGGER inject_payment_fault');
    }
  }
  // Holds a write open for a few seconds so the server can be stopped in the middle of it.
  function slowAt(event) {
    db.exec(`CREATE TABLE inject_slow(x INTEGER);
      WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 400) INSERT INTO inject_slow SELECT x FROM n;
      CREATE TRIGGER inject_payment_slow BEFORE ${event} BEGIN
        SELECT COUNT(*) FROM inject_slow a, inject_slow b, inject_slow c WHERE a.x + b.x + c.x < 0; END;`);
    return () => db.exec('DROP TRIGGER inject_payment_slow; DROP TABLE inject_slow');
  }
  return { db, rows, one, state, integrity, abortAt, slowAt, close: () => db.close() };
}

async function withPreload(preload, start) {
  const previous = process.env.NODE_OPTIONS;
  try {
    if (preload) process.env.NODE_OPTIONS = '--require "' + preload.replaceAll('\\', '/') + '"';
    return await start();
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previous;
  }
}

async function setup(t, { telegram = false, open = true } = {}) {
  const shop = await withPreload(telegram && telegramPreload, () => cafe(t));
  const call = (method, url, body, status = 200, headers) =>
    shop.request(method, '/api/' + url, body, status, headers);
  const get = (url) => call('GET', url);
  const post = (url, body, status, headers) => call('POST', url, body, status, headers);
  const put = (url, body, status, headers) => call('PUT', url, body, status, headers);
  await put('settings', { language: 'en', auto_print: '1', tables_on: '1', tabs_on: '1' });
  await put('settings', { payment_method: { add: 'Card' } });
  const { payment_methods } = await put('settings', { payment_method: { add: 'Wallet Pay' } });
  const wallet = payment_methods.find((m) => m.name === 'Wallet Pay').id;
  await put('settings', { card_fee: '2', [wallet + '_fee']: '1.5' });
  const beans = await post('ingredients', { name: 'Beans', unit: 'g', stock: 1000, cost: 0.25 });
  const latte = await post('items', { name: 'Latte', price: 23 });
  await put('items/' + latte.id + '/recipe', {
    mode: 'recipe',
    lines: [{ ingredient_id: beans.id, qty: 4 }],
  });
  const cake = await post('items', { name: 'Cake', price: 11.67 });
  await post('tables/bulk', { prefix: 'Table', count: 1 });
  const shift = open ? (await post('shifts/open', {})).shift : null;
  const stock = async () => (await get('ingredients')).find((g) => g.id === beans.id).stock;
  const lines = (latteQty, cakeQty = 0) =>
    [latteQty && { item_id: latte.id, qty: latteQty }, cakeQty && { item_id: cake.id, qty: cakeQty }].filter(
      Boolean
    );
  async function signIn(role, name = role) {
    const pin = String(randomInt(100000, 1000000));
    const { id } = await post('users', { role, name, pin });
    const { token } = await post('login', { user_id: id, pin });
    return { id, pin, headers: { Authorization: 'Bearer ' + token } };
  }
  const current = async () => (await get('shifts/current')).shift;
  return { shop, call, get, post, put, wallet, beans, latte, cake, shift, stock, lines, signIn, current };
}

const notices = (db) =>
  db.rows("SELECT text, ok FROM notifications WHERE kind='important' ORDER BY id").map((n) => n.text);
async function settle(db, count) {
  for (let n = 0; n < 150 && notices(db).length < count; n++) await delay(100);
  await delay(1200); // a later, unexpected alert would arrive within the one-second pacing
  return notices(db);
}

test('Cash, card and a custom method reconcile split parts, tips and change to the cent', async (t) => {
  const { post, get, wallet, lines, stock, current } = await setup(t);
  const open = await post('orders', { items: lines(0, 3) });
  assert.equal(open.total, 35.01);
  const before = await stock();
  const paid = await post('orders/' + open.id + '/pay', {
    parts: [
      { method: 'cash', amount: 11.67, tendered: 20 },
      { method: 'card', amount: 11.67 },
      { method: wallet, amount: 11.67 },
    ],
    tip: 1.25,
  });
  assert.equal(paid.payment_status, 'paid');
  assert.equal(paid.payment_method, 'mixed');
  assert.deepEqual([paid.paid_total, paid.tip, paid.tendered, paid.change_given], [35.01, 1.25, 43.34, 7.08]);
  assert.deepEqual(
    paid.payments.map((p) => [p.method, p.amount, p.tip, p.fee_rate]),
    [
      ['cash', 11.67, 1.25, 0],
      ['card', 11.67, 0, 2],
      [wallet, 11.67, 0, 1.5],
    ]
  );
  assert.equal(paid.card_fee, 0.233, 'the order view adds fees to three decimals');
  const cash = await post('orders', { items: lines(1), pay: { method: 'cash', tendered: 50 } });
  assert.deepEqual([cash.paid_total, cash.tendered, cash.change_given], [23, 50, 27]);
  assert.equal(await stock(), before - 4, 'only the sale takes stock, never the payment');
  const s = await current();
  assert.deepEqual(
    [s.totals.revenue, s.totals.cash, s.totals.card, s.totals.other, s.totals.parts_open],
    [58.01, 35.92, 11.67, 11.67, 0]
  );
  assert.deepEqual(s.totals.transfers, [{ id: wallet, amount: 11.67 }]);
  assert.deepEqual([s.expected_now, s.expected_card_now, s.expected_other_now], [35.92, 11.67, 11.67]);
  const card = await get('reports/payments?method=card');
  assert.deepEqual([card.totals.amount, card.totals.fees], [11.67, 0.23]);
  const custom = await get('reports/payments?method=' + wallet);
  assert.deepEqual([custom.totals.amount, custom.totals.fees], [11.67, 0.18]);
});

test('Injected failures at every payment write leave no partial payment, balance or stock change', async (t) => {
  const { shop, post, get, put, call, lines, stock, wallet } = await setup(t);
  const db = openFixture(shop);
  try {
    const guest = await post('customers', { name: 'Guest', phone: '20001' });
    const order = await post('orders', { items: lines(1), customer_id: guest.id });
    const url = 'orders/' + order.id + '/pay';
    const stockBefore = await stock();
    // Receipts are queued for requests that arrive through the lounge's printer link.
    const single = () => post(url, { method: 'cash' }, 500, { 'x-crft-remote-link': '1' });
    for (const event of [
      'INSERT ON order_payments',
      'UPDATE OF payment_status ON orders',
      'UPDATE ON customers',
      'INSERT ON order_print_jobs',
    ])
      await db.abortAt(event, single);
    const parts = () =>
      post(
        url,
        {
          parts: [
            { method: 'cash', amount: 10 },
            { method: 'card', amount: 13 },
          ],
        },
        500
      );
    await db.abortAt('INSERT ON order_payments', parts, "NEW.method = 'card'");
    await db.abortAt('UPDATE OF payment_status ON orders', parts, "NEW.payment_status = 'paid'");
    await db.abortAt('UPDATE ON customers', parts);
    const paid = await post(url, {
      parts: [
        { method: 'cash', amount: 10 },
        { method: 'card', amount: 13 },
      ],
    });
    assert.deepEqual(
      paid.payments.map((p) => [p.method, p.amount]),
      [
        ['cash', 10],
        ['card', 13],
      ]
    );
    await post(url, { method: 'cash' }, 400);
    assert.equal(db.rows('SELECT * FROM order_payments WHERE order_id = ?', order.id).length, 2);
    const customer = db.one('SELECT points, visits, total_spent FROM customers WHERE id = ?', guest.id);
    assert.deepEqual([customer.points, customer.visits, customer.total_spent], [23, 1, 23]);
    assert.equal(await stock(), stockBefore);

    // A tab paid by an amount touches two orders; by ticking, each order separately.
    const tab = await post('accounts', { name: 'Regular' });
    const first = await post('orders', { items: lines(1), account_id: tab.id });
    const second = await post('orders', { items: lines(0, 1), account_id: tab.id });
    const settleUrl = 'accounts/' + tab.id + '/settle';
    await db.abortAt(
      'INSERT ON order_payments',
      () => post(settleUrl, { amount: 30, method: 'cash' }, 500),
      'NEW.order_id = ' + second.id
    );
    await db.abortAt(
      'UPDATE OF payment_status ON orders',
      () => post(settleUrl, { order_ids: [first.id, second.id], method: wallet }, 500),
      'NEW.id = ' + second.id
    );
    assert.equal((await get('accounts')).find((a) => a.id === tab.id).balance, 34.67);
    const settled = await post(settleUrl, { order_ids: [first.id, second.id], method: wallet });
    assert.equal(settled.total, 34.67);
    assert.equal((await get('accounts')).find((a) => a.id === tab.id).balance, 0);

    // A table paid at once, and a table moved to a tab: the last order fails, the first must not stay paid.
    const [table] = await get('tables');
    const t1 = await post('orders', { items: lines(1), table_id: table.id });
    const t2 = await post('orders', { items: lines(0, 2), table_id: table.id });
    const tablePay = (body) => () => post('tables/' + table.id + '/pay', body, 500);
    await db.abortAt('UPDATE OF payment_status ON orders', tablePay({ method: 'cash' }), 'NEW.id = ' + t2.id);
    await db.abortAt(
      'UPDATE OF account_id ON orders',
      tablePay({ method: 'tab', tab_name: 'Table guest' }),
      'NEW.id = ' + t2.id
    );
    await db.abortAt(
      'INSERT ON order_payments',
      tablePay({ parts: [{ method: 'card', amount: 30 }] }),
      'NEW.order_id = ' + t2.id
    );
    const tablePaid = await post('tables/' + table.id + '/pay', { method: 'cash' });
    assert.equal(tablePaid.total, 46.34);
    assert.equal((await get('tables'))[0].open_orders, 0);
    assert.equal((await call('GET', 'orders/' + t1.id)).payment_status, 'paid');
    assert.equal(await stock(), stockBefore - 8);
    await put('settings', { language: 'en' });
  } finally {
    db.close();
  }
});

test('Refund and return failures roll back money, customer balances, drawer and stock together', async (t) => {
  const { shop, post, get, lines, stock, shift, current } = await setup(t);
  const db = openFixture(shop);
  try {
    const guest = await post('customers', { name: 'Refund guest', phone: '20002' });
    const earlier = await post('orders', { items: lines(2), customer_id: guest.id, pay: { method: 'cash' } });
    const closed = (await post('shifts/' + shift.id + '/close', { counted_cash: 46 })).shift;
    assert.equal(closed.difference, 0);
    const next = (await post('shifts/open', {})).shift;
    const refund = () =>
      post('orders/' + earlier.id + '/cancel', { mode: 'return', reason: 'Too sweet' }, 500);
    for (const event of [
      'UPDATE ON customers',
      'INSERT ON shift_moves',
      'INSERT ON inventory_log',
      'UPDATE OF status ON orders',
      'INSERT ON order_print_jobs',
      'INSERT ON sale_changes',
    ])
      await db.abortAt(event, refund);
    const refunded = await post('orders/' + earlier.id + '/cancel', { mode: 'return', reason: 'Too sweet' });
    assert.equal(refunded.payment_status, 'refunded');
    await post('orders/' + earlier.id + '/cancel', { mode: 'return' }, 400);
    const now = await current();
    assert.equal(now.id, next.id);
    assert.deepEqual([now.cash_out, now.expected_now], [46, -46]);
    const customer = db.one('SELECT points, visits, total_spent FROM customers WHERE id = ?', guest.id);
    assert.deepEqual([customer.points, customer.visits, customer.total_spent], [0, 0, 0]);
    assert.equal(
      db.one('SELECT COUNT(*) n FROM shift_moves WHERE is_refund = 1 AND shift_id = ?', next.id).n,
      1
    );

    const sale = await post('orders', { items: lines(2, 1), customer_id: guest.id, pay: { method: 'cash' } });
    assert.equal(sale.paid_total, 57.67);
    const stockBefore = await stock();
    const line = sale.items.find((i) => i.name === 'Latte');
    const body = {
      mode: 'return',
      reason: 'Spilt',
      lines: sale.items.map((i) => ({ id: i.id, qty: i === line ? 1 : 0 })),
    };
    const partial = () => post('orders/' + sale.id + '/cancel', body, 500);
    for (const event of [
      'INSERT ON inventory_log',
      'UPDATE ON order_items',
      'UPDATE OF paid_total ON orders',
      'UPDATE ON customers',
      'INSERT ON sale_changes',
      'INSERT ON order_print_jobs',
    ])
      await db.abortAt(event, partial);
    const returned = await post('orders/' + sale.id + '/cancel', body);
    assert.deepEqual([returned.returned, returned.paid_total, returned.payment_status], [23, 34.67, 'paid']);
    assert.equal(await stock(), stockBefore, 'a made drink that comes back is waste, not stock');
    assert.match(returned.edit_log, /↩ 1× Latte · 57.67 → 34.67 · Spilt/);
    const s = await current();
    assert.deepEqual([s.totals.revenue, s.totals.cash, s.expected_now], [34.67, 34.67, -11.33]);
    assert.equal(db.one('SELECT total_spent FROM customers WHERE id = ?', guest.id).total_spent, 34.67);
    const overview = (await get('reports/overview')).current;
    assert.deepEqual([overview.refunds, overview.refunds_amount, overview.drawer_refunds], [1, 46, 46]);
  } finally {
    db.close();
  }
});

test('Shift opening, cash in and out, drawer opening and closing are atomic and reconcile to the cent', async (t) => {
  const { shop, post, put, call, get, lines, wallet } = await setup(t, { open: false });
  const db = openFixture(shop);
  try {
    await db.abortAt('INSERT ON shifts', () => post('shifts/open', {}, 500));
    assert.equal((await get('shifts/current')).shift, null);
    const { shift } = await post('shifts/open', {});
    const base = 'shifts/' + shift.id;
    await post('orders', { items: lines(1), pay: { method: 'cash' } });
    await post('orders', { items: lines(0, 1), pay: { method: 'card' } });
    const add = (body, status) => post(base + '/movement', body, status);
    await db.abortAt('INSERT ON shift_moves', () => add({ type: 'in', amount: 100, reason: 'Float' }, 500));
    await add({ type: 'in', amount: 100, reason: 'Float' });
    await add({ type: 'out', amount: 25.5, reason: 'Milk' });
    let moves = (await add({ type: 'out', amount: 3, reason: 'Typo' })).shift.moves;
    const [, milk, typo] = moves;
    const move = (m) => base + '/movement/' + m.id;
    await db.abortAt('UPDATE ON shift_moves', () => put(move(milk), { amount: 25.49, reason: 'Milk' }, 500));
    await put(move(milk), { amount: 25.49, reason: 'Milk' });
    await db.abortAt('DELETE ON shift_moves', () => call('DELETE', move(typo), undefined, 500));
    moves = (await call('DELETE', move(typo))).shift.moves;
    assert.deepEqual(
      moves.map((m) => m.amount),
      [100, -25.49]
    );
    await db.abortAt('INSERT ON drawer_opens', () => post('drawer/open', {}, 500));
    assert.equal((await post('drawer/open', {})).in_shift, 1);
    const open = (await get('shifts/current')).shift;
    assert.deepEqual(
      [open.expected_now, open.expected_card_now, open.cash_in, open.cash_out, open.drawer_opens],
      [97.51, 11.67, 100, 25.49, 1]
    );
    const counts = { counted_cash: 97, counted_card: 11.68, counted_other: 0 };
    await db.abortAt('UPDATE OF closed_at ON shifts', () => post(base + '/close', counts, 500));
    const closed = (await post(base + '/close', counts)).shift;
    assert.deepEqual(
      [
        closed.expected_cash,
        closed.counted_cash,
        closed.difference,
        closed.card_difference,
        closed.other_difference,
      ],
      [97.51, 97, -0.51, 0.01, 0]
    );
    await post(base + '/close', counts, 400);
    await add({ type: 'in', amount: 1, reason: 'Late' }, 400);
    await put(move(milk), { amount: 1, reason: 'Late' }, 400);

    // Payment totals entered at the end of the shift are written with the closing, or not at all.
    await put('settings', { shift_payments: '1' });
    const second = (await post('shifts/open', {})).shift;
    await post('orders', { items: lines(1), pay: { method: 'shift' } });
    const tenders = { cash: 20, card: 3, [wallet]: 0 };
    const close = (status) => post('shifts/' + second.id + '/close', { shift_tenders: tenders }, status);
    await db.abortAt('INSERT ON shift_tenders', () => close(500));
    await db.abortAt('UPDATE OF closed_at ON shifts', () => close(500));
    assert.equal(db.rows('SELECT * FROM shift_tenders').length, 0);
    const reconciled = (await close()).shift;
    assert.deepEqual(
      [reconciled.payment_difference, reconciled.totals.cash, reconciled.totals.card],
      [0, 20, 3]
    );
    assert.deepEqual(
      db
        .rows('SELECT method, amount, fee FROM shift_tenders ORDER BY method')
        .map((r) => [r.method, r.amount, r.fee]),
      [
        ['card', 3, 0.06],
        ['cash', 20, 0],
        [wallet, 0, 0],
      ]
    );
    await close(400);
    const history = await get('shifts');
    assert.ok(history.some((s) => s.id === shift.id) && history.some((s) => s.id === second.id));
  } finally {
    db.close();
  }
});

test('Concurrent payment, settlement, refund, cash and closing requests apply once', async (t) => {
  const { shop, post, get, lines, shift, current } = await setup(t);
  const db = openFixture(shop);
  const race = async (n, send) => {
    const results = await Promise.all(Array.from({ length: n }, send));
    return results;
  };
  try {
    const raw = async (method, url, body) => {
      const res = await fetch('http://127.0.0.1:' + shop.port + '/api/' + url, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + shop.token() },
        body: JSON.stringify(body),
      });
      return res.status;
    };
    const statuses = (list) => list.filter((s) => s === 200).length;
    const single = await post('orders', { items: lines(2) });
    const payOnce = await race(6, () => raw('POST', 'orders/' + single.id + '/pay', { method: 'cash' }));
    assert.equal(statuses(payOnce), 1);
    assert.equal(db.rows('SELECT * FROM order_payments WHERE order_id = ?', single.id).length, 1);

    const shared = await post('orders', { items: lines(2) });
    const parts = await race(4, () =>
      raw('POST', 'orders/' + shared.id + '/pay', { parts: [{ method: 'cash', amount: 20 }] })
    );
    assert.equal(statuses(parts), 2);
    const sharedNow = await get('orders/' + shared.id);
    assert.deepEqual([sharedNow.paid_so_far, sharedNow.owed, sharedNow.payment_status], [40, 6, 'unpaid']);

    const tab = await post('accounts', { name: 'Shared tab' });
    const a = await post('orders', { items: lines(2), account_id: tab.id });
    const b = await post('orders', { items: lines(1), account_id: tab.id });
    const ids = await race(3, () =>
      raw('POST', 'accounts/' + tab.id + '/settle', { order_ids: [a.id], method: 'cash' })
    );
    assert.equal(statuses(ids), 1);
    // Amount payments carry no request key: each one received is a separate payment, never more than is owed.
    const amounts = await race(3, () =>
      raw('POST', 'accounts/' + tab.id + '/settle', { amount: 10, method: 'cash' })
    );
    assert.equal(statuses(amounts), 2);
    assert.equal((await get('accounts')).find((x) => x.id === tab.id).balance, 3);
    assert.equal(db.one('SELECT SUM(amount) s FROM order_payments WHERE order_id = ?', b.id).s, 20);

    const [table] = await get('tables');
    const t1 = await post('orders', { items: lines(1), table_id: table.id });
    const detail = await get('tables/' + table.id);
    const seen = Object.fromEntries(detail.orders.map((o) => [o.id, { rev: o.rev, total: o.total }]));
    const tablePay = await race(3, () =>
      raw('POST', 'tables/' + table.id + '/pay', { method: 'cash', seen })
    );
    assert.equal(statuses(tablePay), 1);
    assert.equal(db.rows('SELECT * FROM order_payments WHERE order_id = ?', t1.id).length, 1);

    const refunds = await race(3, () =>
      raw('POST', 'orders/' + single.id + '/cancel', { mode: 'return', reason: 'race' })
    );
    assert.equal(statuses(refunds), 1);
    assert.equal(db.one('SELECT COUNT(*) n FROM sale_changes WHERE order_id = ?', single.id).n, 1);

    const moves = await race(5, () =>
      raw('POST', 'shifts/' + shift.id + '/movement', { type: 'out', amount: 1.11, reason: 'Change' })
    );
    assert.equal(statuses(moves), 5);
    const before = await current();
    assert.equal(before.cash_out, 5.55);
    const closes = await race(3, () =>
      raw('POST', 'shifts/' + shift.id + '/close', { counted_cash: before.expected_now })
    );
    assert.equal(statuses(closes), 1);
    const closed = db.one(
      'SELECT expected_cash, counted_cash, difference FROM shifts WHERE id = ?',
      shift.id
    );
    assert.deepEqual(
      [closed.expected_cash, closed.counted_cash, closed.difference],
      [before.expected_now, before.expected_now, 0]
    );
    db.integrity();
  } finally {
    db.close();
  }
});

test('A payment, a tab settlement and a closing stopped mid-write leave no partial records and retry once', async (t) => {
  const { shop, post, get, lines, shift } = await setup(t);
  const db = openFixture(shop);
  const probe = () =>
    Promise.race([
      fetch('http://127.0.0.1:' + shop.port + '/api/public/info').then(
        () => 'answered',
        () => 'failed'
      ),
      delay(400).then(() => 'busy'),
    ]);
  async function interrupt(event, url, body) {
    const stopSlow = db.slowAt(event);
    const before = db.state(['inject_slow']);
    const pending = fetch('http://127.0.0.1:' + shop.port + '/api/' + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + shop.token() },
      body: JSON.stringify(body),
    }).then(
      (res) => res.status,
      (error) => error
    );
    await delay(500);
    assert.equal(await probe(), 'busy', 'the server is inside the write');
    await shop.stop();
    assert.ok((await pending) instanceof Error);
    stopSlow();
    assert.deepEqual(db.state(), before, event);
    db.integrity();
    await shop.start();
  }
  try {
    const order = await post('orders', { items: lines(2) });
    await interrupt('INSERT ON order_payments', 'orders/' + order.id + '/pay', { method: 'cash' });
    assert.equal((await post('orders/' + order.id + '/pay', { method: 'cash' })).paid_total, 46);
    await post('orders/' + order.id + '/pay', { method: 'cash' }, 400);
    assert.equal(db.rows('SELECT * FROM order_payments WHERE order_id = ?', order.id).length, 1);

    const tab = await post('accounts', { name: 'Interrupted' });
    const first = await post('orders', { items: lines(1), account_id: tab.id });
    const second = await post('orders', { items: lines(1), account_id: tab.id });
    await interrupt('UPDATE OF payment_status ON orders', 'accounts/' + tab.id + '/settle', {
      amount: 30,
      method: 'cash',
    });
    assert.equal((await get('accounts')).find((a) => a.id === tab.id).balance, 46);
    const paid = await post('accounts/' + tab.id + '/settle', { amount: 30, method: 'cash' });
    assert.deepEqual([paid.paid, paid.total, paid.owed], [[first.id], 30, 16]);
    assert.equal(db.one('SELECT SUM(amount) s FROM order_payments WHERE order_id = ?', second.id).s, 7);

    await interrupt('UPDATE OF closed_at ON shifts', 'shifts/' + shift.id + '/close', { counted_cash: 76 });
    assert.equal((await get('shifts/current')).shift.id, shift.id);
    const closed = (await post('shifts/' + shift.id + '/close', { counted_cash: 76 })).shift;
    assert.deepEqual([closed.expected_cash, closed.difference], [76, 0]);
  } finally {
    db.close();
  }
});

test('Payments across shift changes and an overnight shift keep each drawer and the closed history', async (t) => {
  const { shop, post, put, get, lines, shift, current } = await setup(t);
  const db = openFixture(shop);
  try {
    const kept = await post('orders', { items: lines(2), pay: { parts: [{ method: 'cash', amount: 6 }] } });
    const sold = await post('orders', { items: lines(1), pay: { method: 'card' } });
    const returned = await post('orders', { items: lines(0, 1), pay: { method: 'cash' } });
    const first = await current();
    assert.deepEqual(
      [first.totals.revenue, first.totals.cash, first.totals.card, first.totals.parts_open],
      [34.67, 17.67, 23, 6]
    );
    const closed = (await post('shifts/' + shift.id + '/close', { counted_cash: 17.7, counted_card: 23 }))
      .shift;
    assert.deepEqual([closed.expected_cash, closed.difference, closed.card_difference], [17.67, 0.03, 0]);
    const history = (await get('shifts/' + shift.id)).totals;
    assert.deepEqual([history.revenue, history.cash, history.parts_open], [34.67, 17.67, 6]);

    const next = (await post('shifts/open', {})).shift;
    // Overnight: the till was opened before midnight and is still open.
    db.db
      .prepare("UPDATE shifts SET opened_at = datetime('now', '-1 day', '-2 hours') WHERE id = ?")
      .run(next.id);
    const overnight = await get('shifts/current');
    assert.equal(overnight.shift.stale, true);
    const finished = await post('orders/' + kept.id + '/pay', { method: 'cash' });
    assert.deepEqual(
      [finished.payment_status, finished.shift_id, finished.paid_total],
      ['paid', next.id, 46]
    );
    await put('settings', { card_fee: '3' });
    await post('orders/' + returned.id + '/cancel', { mode: 'return', reason: 'Late return' });
    const later = await current();
    assert.deepEqual(
      [later.totals.revenue, later.totals.cash, later.cash_out, later.expected_now],
      [46, 40, 11.67, 28.33]
    );
    assert.ok(later.hours >= 26);
    const old = await get('shifts/' + shift.id);
    // Stored counts stay fixed. Recomputed totals leave out the order refunded later, as they always have.
    assert.deepEqual([old.expected_cash, old.counted_cash, old.difference], [17.67, 17.7, 0.03]);
    assert.deepEqual(
      [old.totals.revenue, old.totals.cash, old.totals.card, old.totals.parts_open],
      [23, 6, 23, 0]
    );
    assert.equal(db.one('SELECT fee_rate FROM order_payments WHERE order_id = ?', sold.id).fee_rate, 2);
    const reconciled = (await post('shifts/' + next.id + '/close', { counted_cash: 28.33 })).shift;
    assert.equal(reconciled.difference, 0);
    const list = await get('shifts');
    assert.deepEqual(
      list
        .filter((s) => [shift.id, next.id].includes(s.id))
        .map((s) => [s.id, s.expected_cash, s.counted_cash, s.difference])
        .sort((x, y) => x[0] - y[0]),
      [
        [shift.id, 17.67, 17.7, 0.03],
        [next.id, 28.33, 28.33, 0],
      ]
    );
    const card = await get('reports/payments?method=card');
    assert.deepEqual([card.totals.amount, card.totals.fees], [23, 0.46]);
  } finally {
    db.close();
  }
});

test('Refund approval, payment roles, audit records and blind counts follow existing permissions', async (t) => {
  const { shop, post, get, put, call, lines, shift, signIn } = await setup(t);
  const db = openFixture(shop);
  try {
    const owner = (await get('me')).user;
    const staff = await signIn('cashier', 'Till');
    await put('settings', { waiters_on: '1' });
    const waiter = (await signIn('waiter', 'Server')).headers;
    const sale = await post('orders', { items: lines(2), pay: { method: 'cash' } }, 200, staff.headers);
    assert.equal(sale.cashier_id, staff.id);
    const unpaid = await post('orders', { items: lines(1) }, 200, staff.headers);
    await post('orders/' + unpaid.id + '/pay', { method: 'cash' }, 403, waiter);
    await post('shifts/' + shift.id + '/close', {}, 403, waiter);
    await post('drawer/open', {}, 403, waiter);
    await put('settings', { payment_method: { add: 'Cheque' } }, 403, staff.headers);
    const cancel = (body, status) => post('orders/' + sale.id + '/cancel', body, status, staff.headers);
    await cancel({ mode: 'return', reason: 'Cold' }, 403);
    const wrong = String(randomInt(100000, 1000000));
    await cancel({ mode: 'return', reason: 'Cold', approver_id: owner.id, approver_pin: wrong }, 401);
    // The failed attempt counts towards the lockout. Before the AUD-001 fix in Phase 8 its login-log row was
    // written inside the refused return and rolled back with it; it is now kept, without the password.
    const refused = db.rows("SELECT * FROM login_log WHERE action = 'approve return'");
    assert.deepEqual(
      refused.map((r) => [r.user_name, r.success, r.reason]),
      [[owner.name, 0, 'Wrong password']]
    );
    assert.ok(!JSON.stringify(refused).includes(wrong));
    const approved = await cancel({
      mode: 'return',
      reason: 'Cold',
      approver_id: owner.id,
      approver_pin: '1234',
    });
    assert.equal(approved.refunded_by, 'Till (approved by ' + owner.name + ')');
    assert.equal(approved.refund_note, 'Cold');
    const audit = db.rows(
      'SELECT action, actor, before_value, after_value, detail FROM sale_changes WHERE order_id = ?',
      sale.id
    );
    assert.deepEqual(
      audit.map((r) => [r.action, r.actor, r.before_value, r.after_value, r.detail]),
      [['refund', 'Till', 46, 0, 'Cold']]
    );
    const ok = db.rows("SELECT user_name, success FROM login_log WHERE action = 'approve return'");
    assert.deepEqual(
      ok.map((r) => [r.user_name, r.success]),
      [
        [owner.name, 0],
        [owner.name, 1],
      ]
    );

    const blind = (await call('GET', 'shifts/current', undefined, 200, staff.headers)).shift;
    assert.equal(blind.blind, true);
    assert.equal(blind.expected_now, undefined);
    assert.deepEqual(Object.keys(blind.totals).sort(), ['moves', 'orders', 'refunds']);
    await call('GET', 'shifts', undefined, 403, staff.headers);
    const closed = (await post('shifts/' + shift.id + '/close', { counted_cash: 0 }, 200, staff.headers))
      .shift;
    assert.equal(closed.closed_by, staff.id);
    assert.equal(closed.expected_cash, undefined, 'a blind count is not told the expected cash');
    const other = (await signIn('cashier', 'Other till')).headers;
    await call('GET', 'shifts/' + shift.id, undefined, 403, other);
    const stored = db.one(
      'SELECT expected_cash, counted_cash, difference FROM shifts WHERE id = ?',
      shift.id
    );
    assert.deepEqual([stored.expected_cash, stored.counted_cash, stored.difference], [0, 0, 0]);
  } finally {
    db.close();
  }
});

test('Owner alerts follow committed payments, refunds, cash moves and closings once, and the till works offline', async (t) => {
  const { shop, post, put, get, lines, wallet } = await setup(t, { telegram: true, open: false });
  const db = openFixture(shop);
  const restart = () => withPreload(telegramPreload, () => shop.start());
  try {
    await put('whatsapp', {
      telegram_token: String(randomInt(100000, 1000000)) + ':TEST',
      telegram_chat: '111',
      important: true,
      commands: false,
      low_stock: false,
      shift_pdf: false,
    });
    const { shift } = await post('shifts/open', {});
    await post('shifts/' + shift.id + '/movement', { type: 'out', amount: 12.5, reason: 'Ice' });
    const tab = await post('accounts', { name: 'Neighbour' });
    await post('orders', { items: lines(1), account_id: tab.id });
    await post('orders', { items: lines(0, 1), account_id: tab.id });
    await post('accounts/' + tab.id + '/settle', { amount: 30, method: wallet });
    const sale = await post('orders', { items: lines(1), pay: { method: 'cash' } });
    await post('orders/' + sale.id + '/cancel', { mode: 'return', reason: 'Wrong milk' });
    let sent = await settle(db, 6);
    assert.equal(sent.length, 6);
    const phrases = [
      'بدأت الوردية',
      'سحب كاش',
      'على حساب Neighbour',
      'على حساب Neighbour',
      'Neighbour دفع',
      'Wrong milk',
    ];
    for (const [index, phrase] of phrases.entries())
      assert.ok(sent[index].includes(phrase), phrase + ' ' + sent[index]);
    assert.ok(
      sent[1].includes('12.50') && sent[4].includes('Wallet Pay') && sent[4].includes('4.67'),
      sent[4]
    );
    assert.ok(sent[5].includes('مرتجع') && sent[5].includes('23.00'), sent[5]);

    // A rejected change sends nothing.
    await db.abortAt('INSERT ON shift_moves', () =>
      post('shifts/' + shift.id + '/movement', { type: 'in', amount: 5, reason: 'Float' }, 500)
    );
    await db.abortAt('UPDATE OF closed_at ON shifts', () =>
      post('shifts/' + shift.id + '/close', { counted_cash: 0 }, 500)
    );
    assert.equal((await settle(db, 6)).length, 6);

    // The till keeps taking payments while the owners cannot be reached, and after a restart.
    await put('whatsapp', { telegram_chat: '222' });
    const open = await post('orders', { items: lines(1) });
    const pay = 'orders/' + open.id + '/pay';
    await shop.stop();
    await assert.rejects(post(pay, { method: 'cash' }), /fetch failed/);
    await restart();
    assert.equal((await post(pay, { method: 'cash' })).payment_status, 'paid');
    await post(pay, { method: 'cash' }, 400);
    await post('orders/' + open.id + '/cancel', { mode: 'return', reason: 'Offline' });
    await put('whatsapp', { telegram_chat: '111' });
    await post('shifts/' + shift.id + '/close', { counted_cash: -1.5 }, 400);
    const final = (await post('shifts/' + shift.id + '/close', { counted_cash: 0 })).shift;
    assert.equal(final.difference, 12.5);
    sent = await settle(db, 8);
    const failed = db.rows("SELECT text FROM notifications WHERE kind='important' AND ok = 0");
    assert.deepEqual(
      failed.map((n) => n.text.includes('Offline')),
      [true]
    );
    assert.equal(sent.length, 8);
    assert.ok(sent[7].includes('زيادة') && sent[7].includes('الكاش'), sent[7]);
  } finally {
    db.close();
  }
});
