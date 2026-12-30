'use strict';

// 🏪 What a branch tells its owner's crft account: each day in short (the same figures as Reports), and how the lounge stands right now.
// crft.live adds the branches up (worker/branches.js); nothing here changes the lounge's data.
module.exports = function branchNumbers({
  db,
  inDays,
  roundMoney,
  addDays,
  today,
  reporting,
  reportTotals,
  paymentNames,
  playtime,
  playing,
  OPEN_TABLE,
  OPEN_TAB,
  OWED,
}) {
  const BACK = 365; // days sent the first time

  function day(d) {
    const t = reportTotals(d, d),
      paid = `o.payment_status = 'paid' AND ${inDays('o.paid_at')}`,
      names = paymentNames(),
      play = playtime.totals(d, d);
    const sums = {
      sales: t.sales,
      orders: t.paid_orders,
      items: t.items,
      discounts: t.discounts,
      refunds: t.refunds,
      refunds_amount: t.refunds_amount,
      cogs: t.cogs,
      waste: t.waste,
      expenses: t.total_expenses,
      purchases: t.stock_purchases,
      net: t.net,
      tips: t.tips,
      cash_diff: t.cash_over_short,
      playtime: play.revenue,
      play_minutes: play.minutes,
      play_groups: play.sessions,
    };
    if (!Object.values(sums).some(Boolean)) return { day: d, sums, detail: {} };
    const methods = db
      .prepare(
        `SELECT p.method id, COUNT(DISTINCT o.id) orders, SUM(p.amount) amount FROM orders o JOIN order_payments p ON p.order_id = o.id
    WHERE ${paid} GROUP BY p.method ORDER BY amount DESC`
      )
      .all(d, d)
      .map((m) => ({ ...m, name: names[m.id] || m.id, amount: roundMoney(m.amount) }));
    const cashiers = db
      .prepare(
        `SELECT COALESCE(u.name, '—') name, COUNT(*) orders, SUM(o.paid_total - o.tax) sales FROM orders o LEFT JOIN users u ON u.id = o.cashier_id
    WHERE ${paid} GROUP BY o.cashier_id ORDER BY sales DESC LIMIT 20`
      )
      .all(d, d)
      .map((c) => ({ ...c, sales: roundMoney(c.sales) }));
    const items = t.paid_orders
      ? reporting
          .paid(d, d)
          .products.slice(0, 25)
          .map((p) => ({ name: p.name, qty: p.qty, sales: p.sales }))
      : [];
    const rooms =
      play.minutes || play.revenue
        ? playtime
            .report(d, d)
            .rooms.filter((r) => r.minutes || r.revenue)
            .slice(0, 40)
            .map((r) => ({ name: r.name, minutes: r.minutes, sales: r.revenue, groups: r.sessions }))
        : [];
    return { day: d, sums, detail: { methods, items, cashiers, rooms } };
  }

  // the days worth looking at: always the last two; once a day the last six weeks (a refund, a late bill, a corrected shift); and any never sent
  function wanted(sent, deep) {
    const end = today(),
      first = db
        .prepare(
          `SELECT MIN(d) d FROM (SELECT date(MIN(created_at), 'localtime') d FROM orders UNION ALL SELECT MIN(date) FROM expenses)`
        )
        .get().d;
    const out = [];
    for (let i = 0; i < BACK; i++) {
      const d = addDays(end, -i);
      if (i > 1 && (!first || d < first)) break;
      if (i < 2 || (deep && i < 45) || !sent[d]) out.push(d);
    }
    return out;
  }

  function now() {
    const one = (sql) => db.prepare(sql).get();
    const open = db // more than one when each cashier has their own drawer: shown together
      .prepare(
        `SELECT s.opened_at, u.name by_name, (SELECT COUNT(*) FROM orders WHERE shift_id = s.id AND payment_status = 'paid') orders,
      (SELECT COALESCE(SUM(paid_total), 0) FROM orders WHERE shift_id = s.id AND payment_status = 'paid') taken
      FROM shifts s LEFT JOIN users u ON u.id = s.user_id WHERE s.closed_at IS NULL ORDER BY s.id`
      )
      .all();
    const sum = (k) => open.reduce((n, s) => n + s[k], 0);
    const bills = one(
        `SELECT COUNT(*) n, COALESCE(SUM(${OWED}), 0) amount FROM orders o WHERE ${OPEN_TABLE}`
      ),
      tabs = one(`SELECT COUNT(*) n, COALESCE(SUM(${OWED}), 0) amount FROM orders o WHERE ${OPEN_TAB}`),
      low = one(
        'SELECT COUNT(*) n FROM ingredients WHERE active = 1 AND min_stock > 0 AND stock <= min_stock'
      ).n,
      rooms = playing();
    return {
      shift: open.length
        ? {
            by: open.map((s) => s.by_name || '').join(' + '),
            since: open[0].opened_at.replace(' ', 'T') + 'Z',
            orders: sum('orders'),
            taken: roundMoney(sum('taken')),
          }
        : null,
      open_orders: bills.n,
      open_amount: roundMoney(bills.amount),
      tabs: tabs.n,
      tabs_amount: roundMoney(tabs.amount),
      low_stock: low,
      rooms: rooms.rooms ? { total: rooms.rooms, playing: rooms.live.length } : null,
    };
  }

  return { day, wanted, now };
};
