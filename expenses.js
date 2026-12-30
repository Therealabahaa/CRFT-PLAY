'use strict';
// Bills represent obligations. Only the existing expenses table records a payment.
module.exports = function expenseBook({
  db,
  route,
  tx,
  addCol,
  getSettings,
  HttpError,
  str,
  roundMoney: money,
  currencyDigits,
  inDays,
  currentShift,
  broadcast,
  planAllows,
}) {
  const today = () => new Date().toLocaleDateString('sv');
  const month = () => today().slice(0, 7);
  const valid = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m) && m >= '2000-01' && m <= '2199-12';
  const pad = (n) => String(n).padStart(2, '0');
  const length = (m) => new Date(+m.slice(0, 4), +m.slice(5), 0).getDate();
  const next = (m) => (m.endsWith('-12') ? Number(m.slice(0, 4)) + 1 + '-01' : m.slice(0, 5) + pad(+m.slice(5) + 1));
  const enabled = () => getSettings().monthly_expenses_on === '1';
  const fail = (en, ar, status = 400) => {
    throw new HttpError(status, getSettings().language === 'ar' ? ar : en);
  };
  addCol('shift_moves', 'cash_kind', "TEXT NOT NULL DEFAULT 'expense'");
  addCol('shift_moves', 'cash_category', "TEXT NOT NULL DEFAULT ''");
  addCol('expenses', 'bill_id', 'INTEGER');
  db.exec(`CREATE TABLE IF NOT EXISTS monthly_expenses (
   id INTEGER PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL, amount REAL NOT NULL,
   due_day INTEGER NOT NULL, spread INTEGER NOT NULL, next_month TEXT NOT NULL,
   status TEXT NOT NULL DEFAULT 'active', user_id INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS expense_bills (
   id INTEGER PRIMARY KEY, rule_id INTEGER NOT NULL REFERENCES monthly_expenses(id),
   month TEXT NOT NULL, due TEXT NOT NULL, amount REAL NOT NULL, spread INTEGER NOT NULL,
   skipped INTEGER NOT NULL DEFAULT 0, UNIQUE(rule_id,month)
 );
 CREATE UNIQUE INDEX IF NOT EXISTS idx_bill_paid ON expenses(bill_id) WHERE bill_id IS NOT NULL;
 CREATE INDEX IF NOT EXISTS idx_bill_month ON expense_bills(month);`);
  // Preserve the name recorded at entry, even if an account is renamed later.
  // Existing rows can only be resolved to the account name available at upgrade.
  for (const table of ['expenses', 'shift_moves', 'purchases', 'monthly_expenses']) {
    addCol(table, 'recorded_name', 'TEXT');
    db.exec(`UPDATE ${table} SET recorded_name=(SELECT name FROM users WHERE id=${table}.user_id)
      WHERE recorded_name IS NULL AND user_id IS NOT NULL`);
  }
  addCol('monthly_expenses', 'created_at', 'TEXT');
  for (const table of ['shift_moves', 'monthly_expenses', 'expense_bills']) {
    addCol(table, 'edited_name', 'TEXT');
    addCol(table, 'edited_at', 'TEXT');
  }
  // Catch up months missed while the till was off. A unique occurrence and one
  // linked payment per occurrence also protect against retries from another till.
  function renew() {
    if (!enabled()) return;
    const now = month();
    const rules = db.prepare("SELECT * FROM monthly_expenses WHERE status='active' AND next_month<=?").all(now);
    if (!rules.length) return;
    const generate = () => {
      const insert = db.prepare(
        `INSERT OR IGNORE INTO expense_bills(rule_id,month,due,amount,spread) VALUES(?,?,?,?,?)`
      );
      for (const r of rules) {
        for (let m = r.next_month; m <= now; m = next(m)) {
          insert.run(r.id, m, m + '-' + pad(Math.min(r.due_day, length(m))), r.amount, r.spread);
        }
        db.prepare('UPDATE monthly_expenses SET next_month=? WHERE id=?').run(next(now), r.id);
      }
    };
    if (db.isTransaction) generate();
    else tx(generate);
  }
  function settings(body, up, previous) {
    for (const k of ['monthly_expenses_on', 'spread_expenses_on']) {
      if (body[k] === undefined) continue;
      if (!['0', '1'].includes(body[k]) || (body[k] === '1' && !planAllows('pro')))
        fail('Check expense settings.', 'راجع إعدادات المصروفات.');
      if (k === 'monthly_expenses_on' && body[k] !== previous[k]) {
        if (previous[k] === '1') renew();
        else
          db.prepare("UPDATE monthly_expenses SET next_month=? WHERE status='active' AND next_month<?").run(
            month(),
            month()
          );
      }
      up.run(k, body[k]);
    }
  }
  function movement(body, old) {
    const kind = body.cash_kind ?? old?.cash_kind ?? 'expense';
    if (!['expense', 'owner', 'safe'].includes(kind)) fail('Choose a cash out type.', 'اختر نوع السحب.');
    return [kind, kind === 'expense' ? str(body.cash_category ?? old?.cash_category, 40) : ''];
  }
  function checkAmount(value) {
    if (!Number.isFinite(+value) || +value > 1e9 || !(money(+value) > 0))
      fail('Enter a positive amount.', 'أدخل مبلغًا أكبر من صفر.');
    return money(+value);
  }
  const billQuery = `SELECT b.*,r.title,r.category,r.recorded_name scheduled_by,r.created_at scheduled_at,
      e.id expense_id,e.date paid_on,e.method,e.paid_with,e.recorded_name paid_by,e.created_at payment_recorded_at
    FROM expense_bills b JOIN monthly_expenses r ON b.rule_id=r.id LEFT JOIN expenses e ON e.bill_id=b.id`;
  function unpaid(id) {
    const bill = db.prepare(billQuery + ' WHERE b.id=?').get(+id);
    if (!bill || bill.expense_id || bill.skipped)
      fail('This bill is no longer due.', 'هذه الفاتورة لم تعد مستحقة.', 409);
    return bill;
  }
  function payment(body, date) {
    if (body.bill_id == null) return null;
    const bill = unpaid(body.bill_id);
    if (
      date > today() ||
      date < bill.month + '-01' ||
      !valid(date.slice(0, 7)) ||
      +date.slice(8) < 1 ||
      +date.slice(8) > length(date.slice(0, 7))
    )
      fail(
        'Choose a payment date from the bill month through today.',
        'اختر تاريخ السداد من بداية شهر الفاتورة حتى اليوم.'
      );
    if (checkAmount(body.amount) !== bill.amount)
      fail('Bill amount changed. Refresh and check the amount.', 'تغير مبلغ الفاتورة. حدّث الصفحة وراجع المبلغ.', 409);
    return bill;
  }
  const changed = () => {
    broadcast('expenses');
    return { ok: true };
  };
  route('POST', '/api/expenses/rules', [], ({ body, user }) => {
    if (!enabled()) fail('Enable monthly expenses first.', 'فعّل المصروفات الشهرية أولًا.');
    const title = str(body.title, 90),
      category = str(body.category, 40),
      amount = checkAmount(body.amount),
      day = Number(body.due_day);
    if (!title || !category || !Number.isInteger(day) || day < 1 || day > 31 || !valid(body.starts))
      fail('Check name, category, month and due day.', 'راجع الاسم والفئة والشهر ويوم الاستحقاق.');
    const spread = body.spread == null ? getSettings().spread_expenses_on === '1' : body.spread === true;
    const id = tx(() => {
      const result = db
        .prepare(
          `INSERT INTO monthly_expenses(title,category,amount,due_day,spread,next_month,user_id,recorded_name,created_at) VALUES(?,?,?,?,?,?,?,?,datetime('now'))`
        )
        .run(title, category, amount, day, +spread, body.starts, user.id, user.name);
      renew();
      return Number(result.lastInsertRowid);
    });
    changed();
    return { id };
  });
  route('PUT', '/api/expenses/rules/:id', [], ({ params, body, user }) => {
    renew();
    const r = db.prepare('SELECT * FROM monthly_expenses WHERE id=?').get(+params.id);
    if (!r || r.status === 'ended') fail('This schedule has ended.', 'انتهى هذا الجدول.', 409);
    const status = body.status ?? r.status;
    if (!['active', 'paused', 'ended'].includes(status)) fail('Invalid status.', 'حالة غير صحيحة.');
    const amount = checkAmount(body.amount ?? r.amount),
      day = Number(body.due_day ?? r.due_day);
    if (!Number.isInteger(day) || day < 1 || day > 31) fail('Choose a day from 1 to 31.', 'اختر يومًا من ١ إلى ٣١.');
    const start = r.next_month < month() ? month() : r.next_month;
    db.prepare(
      "UPDATE monthly_expenses SET status=?,amount=?,due_day=?,next_month=?,edited_name=?,edited_at=datetime('now') WHERE id=?"
    ).run(status, amount, day, start, user.name, r.id);
    renew();
    return changed();
  });
  route('PUT', '/api/expenses/bills/:id', [], ({ params, body, user }) => {
    const b = unpaid(params.id);
    const skip = body.skip === true;
    db.prepare("UPDATE expense_bills SET skipped=?,amount=?,edited_name=?,edited_at=datetime('now') WHERE id=?").run(
      +skip,
      skip ? b.amount : checkAmount(body.amount),
      user.name,
      b.id
    );
    return changed();
  });
  // Subtract cumulative minor units at both boundaries. A two-decimal 100
  // spread over 31 days still sums to exactly 100 across daily reports.
  function period(from, to) {
    renew();
    const categories = db
      .prepare(
        `SELECT e.category, e.purchase_id IS NOT NULL AS stock,SUM(e.amount) amount
     FROM expenses e LEFT JOIN expense_bills b ON e.bill_id=b.id WHERE e.date BETWEEN ? AND ? AND COALESCE(b.spread,0)=0
     GROUP BY e.category,stock`
      )
      .all(from, to);
    const shares = [],
      factor = 10 ** currencyDigits();
    for (const b of db
      .prepare(billQuery + ' WHERE b.month BETWEEN ? AND ? AND b.spread=1 AND b.skipped=0 ORDER BY b.month,b.id')
      .iterate(from.slice(0, 7), to.slice(0, 7))) {
      const days = length(b.month),
        start = from.slice(0, 7) === b.month ? +from.slice(8) : 1,
        end = to.slice(0, 7) === b.month ? +to.slice(8) : days;
      if (start > end) continue;
      const through = (d) => Math.round((Math.round(b.amount * factor) * d) / days);
      const cost = (through(end) - through(start - 1)) / factor;
      shares.push({
        month: b.month,
        title: b.title,
        category: b.category,
        amount: b.amount,
        cost,
        days: end - start + 1,
        paid_on: b.paid_on,
      });
      const row = categories.find((c) => !c.stock && c.category === b.category);
      if (row) row.amount += cost;
      else categories.push({ category: b.category, stock: 0, amount: cost });
    }
    const total = (rows) => money(rows.reduce((n, x) => n + x.amount, 0));
    categories.forEach((c) => (c.amount = money(c.amount)));
    return {
      categories: categories.sort((a, b) => b.amount - a.amount),
      shares,
      daily: money(shares.reduce((n, x) => n + x.cost, 0)),
      op: total(categories.filter((c) => !c.stock)),
      stock: total(categories.filter((c) => c.stock)),
      labour: total(categories.filter((c) => !c.stock && c.category === 'Salaries')),
    };
  }
  function ledger(from, to) {
    const list = db
      .prepare(
        `SELECT e.id,e.date,e.amount,e.category,e.note,e.method,e.paid_with,e.purchase_id,e.payroll_id,e.bill_id,
     b.month,b.spread,e.user_id staff_id,COALESCE(e.recorded_name,u.name) staff,e.created_at recorded_at,
     r.recorded_name scheduled_by,r.created_at scheduled_at,b.edited_name bill_edited_by,b.edited_at bill_edited_at,
     p.recorded_name received_by,p.created_at received_at,m.recorded_name drawer_by,m.created_at drawer_at,
     m.shift_id,s.closed_at,CASE WHEN e.purchase_id IS NOT NULL THEN 'stock' WHEN e.payroll_id IS NOT NULL THEN 'payroll' WHEN b.id IS NOT NULL THEN 'monthly' ELSE 'expense' END kind
     FROM expenses e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN expense_bills b ON b.id=e.bill_id
     LEFT JOIN monthly_expenses r ON r.id=b.rule_id LEFT JOIN purchases p ON p.id=e.purchase_id
     LEFT JOIN shift_moves m ON m.expense_id=e.id LEFT JOIN shifts s ON s.id=m.shift_id WHERE e.date BETWEEN ? AND ?`
      )
      .all(from, to);
    const moves = db
      .prepare(
        `SELECT m.id move_id,date(m.created_at,'localtime') date,-m.amount amount, m.reason note,m.shift_id,s.closed_at,
     m.user_id staff_id,COALESCE(m.recorded_name,u.name) staff,m.created_at recorded_at,m.edited_name edited_by,m.edited_at,
     m.cash_category category,'drawer' method,CASE WHEN m.is_refund THEN 'refund' WHEN m.cash_kind='expense' THEN 'manual' ELSE m.cash_kind END kind
     FROM shift_moves m JOIN shifts s ON s.id=m.shift_id LEFT JOIN users u ON u.id=m.user_id
     WHERE m.amount<0 AND m.expense_id IS NULL AND ` + inDays('m.created_at')
      )
      .all(from, to);
    return list.concat(moves).sort((a, b) => b.date.localeCompare(a.date) || (b.id || b.move_id) - (a.id || a.move_id));
  }
  // what a stock payment bought: the items of its delivery and what each one cost
  function withItems(entries) {
    const lines = db.prepare(
        `SELECT g.name, g.unit, SUM(i.base_qty) qty, SUM(i.total_cost) cost FROM purchase_items i JOIN ingredients g ON g.id=i.ingredient_id
     WHERE i.purchase_id=? GROUP BY i.ingredient_id ORDER BY MIN(i.id)`
      ),
      known = new Map();
    return entries.map((e) => {
      if (!e.purchase_id) return e;
      if (!known.has(e.purchase_id))
        known.set(e.purchase_id, lines.all(e.purchase_id).map((l) => ({ ...l, cost: money(l.cost) })));
      const items = known.get(e.purchase_id);
      return { ...e, items, items_total: money(items.reduce((n, l) => n + l.cost, 0)) };
    });
  }
  route('GET', '/api/expenses/reminder', [], () => {
    renew();
    return db
      .prepare(
        'SELECT COUNT(*) count FROM expense_bills b LEFT JOIN expenses e ON e.bill_id=b.id WHERE b.skipped=0 AND e.id IS NULL AND b.due<=?'
      )
      .get(today());
  });
  route('GET', '/api/expenses/month', [], ({ query }) => {
    const m = query.month || month();
    if (!valid(m)) fail('Select a valid month.', 'اختر شهرًا صحيحًا.');
    const from = m + '-01',
      to = m + '-' + length(m);
    const p = period(from, to),
      entries = ledger(from, to);
    const bills = db
      .prepare(
        billQuery + ` WHERE b.skipped=0 AND (b.month=? OR (?=? AND b.month<? AND e.id IS NULL)) ORDER BY b.due,b.id`
      )
      .all(m, m, month(), m);
    const total = (f) => money(entries.filter(f).reduce((a, x) => a + x.amount, 0));
    const rules = db.prepare("SELECT * FROM monthly_expenses WHERE status!='ended' ORDER BY title,id").all();
    return {
      month: m,
      entries: withItems(entries),
      bills,
      rules,
      enabled: enabled(),
      shift: currentShift()?.id,
      operating: money(p.op + total((e) => e.kind === 'manual')),
      drawer: total((e) => e.method === 'drawer'),
      stock: p.stock,
      daily: p.daily,
      due: money(bills.filter((b) => !b.expense_id).reduce((a, b) => a + b.amount, 0)),
    };
  });
  return { movement, settings, period, ledger, payment };
};
