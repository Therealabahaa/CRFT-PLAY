'use strict';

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
  getPlatform,
  talabatAccount,
  isDate,
  payoutSchedules,
  periodStart,
  moneyFlows,
  moneyOffset,
  moneyPosition,
}) {
  const payMethod = (m) => (['bank', 'drawer'].includes(m) ? m : 'cash');
  function drawerOut(expenseId, amount, reason, user) {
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
    const e = p && db.prepare('SELECT * FROM expenses WHERE purchase_id = ? ORDER BY id LIMIT 1').get(pid);
    if (!p || !e)
      throw new HttpError(
        400,
        messageText('This delivery has no payment recorded (it may be on account — pay it from Bills to pay)')
      );
    if (e.method === 'drawer')
      throw new HttpError(400, messageText('This delivery is already paid from the counter'));
    const s = currentShift(),
      opened = s && db.prepare('SELECT opened_at FROM shifts WHERE id = ?').get(s.id).opened_at;
    if (!s || p.created_at < opened)
      throw new HttpError(
        400,
        messageText('Only a delivery recorded during the shift that is open now can be moved to the counter')
      );
    const shiftId = tx(() => {
      db.prepare("UPDATE expenses SET method = 'drawer' WHERE id = ?").run(e.id);
      return drawerOut(e.id, e.amount, `Delivery #${pid} · ${purchaseNames(pid)}`, user);
    });
    waNotify(
      'important',
      `🗄 توريد #${pid} اتدفع من درج الكاشير — ${arMoney(e.amount)}\n${purchaseNames(pid)}\nوردية #${shiftId} · بواسطة ${user.name} · ${waWhen()}`
    );
    broadcast('menu');
    return { ok: true, shift_id: shiftId, amount: e.amount };
  }

  function paySuppliers({ body, user }) {
    const ids = [
      ...new Set(
        (Array.isArray(body.purchase_ids) ? body.purchase_ids : []).map(Number).filter(Number.isInteger)
      ),
    ];
    if (!ids.length) throw new HttpError(400, messageText('Choose which bills are being paid'));
    const method = body.method === 'transfer' ? 'bank / wallet transfer' : 'cash',
      today = new Date().toLocaleDateString('sv');
    const out = tx(() => {
      let total = 0;
      const names = new Set();
      for (const id of ids) {
        const p = db.prepare('SELECT * FROM purchases WHERE id = ?').get(id);
        if (!p || p.paid) throw new HttpError(400, messageText`Delivery #${id} is not waiting to be paid`);
        db.prepare("UPDATE purchases SET paid = 1, paid_at = datetime('now') WHERE id = ?").run(id);
        if (p.total_cost > 0)
          db.prepare(
            'INSERT INTO expenses(date, category, amount, note, user_id, purchase_id, method, recorded_name) VALUES (?,?,?,?,?,?,?,?)'
          ).run(
            today,
            'Ingredients',
            roundMoney(p.total_cost),
            `Delivery #${id}${p.supplier ? ' · ' + p.supplier : ''} (paid)`,
            user.id,
            id,
            body.method === 'transfer' ? 'bank' : 'cash',
            user.name
          );
        total += p.total_cost;
        names.add(p.supplier || 'a supplier');
      }
      return { total: roundMoney(total), suppliers: [...names] };
    });
    waNotify(
      'important',
      `✅ تم الدفع للمورد — ${out.suppliers.join('، ')}: ${arMoney(out.total)} (${body.method === 'transfer' ? 'تحويل بنكي / محفظة' : 'كاش'})\n${ids.length} توريد (#${ids.join('، #')})\nبواسطة ${user.name} · ${waWhen()}`
    );
    broadcast('menu');
    return out;
  }

  function recordExpense({ body, user }) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '')
      ? body.date
      : new Date().toLocaleDateString('sv');
    const bill = expenseBook.payment(body, date);
    const method = payMethod(body.method),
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
            'INSERT INTO expenses(date, category, amount, note, user_id, method,bill_id,recorded_name) VALUES (?,?,?,?,?,?,?,?)'
          )
          .run(date, cat, roundMoney(num(body.amount)), note, user.id, method, bill?.id ?? null, user.name)
          .lastInsertRowid
      );
      if (method === 'drawer') drawerOut(id, num(body.amount), `${cat}${note ? ' · ' + note : ''}`, user);
      return id;
    });
    broadcast('expenses');
    waNotify(
      'important',
      `💸 مصروف جديد — ${AR_EXPENSE[cat] || cat}: ${arMoney(num(body.amount))}${method === 'drawer' ? ' (من درج الكاشير)' : ''}${note ? '\n' + note : ''}\nبواسطة ${user.name} · ${waWhen()}`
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

  function recordPayout({ body, user }) {
    const platform = getPlatform(body.platform_id ?? 1);
    const amount = roundMoney(num(body.amount));
    if (!(amount > 0 && amount <= 1e9)) throw new HttpError(400, messageText('Enter the payout amount'));
    const ref = str(body.client_ref, 60) || null;
    const prior =
      ref && db.prepare('SELECT id, amount, platform_id FROM talabat_payouts WHERE client_ref=?').get(ref);
    if (prior) {
      if (prior.platform_id !== platform.id || prior.amount !== amount)
        throw new HttpError(409, messageText('This payout was already recorded'));
      return { id: prior.id, balance: talabatAccount(platform.id).total.balance };
    }
    const date = isDate(body.date) ? body.date : new Date().toLocaleDateString('sv');
    const forMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.for_month || ''))
      ? String(body.for_month)
      : null;
    const schedule = body.payout_schedule ?? (forMonth ? 'monthly' : platform.payout_schedule);
    if (!payoutSchedules.includes(schedule))
      throw new HttpError(400, messageText('Choose a valid payout schedule'));
    if (body.date !== undefined) periodStart(String(body.date), 'daily');
    const start = periodStart(body.period_start ?? (forMonth ? forMonth + '-01' : date), schedule);
    if (body.period_start && start !== body.period_start)
      throw new HttpError(400, messageText('Choose the start of the sales period'));
    if (
      schedule !== platform.payout_schedule &&
      !talabatAccount(platform.id).periods.some((r) => r.start === start && r.schedule === schedule)
    )
      throw new HttpError(400, messageText('Choose a sales period for this platform'));
    const how = body.method === 'cash' ? 'cash' : 'online';
    const id = Number(
      db
        .prepare(
          'INSERT INTO talabat_payouts(date, for_month, amount, method, note, user_id, platform_id, client_ref, payout_schedule, period_start) VALUES (?,?,?,?,?,?,?,?,?,?)'
        )
        .run(date, forMonth, amount, how, str(body.note, 200), user.id, platform.id, ref, schedule, start)
        .lastInsertRowid
    );
    waNotify(
      'important',
      `🛵 دفعة من ${platform.name} — ${arMoney(amount)} (${how === 'cash' ? 'كاش' : 'بنك / أونلاين'})${forMonth ? ' عن شهر ' + forMonth : ''}\nالباقي على ${platform.name}: ${arMoney(talabatAccount(platform.id).total.balance)}\nسجّلها ${user.name} · ${waWhen()}`
    );
    return { id, balance: talabatAccount(platform.id).total.balance };
  }

  function removePayout({ params }) {
    // a payment recorded by mistake
    db.prepare('DELETE FROM talabat_payouts WHERE id = ?').run(Number(params.id));
    return { ok: true, balance: talabatAccount().total.balance };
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
    payMethod,
    drawerOut,
    purchaseNames,
    movePurchaseToDrawer,
    paySuppliers,
    recordExpense,
    removeExpense,
    recordPayout,
    removePayout,
    reconcileBalances,
  };
};
