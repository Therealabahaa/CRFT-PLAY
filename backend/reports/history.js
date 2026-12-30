'use strict';

const { LEFT } = require('../finance/supplier-owed');

// Query existing shift and period records. The shared shift calculations
// and the permissions used by the register stay in server.js.
module.exports = function historyReports({
  db,
  range,
  inDays,
  currencyDigits,
  shiftSummary,
  showShiftProfit,
  shiftLabelText,
  reportOverview,
  attMinutes,
  OPEN_TAB,
  OWED,
  roundMoney,
  PAY_ADD,
  PAY_DED,
}) {
  function historicalShifts({ query, user }) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(query.from || '') ? query.from : '0000-01-01';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(query.to || '') ? query.to : '9999-12-31';
    // every shift that was running at any point in the period (one opened the day before and closed inside it still counts), newest first
    return db
      .prepare(
        `SELECT id FROM shifts WHERE date(opened_at, 'localtime') <= ? AND (closed_at IS NULL OR date(closed_at, 'localtime') >= ?) ORDER BY id DESC LIMIT 300`
      )
      .all(to, from)
      .map((r) => shiftSummary(r.id, true, showShiftProfit(user)));
  }

  // the shift that ended most recently (Sales → "Last shift")
  const lastClosedShift = () => {
    const r = db
      .prepare(
        `SELECT s.id, s.opened_at, s.closed_at, s.label, u.name AS user_name FROM shifts s LEFT JOIN users u ON u.id = s.user_id
  WHERE s.closed_at IS NOT NULL ORDER BY s.closed_at DESC, s.id DESC LIMIT 1`
      )
      .get();
    return r ? { ...r, shift_name: shiftLabelText(r.label) || r.user_name } : null;
  };

  // Everything behind the numbers for the report PDF (the owner reads it on Telegram): each person's advances (سلف) and other pay lines, every drink
  // put on a tab and what became of it, the shifts, expenses, deliveries, waste, refunds, remakes and hours worked — line by line, for the chosen dates.
  function reportDetails({ query, user }) {
    const [from, to] = range(query);
    const day = (col) => `date(${col}, 'localtime') BETWEEN ? AND ?`;
    const items = `(SELECT group_concat(qty || '× ' || name, ', ') FROM order_items WHERE order_id = o.id)`;
    const pay = db
      .prepare(
        `SELECT p.kind, p.label, p.amount, COALESCE(p.on_date, date(p.created_at, 'localtime')) AS day, p.month, u.name FROM payroll_items p JOIN users u ON u.id = p.user_id
    WHERE p.kind != 'tab' AND COALESCE(p.on_date, date(p.created_at, 'localtime')) BETWEEN ? AND ? ORDER BY u.name, day, p.id`
      )
      .all(from, to)
      .map((p) => ({
        ...p,
        kind_label: PAY_ADD[p.kind] || PAY_DED[p.kind] || p.kind,
        adds: !!PAY_ADD[p.kind],
      }));
    return {
      ...(query.summary === '1' ? { overview: reportOverview(from, to) } : {}),
      staff_lines: db
        .prepare(
          `SELECT datetime(o.paid_at, 'localtime') AS at, o.number, l.name, l.qty, l.qty * l.unit_price AS paid, u.name AS by_name
      FROM orders o JOIN order_items l ON l.order_id = o.id LEFT JOIN users u ON u.id = o.user_id WHERE o.payment_status = 'paid' AND l.staff = 1 AND ${inDays('o.paid_at')} ORDER BY o.paid_at, l.id`
        )
        .all(from, to),
      advances: pay.filter((p) => p.kind === 'advance'),
      pay_other: pay.filter((p) => p.kind !== 'advance'),
      tabs: db
        .prepare(
          `SELECT a.name, o.number, datetime(o.created_at, 'localtime') AS at, o.total, o.payment_status, o.payment_method, datetime(o.paid_at, 'localtime') AS paid_at, o.payroll_item_id, ${items} AS items
      FROM orders o JOIN accounts a ON a.id = o.account_id WHERE o.status != 'cancelled' AND ${day('o.created_at')} ORDER BY a.name, o.created_at`
        )
        .all(from, to),
      tabs_owed: db
        .prepare(
          // FIN-001: what each person still owes after part payments.
          `SELECT a.name, COUNT(*) n, ROUND(SUM(${OWED}), ${currencyDigits()}) amount FROM orders o JOIN accounts a ON a.id = o.account_id WHERE ${OPEN_TAB} GROUP BY a.id ORDER BY amount DESC`
        )
        .all(),
      shifts: db
        .prepare(
          `SELECT id FROM shifts WHERE date(opened_at, 'localtime') <= ? AND (closed_at IS NULL OR date(closed_at, 'localtime') >= ?) ORDER BY id LIMIT 300`
        )
        .all(to, from)
        .map((r) => {
          const s = shiftSummary(r.id, false, true);
          return {
            gross: s.totals.gross,
            cogs: s.totals.cogs,
            missing_costs: s.totals.missing_costs,
            id: s.id,
            user_name: s.user_name,
            shift_name: s.shift_name,
            opened_at: s.opened_at,
            closed_at: s.closed_at,
            orders: s.totals.orders,
            revenue: roundMoney(s.totals.revenue),
            cash_out: s.cash_out,
            expected: s.closed_at ? s.expected_cash : s.expected_now,
            counted: s.counted_cash,
            difference: s.difference,
          };
        }),
      // every cash in / out of the drawer (a refund paid back in cash and an expense paid from the counter are cash out too)
      drawer: db
        .prepare(
          `SELECT datetime(m.created_at, 'localtime') AS at, m.shift_id, m.amount, m.reason, m.cash_kind, m.cash_category, m.is_refund, m.expense_id IS NOT NULL AS expense, COALESCE(m.recorded_name,u.name) AS by_name
      FROM shift_moves m LEFT JOIN users u ON u.id = m.user_id WHERE ${inDays('m.created_at')} ORDER BY m.created_at, m.id`
        )
        .all(from, to),
      expenses: db
        .prepare(
          `SELECT e.date, e.category, e.amount, e.note, e.method, e.paid_with, e.purchase_id IS NOT NULL AS stock, COALESCE(e.recorded_name,u.name) AS by_name FROM expenses e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.date BETWEEN ? AND ? ORDER BY e.date, e.id`
        )
        .all(from, to),
      deliveries: db
        .prepare(
          `SELECT p.id, p.date, p.supplier, p.total_cost, p.paid, ${LEFT} AS owed, u.name AS by_name, (SELECT group_concat(g.name, ', ') FROM inventory_log l JOIN ingredients g ON g.id = l.ingredient_id WHERE l.purchase_id = p.id) AS items
      FROM purchases p LEFT JOIN users u ON u.id = p.user_id WHERE p.date BETWEEN ? AND ? ORDER BY p.date, p.id`
        )
        .all(from, to),
      waste: db
        .prepare(
          `SELECT datetime(l.created_at, 'localtime') AS at, g.name, g.unit, -l.change AS qty, ROUND(-l.change * l.unit_cost, ${currencyDigits()}) AS cost, l.category, l.note, u.name AS by_name
      FROM inventory_log l JOIN ingredients g ON g.id = l.ingredient_id LEFT JOIN users u ON u.id = l.user_id WHERE l.reason = 'waste' AND ${inDays('l.created_at')} ORDER BY l.created_at`
        )
        .all(from, to),
      refunds: db
        .prepare(
          `SELECT o.number, datetime(o.paid_at, 'localtime') AS at, o.paid_total, o.refund_note, o.refunded_by, ${items} AS items FROM orders o
      WHERE o.payment_status = 'refunded' AND ${inDays('o.paid_at')} ORDER BY o.paid_at`
        )
        .all(from, to),
      remakes: db
        .prepare(
          `SELECT datetime(r.created_at, 'localtime') AS at, o.number, r.item_name, r.qty, r.reason, r.note, u.name AS by_name FROM remakes r LEFT JOIN orders o ON o.id = r.order_id
      LEFT JOIN users u ON u.id = r.user_id WHERE ${inDays('r.created_at')} ORDER BY r.created_at`
        )
        .all(from, to),
      hours: db
        .prepare(
          `SELECT u.name, a.clock_in, a.clock_out FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.clock_in < kur_day_end(?) AND (a.clock_out IS NULL OR a.clock_out >= kur_day_start(?))`
        )
        .all(to, from)
        .reduce((m, a) => {
          const p =
            m.find((x) => x.name === a.name) ||
            (m.push({ name: a.name, minutes: 0, entries: 0, flagged: 0 }), m[m.length - 1]);
          const t = attMinutes(a);
          p.minutes += t.minutes;
          p.entries++;
          if (t.capped) p.flagged++;
          return m;
        }, []),
    };
  }

  return { historicalShifts, lastClosedShift, reportDetails };
};
