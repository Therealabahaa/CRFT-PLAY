'use strict';

const crypto = require('node:crypto');
const { LEFT, ON_ACCOUNT } = require('./supplier-owed');

module.exports = function settlements({
  db,
  tx,
  currentShift,
  HttpError,
  messageText,
  roundMoney,
  str,
  num,
  waNotify,
  arMoney,
  waWhen,
  broadcast,
  expenseBook,
  AR_EXPENSE,
  moneyFlows,
  moneyOffset,
  moneyPosition,
  validMethods,
  paymentNames,
  AR_METHOD,
  twin,
}) {
  // Where the money for a delivery or an expense came from: the cashier's drawer, the owner's cash or the bank / online balance. For the
  // last one, paid_with says which of the lounge's payment methods it was (Settings → Payments)
  function moneyFrom(chosen, paidWith) {
    const method = ['bank', 'drawer'].includes(chosen) ? chosen : 'cash';
    if (method !== 'bank' || !paidWith)
      return {
        method,
        paid_with: null,
        name: { drawer: 'من درج الكاشير', cash: 'كاش من المالك', bank: 'تحويل بنكي / محفظة' }[method],
      };
    if (paidWith === 'cash' || !validMethods().includes(paidWith))
      throw new HttpError(400, messageText('Choose a payment method'));
    return { method, paid_with: paidWith, name: AR_METHOD[paidWith] || paymentNames()[paidWith] };
  }
  function drawerOut(expenseId, amount, reason, user) {
    if (twin)
      throw new HttpError(
        400,
        messageText('Money from the drawer is taken at the lounge — choose another way it was paid')
      );
    const s = currentShift();
    if (!s)
      throw new HttpError(
        400,
        messageText(
          'No shift is open, so nothing can be paid from the counter — start a shift first, or choose another way it was paid'
        )
      );
    db.prepare(
      'INSERT INTO shift_moves(shift_id, amount, reason, user_id, expense_id, recorded_name) VALUES (?,?,?,?,?,?)'
    ).run(s.id, -roundMoney(amount), str(reason, 100), user.id, expenseId, user.name);
    return s.id;
  }
  const purchaseNames = (pid) =>
    db
      .prepare(
        "SELECT group_concat(g.name, ', ') s FROM purchase_items i JOIN ingredients g ON g.id = i.ingredient_id WHERE i.purchase_id = ?"
      )
      .get(pid).s || '';
  // a delivery recorded as paid in cash that really came out of the drawer (e.g. it was recorded before this choice existed): move it to the counter.
  // Only while the shift it was recorded in is still open — once a shift is counted and closed, its drawer can't change any more.

  function movePurchaseToDrawer({ params, user }) {
    const pid = Number(params.id),
      p = db.prepare('SELECT * FROM purchases WHERE id = ?').get(pid);
    const [e, more] = p
      ? db.prepare('SELECT * FROM expenses WHERE purchase_id = ? ORDER BY id').all(pid)
      : [];
    if (!p || !e)
      throw new HttpError(
        400,
        messageText('This delivery has no payment recorded (it may be on account — pay it from Bills to pay)')
      );
    if (e.method === 'drawer')
      throw new HttpError(400, messageText('This delivery is already paid from the counter'));
    if (more || !p.paid)
      throw new HttpError(
        400,
        messageText('This delivery is paid in parts. Each payment already says where its money came from')
      );
    const s = currentShift(),
      opened = s && db.prepare('SELECT opened_at FROM shifts WHERE id = ?').get(s.id).opened_at;
    if (!s || p.created_at < opened)
      throw new HttpError(
        400,
        messageText('Only a delivery recorded during the shift that is open now can be moved to the counter')
      );
    const shiftId = tx(() => {
      db.prepare("UPDATE expenses SET method = 'drawer', paid_with = NULL WHERE id = ?").run(e.id);
      return drawerOut(e.id, e.amount, `Delivery #${pid} · ${purchaseNames(pid)}`, user);
    });
    waNotify(
      'important',
      `🗄 توريد #${pid} اتدفع من درج الكاشير — ${arMoney(e.amount)}\n${purchaseNames(pid)}\nوردية #${shiftId} · بواسطة ${user.name} · ${waWhen()}`
    );
    broadcast('menu');
    return { ok: true, shift_id: shiftId, amount: e.amount };
  }

  // a supplier is paid from 'drawer', 'cash' or with one of the lounge's payment methods. 'transfer' is what older pages send
  function supplierSource(chosen = 'cash') {
    if (['drawer', 'cash'].includes(chosen)) return moneyFrom(chosen);
    return chosen === 'transfer' ? moneyFrom('bank') : moneyFrom('bank', chosen || 'none');
  }

  // The whole of the chosen deliveries, or an amount: then the oldest is paid first and the last one reached keeps what is left of it.
  // owed = what the page showed as left on them: if somebody paid meanwhile (or the button was pressed twice) nothing is paid again
  function paySuppliers({ body, user }) {
    const ids = [
      ...new Set(
        (Array.isArray(body.purchase_ids) ? body.purchase_ids : []).map(Number).filter(Number.isInteger)
      ),
    ].sort((a, b) => a - b);
    if (!ids.length) throw new HttpError(400, messageText('Choose which bills are being paid'));
    const from = supplierSource(body.method),
      today = new Date().toLocaleDateString('sv');
    const out = tx(() => {
      const bill = db.prepare(
          `SELECT p.id, p.supplier, p.paid, ${LEFT} AS owed FROM purchases p WHERE p.id = ?`
        ),
        bills = ids.map((id) => {
          const p = bill.get(id);
          if (!p || p.paid) throw new HttpError(400, messageText`Delivery #${id} is not waiting to be paid`);
          return { ...p, owed: roundMoney(p.owed) };
        });
      const owed = roundMoney(bills.reduce((a, p) => a + p.owed, 0)),
        part = body.amount !== undefined,
        total = part ? roundMoney(num(body.amount)) : owed;
      if ((part || body.owed !== undefined) && roundMoney(num(body.owed, -1)) !== owed)
        throw new HttpError(
          409,
          messageText('What you owe on these bills changed. Check what is left, then pay again')
        );
      if (total < 0 || (!total && owed))
        throw new HttpError(400, messageText('Enter how much you are paying'));
      if (total > owed)
        throw new HttpError(400, messageText`You owe ${owed} on these bills. Enter that or less`);
      let rest = total;
      const paid = [],
        ref = crypto.randomUUID();
      for (const p of bills) {
        const amount = Math.min(rest, p.owed),
          whole = amount === p.owed;
        if (!amount && !whole) break;
        rest = roundMoney(rest - amount);
        paid.push(p.id);
        if (whole)
          db.prepare("UPDATE purchases SET paid = 1, paid_at = datetime('now') WHERE id = ?").run(p.id);
        if (!amount) continue;
        const eid = Number(
          db
            .prepare(
              'INSERT INTO expenses(date, category, amount, note, user_id, purchase_id, method, paid_with, pay_ref, recorded_name) VALUES (?,?,?,?,?,?,?,?,?,?)'
            )
            .run(
              today,
              'Ingredients',
              amount,
              `Delivery #${p.id}${p.supplier ? ' · ' + p.supplier : ''} ${whole ? '(paid)' : '(part paid)'}`,
              user.id,
              p.id,
              from.method,
              from.paid_with,
              ref,
              user.name
            ).lastInsertRowid
        );
        if (from.method === 'drawer')
          drawerOut(eid, amount, `Delivery #${p.id}${p.supplier ? ' · ' + p.supplier : ''}`, user);
      }
      return {
        total,
        left: roundMoney(owed - total),
        paid,
        suppliers: [...new Set(bills.map((p) => p.supplier || 'a supplier'))],
      };
    });
    waNotify(
      'important',
      `✅ تم الدفع للمورد — ${out.suppliers.join('، ')}: ${arMoney(out.total)} (${from.name})\n${out.left ? `الباقي من الفواتير دي: ${arMoney(out.left)}\n` : ''}${out.paid.length} توريد (#${out.paid.join('، #')})\nبواسطة ${user.name} · ${waWhen()}`
    );
    broadcast('menu');
    return { total: out.total, left: out.left, suppliers: out.suppliers };
  }

  // A payment to a supplier typed wrong is taken back whole: its amount is owed on the bills again and goes back to where it came from.
  // ids, amount and at are the payment as the page showed it: anything else (undone meanwhile, another one) is left alone
  function undoSupplierPayment({ body, user }) {
    const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(Number).filter(Number.isInteger))];
    const out = tx(() => {
      const one = db.prepare(
        `SELECT e.id, e.amount, e.created_at, e.method, e.paid_with, p.id AS bill, p.supplier, m.id AS move, s.closed_at
        FROM expenses e JOIN purchases p ON p.id = e.purchase_id LEFT JOIN shift_moves m ON m.expense_id = e.id
          LEFT JOIN shifts s ON s.id = m.shift_id WHERE e.id = ? AND ${ON_ACCOUNT}`
      );
      const rows = ids.map((id) => one.get(id)),
        total = roundMoney(rows.reduce((a, r) => a + (r?.amount || 0), 0));
      if (
        !rows.length ||
        rows.some((r) => !r) ||
        total !== num(body.amount) ||
        rows[0].created_at !== body.at
      )
        throw new HttpError(409, messageText('This payment changed or was already undone. Check the list'));
      if (rows.some((r) => r.closed_at))
        throw new HttpError(
          400,
          messageText('This was paid from a drawer that is already counted and closed, so it can’t be undone')
        );
      for (const r of rows) {
        if (r.move) db.prepare('DELETE FROM shift_moves WHERE id = ?').run(r.move);
        db.prepare('DELETE FROM expenses WHERE id = ?').run(r.id);
        db.prepare('UPDATE purchases SET paid = 0, paid_at = NULL WHERE id = ?').run(r.bill);
        // what else was paid on this bill no longer finishes it
        db.prepare(
          "UPDATE expenses SET note = substr(note, 1, length(note) - 6) || '(part paid)' WHERE purchase_id = ? AND note LIKE '% (paid)'"
        ).run(r.bill);
      }
      return { total, first: rows[0], suppliers: [...new Set(rows.map((r) => r.supplier || 'a supplier'))] };
    });
    const { method, paid_with } = out.first;
    waNotify(
      'important',
      `↩️ اتمسحت دفعة للمورد — ${out.suppliers.join('، ')}: ${arMoney(out.total)} (${paid_with ? AR_METHOD[paid_with] || paymentNames()[paid_with] : moneyFrom(method).name})\nالمبلغ رجع مستحق على الفواتير\nبواسطة ${user.name} · ${waWhen()}`
    );
    broadcast('menu');
    broadcast('expenses');
    return { total: out.total };
  }

  function recordExpense({ body, user }) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '')
      ? body.date
      : new Date().toLocaleDateString('sv');
    const bill = expenseBook.payment(body, date);
    const from = moneyFrom(body.method, body.paid_with),
      { method } = from,
      cat = bill?.category || str(body.category, 40);
    const note = bill
      ? str([bill.title, bill.month, str(body.note)].filter(Boolean).join(' · '), 200)
      : str(body.note, 200);
    if (!(roundMoney(num(body.amount)) > 0) || num(body.amount) > 1e9 || !cat)
      throw new HttpError(400, messageText('Category and amount required'));
    if (method === 'drawer' && date !== new Date().toLocaleDateString('sv'))
      throw new HttpError(
        400,
        messageText('Money paid from the counter is taken from today’s open shift — set the date to today')
      );
    const eid = tx(() => {
      const id = Number(
        db
          .prepare(
            'INSERT INTO expenses(date, category, amount, note, user_id, method, paid_with, bill_id, recorded_name) VALUES (?,?,?,?,?,?,?,?,?)'
          )
          .run(
            date,
            cat,
            roundMoney(num(body.amount)),
            note,
            user.id,
            method,
            from.paid_with,
            bill?.id ?? null,
            user.name
          ).lastInsertRowid
      );
      if (method === 'drawer') drawerOut(id, num(body.amount), `${cat}${note ? ' · ' + note : ''}`, user);
      return id;
    });
    broadcast('expenses');
    waNotify(
      'important',
      `💸 مصروف جديد — ${AR_EXPENSE[cat] || cat}: ${arMoney(num(body.amount))}${method === 'drawer' || from.paid_with ? ` (${from.name})` : ''}${note ? '\n' + note : ''}\nبواسطة ${user.name} · ${waWhen()}`
    );
    return { id: eid };
  }

  function removeExpense({ params }) {
    const e = db.prepare('SELECT purchase_id FROM expenses WHERE id = ?').get(Number(params.id));
    if (e?.purchase_id)
      throw new HttpError(
        400,
        messageText('This expense comes from a stock delivery, so it can’t be deleted here')
      );
    if (db.prepare('SELECT 1 FROM expenses WHERE id = ? AND payroll_id IS NOT NULL').get(Number(params.id)))
      throw new HttpError(
        400,
        messageText('This is a paid salary — reopen that month in Payroll to remove it')
      );
    // paid from the counter: its Cash OUT goes too — but not once that shift is counted and closed (its drawer can't change any more)
    const mv = db
      .prepare(
        'SELECT m.id, s.closed_at FROM shift_moves m JOIN shifts s ON s.id = m.shift_id WHERE m.expense_id = ?'
      )
      .get(Number(params.id));
    if (mv?.closed_at)
      throw new HttpError(
        400,
        messageText(
          'This was paid from the counter in a shift that is already closed, so it can’t be deleted'
        )
      );
    tx(() => {
      if (mv) db.prepare('DELETE FROM shift_moves WHERE id = ?').run(mv.id);
      db.prepare('DELETE FROM expenses WHERE id = ?').run(Number(params.id));
    });
    broadcast('expenses');
    return { ok: true };
  }

  function reconcileBalances({ body, user }) {
    // "I counted X" — corrects the figure; the gap is kept as an adjustment and logged
    // FIN-003: validate the whole count before writing either offset or its audit record.
    return tx(() => {
      const f = moneyFlows(),
        up = db.prepare(
          `INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        );
      const counts = [];
      for (const [kind, base] of [
        ['cash', f.cash_net],
        ['bank', f.bank_net],
      ]) {
        const raw = body[kind];
        if (raw === undefined || raw === null || String(raw).trim() === '') continue;
        const counted = roundMoney(num(raw, NaN));
        if (!Number.isFinite(counted) || Math.abs(counted) > 1e10)
          throw new HttpError(
            400,
            messageText`Enter ${kind === 'cash' ? messageText('the cash you counted') : messageText('the bank / online balance')} as a number`
          );
        counts.push({ kind, base, counted });
      }
      if (!counts.length)
        throw new HttpError(400, messageText('Enter the cash you counted and/or the bank balance'));
      for (const { kind, base, counted } of counts) {
        const before = roundMoney(base + moneyOffset(kind));
        up.run('money_' + kind + '_offset', String(roundMoney(counted - base)));
        db.prepare('INSERT INTO money_checks(kind, counted, computed, user_id) VALUES (?,?,?,?)').run(
          kind,
          counted,
          before,
          user.id
        );
      }
      return moneyPosition();
    });
  }

  return {
    moneyFrom,
    drawerOut,
    purchaseNames,
    movePurchaseToDrawer,
    paySuppliers,
    undoSupplierPayment,
    recordExpense,
    removeExpense,
    reconcileBalances,
  };
};
