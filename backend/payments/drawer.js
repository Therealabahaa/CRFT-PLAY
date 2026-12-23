'use strict';

const { HttpError } = require('../validation');

// The drawer and the shift's figures: opening the drawer without a sale, what each shift took by method, the cash
// expected in the drawer, cash in and out, refunds, waste and who worked it. A finished shift is its cashier's or a manager's.
module.exports = function drawer({
  db,
  messageText,
  roundMoney,
  round2,
  q4,
  utcMs,
  can,
  able,
  currentShift,
  requireOwnShift,
  shiftLabelText,
  shiftLabelAr,
  saleCosts,
  reporting,
  cafe,
}) {
  function openDrawer({ user }) {
    const shift = user.role === 'admin' ? currentShift() : requireOwnShift(user, 'open the drawer');
    db.prepare('INSERT INTO drawer_opens(user_id, shift_id) VALUES (?,?)').run(user.id, shift?.id ?? null);
    return {
      ok: true,
      in_shift: shift
        ? db.prepare('SELECT COUNT(*) n FROM drawer_opens WHERE shift_id = ?').get(shift.id).n
        : 1,
    };
  }
  const showShiftProfit = (user) => can(user, 'reports') && able(user, 'expected_cash');
  function shiftSummary(id, withCost = false, withProfit = withCost) {
    const s = db
      .prepare(
        'SELECT s.*, u.name AS user_name FROM shifts s JOIN users u ON u.id = s.user_id WHERE s.id = ?'
      )
      .get(id);
    if (!s) return null;
    s.transfer_counts = s.transfer_counts ? JSON.parse(s.transfer_counts) : [];
    s.shift_name = shiftLabelText(s.label) || s.user_name; // ⏱ ☀️ Morning / 🌙 Night shift when shifts are named by the time of day, else whoever started it
    s.name_ar = s.label ? `${shiftLabelAr(s.label)} (فتحها ${s.user_name})` : s.user_name; // the same, for the owners' Telegram messages and PDFs (always Arabic)
    // the money: every payment this shift took (✂ a part of a bill counts here even if the bill was finished in another shift); sales: the orders it finished
    const t = {
      ...db
        .prepare(
          `SELECT COUNT(*) orders, COALESCE(SUM(paid_total), 0) revenue, COALESCE(SUM(tax), 0) tax FROM orders WHERE shift_id = ? AND payment_status IN ('paid','free')`
        )
        .get(id),
      ...db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN p.method='shift' THEN p.amount+p.tip ELSE 0 END),0) deferred,
      COALESCE(SUM(CASE WHEN p.method IN ('cash', 'talabat_cash') THEN p.amount + p.tip ELSE 0 END), 0) cash,
      COALESCE(SUM(CASE WHEN p.method = 'talabat_cash' THEN p.amount + p.tip ELSE 0 END), 0) talabat_cash,
      COALESCE(SUM(CASE WHEN p.method = 'card' THEN p.amount + p.tip ELSE 0 END), 0) card,
      COALESCE(SUM(CASE WHEN p.method IN ('other', 'instapay', 'vodafone', 'talabat_online') OR p.method GLOB 'pm_*' THEN p.amount + p.tip ELSE 0 END), 0) other,
      COALESCE(SUM(CASE WHEN p.method = 'talabat' THEN p.amount + p.tip ELSE 0 END), 0) talabat,
      COALESCE(SUM(CASE WHEN o.payment_status = 'unpaid' THEN p.amount ELSE 0 END), 0) parts_open
    FROM order_payments p JOIN orders o ON o.id = p.order_id WHERE p.shift_id = ? AND o.status != 'cancelled'`
        )
        .get(id),
    };
    if (withProfit) {
      const { cogs, missing_costs } = saleCosts("o.shift_id = ? AND o.payment_status = 'paid'", [id]);
      t.sales = roundMoney(t.revenue - t.tax);
      t.breakdown = reporting.totalFields("o.shift_id=? AND o.payment_status='paid'", [id]);
      const adjustment = cafe.variance('shift_id=?', id);
      if (adjustment) t.variance = adjustment;
      t.cogs = roundMoney(cogs - adjustment);
      t.gross = roundMoney(t.sales - t.cogs);
      t.missing_costs = missing_costs;
    }
    delete t.tax;
    t.transfers = db
      .prepare(
        `SELECT p.method id, SUM(p.amount+p.tip) amount FROM order_payments p
    JOIN orders o ON o.id=p.order_id WHERE p.shift_id=? AND o.status!='cancelled'
    AND (p.method IN ('other','instapay','vodafone','talabat_online') OR p.method GLOB 'pm_*')
    GROUP BY p.method`
      )
      .all(id)
      .map((m) => ({ ...m, amount: roundMoney(m.amount) }));
    t.deferred = roundMoney(t.deferred);
    s.needs_tenders = !s.closed_at && t.deferred > 0;
    s.tenders = db.prepare('SELECT method,amount,fee_rate,fee FROM shift_tenders WHERE shift_id=?').all(id);
    for (const m of s.tenders) {
      if (m.method === 'cash' || m.method === 'card') t[m.method] += m.amount;
      else {
        t.other += m.amount;
        const entry = t.transfers.find((x) => x.id === m.method);
        if (entry) entry.amount = roundMoney(entry.amount + m.amount);
        else if (m.amount) t.transfers.push({ id: m.method, amount: m.amount });
      }
    }
    for (const k of ['revenue', 'cash', 'talabat_cash', 'card', 'other', 'talabat', 'parts_open'])
      t[k] = roundMoney(t[k]);
    const rf = db
      .prepare(
        `SELECT COUNT(*) n, COALESCE(SUM(paid_total), 0) amount FROM orders WHERE shift_id = ? AND payment_status = 'refunded'`
      )
      .get(id);
    s.moves = db
      .prepare(
        'SELECT m.*, COALESCE(m.recorded_name,u.name) AS user_name FROM shift_moves m LEFT JOIN users u ON u.id = m.user_id WHERE m.shift_id = ? ORDER BY m.id'
      )
      .all(id);
    s.totals = {
      ...t,
      refunds: rf.n,
      refunds_amount: rf.amount,
      moves: roundMoney(s.moves.reduce((a, m) => a + m.amount, 0)),
    };
    s.cash_in = roundMoney(s.moves.filter((m) => m.amount > 0).reduce((a, m) => a + m.amount, 0));
    s.cash_out = roundMoney(-s.moves.filter((m) => m.amount < 0).reduce((a, m) => a + m.amount, 0));
    s.hours = round2(
      Math.max(0, ((s.closed_at ? utcMs(s.closed_at) : Date.now()) - utcMs(s.opened_at)) / 3600000)
    );
    s.worked_by = [
      s.user_name,
      ...db
        .prepare('SELECT DISTINCT u.name FROM orders o JOIN users u ON u.id = o.user_id WHERE o.shift_id = ?')
        .all(id)
        .map((r) => r.name),
    ].filter((n, i, a) => n && a.indexOf(n) === i);
    // who TOOK each paid order (the waiter or cashier who rang it up — not always the one who took the money): many people work one shift
    s.taken_by = db
      .prepare(
        `SELECT COALESCE(u.name, '—') name, u.role, COUNT(*) orders, COALESCE(SUM(o.paid_total), 0) sales FROM orders o LEFT JOIN users u ON u.id = o.user_id
    WHERE o.shift_id = ? AND o.payment_status = 'paid' GROUP BY o.user_id ORDER BY sales DESC`
      )
      .all(id)
      .map((r) => ({ ...r, sales: roundMoney(r.sales) }));
    s.drawer_opens = db.prepare('SELECT COUNT(*) n FROM drawer_opens WHERE shift_id = ?').get(id).n; // times the drawer was opened without a sale
    try {
      s.moved_tables = s.moved_tables ? JSON.parse(s.moved_tables) : [];
    } catch {
      s.moved_tables = [];
    } // 🍽 unpaid tables handed on to the next shift when this one ended
    s.expected_now = roundMoney(s.opening_cash + t.cash + s.totals.moves);
    s.expected_online_now = roundMoney(t.card + t.other); // card + Instapay/other (Talabat is paid by Talabat, not counted here)
    s.expected_card_now = roundMoney(t.card);
    s.expected_other_now = roundMoney(t.other); // the card machine · online payments (Instapay, wallets…)
    s.top = db
      .prepare(
        `SELECT oi.name, SUM(oi.qty) qty FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.shift_id = ? AND o.payment_status = 'paid' GROUP BY oi.name ORDER BY qty DESC LIMIT 5`
      )
      .all(id);
    s.tabs = db
      .prepare(
        "SELECT COUNT(*) n, COALESCE(SUM(total), 0) amount FROM orders WHERE account_id IS NOT NULL AND status != 'cancelled' AND created_at >= ? AND created_at <= COALESCE(?, datetime('now'))"
      )
      .get(s.opened_at, s.closed_at);
    s.waste = db
      .prepare(
        `SELECT l.id, l.created_at, g.name, g.unit, -l.change AS qty, l.category, l.note, -l.change * l.unit_cost AS cost
    FROM inventory_log l JOIN ingredients g ON g.id = l.ingredient_id WHERE l.shift_id = ? AND l.reason = 'waste' ORDER BY l.id`
      )
      .all(id);
    if (withCost) s.waste_cost = roundMoney(s.waste.reduce((a, w) => a + w.cost, 0));
    for (const w of s.waste) {
      w.qty = q4(w.qty);
      delete w.cost;
    }
    return s;
  }
  function ownShift(id, user) {
    // the OPEN shift is everyone's (cash in / out, ending it); a finished one only its cashier or a manager
    const s = shiftSummary(id, user.role === 'admin', showShiftProfit(user));
    if (!s) throw new HttpError(404, messageText('Shift not found'));
    if (s.closed_at && s.user_id !== user.id && user.role !== 'admin')
      throw new HttpError(403, messageText('Not your shift'));
    return s;
  }
  return { openDrawer, showShiftProfit, shiftSummary, ownShift };
};
