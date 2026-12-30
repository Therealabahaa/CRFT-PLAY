'use strict';

// Inventory → Bills to pay: a supplier paid in parts, from the cashier's drawer, the owner or one of the lounge's payment methods.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  { DatabaseSync } = require('node:sqlite'),
  cafe = require('./test-cafe');
const today = new Date().toLocaleDateString('sv');

async function setup(t, { shift = true } = {}) {
  const shop = await cafe(t);
  const call = (method, url, body, status) => shop.request(method, '/api/' + url, body, status);
  await call('PUT', 'settings', { language: 'en', auto_print: '0' });
  await call('PUT', 'settings', { payment_method: { add: 'InstaPay' } });
  const open = shift ? (await call('POST', 'shifts/open', { opening_cash: 0 })).shift : null;
  const beans = (await call('POST', 'ingredients', { name: 'Beans', unit: 'g', cost: 0, stock: 0 })).id,
    milk = (await call('POST', 'ingredients', { name: 'Milk', unit: 'ml', cost: 0, stock: 0 })).id;
  await call('POST', 'suppliers', { name: 'Roastery' });
  const receive = async (...costs) =>
    (
      await call('POST', 'purchases', {
        supplier: 'Roastery',
        on_account: true,
        lines: costs.map((total_cost, i) => ({
          ingredient_id: [beans, milk][i],
          purchase_qty: 1,
          size: 1000,
          total_cost,
        })),
      })
    ).id;
  const owed = () => call('GET', 'payables');
  const pay = async (purchase_ids, amount, method, extra = {}, status) => {
    const bills = (await owed()).suppliers.flatMap((s) => s.bills);
    const left = bills.filter((b) => purchase_ids.includes(b.id)).reduce((a, b) => a + b.owed, 0);
    return call(
      'POST',
      'payables/pay',
      { purchase_ids, amount, owed: Math.round(left * 100) / 100, method, ...extra },
      status
    );
  };
  const read = (sql) => {
    const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
    try {
      return db.prepare(sql).all();
    } finally {
      db.close();
    }
  };
  const spent = () => read('SELECT purchase_id, amount, method, paid_with FROM expenses ORDER BY id');
  const drawer = () => read('SELECT shift_id, amount, reason FROM shift_moves ORDER BY id');
  return { shop, call, open, beans, milk, receive, owed, pay, read, spent, drawer };
}
const plain = (rows) => rows.map((r) => ({ ...r }));

test('a supplier is paid in parts, each from its own place, oldest bill first', async (t) => {
  const { call, open, receive, owed, pay, read, spent, drawer } = await setup(t);
  const a = await receive(400, 200),
    b = await receive(400),
    before = await call('GET', 'money');
  assert.equal(before.suppliers_owed, 1000);

  // 300 from the cashier's drawer
  assert.deepEqual(await pay([b, a], 300, 'drawer'), { total: 300, left: 700, suppliers: ['Roastery'] });
  assert.deepEqual(plain(drawer()), [
    { shift_id: open.id, amount: -300, reason: `Delivery #${a} · Roastery` },
  ]);
  let d = await owed();
  assert.deepEqual([d.total, d.suppliers[0].owed], [700, 700]);
  assert.deepEqual(
    d.suppliers[0].bills.map((x) => [x.id, x.total_cost, x.owed, x.payments.length]),
    [
      [a, 600, 300, 1],
      [b, 400, 400, 0],
    ]
  );
  const [first] = d.suppliers[0].bills[0].payments;
  assert.deepEqual([first.amount, first.method, first.date, first.by_name], [300, 'drawer', today, 'Owner']);
  assert.equal((await call('GET', 'shifts/current')).shift.expected_now, -300);

  // 500 by InstaPay: finishes the first bill and starts the second
  assert.equal((await pay([a, b], 500, 'instapay')).left, 200);
  d = await owed();
  assert.deepEqual(
    d.suppliers[0].bills.map((x) => [x.id, x.owed]),
    [[b, 200]]
  );
  // the rest from the owner
  assert.equal((await pay([b], 200, 'cash')).left, 0);
  d = await owed();
  assert.deepEqual([d.suppliers, d.total], [[], 0]);
  assert.deepEqual(plain(spent()), [
    { purchase_id: a, amount: 300, method: 'drawer', paid_with: null },
    { purchase_id: a, amount: 300, method: 'bank', paid_with: 'instapay' },
    { purchase_id: b, amount: 200, method: 'bank', paid_with: 'instapay' },
    { purchase_id: b, amount: 200, method: 'cash', paid_with: null },
  ]);
  assert.deepEqual(plain(read('SELECT paid, paid_at IS NOT NULL AS dated FROM purchases')), [
    { paid: 1, dated: 1 },
    { paid: 1, dated: 1 },
  ]);
  const after = await call('GET', 'money');
  assert.deepEqual(
    [after.suppliers_owed, after.cash - before.cash, after.bank - before.bank],
    [0, -500, -500],
    'the drawer and the owner are cash, InstaPay is the online balance'
  );
  const list = (await call('GET', 'expenses/month?month=' + today.slice(0, 7))).entries;
  assert.equal(list.filter((e) => e.paid_with === 'instapay' && e.kind === 'stock').length, 2);
  // each payment says what it bought and what each item cost, also when it paid a part of it
  const items = (id) => {
    const rows = list.filter((e) => e.purchase_id === id);
    assert.ok(rows.length);
    for (const e of rows) assert.deepEqual([e.items, e.items_total], [rows[0].items, rows[0].items_total]);
    return [rows[0].items, rows[0].items_total];
  };
  assert.deepEqual(items(a), [
    [
      { name: 'Beans', unit: 'g', qty: 1000, cost: 400 },
      { name: 'Milk', unit: 'ml', qty: 1000, cost: 200 },
    ],
    600,
  ]);
  assert.deepEqual(items(b), [[{ name: 'Beans', unit: 'g', qty: 1000, cost: 400 }], 400]);
  await call('POST', 'expenses', { category: 'Rent', amount: 50, method: 'cash' });
  const rent = (await call('GET', 'expenses/month?month=' + today.slice(0, 7))).entries.find(
    (e) => e.category === 'Rent'
  );
  assert.equal(rent.items, undefined, 'only a stock payment has items');
});

test('what is left of a bill shows the same in every report', async (t) => {
  const { call, receive, pay } = await setup(t);
  const a = await receive(400, 200),
    b = await receive(100),
    range = `from=${today}&to=${today}`;
  await pay([a], 300, 'cash');
  const o = await call('GET', 'reports/overview?' + range);
  assert.deepEqual(o.payables, { owed: 400, suppliers: 1, bills: 2 });
  assert.deepEqual(
    [
      o.stock_report.outstanding,
      ...['Beans', 'Milk'].map((n) => o.stock_report.items.find((i) => i.name === n).outstanding),
    ],
    [400, 300, 100],
    'each item keeps its share of what is left'
  );
  const x = await call('GET', 'reports/details?' + range);
  assert.deepEqual(
    x.deliveries.map((p) => [p.id, p.paid, p.owed]),
    [
      [a, 0, 300],
      [b, 0, 100],
    ]
  );
});

test('a payment that makes no sense is refused and nothing is written', async (t) => {
  const { call, receive, owed, pay, spent, drawer } = await setup(t, { shift: false });
  const a = await receive(600);
  const refused = async (...args) => {
    await pay(...args);
    assert.deepEqual([(await owed()).total, spent().length, drawer().length], [600, 0, 0]);
  };
  await refused([a], 600.01, 'cash', {}, 400);
  await refused([a], 0, 'cash', {}, 400);
  await refused([a], -5, 'cash', {}, 400);
  await refused([a], '', 'cash', {}, 400);
  await refused([a], 'abc', 'cash', {}, 400);
  await refused([a], 100, 'vodafone', {}, 400); // not one of this lounge's methods
  await refused([a], 100, 'nonsense', {}, 400);
  await refused([a], 100, 'drawer', {}, 400); // no shift is open
  await refused([a, 999], 100, 'cash', {}, 400);
  await refused([], 100, 'cash', {}, 400);
  await refused([a], 100, 'cash', { owed: 500 }, 409); // the page showed something else
  await refused([a], 100, 'cash', { owed: undefined }, 409);
  // switched off in Settings: not offered, not taken
  await call('PUT', 'settings', { payment_method: { id: 'instapay', active: false } });
  await refused([a], 100, 'instapay', {}, 400);
});

test('the button pressed twice, or two people paying, is one payment', async (t) => {
  const { shop, receive, owed, spent } = await setup(t);
  const a = await receive(600);
  const send = () =>
    fetch(`http://127.0.0.1:${shop.port}/api/payables/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + shop.token() },
      body: JSON.stringify({ purchase_ids: [a], amount: 100, owed: 600, method: 'cash' }),
    }).then((r) => r.status);
  assert.deepEqual((await Promise.all([send(), send(), send()])).sort(), [200, 409, 409]);
  assert.deepEqual([(await owed()).total, spent().length], [500, 1]);
});

test('odd amounts add up to the bill exactly', async (t) => {
  const { receive, owed, pay, spent } = await setup(t);
  const a = await receive(100.1, 0.2);
  for (const n of [33.43, 33.43, 33.44]) await pay([a], n, 'cash');
  assert.equal((await owed()).total, 0);
  assert.equal(Math.round(spent().reduce((s, e) => s + e.amount, 0) * 100), 10030);
});

test('a page from the version before pays what is left, in full', async (t) => {
  const { call, receive, owed, pay, spent } = await setup(t);
  const a = await receive(600);
  await pay([a], 250, 'cash');
  assert.equal((await call('POST', 'payables/pay', { purchase_ids: [a], method: 'transfer' })).total, 350);
  assert.equal((await owed()).total, 0);
  assert.deepEqual({ ...spent()[1] }, { purchase_id: a, amount: 350, method: 'bank', paid_with: null });
  await call('POST', 'payables/pay', { purchase_ids: [a] }, 400);
});

test('a delivery paid in parts is not moved to the drawer as a whole', async (t) => {
  const { call, receive, pay, drawer } = await setup(t);
  const a = await receive(600),
    b = await receive(50);
  const offered = async () =>
    (await call('GET', 'inventory/movements?type=purchase'))
      .filter((r) => r.can_drawer)
      .map((r) => r.purchase_id);
  await pay([a], 200, 'cash');
  await call('POST', `purchases/${a}/from-drawer`, {}, 400);
  await pay([a], 400, 'cash');
  await call('POST', `purchases/${a}/from-drawer`, {}, 400);
  await pay([b], 50, 'cash');
  assert.deepEqual(await offered(), [b]);
  await call('POST', `purchases/${b}/from-drawer`, {});
  assert.deepEqual(
    drawer().map((m) => m.amount),
    [-50]
  );
});

test('a payment typed wrong is undone whole: owed again, and the money back where it came from', async (t) => {
  const { call, open, receive, owed, pay, read, spent, drawer } = await setup(t);
  const a = await receive(600),
    b = await receive(400),
    before = await call('GET', 'money');
  await pay([a, b], 700, 'drawer'); // all of a and part of b
  await pay([b], 50, 'instapay');
  let d = await owed();
  assert.deepEqual(
    d.payments.map((p) => [p.amount, p.method, p.paid_with, p.bills, p.suppliers, p.shift_id, p.closed]),
    [
      [50, 'bank', 'instapay', [b], ['Roastery'], null, false],
      [700, 'drawer', null, [a, b], ['Roastery'], open.id, false],
    ],
    'one line for each payment, the last one first'
  );
  const undo = ({ ids, amount, at }, status) => call('POST', 'payables/undo', { ids, amount, at }, status);
  const [insta, big] = d.payments;
  // not the payment that was shown: nothing is touched
  await undo({ ...big, amount: 600 }, 409);
  await undo({ ...big, ids: [big.ids[0]] }, 409);
  await undo({ ...big, at: '2020-01-01 00:00:00' }, 409);
  await undo({ ids: [], amount: 0 }, 409);
  await undo({ ids: [9999], amount: 0 }, 409);
  assert.equal(spent().length, 3);

  assert.deepEqual(await undo(big), { total: 700 });
  d = await owed();
  assert.deepEqual([d.total, d.payments.length], [950, 1]);
  assert.deepEqual(
    d.suppliers[0].bills.map((x) => [x.id, x.owed]),
    [
      [a, 600],
      [b, 350],
    ]
  );
  assert.deepEqual([drawer().length, (await call('GET', 'shifts/current')).shift.expected_now], [0, 0]);
  await undo(big, 409); // pressed twice
  await undo(insta);
  assert.deepEqual([(await owed()).total, spent().length], [1000, 0]);
  const after = await call('GET', 'money');
  assert.deepEqual(
    [after.cash, after.bank, after.suppliers_owed],
    [before.cash, before.bank, before.suppliers_owed]
  );
  // and it can be paid again
  assert.equal((await pay([a, b], 1000, 'cash')).left, 0);
  assert.deepEqual(plain(read('SELECT paid FROM purchases')), [{ paid: 1 }, { paid: 1 }]);
});

test('undoing the first of two payments leaves the second one, no longer as the one that finished the bill', async (t) => {
  const { call, receive, owed, pay, read } = await setup(t);
  const a = await receive(600);
  await pay([a], 200, 'cash');
  await pay([a], 400, 'cash');
  const first = (await owed()).payments.find((p) => p.amount === 200);
  await call('POST', 'payables/undo', first);
  assert.equal((await owed()).total, 200);
  assert.deepEqual(plain(read('SELECT amount, note FROM expenses')), [
    { amount: 400, note: `Delivery #${a} · Roastery (part paid)` },
  ]);
});

test('a payment from a drawer that was counted stays, and one made on delivery is not in the list', async (t) => {
  const { call, open, beans, receive, owed, pay, spent } = await setup(t);
  const a = await receive(600);
  await pay([a], 100, 'drawer');
  await call('POST', 'purchases', {
    pay_method: 'cash',
    lines: [{ ingredient_id: beans, purchase_qty: 1, size: 1000, total_cost: 70 }],
  });
  await call('POST', `shifts/${open.id}/close`, { counted_cash: 0 });
  const { payments } = await owed();
  assert.deepEqual(
    payments.map((p) => [p.amount, p.closed]),
    [[100, true]]
  );
  await call('POST', 'payables/undo', payments[0], 400);
  const direct = read1(spent(), 70);
  assert.ok(direct);
  assert.deepEqual([(await owed()).total, spent().length], [500, 2]);
});
const read1 = (rows, amount) => rows.find((r) => r.amount === amount);

test('a payment made with the version before is undone too', async (t) => {
  const { shop, call, receive, owed, pay } = await setup(t);
  const a = await receive(600);
  await pay([a], 600, 'cash');
  const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
  db.exec('UPDATE expenses SET pay_ref = NULL');
  db.close();
  const [p] = (await owed()).payments;
  await call('POST', 'payables/undo', p);
  assert.equal((await owed()).total, 600);
});

test('a delivery paid when it arrives, an expense and a monthly bill say which payment method it was', async (t) => {
  const { call, beans, spent, drawer } = await setup(t);
  const before = await call('GET', 'money');
  const buy = (extra, status) =>
    call(
      'POST',
      'purchases',
      { lines: [{ ingredient_id: beans, purchase_qty: 1, size: 1000, total_cost: 100 }], ...extra },
      status
    );
  const stock = async () => (await call('GET', 'ingredients')).find((g) => g.id === beans).stock;
  await buy({ pay_method: 'bank', paid_with: 'instapay' });
  await buy({ pay_method: 'bank' }); // what pages from before send
  await buy({ pay_method: 'cash', paid_with: 'instapay' }); // cash is cash
  await buy({ pay_method: 'bank', paid_with: 'vodafone' }, 400); // not one of this lounge's methods
  await buy({ pay_method: 'bank', paid_with: 'cash' }, 400);
  assert.equal(await stock(), 3000, 'a refused delivery adds nothing');
  const spend = (extra, status) =>
    call('POST', 'expenses', { category: 'Rent', amount: 40, date: today, ...extra }, status);
  await spend({ method: 'bank', paid_with: 'instapay' });
  await spend({ method: 'bank' });
  await spend({ method: 'bank', paid_with: 'nonsense' }, 400);
  await call('PUT', 'settings', { monthly_expenses_on: '1' });
  await call('POST', 'expenses/rules', {
    title: 'Internet',
    category: 'Rent',
    amount: 25,
    due_day: 1,
    starts: today.slice(0, 7),
  });
  const month = () => call('GET', 'expenses/month?month=' + today.slice(0, 7));
  const [bill] = (await month()).bills;
  await spend({ amount: 25, bill_id: bill.id, method: 'bank', paid_with: 'instapay' });
  assert.equal((await month()).bills[0].paid_with, 'instapay');
  assert.deepEqual(
    spent().map((e) => [e.amount, e.method, e.paid_with]),
    [
      [100, 'bank', 'instapay'],
      [100, 'bank', null],
      [100, 'cash', null],
      [40, 'bank', 'instapay'],
      [40, 'bank', null],
      [25, 'bank', 'instapay'],
    ]
  );
  const after = await call('GET', 'money');
  assert.deepEqual([after.cash - before.cash, after.bank - before.bank], [-100, -305]);
  assert.equal(drawer().length, 0);
});

test('the stock a new ingredient starts with: bought now, still owed, or there already', async (t) => {
  const { call, open, read, owed, spent, drawer } = await setup(t);
  const before = await call('GET', 'money');
  const add = (name, bought, status) =>
    call('POST', 'ingredients', { name, unit: 'pcs', stock: 30, cost: 10, bought }, status);
  const stock = async (id) => {
    const g = (await call('GET', 'ingredients')).find((x) => x.id === id);
    return [g.stock, g.cost];
  };
  const moved = async () => {
    const now = await call('GET', 'money');
    return [now.cash - before.cash, now.bank - before.bank, now.suppliers_owed];
  };

  // there already: only the stock
  const had = await add('Cups');
  assert.deepEqual(await stock(had.id), [30, 10]);
  assert.deepEqual([had.purchase_id, spent().length, await moved()], [undefined, 0, [0, 0, 0]]);

  // from the cashier's drawer: the money leaves it, and the day has the expense
  const till = await add('Lids', { pay_method: 'drawer', supplier: 'Roastery' });
  assert.deepEqual(await stock(till.id), [30, 10]);
  assert.deepEqual(plain(drawer()), [
    { shift_id: open.id, amount: -300, reason: `Delivery #${till.purchase_id} · Lids` },
  ]);
  assert.equal((await call('GET', 'shifts/current')).shift.expected_now, -300);
  assert.deepEqual(await moved(), [-300, 0, 0]);

  // the owner, a payment method, and owed to the supplier
  await add('Straws', { pay_method: 'cash' });
  await add('Napkins', { pay_method: 'bank', paid_with: 'instapay' });
  const later = await add('Bags', { on_account: true, supplier: 'Roastery' });
  assert.deepEqual(await stock(later.id), [30, 10]);
  assert.deepEqual(
    spent().map((e) => [e.amount, e.method, e.paid_with]),
    [
      [300, 'drawer', null],
      [300, 'cash', null],
      [300, 'bank', 'instapay'],
    ]
  );
  assert.deepEqual(await moved(), [-600, -300, 300]);
  assert.deepEqual(
    (await owed()).suppliers.map((s) => [s.supplier, s.owed]),
    [['Roastery', 300]]
  );

  // all of it or nothing: a refused payment leaves no ingredient behind, so the same name can be saved again
  await add('Sticks', { pay_method: 'bank', paid_with: 'vodafone' }, 400);
  await add('Sticks', { on_account: true }, 400);
  await call('POST', 'ingredients', { name: 'Sticks', unit: 'pcs', cost: 10, bought: {} }, 400);
  assert.equal(read("SELECT COUNT(*) n FROM ingredients WHERE name = 'Sticks'")[0].n, 0);
  assert.equal(read('SELECT COUNT(*) n FROM purchases')[0].n, 4);
  await add('Sticks', { pay_method: 'cash' });
});

test('with no shift open a new ingredient can not be paid from the drawer', async (t) => {
  const { call, read, spent } = await setup(t, { shift: false });
  const beans = { name: 'Dark beans', unit: 'g', stock: 1500, cost: 0.4, purchase_size: 1000 };
  await call('POST', 'ingredients', { ...beans, bought: { pay_method: 'drawer' } }, 400);
  assert.equal(read("SELECT COUNT(*) n FROM ingredients WHERE name = 'Dark beans'")[0].n, 0);
  await call('POST', 'ingredients', { ...beans, bought: { pay_method: 'cash' } });
  assert.deepEqual(plain(read('SELECT purchase_qty, size, base_qty, total_cost FROM purchase_items')), [
    { purchase_qty: 1.5, size: 1000, base_qty: 1500, total_cost: 600 },
  ]);
  assert.equal(spent()[0].amount, 600);
});
