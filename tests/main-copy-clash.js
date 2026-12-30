'use strict';
// ☁️ The lounge's PC with no internet and a tablet on the main copy, both busy with the same things (backend/sync/merge.js)
const assert = require('node:assert/strict');
const test = require('node:test');
const { lounge, until } = require('./main-copy-world');

test('the same tables, shift, customer and names on both sides while the lounge has no internet', async (t) => {
  const c = await lounge(t, 'clash', { tables_on: '1', loyalty_enabled: '1' }),
    { pc, tab } = c.on,
    items = (qty = 1) => [{ item_id: c.latte.id, qty }],
    stock = async () => c.look('SELECT stock FROM ingredients WHERE id = ?', c.beans.id)[0].stock,
    order = (id) => c.look('SELECT * FROM orders WHERE id = ?', id)[0],
    notes = async () => (await pc('GET', '/api/me')).till_notes.map((n) => n.text),
    seen = () => pc('POST', '/api/till-notes/seen', {});
  await pc('POST', '/api/tables/bulk', { count: 4, prefix: 'Table' });
  const [t1, t2, t3, t4] = c.look('SELECT id FROM cafe_tables ORDER BY id').map((x) => x.id);
  const shift = (await pc('POST', '/api/shifts/open', {})).shift.id;
  let refs = 0;
  const dine = (who, table, qty) =>
    who('POST', '/api/orders', {
      type: 'dine_in',
      table_id: table,
      items: items(qty),
      client_ref: `dine-${++refs}`,
    });
  const [a, b, d, e] = [
    await dine(pc, t1, 1),
    await dine(pc, t2, 1),
    await dine(pc, t3, 1),
    await dine(pc, t4, 1),
  ];
  const mona = await pc('POST', '/api/customers', { name: 'Mona', phone: '01000000001' });
  await c.same();

  c.w.line.cut();
  await c.offline();
  // table 1: both sides add to the same bill
  await pc('POST', `/api/orders/${a.id}/items`, { items: items(2) });
  await tab('POST', `/api/orders/${a.id}/items`, { items: items(3) });
  // table 2: paid at the lounge, and paid on the tablet
  await pc('POST', `/api/orders/${b.id}/pay`, { method: 'cash' });
  await tab('POST', `/api/orders/${b.id}/pay`, { method: c.card });
  // table 3: paid at the lounge only.  table 4: cancelled on the tablet only
  await pc('POST', `/api/orders/${d.id}/pay`, { method: 'cash' });
  await tab('POST', `/api/orders/${e.id}/cancel`, { mode: 'mistake', reason: 'left' });
  // both sell to the same customer, make a new customer each, and add an item with the same name
  const sell = (who, customer_id) =>
    who('POST', '/api/orders', { type: 'takeaway', customer_id, items: items(), pay: { method: 'cash' } });
  await sell(pc, mona.id);
  await sell(pc, mona.id);
  await sell(tab, mona.id);
  const [ali, huda] = [
    await pc('POST', '/api/customers', { name: 'Ali', phone: '01000000002' }),
    await tab('POST', '/api/customers', { name: 'Huda', phone: '01000000003' }),
  ];
  assert.equal(ali.id, huda.id, 'the two sides gave the same number to two people');
  await sell(pc, ali.id);
  await sell(tab, huda.id);
  const cats = [
    await pc('POST', '/api/ing-categories', { name: 'Dairy' }),
    await tab('POST', '/api/ing-categories', { name: 'Dairy' }),
  ];
  await pc('POST', '/api/ingredients', {
    name: 'Milk',
    unit: 'ml',
    stock: 500,
    cost: 0.1,
    category_id: cats[0].id,
  });
  c.w.line.back();
  await c.online();
  await c.same();

  assert.deepEqual(
    [order(a.id).total, order(a.id).payment_status],
    [300, 'unpaid'],
    'the bill has what both sides added'
  );
  assert.equal(c.look('SELECT SUM(qty) n FROM order_items WHERE order_id = ?', a.id)[0].n, 6);
  assert.deepEqual([order(b.id).payment_status, order(b.id).payment_method], ['paid', c.card]);
  assert.equal(
    c.look('SELECT SUM(amount) n FROM order_payments WHERE order_id = ?', b.id)[0].n,
    50,
    'counted once'
  );
  assert.equal(order(d.id).payment_method, 'cash');
  assert.equal(order(e.id).status, 'cancelled');
  const told = await notes();
  assert.equal(told.length, 1, JSON.stringify(told));
  assert.match(told[0], /paid twice/);
  await seen();
  assert.deepEqual(await notes(), []);
  const who = Object.fromEntries(
    c.look('SELECT name, visits, total_spent FROM customers').map((x) => [x.name, [x.visits, x.total_spent]])
  );
  assert.deepEqual(who, { Mona: [3, 150], Ali: [1, 50], Huda: [1, 50] });
  assert.deepEqual(
    c
      .look(
        'SELECT c.name, COUNT(*) n FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.name ORDER BY c.name'
      )
      .map((x) => x.name + x.n),
    ['Ali1', 'Huda1', 'Mona3']
  );
  assert.equal(c.look("SELECT COUNT(*) n FROM ing_categories WHERE name = 'Dairy'")[0].n, 1);
  assert.equal(
    c.look(
      "SELECT c.name FROM ingredients i JOIN ing_categories c ON c.id = i.category_id WHERE i.name = 'Milk'"
    )[0].name,
    'Dairy'
  );
  const sold = () =>
    c.look(
      "SELECT SUM(i.qty) n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.status != 'cancelled'"
    )[0].n;
  assert.equal(await stock(), 100000 - 10 * sold());
  assert.deepEqual(c.look('PRAGMA foreign_key_check'), []);

  // the shift is counted and ended at the lounge while the tablet still sells on it
  await pc('POST', `/api/orders/${a.id}/pay`, { method: 'cash' });
  await c.same();
  c.w.line.cut();
  await c.offline();
  const now = (await pc('GET', '/api/shifts/current')).shift;
  await sell(tab);
  await pc('POST', `/api/shifts/${shift}/close`, { counted_cash: now.expected_now });
  await pc('POST', '/api/shifts/open', {});
  await sell(pc);
  c.w.line.back();
  await c.online();
  await c.same();
  const ended = c.look('SELECT * FROM shifts WHERE id = ?', shift)[0];
  assert.ok(ended.closed_at);
  assert.deepEqual(
    [ended.expected_cash, ended.difference],
    [now.expected_now + 50, -50],
    'the tablet’s sale is in what the shift should have'
  );
  assert.match((await notes())[0], /Shift #/);
  await seen();
  const second = c.look('SELECT id FROM shifts WHERE closed_at IS NULL');
  assert.equal(second.length, 1);
  assert.equal(c.look('SELECT SUM(amount) n FROM order_payments WHERE shift_id = ?', second[0].id)[0].n, 50);

  // both sides end the shift and open a new one: one is open at the end, and every sale has its shift
  c.w.line.cut();
  await c.offline();
  for (const side of [pc, tab]) {
    await side('POST', `/api/shifts/${second[0].id}/close`, {});
    await side('POST', '/api/shifts/open', {});
    await sell(side);
  }
  c.w.line.back();
  await c.online();
  await c.same();
  assert.equal(c.look('SELECT COUNT(*) n FROM shifts WHERE closed_at IS NULL')[0].n, 1);
  assert.equal(c.look('SELECT COUNT(*) n FROM shifts')[0].n, 3, 'the two new shifts became one');
  assert.equal(
    c.look(
      'SELECT COUNT(*) n FROM orders WHERE shift_id = (SELECT id FROM shifts WHERE closed_at IS NULL)'
    )[0].n,
    2
  );
  // paid at the lounge while the tablet adds to the same bill: what was paid stands, the rest is a bill of its own
  await seen();
  const [f, g] = [await dine(pc, t1, 1), await dine(pc, t2, 2)];
  await c.same();
  c.w.line.cut();
  await c.offline();
  await pc('POST', `/api/orders/${f.id}/pay`, { method: 'cash' });
  await tab('POST', `/api/orders/${f.id}/items`, { items: items(3) });
  // and the other way round
  await tab('POST', `/api/orders/${g.id}/pay`, { method: c.card });
  await pc('POST', `/api/orders/${g.id}/items`, { items: items(1) });
  c.w.line.back();
  await c.online();
  await c.same();
  const rest = (id) =>
    c
      .look('SELECT total, payment_status, table_id FROM orders WHERE split_from = ?', id)
      .map((x) => [x.total, x.payment_status, x.table_id]);
  assert.deepEqual([order(f.id).payment_status, order(f.id).paid_total], ['paid', 50]);
  assert.deepEqual(rest(f.id), [[150, 'unpaid', t1]]);
  assert.deepEqual([order(g.id).payment_status, order(g.id).paid_total], ['paid', 100]);
  assert.deepEqual(rest(g.id), [[50, 'unpaid', t2]]);
  const both = await notes();
  assert.equal(both.length, 2, JSON.stringify(both));
  assert.match(both.join(), /separate bill/);

  // the tablet goes on with a bill whose making got no answer at the lounge, which made it again
  await seen();
  c.w.line.loseAnswerOf('"path":"/api/orders"');
  const h = await dine(pc, t3, 1),
    made = await until(
      'it did arrive',
      () => c.look('SELECT id FROM orders WHERE table_id = ? ORDER BY id DESC', t3)[0]
    );
  await tab('POST', `/api/orders/${made.id}/pay`, { method: c.card });
  await pc('POST', `/api/orders/${h.id}/items`, { items: items(1) });
  c.w.line.back();
  await c.online();
  await c.same();
  const third = c.look(
    'SELECT id, total, payment_status s FROM orders WHERE table_id = ? AND id >= ?',
    t3,
    made.id
  );
  assert.deepEqual(
    third.map((x) => [x.total, x.s]),
    [
      [50, 'paid'],
      [50, 'unpaid'],
    ],
    'there once, and what the lounge added is a bill of its own'
  );
  assert.equal(await stock(), 100000 - 10 * sold());
  assert.deepEqual(c.look('PRAGMA foreign_key_check'), []);
});
