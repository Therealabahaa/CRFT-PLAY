'use strict';
// Local-only fault and concurrency tests. Never supply an installed shop directory.
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { randomInt, createHash } = require('node:crypto');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const cafe = require('./test-cafe');

function openFixture(shop) {
  const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
  const rows = (sql) => db.prepare(sql).all();
  const state = () =>
    Object.fromEntries(
      rows("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").map(({ name }) => [
        name,
        createHash('sha256')
          .update(JSON.stringify(rows('SELECT * FROM "' + name.replaceAll('"', '""') + '"')))
          .digest('hex'),
      ])
    );
  // Trigger only inside this test database. An abort at the final write must undo earlier statements too.
  async function abortAt(event, attempt) {
    db.exec(
      'CREATE TRIGGER inject_order_fault BEFORE ' +
        event +
        " BEGIN SELECT RAISE(ABORT,'injected order test fault'); END"
    );
    try {
      const before = state();
      assert.equal((await attempt()).error, 'Server error');
      assert.deepEqual(state(), before, event);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      db.exec('DROP TRIGGER inject_order_fault');
    }
  }
  return { rows, abortAt, state, close: () => db.close() };
}
async function setup(t) {
  const shop = await cafe(t);
  const post = (path, body, status, headers) => shop.request('POST', '/api/' + path, body, status, headers);
  const put = (path, body, status) => shop.request('PUT', '/api/' + path, body, status);
  const get = (path) => shop.request('GET', '/api/' + path);
  await put('settings', { language: 'en', auto_print: '1', weight_sales: '1', own_delivery_on: '1' });
  const { shift } = await post('shifts/open', {});
  const ing = await post('ingredients', { name: 'Beans', unit: 'g', stock: 1000, cost: 0.25 });
  const item = await post('items', {
    name: 'Test Latte',
    price: 20,
    options: [{ name: 'Extra', price: 3, ingredient_id: ing.id, qty: 1 }],
  });
  await put('items/' + item.id + '/recipe', { mode: 'recipe', lines: [{ ingredient_id: ing.id, qty: 4 }] });
  const lines = (qty) => [{ item_id: item.id, qty, options: ['Extra', 'Extra'] }];
  const stock = async () => (await get('ingredients')).find((g) => g.id === ing.id).stock;
  return { shop, post, put, get, shift, ing, item, lines, stock };
}
const remote = { 'x-crft-remote-link': '1' };
const pay = { method: 'cash' };
test('Injected order, payment, inventory and print failures roll back complete records', async (t) => {
  const { shop, post, put, get, lines, stock } = await setup(t);
  const db = openFixture(shop);
  try {
    const sale = { client_ref: 'atomic-post', items: lines(2), pay };
    const create = () => post('orders', sale, 500, remote);
    for (const event of ['INSERT ON inventory_log', 'INSERT ON order_payments', 'INSERT ON order_print_jobs'])
      await db.abortAt(event, create);
    const order = await post('orders', sale, 200, remote);
    assert.equal(order.paid_total, 46);
    assert.equal(await stock(), 990);
    const url = 'orders/' + order.id;
    const copies = () => db.rows('SELECT copy,html FROM order_print_jobs ORDER BY id');
    assert.equal(copies().length, 2);
    assert.ok(copies().every((row) => row.html.includes('Test Latte')));
    const abortPrint = (attempt) => db.abortAt('INSERT ON order_print_jobs', attempt);
    await abortPrint(() => put(url + '/items', { items: lines(1) }, 500));
    await abortPrint(() => post(url + '/cancel', { mode: 'mistake', reason: 'rollback' }, 500));
    await abortPrint(() =>
      post(url + '/remake', { reason: 'spilled', lines: [{ order_item_id: order.items[0].id, qty: 1 }] }, 500)
    );
    assert.equal((await get(url)).paid_total, 46);
    const delivered = {
      type: 'delivery',
      delivery: { name: 'Test', phone: '01000000000', address: 'Test street', fee: 5 },
      items: lines(1),
    };
    await db.abortAt('INSERT ON dispatches', () => post('orders', delivered, 500));
    const open = await post('orders', delivered);
    await post('orders/' + open.id + '/prep', { prep: 'ready' });
    await db.abortAt('UPDATE OF prep ON orders', () => post('dispatch/' + open.id, { action: 'send' }, 500));
    assert.equal((await get('orders/' + open.id)).delivery.stage, 'kitchen');
  } finally {
    db.close();
  }
});

test('Concurrent duplicates, partial collection and reconnect after a restart', async (t) => {
  const { shop, post, get, stock, lines } = await setup(t);
  const sale = { items: lines(2), client_ref: 'retry-one', pay };
  const results = await Promise.all(Array.from({ length: 8 }, () => post('orders', sale, 200, remote)));
  const id = results[0].id;
  assert.ok(results.every((o) => o.id === id));
  assert.equal(await stock(), 990);
  const check = openFixture(shop);
  try {
    assert.equal(check.rows('SELECT * FROM order_payments').length, 1);
    assert.equal(check.rows('SELECT * FROM order_print_jobs').length, 2);
  } finally {
    check.close();
  }
  const basket = {
    items: lines(2),
    client_ref: 'active-restart',
    pay: { parts: [{ amount: 6, method: 'cash' }] },
  };
  const open = await post('orders', basket);
  assert.equal(open.owed, 40);
  const url = 'orders/' + open.id;
  await shop.stop();
  await assert.rejects(get(url), /fetch failed/);
  await shop.start();
  assert.deepEqual(await get(url), await post('orders', basket).then(({ warnings, ...order }) => order));
  assert.equal((await post('orders', sale)).id, id);
  assert.equal(await stock(), 980);
  const payAgain = async () => {
    const res = await fetch('http://127.0.0.1:' + shop.port + '/api/' + url + '/pay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + shop.token() },
      body: JSON.stringify({ method: 'cash', expected_owed: 40 }),
    });
    return res.status;
  };
  const statuses = await Promise.all([payAgain(), payAgain()]);
  assert.equal(statuses.filter((status) => status === 200).length, 1);
  assert.ok(statuses.some((status) => status === 400 || status === 409));
  const final = await get(url);
  assert.deepEqual(
    final.payments.map((p) => p.amount),
    [6, 40]
  );
  assert.equal((await get('reports/overview')).current.paid, 92);
  assert.equal(await stock(), 980);
});

test('Waiter attribution survives a table move and an explicitly authorized shift handoff', async (t) => {
  const { shop, post, put, get, lines, shift, stock } = await setup(t);
  await put('settings', { tables_on: '1', waiters_on: '1' });
  await post('tables/bulk', { prefix: 'Terrace', count: 2 });
  const [one, two] = await get('tables');
  async function signIn(role) {
    const pin = String(randomInt(100000, 1000000));
    const { id } = await post('users', { role, name: role, pin });
    const { token } = await post('login', { user_id: id, pin });
    return { id, headers: { Authorization: 'Bearer ' + token } };
  }
  const waiter = await signIn('waiter');
  const initial = await post(
    'orders',
    { items: lines(1), table_id: one.id, pay, discount_value: 2 },
    200,
    waiter.headers
  );
  assert.equal(initial.payment_status, 'unpaid');
  assert.equal(initial.discount, 0);
  const move = 'tables/' + one.id + '/move';
  await post(move, { to: two.id }, 403, waiter.headers);
  assert.equal((await post(move, { to: two.id })).moved, 1);
  const close = 'shifts/' + shift.id + '/close';
  await post(close, {}, 409);
  await post(close, { move_tables: true });
  const cashier = await signIn('cashier');
  const current =
    (await get('shifts/current')).shift || (await post('shifts/open', {}, 200, cashier.headers)).shift;
  assert.notEqual(current.id, shift.id);
  await post('tables/' + two.id + '/pay', pay, 200, cashier.headers);
  const order = await get('orders/' + initial.id);
  assert.equal(order.user_id, waiter.id);
  assert.equal(order.cashier_id, cashier.id);
  assert.equal(order.shift_id, current.id);
  assert.equal(order.paid_total, 23);
  assert.equal(await stock(), 995);
});

test('Paid changes, cancellations and remakes queue real documents and simulated owner alerts', async (t) => {
  const previous = process.env.NODE_OPTIONS;
  const preload = path.join(__dirname, 'fixtures/order-offline.js');
  let fixture;
  try {
    process.env.NODE_OPTIONS = '--require "' + preload.replaceAll('\\', '/') + '"';
    fixture = await setup(t);
  } finally {
    if (previous === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previous;
  }
  const { shop, post, put, get, lines, stock } = fixture;
  await put('whatsapp', {
    telegram_token: String(randomInt(100000, 1000000)) + ':TEST',
    telegram_chat: '111',
    important: true,
    commands: false,
    low_stock: false,
  });
  const sale = await post('orders', { type: 'dine_in', items: lines(2), pay });
  const url = 'orders/' + sale.id;
  assert.equal(sale.type, 'dine_in');
  const edit = await put(url + '/items', { items: lines(1) });
  assert.equal(edit.difference, -23);
  assert.equal(edit.paid_total, 23);
  assert.ok(edit.edit_log);
  assert.equal(await stock(), 995);
  const remake = await post(url + '/remake', {
    reason: 'spilled',
    lines: [{ order_item_id: edit.items[0].id, qty: 1 }],
  });
  assert.equal(await stock(), 990);
  const cancelled = await post(url + '/cancel', { mode: 'mistake', reason: 'Test cancel' });
  assert.equal(cancelled.payment_status, 'voided');
  assert.equal(await stock(), 995);
  await post(url + '/cancel', { mode: 'mistake' }, 400);
  const db = openFixture(shop);
  try {
    const jobs = db.rows('SELECT id,copy,html FROM order_print_jobs WHERE change_slip=1 ORDER BY id');
    for (const result of [edit, remake, cancelled]) {
      const batch = jobs.filter((job) => result.print_jobs.includes(job.id));
      assert.ok(batch.some((job) => job.copy === 'customer'));
      assert.ok(batch.some((job) => job.copy !== 'customer'));
      assert.ok(batch.every((job) => job.html.includes('Test Latte')));
    }
    const sent = () =>
      db
        .rows("SELECT text FROM notifications WHERE ok=1 AND kind='important' ORDER BY id")
        .map((n) => n.text);
    for (let n = 0; n < 80 && sent().length < 3; n++) await delay(100);
    assert.equal(sent().length, 3);
    for (const [index, phrase] of ['تعديل طلب', 'إعادة تحضير', 'إلغاء طلب'].entries()) {
      assert.ok(sent()[index].includes(phrase));
      assert.ok(sent()[index].includes('#' + sale.number));
    }
    assert.equal((await get('reports/overview')).current.sales, 0);
  } finally {
    db.close();
  }
});

test('Weighted takeaway, unpaid edit and historical sale costs', async (t) => {
  const { post, put, get, stock, ing } = await setup(t);
  const weighted = await post('items', { name: 'Ground', price: 200, by_weight: true });
  const recipe = (qty) =>
    put('items/' + weighted.id + '/recipe', { mode: 'recipe', lines: [{ ingredient_id: ing.id, qty }] });
  await recipe(1000);
  const items = (grams) => [{ item_id: weighted.id, grams, qty: 1 }];
  await put('settings', { tax_rate: '15', tax_inclusive: '0' });
  const open = await post('orders', { type: 'takeaway', items: items(75) });
  assert.equal(open.type, 'takeaway');
  const edited = await put('orders/' + open.id + '/items', {
    items: items(125),
    discount_type: 'percent',
    discount_value: 10,
  });
  assert.equal(edited.total, 25.88);
  assert.equal(await stock(), 875);
  const paid = await post('orders/' + open.id + '/pay', pay);
  assert.equal(paid.paid_total, 25.88);
  await recipe(500);
  const report = await get('reports/overview');
  assert.equal(report.current.cogs, 31.25);
  assert.equal(report.current.tax, 3.38);
});
