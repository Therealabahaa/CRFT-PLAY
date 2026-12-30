'use strict';

// A delivery typed wrong or that never arrived: removed or corrected, everything is as if it had been right from the start.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { DatabaseSync } = require('node:sqlite'),
  cafe = require('./test-cafe');
const today = new Date().toLocaleDateString('sv');
const plain = (rows) => rows.map((r) => ({ ...r }));

async function setup(t, { shift = true } = {}) {
  const shop = await cafe(t);
  const call = (method, url, body, status) => shop.request(method, '/api/' + url, body, status);
  await call('PUT', 'settings', { language: 'en', auto_print: '0' });
  await call('PUT', 'settings', { payment_method: { add: 'InstaPay' } });
  const open = shift ? (await call('POST', 'shifts/open', { opening_cash: 0 })).shift : null;
  const file = (work) => {
    const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  const read = (sql, ...args) => file((db) => plain(db.prepare(sql).all(...args)));
  // what was done so far happened an hour before what comes next
  const later = () =>
    file((db) => {
      for (const table of [
        'inventory_log',
        'purchases',
        'expenses',
        'stock_counts',
        'stock_edits',
        'shift_moves',
        'money_checks',
      ])
        db.exec(`UPDATE ${table} SET created_at = datetime(created_at, '-1 hour')`);
      db.exec(
        "UPDATE shifts SET opened_at = datetime(opened_at, '-1 hour'), closed_at = datetime(closed_at, '-1 hour')"
      );
    });
  const item = async (name, more = {}) =>
    (await call('POST', 'ingredients', { name, unit: 'g', cost: 0, stock: 0, ...more })).id;
  const line = (ingredient_id, qty, total_cost, more) => ({
    ingredient_id,
    purchase_qty: qty,
    size: 1,
    total_cost,
    ...more,
  });
  for (const name of ['Roastery', 'Bean house']) await call('POST', 'suppliers', { name });
  const receive = async (lines, more = {}) =>
    (await call('POST', 'purchases', { supplier: 'Roastery', pay_method: 'cash', lines, ...more })).id;
  const look = (id) => call('GET', 'purchases/' + id);
  const remove = async (id, more = {}, status) =>
    call('POST', `purchases/${id}/remove`, { version: (await look(id)).version, ...more }, status);
  const correct = async (id, more = {}, status) => {
    const d = await look(id),
      [paid] = d.payments;
    return call(
      'PUT',
      'purchases/' + id,
      {
        version: d.version,
        supplier: d.supplier,
        on_account: d.account,
        pay_method: paid?.method,
        paid_with: paid?.paid_with,
        lines: d.lines.map((l) => line(l.ingredient_id, l.qty, l.cost)),
        ...more,
      },
      status
    );
  };
  const g = async (id) => (await call('GET', 'ingredients')).find((x) => x.id === id);
  const money = async () => {
    const { cash, bank, suppliers_owed } = await call('GET', 'money');
    return { cash, bank, suppliers_owed };
  };
  return { shop, call, open, file, read, later, item, line, receive, look, remove, correct, g, money };
}

test('a removed delivery leaves nothing behind but a note of who removed it', async (t) => {
  const { call, read, item, line, receive, look, remove, g, money, open } = await setup(t);
  const beans = await item('Beans'),
    milk = await item('Milk', { unit: 'ml' });
  await receive([line(beans, 1000, 100)]);
  const before = await money();
  const id = await receive([line(beans, 1000, 300), line(milk, 2000, 80)], { pay_method: 'drawer' });
  assert.deepEqual([(await g(beans)).stock, (await g(beans)).cost], [2000, 0.2]);
  assert.equal((await call('GET', 'shifts/current')).shift.expected_now, -380);

  const d = await look(id);
  assert.deepEqual(
    d.stock.map((x) => [x.name, x.qty, x.stock, x.after, x.checked]),
    [
      ['Beans', 1000, 2000, 1000, false],
      ['Milk', 2000, 2000, 0, false],
    ]
  );
  assert.deepEqual(d.payments, [
    { amount: 380, method: 'drawer', paid_with: null, shift_id: open.id, closed: false, counted: false },
  ]);

  await call('POST', `purchases/${id}/remove`, {}, 409); // an old page
  await remove(id, { reason: 'Never came' });
  assert.deepEqual([(await g(beans)).stock, (await g(beans)).cost], [1000, 0.1]);
  assert.deepEqual([(await g(milk)).stock, (await g(milk)).cost], [0, 0]);
  assert.deepEqual(await money(), before);
  assert.equal((await call('GET', 'shifts/current')).shift.expected_now, 0);
  for (const table of [
    'purchases WHERE id',
    'purchase_items WHERE purchase_id',
    'inventory_log WHERE purchase_id',
    'expenses WHERE purchase_id',
  ])
    assert.equal(read(`SELECT COUNT(*) n FROM ${table} = ?`, id)[0].n, 0);
  assert.equal(read('SELECT COUNT(*) n FROM shift_moves')[0].n, 0);
  assert.deepEqual((await call('GET', 'inventory/reconcile')).drift, []);

  const list = await call('GET', `inventory/deliveries?from=${today}&to=${today}`);
  assert.deepEqual([list.count, list.bought], [1, 100]);
  assert.deepEqual(
    list.removed.map((x) => [x.id, x.supplier, x.total, x.reason, x.by_name, x.lines.length]),
    [[id, 'Roastery', 380, 'Never came', 'Owner', 2]]
  );
  // its number is not given to the next delivery
  assert.equal(await receive([line(beans, 10, 1)]), id + 1);
  await call('POST', `purchases/${id}/remove`, { version: d.version }, 404);
});

test('a corrected delivery keeps its number and day and changes its amounts, price, items, supplier and payment', async (t) => {
  const { call, read, item, line, receive, look, correct, g, money, later, open } = await setup(t);
  const beans = await item('Beans'),
    milk = await item('Milk', { unit: 'ml' }),
    sugar = await item('Sugar');
  const start = await money();
  const id = await receive([line(beans, 5000, 1000), line(milk, 1000, 40)], { pay_method: 'drawer' });
  const [first] = read('SELECT * FROM purchases WHERE id = ?', id);

  // the amount: 500, not 5000; milk was really sugar
  await correct(id, { supplier: 'Bean house', lines: [line(beans, 500, 100), line(sugar, 1000, 30)] });
  assert.deepEqual([(await g(beans)).stock, (await g(beans)).cost], [500, 0.2]);
  assert.deepEqual([(await g(milk)).stock, (await g(milk)).cost], [0, 0]);
  assert.deepEqual([(await g(sugar)).stock, (await g(sugar)).cost], [1000, 0.03]);
  const [now] = read('SELECT * FROM purchases WHERE id = ?', id);
  assert.deepEqual(
    [now.date, now.created_at, now.user_id, now.supplier, now.total_cost, now.paid],
    [first.date, first.created_at, first.user_id, 'Bean house', 130, 1]
  );
  assert.deepEqual(read('SELECT shift_id, amount, reason FROM shift_moves'), [
    { shift_id: open.id, amount: -130, reason: `Delivery #${id} · Beans, Sugar` },
  ]);
  assert.deepEqual(read('SELECT amount, method, note FROM expenses'), [
    { amount: 130, method: 'drawer', note: `Delivery #${id} · Bean house` },
  ]);
  assert.deepEqual((await call('GET', 'inventory/reconcile')).drift, []);

  // where the money came from
  await correct(id, { pay_method: 'bank', paid_with: 'instapay' });
  assert.deepEqual(await money(), { cash: start.cash, bank: start.bank - 130, suppliers_owed: 0 });
  assert.equal((await call('GET', 'shifts/current')).shift.expected_now, 0);
  await correct(id, { pay_method: 'cash', paid_with: null });
  assert.deepEqual(await money(), { cash: start.cash - 130, bank: start.bank, suppliers_owed: 0 });
  await correct(id, { on_account: true });
  assert.deepEqual(await money(), { ...start, suppliers_owed: 130 });
  await correct(id, { on_account: true, supplier: '' }, 400); // somebody has to be owed
  await correct(id, { on_account: false, pay_method: 'drawer' });
  assert.equal((await call('GET', 'shifts/current')).shift.expected_now, -130);

  await correct(id, {}, 400); // nothing changed
  await correct(id, { lines: [] }, 400);
  await call('PUT', 'purchases/' + id, { version: 'old', lines: [line(beans, 1, 1)] }, 409);

  const [row] = (await call('GET', `inventory/deliveries?from=${today}&to=${today}`)).rows;
  assert.equal(row.changes.length, 5);
  const oldest = row.changes.at(-1); // the last correction comes first
  assert.deepEqual([oldest.total, oldest.supplier, oldest.by_name], [1040, 'Roastery', 'Owner']);
  assert.ok((await look(id)).lines.length === 2);

  // a delivery from before this shift was not paid out of its drawer
  await correct(id, { pay_method: 'cash' });
  later();
  await call('POST', `shifts/${open.id}/close`, { counted_cash: 0 });
  await call('POST', 'shifts/open', { opening_cash: 0 });
  await correct(id, { pay_method: 'drawer' }, 400);
  assert.equal((await money()).suppliers_owed, 0);
});

test('a bill paid in parts: the payments stay, and go back when the delivery is removed', async (t) => {
  const { call, read, item, line, receive, look, remove, correct, money } = await setup(t);
  const beans = await item('Beans');
  const start = await money();
  const id = await receive([line(beans, 1000, 600)], { on_account: true });
  const pay = async (amount, owed) =>
    call('POST', 'payables/pay', { purchase_ids: [id], amount, owed, method: 'cash' });
  await pay(200, 600);
  await correct(id, { lines: [line(beans, 1000, 150)] }, 400); // less than what was already paid
  await correct(id, { lines: [line(beans, 800, 500)] });
  assert.equal((await look(id)).owed, 300);
  await correct(id, { lines: [line(beans, 800, 200)] }); // what was paid was all of it
  assert.equal((await look(id)).owed, 0);
  assert.deepEqual(read('SELECT note, amount FROM expenses'), [
    { note: `Delivery #${id} · Roastery (paid)`, amount: 200 },
  ]);
  await correct(id, { supplier: '', lines: [line(beans, 800, 350)] }, 400); // 150 would be owed to nobody
  await correct(id, { lines: [line(beans, 800, 350)] });
  assert.equal((await call('GET', 'payables')).total, 150);
  await pay(150, 150);
  await remove(id);
  assert.deepEqual(await money(), start);
  assert.deepEqual((await call('GET', 'payables')).payments, []);
});

test('a drawer that is counted and closed stays as it was', async (t) => {
  const { call, read, item, line, receive, look, remove, correct, money, open, later } = await setup(t);
  const beans = await item('Beans');
  const start = await money();
  const id = await receive([line(beans, 1000, 100)], { pay_method: 'drawer' }),
    other = await receive([line(beans, 1000, 60)], { pay_method: 'drawer' });
  later();
  await call('POST', `shifts/${open.id}/close`, { counted_cash: 0 });
  const closed = read('SELECT expected_cash, difference FROM shifts WHERE id = ?', open.id);
  assert.equal((await look(id)).payments[0].closed, true);
  // the amounts can be put right, what was paid can't
  await correct(id, { lines: [line(beans, 700, 100)] });
  await correct(id, { lines: [line(beans, 700, 90)] }, 400);
  await correct(id, { pay_method: 'cash' }, 400);
  const before = await money();
  await remove(id);
  // the money is with the owner again; the closed shift did not change
  assert.equal((await money()).cash, before.cash + 100);
  assert.deepEqual(read('SELECT expected_cash, difference FROM shifts WHERE id = ?', open.id), closed);
  assert.deepEqual(
    read('SELECT amount, cash_kind, expense_id IS NULL AS free FROM shift_moves ORDER BY id'),
    [
      { amount: -100, cash_kind: 'safe', free: 1 },
      { amount: -60, cash_kind: 'expense', free: 0 },
    ]
  );
  const report = await call('GET', `reports/profit?from=${today}&to=${today}`).catch(() => null);
  if (report?.current) assert.equal(report.current.manual_cash_out, 0); // not an expense
  assert.ok((await look(other)).payments[0].closed && start);
});

test('money the owner counted after the delivery stays as it was counted', async (t) => {
  const { call, item, line, receive, look, remove, correct, money, later } = await setup(t);
  const beans = await item('Beans');
  const id = await receive([line(beans, 1000, 100)]);
  later();
  await call('POST', 'money/check', { cash: 2000 });
  assert.equal((await money()).cash, 2000);
  assert.equal((await look(id)).payments[0].counted, true);
  await correct(id, { lines: [line(beans, 1000, 80)] });
  assert.equal((await money()).cash, 2000);
  await remove(id);
  assert.equal((await money()).cash, 2000);
});

// Two items live the same days, one with the mistake and then its correction, the other right from the start.
test('stock, average cost, counts and balances end as if the mistake was never made', async (t) => {
  const { call, read, item, line, receive, remove, correct, g, later } = await setup(t, { shift: false });
  let seed = 7;
  const rnd = (n) => (seed = (seed * 16807) % 2147483647) % n;
  const history = (id) =>
    read(
      `SELECT reason, change, balance_after, cost_was, CASE WHEN reason = 'purchase' THEN ROUND(unit_cost, 6) END price
      FROM inventory_log WHERE ingredient_id = ? ORDER BY created_at, id`,
      id
    );
  const counts = (id) =>
    read(
      'SELECT system_qty, counted_qty, difference FROM stock_count_items WHERE ingredient_id = ? ORDER BY id',
      id
    );
  const near = (a, b, what) =>
    assert.ok(Math.abs(a - b) < 1e-4 + Math.abs(b) * 1e-4, `${what}: ${a} and ${b}`);
  const same = (a, b, what) => {
    assert.equal(a.length, b.length, what);
    a.forEach((x, i) =>
      Object.keys(x).forEach((k) =>
        typeof x[k] === 'number' && typeof b[i][k] === 'number'
          ? near(x[k], b[i][k], `${what} ${i} ${k}`)
          : assert.equal(x[k], b[i][k], `${what} ${i} ${k}`)
      )
    );
  };
  for (let round = 0; round < 24; round++) {
    const stock = rnd(3) * 500,
      cost = (1 + rnd(9)) / 10;
    const a = await item(`A${round}`, { stock, cost }),
      b = await item(`B${round}`, { stock, cost });
    const wrongAt = rnd(4),
      right = round % 2 ? { qty: 100 + rnd(900), cost: 10 + rnd(300) } : null; // corrected to this, or removed
    let id;
    later();
    for (let step = 0; step < 6; step++) {
      if (step === wrongAt) {
        id = await receive([line(a, 100 + rnd(2000), 5 + rnd(500))]);
        if (right) await receive([line(b, right.qty, right.cost)]);
        later();
      }
      const what = rnd(5),
        n = 50 + rnd(700),
        price = 5 + rnd(200);
      if (what === 0 || what === 4) {
        await receive([line(a, n, price)]);
        await receive([line(b, n, price)]);
      } else if (what === 1)
        for (const ingredient_id of [a, b])
          await call('POST', 'inventory/waste', { ingredient_id, qty: n, category: 'spillage' });
      else if (what === 2 && step > 2)
        await call('POST', 'inventory/count', {
          category: 'counting',
          profit: !!(round % 3),
          lines: [a, b].map((ingredient_id) => ({ ingredient_id, counted: n })),
        });
      else if (what === 3 && step > 3)
        for (const x of [a, b]) await call('PUT', 'ingredients/' + x, { ...(await g(x)), cost: price / 100 });
      later();
    }
    if (right) await correct(id, { lines: [line(a, right.qty, right.cost)] });
    else await remove(id);
    const [x, y] = [await g(a), await g(b)],
      at = `round ${round}${right ? ' corrected' : ' removed'}`;
    near(x.stock, y.stock, at + ' stock');
    near(x.cost, y.cost, at + ' cost');
    same(
      history(a).filter((r) => r.change),
      history(b).filter((r) => r.change),
      at + ' history'
    );
    same(counts(a), counts(b), at + ' counts');
  }
  assert.deepEqual((await call('GET', 'inventory/reconcile')).drift, []);
});

test('a stock number that was typed again after the delivery stays as it was typed', async (t) => {
  const { call, item, line, receive, look, remove, g, later } = await setup(t, { shift: false });
  const beans = await item('Beans', { stock: 200, cost: 0.1 });
  later();
  const id = await receive([line(beans, 1000, 100)]);
  later();
  await call('POST', `ingredients/${beans}/fix-start`, { stock: 200 });
  assert.deepEqual(
    (await look(id)).stock.map((x) => [x.stock, x.after, x.checked]),
    [[200, 200, true]]
  );
  await remove(id);
  assert.equal((await g(beans)).stock, 200);
  assert.deepEqual((await call('GET', 'inventory/reconcile')).drift, []);
  const trace = (await call('GET', `inventory/trace?from=${today}&to=${today}`)).rows.find(
    (r) => r.id === beans
  );
  assert.deepEqual([trace.opening, trace.purchased, trace.closing], [200, 0, 200]);
});

test('deliveries from before the update, whose earlier cost was not kept', async (t) => {
  const { item, line, receive, remove, g, later, file } = await setup(t, { shift: false });
  const forget = () => file((db) => db.exec('UPDATE inventory_log SET cost_was = NULL'));
  const beans = await item('Beans', { stock: 1000, cost: 0.1 });
  later();
  const id = await receive([line(beans, 1000, 300)]);
  later();
  await receive([line(beans, 2000, 400)]);
  forget();
  await remove(id);
  assert.deepEqual([(await g(beans)).stock, Math.round((await g(beans)).cost * 1e4) / 1e4], [3000, 0.1667]);
  // nothing was left when it came in: the price of the time before
  const milk = await item('Milk');
  await receive([line(milk, 100, 50)]);
  later();
  const wrong = await receive([line(milk, 100, 90)]);
  file((db) =>
    db.exec(
      `UPDATE inventory_log SET balance_after = balance_after - 100 WHERE ingredient_id = ${milk} AND purchase_id = ${wrong}`
    )
  );
  forget();
  await remove(wrong);
  assert.equal((await g(milk)).cost, 0.5);
});
