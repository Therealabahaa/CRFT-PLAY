'use strict';
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

// Payments, refunds, the drawer and shift closing on two versions of the server.
// Custom method ids, order tokens and clock times are generated independently by each run:
// they are replaced or left out. Every other response field, payment row and closing figure is compared.
const TIME = /(_at|^at|^hours|^stale|^token|^created|^date|^time|^edit_log)$/;
module.exports = async function comparePayments(call, items, file, aud001Fixed = true) {
  const methodIds = new Map();
  const stable = (value) =>
    JSON.parse(
      JSON.stringify(value).replace(/pm_[0-9a-f]{16}/g, (id) => {
        if (!methodIds.has(id)) methodIds.set(id, 'pm_' + methodIds.size);
        return methodIds.get(id);
      }),
      (key, v) => {
        if (TIME.test(key)) return undefined;
        // A shift's tab count covers the clock seconds between its opening and closing.
        if (key === 'tabs' && v && typeof v === 'object' && 'n' in v) return undefined;
        // A tab's payment history is grouped and ordered by the second each payment was taken.
        if (key === 'amounts' && Array.isArray(v))
          return v.sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1));
        return v;
      }
    );
  const responses = [];
  const request = async (method, path, body, role = 'owner', rejected = false) => {
    const result = await call(method, path, body, role);
    assert.equal(!!result?.error, rejected, method + ' ' + path + ' ' + JSON.stringify(result));
    responses.push(stable(result));
    return result;
  };
  const post = (path, body, role) => request('POST', path, body, role);
  const put = (path, body, role) => request('PUT', path, body, role);
  const get = (path, role) => request('GET', path, undefined, role);
  const refuse = (method, path, body, role) => request(method, path, body, role, true);
  const tables = [
    'orders',
    'order_items',
    'order_payments',
    'shifts',
    'shift_moves',
    'shift_tenders',
    'shift_tender_refunds',
    'customers',
    'accounts',
    'drawer_opens',
    'payment_methods',
    'inventory_log',
    'sale_changes',
    'login_log',
  ];
  const state = () => {
    const con = new DatabaseSync(file, { readOnly: true });
    try {
      const out = {};
      for (const table of tables) {
        const cols = con
          .prepare('pragma table_info(' + table + ')')
          .all()
          .map((c) => c.name)
          .filter((k) => !TIME.test(k));
        out[table] = con
          .prepare('SELECT ' + cols.map((k) => '"' + k + '"').join(',') + ' FROM ' + table)
          .all();
      }
      // AUD-001 (Phase 8): fixed versions keep each refused approval in the sign-in log. Count them for each
      // version, then compare the other rows exactly, without the row ids those extra rows move on.
      const refused = (r) => r.action === 'approve return' && r.success === 0;
      out.refused_approvals = out.login_log.filter(refused).map((r) => [r.user_id, r.reason]);
      assert.equal(out.refused_approvals.length, aud001Fixed ? refusedApprovals : 0);
      if (aud001Fixed)
        assert.ok(out.refused_approvals.every(([user, reason]) => user === 1 && reason === 'Wrong password'));
      delete out.refused_approvals;
      out.login_log = out.login_log.filter((r) => !refused(r)).map(({ id, ...r }) => r);
      out.settings = con
        .prepare(
          "SELECT key, value FROM settings WHERE key LIKE '%fee' OR key IN ('shift_payments', 'transfer_label')"
        )
        .all();
      return stable(out);
    } finally {
      con.close();
    }
  };
  const cases = [];
  let refusedApprovals = 0;
  const record = () => cases.push(state());
  const basket = (n) => ({ items: [{ item_id: items.product, qty: n }] });

  // Payment method management.
  await put('settings', { payment_method: { add: 'Card' } });
  const { payment_methods } = await put('settings', { payment_method: { add: 'Wallet Pay' } });
  const wallet = payment_methods.find((m) => m.name === 'Wallet Pay').id;
  await put('settings', { card_fee: '2', [wallet + '_fee']: '1.5' });
  await refuse('PUT', 'settings', { payment_method: { add: 'visa' } });
  await refuse('PUT', 'settings', { payment_method: { add: 'A / B' } });
  await refuse('PUT', 'settings', { payment_method: { id: 'cash', active: false } });
  record();

  // Split parts with a tip and change, then loyalty points earned and redeemed.
  const split = await post('orders', basket(3));
  const paid = await post('orders/' + split.id + '/pay', {
    parts: [
      { method: 'cash', amount: 35, tendered: 50 },
      { method: 'card', amount: 35 },
      { method: wallet, amount: 35 },
    ],
    tip: 2.5,
  });
  assert.deepEqual([paid.paid_total, paid.change_given, paid.payment_method], [105, 12.5, 'mixed']);
  await refuse('POST', 'orders/' + split.id + '/pay', { method: 'cash' });
  const guest = await post('customers', { name: 'Parity guest', phone: '30001' });
  const cashSale = await post('orders', {
    ...basket(2),
    customer_id: guest.id,
    pay: { method: 'cash', tendered: 100 },
  });
  const loyal = await post('orders', { ...basket(1), customer_id: guest.id });
  await post('orders/' + loyal.id + '/pay', { method: 'card', redeem_points: 40 });
  record();

  // Customer tab: an amount pays the oldest order first, ticking pays the rest.
  const tab = await post('accounts', { name: 'Parity tab' });
  const t1 = await post('orders', { ...basket(1), account_id: tab.id });
  const t2 = await post('orders', { ...basket(2), account_id: tab.id });
  await refuse('POST', 'accounts/' + tab.id + '/settle', { amount: 500, method: 'cash' });
  await post('accounts/' + tab.id + '/settle', { amount: 50, method: 'cash', tendered: 100 });
  await refuse('POST', 'accounts/' + tab.id + '/settle', { order_ids: [t1.id], method: 'cash' });
  await post('accounts/' + tab.id + '/settle', { order_ids: [t2.id], method: wallet });
  await get('accounts');
  await get('accounts/' + tab.id);
  record();

  // A table paid in parts after a confirmed bill, and an open table moved to a tab.
  await post('orders', { ...basket(1), table_id: items.free });
  await post('orders', { ...basket(2), table_id: items.free });
  await post('tables/' + items.free + '/pay', { parts: [{ method: 'card', amount: 20 }] });
  const bill = await get('tables/' + items.free);
  const seen = Object.fromEntries(bill.orders.map((o) => [o.id, { rev: o.rev, total: o.total }]));
  await refuse('POST', 'tables/' + items.free + '/pay', {
    method: 'cash',
    seen: { ...seen, [bill.orders[0].id]: { rev: 'stale', total: 1 } },
  });
  await refuse('POST', 'tables/' + items.free + '/pay', { method: 'cash' }, 'waiter');
  await post('tables/' + items.free + '/pay', { method: 'cash', seen });
  await post('tables/' + items.busy + '/pay', { method: 'tab', tab_name: 'Parity table guest' });
  record();

  // Partial return, an approved full refund by a cashier and a voided mistake.
  const sale = await post('orders', { ...basket(2), customer_id: guest.id, pay: { method: 'cash' } });
  const lines = (qty) => sale.items.map((i) => ({ id: i.id, qty }));
  await post('orders/' + sale.id + '/cancel', { mode: 'return', lines: lines(1), preview: true });
  await post('orders/' + sale.id + '/cancel', { mode: 'return', reason: 'Parity', lines: lines(1) });
  const refund = await post('orders', { ...basket(1), pay: { method: wallet } });
  await refuse('POST', 'orders/' + refund.id + '/cancel', { mode: 'return' }, 'cashier');
  await refuse(
    'POST',
    'orders/' + refund.id + '/cancel',
    { mode: 'return', approver_id: 1, approver_pin: '0000' },
    'cashier'
  );
  refusedApprovals++;
  await post(
    'orders/' + refund.id + '/cancel',
    { mode: 'return', reason: 'Approved', approver_id: 1, approver_pin: '1234' },
    'cashier'
  );
  const mistake = await post('orders', { ...basket(1), pay: { method: 'cash' } });
  await post('orders/' + mistake.id + '/cancel', { mode: 'mistake', reason: 'Wrong item' });
  await refuse('POST', 'orders/' + mistake.id + '/cancel', { mode: 'mistake' });
  record();

  // Cash drawer: no-sale opening, cash in and out, an edit and a deletion.
  const shift = (await get('shifts/current')).shift;
  const base = 'shifts/' + shift.id;
  await post('drawer/open', {});
  await post(base + '/movement', { type: 'in', amount: 100, reason: 'Float' });
  await post(base + '/movement', { type: 'out', amount: 25.5, reason: 'Milk', cash_category: 'Supplies' });
  const moves = (
    await post(base + '/movement', { type: 'out', amount: 40, reason: 'Owner', cash_kind: 'owner' })
  ).shift.moves;
  await put(base + '/movement/' + moves.at(-2).id, { amount: 25.49, reason: 'Milk' });
  await request('DELETE', base + '/movement/' + moves.at(-1).id);
  await refuse('POST', base + '/movement', { type: 'out', amount: 0, reason: 'Nothing' });
  await get('shifts/current', 'cashier');
  record();

  // Closing with a cash shortage, a card surplus and a per-method count.
  const open = (await get('shifts/current')).shift;
  await refuse('POST', base + '/close', { counted_cash: -1 });
  const closed = await post(base + '/close', {
    counted_cash: open.expected_now - 0.5,
    counted_card: open.expected_card_now + 0.01,
    transfer_counts: { [wallet]: open.expected_other_now },
  });
  await refuse('POST', base + '/close', { counted_cash: 0 });
  await refuse('POST', base + '/movement', { type: 'in', amount: 1, reason: 'Late' });
  record();

  // Next shift: a refund of the closed shift's sale, and payment totals entered at closing.
  const next = (await post('shifts/open', {})).shift;
  await post('orders/' + cashSale.id + '/cancel', { mode: 'return', reason: 'Next shift' });
  await put('settings', { shift_payments: '1' });
  await post('orders', { ...basket(2), pay: { method: 'shift' } });
  const tenders = { cash: 41, card: 25, [wallet]: 5 }; // one more than was sold: a note is required
  await refuse('POST', 'shifts/' + next.id + '/close', { shift_tenders: tenders });
  const reconciled = await post('shifts/' + next.id + '/close', { shift_tenders: tenders, note: 'Over' });
  await put('settings', { shift_payments: '0', card_fee: '3' });
  record();

  // Historical figures after later changes.
  await get('shifts');
  await get('shifts/' + shift.id);
  await get('shifts/' + next.id);
  await get('reports/payments?method=card');
  await get('reports/payments?method=' + wallet);
  await get('reports/overview');
  await get('orders/summary?scope=day');
  const figures = {
    first: [closed.shift.expected_cash, closed.shift.difference, closed.shift.card_difference],
    second: [reconciled.shift.payment_difference, reconciled.shift.totals.cash, reconciled.shift.totals.card],
  };
  return {
    responses,
    cases,
    figures: stable(figures),
    closed: stable(closed),
    reconciled: stable(reconciled),
  };
};
