'use strict';

module.exports = function staffTabs({
  db,
  tx,
  OPEN_TAB,
  OWED,
  roundMoney,
  num,
  getSettings,
  managerDiscount,
  HttpError,
  messageText,
  round2,
  broadcast,
  recalc,
  currencyDigits,
}) {
  // a staff member's tab: linked by user id, or (a tab made before the link existed) by the same name
  function staffTab(uid) {
    const u = db.prepare('SELECT id, name FROM users WHERE id = ?').get(uid);
    if (!u) return null;
    let a = db.prepare('SELECT * FROM accounts WHERE user_id = ?').get(u.id);
    if (
      !a &&
      (a = db.prepare('SELECT * FROM accounts WHERE user_id IS NULL AND lower(name) = lower(?)').get(u.name))
    )
      db.prepare('UPDATE accounts SET user_id = ? WHERE id = ?').run(u.id, a.id);
    return a || null;
  }
  // the open drinks on a tab, with what their ingredients cost the lounge when they were made (uncosted = a product without a recipe, costed as 0)
  function tabDrinks(accountId) {
    return db
      .prepare(
        `SELECT o.id, o.number, o.created_at, COALESCE(o.tab_full,o.total) total, o.total charge, o.pay_parts,
      (SELECT group_concat(qty || '× ' || name, ', ') FROM order_items WHERE order_id = o.id) AS summary,
      (SELECT COALESCE(SUM(-l.change * l.unit_cost), 0) FROM inventory_log l WHERE l.order_id = o.id AND l.reason IN ('sale', 'sale_reversal')) AS cost,
      (SELECT COUNT(*) FROM order_items oi LEFT JOIN items i ON i.id = oi.item_id WHERE oi.order_id = o.id AND COALESCE(i.inventory_mode, 'none') = 'none') AS uncosted
    FROM orders o WHERE o.account_id = ? AND ${OPEN_TAB} ORDER BY o.id`
      )
      .all(accountId)
      .map((o) => ({
        ...o,
        cost: roundMoney(Math.min(Math.max(0, o.cost), o.total)),
        uncosted: o.uncosted > 0,
      }));
  }
  // Staff and managers are deducted automatically. Owners choose when to settle their tabs.
  // orders.payroll_item_id: NULL = not handled yet, > 0 = on that payroll line, 0 = the manager removed it from the pay (it stays on the tab, never auto-deducted again).
  const staffDiscount = () => Math.min(100, Math.max(0, num(getSettings().staff_discount, 0)));
  function openPayMonth(uid) {
    // this month, or the first later month that is not paid yet
    let [y, m] = new Date().toLocaleDateString('sv').slice(0, 7).split('-').map(Number);
    for (;;) {
      const ym = `${y}-${String(m).padStart(2, '0')}`;
      if (!db.prepare('SELECT 1 FROM payroll_runs WHERE user_id = ? AND month = ?').get(uid, ym)) return ym;
      if (++m > 12) {
        m = 1;
        y++;
      }
    }
  }

  const tabGroup = (role) => (role === 'owner' ? 'owner' : role === 'admin' ? 'manager' : 'employee');
  function tabRules() {
    const saved = db.prepare("SELECT value FROM settings WHERE key='tab_prices'").get();
    if (saved) return JSON.parse(saved.value);
    const rule = (pct) => ({ mode: pct ? 'discount' : 'full', pct });
    return {
      owner: { mode: 'cost', pct: 0 },
      manager: rule(managerDiscount()),
      employee: rule(staffDiscount()),
    };
  }
  function saveTabRules(rules) {
    const clean = {},
      changed = [],
      previous = tabRules();
    for (const group of ['owner', 'manager', 'employee']) {
      const { mode, pct } = rules?.[group] || {};
      if (
        !['full', 'cost', 'discount'].includes(mode) ||
        (mode === 'discount' && (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100))
      )
        throw new HttpError(400, messageText('Choose a tab price and a discount from 0 to 100%.'));
      clean[group] = { mode, pct: mode === 'discount' ? round2(pct) : 0 };
      if (JSON.stringify(clean[group]) !== JSON.stringify(previous[group])) changed.push(group);
    }
    tx(() => {
      const set = db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)');
      set.run('tab_prices', JSON.stringify(clean));
      set.run('staff_discount', String(clean.employee.pct));
      set.run('manager_discount', String(clean.manager.pct));
      for (const row of db
        .prepare(
          `SELECT o.id,u.role,o.payment_status FROM orders o JOIN accounts a ON o.account_id=a.id
      JOIN users u ON u.id=a.user_id WHERE o.status!='cancelled' AND o.pay_parts=0 AND
      (o.payment_status='unpaid' OR (o.payment_method='payroll' AND o.payroll_item_id>0))`
        )
        .all()) {
        if (!changed.includes(tabGroup(row.role))) continue;
        if (row.payment_status === 'unpaid') applyTabPrice(row.id, row.role);
        else repriceTabOrder(row.id);
      }
    });
    broadcast('settings');
    broadcast('orders');
  }

  // Always rebuild from the original order, never from a previously discounted tab balance.
  function applyTabPrice(id, role) {
    const rule = tabRules()[tabGroup(role)];
    recalc(id);
    const o = db.prepare('SELECT total,tax,tax_incl FROM orders WHERE id=?').get(id);
    let amount = roundMoney((o.total * (100 - rule.pct)) / 100);
    if (rule.mode === 'cost') {
      const cost = db
        .prepare(
          `SELECT COALESCE(SUM(-change*unit_cost),0) amount FROM inventory_log
      WHERE order_id=? AND reason IN ('sale','sale_reversal')`
        )
        .get(id).amount;
      amount = roundMoney(Math.min(o.total, Math.max(0, cost)));
    }
    const tax = o.total ? roundMoney((o.tax * amount) / o.total) : 0;
    const reduction = roundMoney(o.total - amount - (o.tax_incl ? 0 : o.tax - tax));
    db.prepare('UPDATE orders SET tab_full=?, total=?,tax=?,discount=ROUND(discount+?,?) WHERE id=?').run(
      o.total,
      amount,
      tax,
      reduction,
      currencyDigits(),
      id
    );
    return { amount, pct: rule.pct };
  }
  function priceOpenTab(id) {
    const u = db
      .prepare(
        `SELECT u.role FROM orders o JOIN accounts a ON o.account_id=a.id JOIN users u ON u.id=a.user_id
    WHERE o.id=? AND o.pay_parts=0 AND ${OPEN_TAB}`
      )
      .get(id);
    if (u) applyTabPrice(id, u.role);
  }

  function tabLabel(orderId, number, pct) {
    // the payroll line of one drink: "#005 1× Latte (20% off)"
    const summary =
      db
        .prepare(`SELECT group_concat(qty || '× ' || name, ', ') s FROM order_items WHERE order_id = ?`)
        .get(orderId).s || '';
    return (
      `#${String(number).padStart(3, '0')} ${summary}`.slice(0, pct ? 66 : 80) + (pct ? ` (${pct}% off)` : '')
    );
  }
  function autoTabDeduct(orderId, byUserId) {
    const o = db
      .prepare(
        `SELECT o.id, o.number, o.total, o.tab_full, a.user_id, u.role FROM orders o JOIN accounts a ON a.id = o.account_id JOIN users u ON u.id = a.user_id
    WHERE o.id = ? AND o.payroll_item_id IS NULL AND o.pay_parts = 0 AND ${OPEN_TAB}`
      )
      .get(orderId);
    if (!o) return null;
    if (o.role === 'owner') {
      if (o.tab_full == null) applyTabPrice(o.id, o.role);
      return null;
    }
    const { amount, pct } = applyTabPrice(o.id, o.role),
      month = openPayMonth(o.user_id),
      today = new Date().toLocaleDateString('sv');
    const label = tabLabel(o.id, o.number, pct);
    const itemId = Number(
      db
        .prepare(
          'INSERT INTO payroll_items(user_id, month, kind, label, amount, created_by, on_date) VALUES (?,?,?,?,?,?,?)'
        )
        .run(
          o.user_id,
          month,
          'tab',
          label,
          amount,
          byUserId,
          today.slice(0, 7) === month ? today : month + '-01'
        ).lastInsertRowid
    );
    db.prepare(
      `UPDATE orders SET payment_status = 'paid', payment_method = 'payroll', loyalty_discount = ?, paid_total = ?, tip = 0, tendered = ?, change_given = 0,
    paid_at = datetime('now'), cashier_id = ?, payroll_item_id = ? WHERE id = ?`
    ).run(0, amount, amount, byUserId, itemId, o.id);
    return { amount, month };
  }
  // A drink already taken off a salary by itself (its own payroll line, in a month not paid yet) can be priced again: after the order is edited, or when
  // the staff / manager discount changes — so a new discount applies to this month's drinks too, not only to the next ones. Lines covering several
  // drinks (taken off by hand from Payroll, with a discount typed for them) and months already paid are left as they are.
  function autoTabLine(orderId) {
    const o = db
      .prepare(
        `SELECT o.id, o.number, o.total, o.payroll_item_id, u.role FROM orders o JOIN accounts a ON a.id = o.account_id JOIN users u ON u.id = a.user_id
    WHERE o.id = ? AND o.payment_method = 'payroll' AND o.payroll_item_id > 0 AND o.status != 'cancelled'`
      )
      .get(orderId);
    if (!o || o.role === 'owner') return null;
    const it = db.prepare('SELECT * FROM payroll_items WHERE id = ?').get(o.payroll_item_id);
    if (!it || db.prepare('SELECT COUNT(*) n FROM orders WHERE payroll_item_id = ?').get(it.id).n !== 1)
      return null;
    if (db.prepare('SELECT 1 FROM payroll_runs WHERE user_id = ? AND month = ?').get(it.user_id, it.month))
      return null;
    return { o, it };
  }
  function repriceTabOrder(orderId) {
    const line = autoTabLine(orderId);
    if (!line) return false;
    const { o, it } = line,
      { amount, pct } = applyTabPrice(o.id, o.role);
    db.prepare('UPDATE payroll_items SET amount = ?, label = ? WHERE id = ?').run(
      amount,
      tabLabel(o.id, o.number, pct),
      it.id
    );
    db.prepare('UPDATE orders SET loyalty_discount = ?, paid_total = ?, tendered = ? WHERE id = ?').run(
      0,
      amount,
      amount,
      o.id
    );
    return true;
  }

  const tabOwed = (uid) => {
    const a = staffTab(uid);
    return a
      ? roundMoney(
          db
            .prepare(
              // FIN-001: the payroll note shows what is left after part payments on the tab.
              `SELECT COALESCE(SUM(${OWED}), 0) s FROM orders o WHERE o.account_id = ? AND ${OPEN_TAB}`
            )
            .get(a.id).s
        )
      : 0;
  };

  return {
    staffTab,
    tabDrinks,
    tabGroup,
    tabRules,
    saveTabRules,
    autoTabDeduct,
    priceOpenTab,
    autoTabLine,
    repriceTabOrder,
    tabOwed,
  };
};
