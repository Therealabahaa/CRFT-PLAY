'use strict';

const { num } = require('../validation');

// Read recorded balances and movements. Posting and reconciliation stay with
// the original transaction handlers, which also read these same balances.
module.exports = function balanceQueries({
  db,
  roundMoney,
  inDays,
  OWED,
  OPEN_TAB,
  accountRow,
}) {
  const accountBalances = () =>
    db
      .prepare(
        `SELECT a.id, a.name, a.active, COALESCE(SUM(${OWED}), 0) AS balance, COUNT(o.id) AS open_orders
  FROM accounts a LEFT JOIN orders o ON o.account_id = a.id AND o.payment_status = 'unpaid' AND o.status != 'cancelled' GROUP BY a.id ORDER BY a.active DESC, a.name`
      )
      .all()
      .filter((a) => a.active || a.balance > 0)
      .map((a) => ({ ...a, balance: roundMoney(a.balance) }));

  function accountHistory({ params }) {
    const a = accountRow(params.id);
    const sel = `SELECT o.id, o.number, o.created_at, o.paid_at, o.total, o.paid_total, o.payment_method, u.name AS staff_name, ROUND(${OWED}, 4) AS owed,
    (SELECT group_concat(qty || '× ' || name, ', ') FROM order_items WHERE order_id = o.id) AS summary FROM orders o LEFT JOIN users u ON u.id = o.user_id`;
    const open = db
      .prepare(
        `${sel} WHERE o.account_id = ? AND o.payment_status = 'unpaid' AND o.status != 'cancelled' ORDER BY o.id`
      )
      .all(a.id)
      .map((o) => ({ ...o, owed: roundMoney(o.owed) }));
    return {
      ...a,
      open,
      balance: roundMoney(open.reduce((s, o) => s + o.owed, 0)),
      amounts: db
        .prepare(
          `SELECT p.method, SUM(p.amount) amount, p.paid_at, u.name AS cashier_name FROM order_payments p JOIN orders o ON o.id = p.order_id LEFT JOIN users u ON u.id = p.cashier_id
      WHERE o.account_id = ? AND o.pay_parts = 1 AND o.status != 'cancelled' GROUP BY p.paid_at, p.method, p.cashier_id ORDER BY p.paid_at DESC LIMIT 10`
        )
        .all(a.id)
        .map((r) => ({ ...r, amount: roundMoney(r.amount) })),
      paid: db
        .prepare(
          `${sel} WHERE o.account_id = ? AND o.payment_status = 'paid' ORDER BY o.paid_at DESC, o.id DESC LIMIT 15`
        )
        .all(a.id),
    };
  }

  function expenseHistory({ query }) {
    const from = query.from || '0000-01-01',
      to = query.to || '9999-12-31';
    return db
      .prepare(
        'SELECT e.*, COALESCE(e.recorded_name,u.name) AS staff FROM expenses e LEFT JOIN users u ON u.id = e.user_id WHERE e.date BETWEEN ? AND ? ORDER BY e.date DESC, e.id DESC'
      )
      .all(from, to);
  }

  function supplierBalances() {
    const rows = db
      .prepare(
        'SELECT p.id, p.date, p.supplier, p.total_cost FROM purchases p WHERE p.paid = 0 ORDER BY p.supplier, p.id'
      )
      .all();
    const lines = db.prepare(
      'SELECT g.name, g.unit, pi.base_qty FROM purchase_items pi JOIN ingredients g ON g.id = pi.ingredient_id WHERE pi.purchase_id = ?'
    );
    const by = new Map();
    for (const p of rows) {
      p.lines = lines.all(p.id).map((l) => ({ name: l.name, unit: l.unit, qty: l.base_qty }));
      const k = p.supplier || '(no name)';
      if (!by.has(k)) by.set(k, { supplier: k, owed: 0, bills: [] });
      const s = by.get(k);
      s.owed = roundMoney(s.owed + p.total_cost);
      s.bills.push(p);
    }
    const suppliers = [...by.values()];
    return { suppliers, total: roundMoney(suppliers.reduce((a, s) => a + s.owed, 0)) };
  }

  const moneyOffset = (k) =>
    num(db.prepare('SELECT value FROM settings WHERE key = ?').get('money_' + k + '_offset')?.value);
  function moneyFlows(from = null, to = null) {
    // all time, or between two local dates
    const A = from ? [from, to] : [],
      dt = (c) => (from ? `AND ${inDays(c)}` : ''),
      dd = (c) => (from ? `AND ${c} BETWEEN ? AND ?` : '');
    // money taken (✂ parts of a bill still open count too: the cash is in the drawer)
    const sales = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN p.method = 'cash' THEN p.amount + p.tip ELSE 0 END), 0) cash,
      COALESCE(SUM(CASE WHEN p.method IN ('card', 'other', 'instapay', 'vodafone') OR p.method GLOB 'pm_*' THEN p.amount + p.tip ELSE 0 END), 0) bank FROM order_payments p JOIN orders o ON o.id = p.order_id
      WHERE o.payment_status IN ('paid', 'unpaid') AND o.status != 'cancelled' ${dt('p.paid_at')}`
      )
      .get(...A);
    const shiftMoney = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN t.method='cash' THEN t.amount ELSE 0 END),0) cash,
    COALESCE(SUM(CASE WHEN t.method!='cash' THEN t.amount ELSE 0 END),0) bank
    FROM shift_tenders t JOIN shifts s ON s.id=t.shift_id WHERE 1=1 ${dt('s.closed_at')}`
      )
      .get(...A);
    // A later return does not change the original shift's declared amounts.
    const returned = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN method='cash' THEN amount ELSE 0 END),0) cash,
    COALESCE(SUM(CASE WHEN method!='cash' THEN amount ELSE 0 END),0) bank
    FROM shift_tender_refunds WHERE 1=1 ${dt('created_at')}`
      )
      .get(...A);
    sales.cash += shiftMoney.cash - returned.cash;
    sales.bank += shiftMoney.bank - returned.bank;
    const mv = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0) cin, COALESCE(SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END), 0) cout
    FROM shift_moves WHERE is_refund=0 AND cash_kind<>'safe' ${dt('created_at')}`
      )
      .get(...A); // a refund of an old sale is already left out of the sales above
    const diff = db
      .prepare(
        `SELECT COALESCE(SUM(difference), 0) d FROM shifts WHERE closed_at IS NOT NULL ${dt('closed_at')}`
      )
      .get(...A).d;
    // paid from the counter ('drawer') is left out here: it is already counted above as cash taken out of the drawer (its Cash OUT)
    const ex = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN method = 'cash' THEN amount ELSE 0 END), 0) cash, COALESCE(SUM(CASE WHEN method = 'bank' THEN amount ELSE 0 END), 0) bank FROM expenses WHERE 1 = 1 ${dd('date')}`
      )
      .get(...A);
    const r = {
      sales_cash: roundMoney(sales.cash),
      sales_bank: roundMoney(sales.bank),
      drawer_in: roundMoney(mv.cin),
      drawer_out: roundMoney(mv.cout),
      short_over: roundMoney(diff),
      spent_cash: roundMoney(ex.cash),
      spent_bank: roundMoney(ex.bank),
    };
    r.cash_net = roundMoney(
      r.sales_cash + r.drawer_in - r.drawer_out + r.short_over - r.spent_cash
    );
    r.bank_net = roundMoney(r.sales_bank - r.spent_bank);
    return r;
  }
  function moneyPosition() {
    const f = moneyFlows(),
      checks = db
        .prepare(
          'SELECT c.created_at, c.kind, c.counted, c.computed, u.name AS staff FROM money_checks c LEFT JOIN users u ON u.id = c.user_id ORDER BY c.id DESC LIMIT 6'
        )
        .all();
    return {
      cash: roundMoney(f.cash_net + moneyOffset('cash')),
      bank: roundMoney(f.bank_net + moneyOffset('bank')),
      suppliers_owed: roundMoney(
        db.prepare('SELECT COALESCE(SUM(total_cost), 0) s FROM purchases WHERE paid = 0').get().s
      ),
      // FIN-001: what is left on each open tab order after its part payments, as the account balances show.
      tabs_owed: roundMoney(
        db.prepare(`SELECT COALESCE(SUM(${OWED}), 0) s FROM orders o WHERE ${OPEN_TAB}`).get().s
      ),
      adjusted: { cash: moneyOffset('cash'), bank: moneyOffset('bank') },
      checks,
    };
  }

  return {
    accountBalances,
    accountHistory,
    expenseHistory,
    supplierBalances,
    moneyOffset,
    moneyFlows,
    moneyPosition,
  };
};
