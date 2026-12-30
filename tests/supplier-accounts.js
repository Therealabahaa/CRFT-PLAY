'use strict';

// Inventory → Suppliers: an account for each supplier. A delivery names one of them, and the account adds up what came, what was paid and what
// is owed. Names that were typed on deliveries before there were accounts get one by themselves.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { DatabaseSync } = require('node:sqlite'),
  cafe = require('./test-cafe');
const today = new Date().toLocaleDateString('sv');

async function setup(t) {
  const shop = await cafe(t);
  const call = (method, url, body, status) => shop.request(method, '/api/' + url, body, status);
  await call('PUT', 'settings', { language: 'en', auto_print: '0' });
  await call('PUT', 'settings', { payment_method: { add: 'InstaPay' } });
  const item = async (name, unit = 'g') =>
    (await call('POST', 'ingredients', { name, unit, cost: 0, stock: 0 })).id;
  const beans = await item('Beans'),
    milk = await item('Milk', 'ml');
  const line = (ingredient_id, qty, total_cost) => ({
    ingredient_id,
    purchase_qty: qty,
    size: 1000,
    total_cost,
  });
  const receive = async (supplier, lines, more = {}, status) =>
    (await call('POST', 'purchases', { supplier, pay_method: 'cash', lines, ...more }, status)).id;
  const add = (name, more = {}, status) => call('POST', 'suppliers', { name, ...more }, status);
  const list = () => call('GET', 'suppliers');
  const account = (id, query = '') => call('GET', 'suppliers/' + id + query);
  const file = (work) => {
    const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  // what was done so far happened an hour before what comes next
  const later = () =>
    file((db) => {
      for (const table of ['purchases', 'expenses'])
        db.exec(`UPDATE ${table} SET created_at = datetime(created_at, '-1 hour')`);
    });
  return { shop, call, item, beans, milk, line, receive, add, list, account, file, later };
}
const pick = (o, ...keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

test('a delivery names a supplier that has an account, paid now or later', async (t) => {
  const { call, beans, line, receive, add, list } = await setup(t);
  const lines = [line(beans, 1, 100)];
  for (const more of [{}, { on_account: true }]) {
    await call('POST', 'purchases', { supplier: 'Nile', pay_method: 'cash', lines, ...more }, 400);
    assert.match(
      (await call('POST', 'purchases', { supplier: 'Nile', lines, ...more }, 400)).error,
      /no supplier account called “Nile”/
    );
  }
  assert.equal((await call('GET', 'purchases')).purchases.length, 0); // nothing went in
  assert.equal((await call('GET', 'ingredients')).find((g) => g.id === beans).stock, 0);
  await receive('', lines, { on_account: true }, 400); // somebody is owed
  await receive('', lines); // paid, and nobody is named

  const nile = await add('  Nile Roastery ', { phone: '0100 123', note: 'Closed on Friday' });
  assert.deepEqual(nile, {
    id: nile.id,
    name: 'Nile Roastery',
    phone: '0100 123',
    note: 'Closed on Friday',
    active: true,
  });
  await receive('nile roastery', lines, { on_account: true }); // as the account spells it
  assert.deepEqual(
    (await call('GET', 'purchases')).purchases.map((p) => p.supplier),
    ['Nile Roastery', '']
  );
  // the same rule for a new ingredient that was bought now, and for a delivery that is corrected
  const bought = (supplier) => ({
    name: 'Cups ' + supplier,
    unit: 'pcs',
    cost: 2,
    stock: 50,
    bought: { on_account: true, supplier },
  });
  await call('POST', 'ingredients', bought('Paper house'), 400);
  assert.ok(!(await call('GET', 'ingredients')).some((g) => /^Cups/.test(g.name)));
  await call('POST', 'ingredients', bought('Nile Roastery'));
  const [last] = (await call('GET', 'purchases')).purchases,
    d = await call('GET', 'purchases/' + last.id);
  const correct = (supplier, status) =>
    call(
      'PUT',
      'purchases/' + last.id,
      {
        version: d.version,
        supplier,
        on_account: true,
        lines: d.lines.map((l) => ({
          ingredient_id: l.ingredient_id,
          purchase_qty: l.qty,
          size: 1,
          total_cost: l.cost,
        })),
      },
      status
    );
  await correct('Paper house', 400);
  await add('Paper house');
  await correct('Paper house');
  assert.deepEqual(
    (await list()).map((s) => pick(s, 'name', 'deliveries', 'bought', 'paid', 'owed', 'last')),
    [
      { name: 'Nile Roastery', deliveries: 1, bought: 100, paid: 0, owed: 100, last: today },
      { name: 'Paper house', deliveries: 1, bought: 100, paid: 0, owed: 100, last: today },
    ]
  );
});

test('an account shows what came, what was paid and what is owed after each', async (t) => {
  const { call, beans, milk, line, receive, add, list, account, later } = await setup(t);
  const nile = (await add('Nile')).id,
    delta = (await add('Delta')).id;
  const { shift } = await call('POST', 'shifts/open', { opening_cash: 0 });
  const first = await receive('Nile', [line(beans, 2, 600), line(milk, 10, 300)], { on_account: true });
  later();
  const second = await receive('Nile', [line(beans, 1, 330)], { on_account: true });
  await receive('Delta', [line(milk, 5, 160)], { on_account: true });
  later();
  await call('POST', 'payables/pay', {
    purchase_ids: [first, second],
    amount: 1000,
    owed: 1230,
    method: 'drawer',
  });
  later();
  const third = await receive('Nile', [line(milk, 2, 70)], { pay_method: 'bank', paid_with: 'instapay' });

  const a = await account(nile);
  assert.deepEqual(pick(a, 'deliveries', 'bought', 'paid', 'owed', 'last', 'count', 'bills'), {
    deliveries: 3,
    bought: 1300,
    paid: 1070,
    owed: 230,
    last: today,
    count: 5,
    bills: [{ id: second, owed: 230 }],
  });
  assert.deepEqual(
    a.items.map((g) => pick(g, 'name', 'qty', 'times', 'cost', 'price')),
    [
      { name: 'Beans', qty: 3000, times: 2, cost: 930, price: 0.33 },
      { name: 'Milk', qty: 12000, times: 2, cost: 370, price: 0.035 },
    ]
  );
  assert.deepEqual(
    a.entries.map((e) => [e.kind, e.amount, e.balance]),
    [
      ['payment', 70, 230], // paid when it arrived
      ['delivery', 70, 300],
      ['payment', 1000, 230], // one payment for two bills is one line
      ['delivery', 330, 1230],
      ['delivery', 900, 900],
    ]
  );
  const [bank, , drawer] = a.entries;
  assert.deepEqual(pick(bank, 'method', 'paid_with', 'bills'), {
    method: 'bank',
    paid_with: 'instapay',
    bills: [third],
  });
  assert.deepEqual(pick(drawer, 'method', 'shift_id', 'by_name', 'bills'), {
    method: 'drawer',
    shift_id: shift.id,
    by_name: 'Owner',
    bills: [first, second],
  });
  assert.deepEqual(
    a.entries.at(-1).lines.map((l) => pick(l, 'name', 'qty')),
    [
      { name: 'Beans', qty: 2000 },
      { name: 'Milk', qty: 10000 },
    ]
  );
  assert.deepEqual((await account(nile, '?limit=2')).entries, a.entries.slice(0, 2));
  assert.equal((await account(delta)).owed, 160); // the others are not mixed in

  // the list, Bills to pay and the account say the same, also after a payment is undone and a delivery is removed
  const agree = async () => {
    const all = await list(),
      { suppliers } = await call('GET', 'payables');
    for (const s of all) {
      const one = await account(s.id);
      assert.deepEqual(pick(one, 'bought', 'paid', 'owed'), pick(s, 'bought', 'paid', 'owed'));
      assert.equal(one.entries[0]?.balance ?? 0, s.owed);
      assert.equal(suppliers.find((x) => x.id === s.id)?.owed ?? 0, s.owed);
    }
    return Object.fromEntries(all.map((s) => [s.name, [s.bought, s.paid, s.owed]]));
  };
  assert.deepEqual(await agree(), { Delta: [160, 0, 160], Nile: [1300, 1070, 230] });
  const { payments } = await call('GET', 'payables');
  await call('POST', 'payables/undo', pick(payments[0], 'ids', 'amount', 'at'));
  assert.deepEqual(await agree(), { Delta: [160, 0, 160], Nile: [1300, 70, 1230] });
  const d = await call('GET', 'purchases/' + second);
  await call('POST', `purchases/${second}/remove`, { version: d.version });
  assert.deepEqual(await agree(), { Delta: [160, 0, 160], Nile: [970, 70, 900] });
});

test('an account is renamed with its deliveries, hidden when nothing is owed, deleted when it is empty', async (t) => {
  const { call, beans, line, receive, add, list, account } = await setup(t);
  const nile = (await add('Nile', { phone: '010' })).id,
    empty = (await add('Mistake')).id;
  const edit = (id, body, status) => call('PUT', 'suppliers/' + id, body, status);
  const bill = await receive('Nile', [line(beans, 1, 100)], { on_account: true });
  await add('NILE', {}, 400); // one account for a name, however it is written
  await add('', {}, 400);
  await edit(empty, { name: 'nile' }, 400);

  assert.equal((await edit(nile, { name: 'nile' })).name, 'nile'); // only the letters
  await edit(nile, { name: 'Nile Coffee', phone: '011' });
  assert.deepEqual(pick(await account(nile), 'deliveries', 'owed'), { deliveries: 1, owed: 100 });
  assert.equal((await call('GET', 'payables')).suppliers[0].supplier, 'Nile Coffee');
  await receive('Nile', [line(beans, 1, 100)], {}, 400);

  assert.match((await edit(nile, { active: false }, 400)).error, /still owe/);
  await call('POST', 'payables/pay', { purchase_ids: [bill], method: 'cash' });
  assert.deepEqual(pick(await edit(nile, { active: false }), 'name', 'phone', 'active'), {
    name: 'Nile Coffee',
    phone: '011',
    active: false,
  });
  assert.match((await add('nile coffee', {}, 400)).error, /hidden account/);
  await edit(nile, { active: true });

  assert.match((await call('DELETE', 'suppliers/' + nile, undefined, 400)).error, /Hide it instead/);
  await call('DELETE', 'suppliers/' + empty);
  await call('GET', 'suppliers/' + empty, undefined, 404);
  assert.deepEqual(
    (await list()).map((s) => s.name),
    ['Nile Coffee']
  );
});

test('names typed before there were accounts get one each, and nothing else changes', async (t) => {
  const { shop, call, beans, line, receive, add, list, account, file } = await setup(t);
  await add('X');
  for (const cost of [100, 50, 30, 20]) await receive('X', [line(beans, 1, cost)], { on_account: true });
  await receive('', [line(beans, 1, 10)]);
  await shop.stop();
  // as an older version left it: no table, the names as they were typed, and a bill marked paid with no payment written down
  file((db) => {
    db.exec(`DROP INDEX purchases_supplier; DROP TABLE suppliers;
      UPDATE purchases SET supplier = CASE id WHEN 1 THEN 'Nile' WHEN 2 THEN 'ألبان الدلتا' WHEN 3 THEN 'nile' WHEN 4 THEN 'Old one' ELSE '' END;
      UPDATE purchases SET created_at = '2026-01-0' || id || ' 08:00:00', date = '2026-01-0' || id;
      UPDATE purchases SET paid = 1, paid_at = '2026-01-09 08:00:00' WHERE id = 4`);
  });
  await shop.start();
  const found = async () =>
    (await list()).map((s) => [s.id, s.name, s.deliveries, s.bought, s.paid, s.owed, s.last]);
  const expected = [
    [1, 'Nile', 2, 130, 0, 130, '2026-01-03'],
    [3, 'Old one', 1, 20, 20, 0, '2026-01-04'],
    [2, 'ألبان الدلتا', 1, 50, 0, 50, '2026-01-02'],
  ];
  assert.deepEqual(await found(), expected);
  assert.equal(
    file((db) => db.prepare('SELECT created_at FROM suppliers WHERE id = 1').get().created_at),
    '2026-01-01 08:00:00'
  );
  assert.deepEqual(
    (await account(3)).entries.map((e) => [e.kind, e.amount, e.balance]),
    [
      ['payment', 20, 0], // written down when the app starts (backend/database/startup.js)
      ['delivery', 20, 20],
    ]
  );
  assert.equal((await call('GET', 'payables')).total, 180);
  await shop.stop();
  await shop.start(); // once
  assert.deepEqual(await found(), expected);
});

test('only who may change the inventory changes an account', async (t) => {
  const { shop, call, add } = await setup(t);
  const { id } = await add('Nile');
  const user = (await call('POST', 'users', { name: 'Mona', role: 'cashier', pin: '5678' })).id;
  const { token } = await call('POST', 'login', { user_id: user, pin: '5678' });
  const mona = (method, url, body) =>
    shop.request(method, '/api/' + url, body, 403, { Authorization: 'Bearer ' + token });
  await mona('GET', 'suppliers');
  await mona('GET', 'suppliers/' + id);
  await mona('POST', 'suppliers', { name: 'Mine' });
  await mona('PUT', 'suppliers/' + id, { name: 'Mine' });
  await mona('DELETE', 'suppliers/' + id);
});
