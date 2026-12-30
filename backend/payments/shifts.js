'use strict';

const { HttpError, num, str } = require('../validation');

// Shift lifecycle on the one till: the open shift, starting one, cash in and out (and correcting them while the shift is
// open), closing with counted cash, card and transfers or entered payment totals, and naming it. Owners are told by Telegram.
module.exports = function shifts({
  db,
  tx,
  messageText,
  roundMoney,
  utcMs,
  getSettings,
  currentShift,
  blindShift,
  shiftSummary,
  showShiftProfit,
  ownShift,
  newShiftLabel,
  restartsNumbers,
  shiftList,
  shiftLabelAr,
  ORDERS_BEFORE,
  OPEN_TABLE,
  validMethods,
  paymentNames,
  expenseBook,
  broadcast,
  waNotify,
  waConfig,
  waReady,
  tgSendDoc,
  pdfShift,
  logError,
  arMoney,
  waWhen,
}) {
  function viewCurrentShift({ user }) {
    const c = currentShift(); // the one open shift — whoever is signed in works on it
    const r =
      c &&
      db
        .prepare(
          "SELECT date(opened_at, 'localtime') < date('now', 'localtime') AS stale FROM shifts WHERE id = ?"
        )
        .get(c.id);
    return {
      shift: c
        ? { ...blindShift(shiftSummary(c.id, false, showShiftProfit(user)), user), stale: !!r.stale }
        : null,
    }; // stale = opened on an earlier day and never closed
  }
  function openShift({ body, user }) {
    const open = currentShift();
    if (open) throw new HttpError(400, messageText('A shift is already open — sell on it, or end it first'));
    // every shift starts with an EMPTY drawer (0): the takings are taken out at the end of each shift, so the count is simply what came in
    const label = newShiftLabel(body.label);
    const id = Number(
      db
        .prepare(
          `INSERT INTO shifts(user_id, opening_cash, label, numbers_restart, orders_before) VALUES (?, 0, ?, ?, ${ORDERS_BEFORE})`
        )
        .run(user.id, label, restartsNumbers(label)).lastInsertRowid
    );
    waNotify(
      'important',
      label
        ? `▶️ بدأت ${shiftLabelAr(label)} #${id} — فتحها ${user.name}\nالبداية: ${waWhen()}`
        : `▶️ بدأت الوردية #${id} — ${user.name}\nالبداية: ${waWhen()}`
    );
    return { shift: blindShift(shiftSummary(id, false, showShiftProfit(user)), user) };
  }
  function addMovement({ params, body, user }) {
    const s = ownShift(Number(params.id), user);
    if (s.closed_at) throw new HttpError(400, messageText('Shift is closed'));
    // Cash IN (money added to the drawer, e.g. change) or Cash OUT (money taken from it to pay for something)
    const out = body.type !== 'in',
      amt = num(body.amount);
    if (!(amt > 0) || amt > 1e7 || !str(body.reason))
      throw new HttpError(400, messageText('Enter an amount and a reason'));
    const [kind, category] = expenseBook.movement(out ? body : {});
    db.prepare(
      'INSERT INTO shift_moves(shift_id, amount, reason, user_id,cash_kind,cash_category,recorded_name) VALUES (?,?,?,?,?,?,?)'
    ).run(
      s.id,
      out ? -roundMoney(amt) : roundMoney(amt),
      str(body.reason, 100),
      user.id,
      kind,
      category,
      user.name
    );
    broadcast('expenses');
    waNotify(
      'important',
      `${out ? '⬆️ سحب كاش من الدرج' : '⬇️ إيداع كاش في الدرج'} — ${arMoney(amt)}\nالسبب: ${str(body.reason, 100)}\nبواسطة ${user.name} · وردية #${s.id} · ${waWhen()}`
    );
    return { shift: blindShift(shiftSummary(s.id, false, showShiftProfit(user)), user) };
  }
  // fix a Cash IN / OUT typed wrong (amount or reason), or remove it — only while its shift is open (a counted, closed drawer can't change). One made by
  // "paid from the counter" (an expense / delivery) or by refunding an old sale is changed there, not here. The owners are told either way.
  const moveWord = (mv) => (mv.amount < 0 ? 'سحب كاش' : 'إيداع كاش');
  function editableMove(params, user) {
    const s = ownShift(Number(params.id), user);
    if (s.closed_at)
      throw new HttpError(
        400,
        messageText('This shift is closed — its cash in / out can’t be changed any more')
      );
    const mv = db
      .prepare('SELECT * FROM shift_moves WHERE id = ? AND shift_id = ?')
      .get(Number(params.mid), s.id);
    if (!mv) throw new HttpError(404, messageText('Cash in / out not found'));
    if (mv.expense_id)
      throw new HttpError(
        400,
        messageText('This was paid from the counter for an expense or delivery — change or delete it there')
      );
    if (mv.is_refund)
      throw new HttpError(400, messageText('This is a refund of an old order — it can’t be changed here'));
    return { s, mv };
  }
  function editMovement({ params, body, user }) {
    const { s, mv } = editableMove(params, user);
    const amt = num(body.amount);
    if (!(amt > 0) || amt > 1e7 || !str(body.reason))
      throw new HttpError(400, messageText('Enter an amount and a reason'));
    const [kind, category] = expenseBook.movement(mv.amount < 0 ? body : {}, mv);
    db.prepare(
      "UPDATE shift_moves SET amount=?,reason=?,cash_kind=?,cash_category=?,edited_name=?,edited_at=datetime('now') WHERE id=?"
    ).run(
      mv.amount < 0 ? -roundMoney(amt) : roundMoney(amt),
      str(body.reason, 100),
      kind,
      category,
      user.name,
      mv.id
    );
    broadcast('expenses');
    waNotify(
      'important',
      `✏️ تعديل ${moveWord(mv)} — كان ${arMoney(Math.abs(mv.amount))} (${mv.reason}) وبقى ${arMoney(amt)} (${str(body.reason, 100)})\nبواسطة ${user.name} · وردية #${s.id} · ${waWhen()}`
    );
    return { shift: blindShift(shiftSummary(s.id, false, showShiftProfit(user)), user) };
  }
  function deleteMovement({ params, user }) {
    const { s, mv } = editableMove(params, user);
    db.prepare('DELETE FROM shift_moves WHERE id = ?').run(mv.id);
    broadcast('expenses');
    waNotify(
      'important',
      `🗑 مسح ${moveWord(mv)} —${arMoney(Math.abs(mv.amount))} (${mv.reason})\nبواسطة ${user.name} · وردية #${s.id} · ${waWhen()}`
    );
    return { shift: blindShift(shiftSummary(s.id, false, showShiftProfit(user)), user) };
  }
  function closeShift({ params, body, user }) {
    const s = ownShift(Number(params.id), user);
    if (s.closed_at) throw new HttpError(400, messageText('Shift is already closed'));
    // online orders are paid when they are handed over: one still unpaid is money not collected yet (one sent to a room is on that room's bill, below)
    const unpaid = db
      .prepare(
        `SELECT number FROM orders WHERE online = 1 AND table_id IS NULL AND payment_status = 'unpaid' AND status != 'cancelled' AND created_at >= datetime('now', '-2 days') ORDER BY id`
      )
      .all();
    if (unpaid.length)
      throw new HttpError(
        409,
        messageText`Online orders not paid yet: ${unpaid.map((o) => '#' + String(o.number).padStart(3, '0')).join(', ')} — take their payment on the Orders board, or cancel them in Sales, before closing the shift`
      );
    // 🍽 tables still eating: the cashier either takes their payment first, or moves them to the next shift — they stay open on the Tables screen
    // and their money goes to the shift that takes it (a table's bill always lands in the paying shift). What was moved is kept on the shift.
    const tables = db
      .prepare(
        `SELECT t.name, COUNT(o.id) AS orders, COALESCE(SUM(o.total), 0) AS total FROM orders o JOIN cafe_tables t ON t.id = o.table_id WHERE ${OPEN_TABLE} GROUP BY t.id ORDER BY t.id`
      )
      .all()
      .map((t) => ({ ...t, total: roundMoney(t.total) }));
    if (tables.length && body.move_tables !== true)
      throw new HttpError(
        409,
        messageText`Rooms not paid yet: ${tables.map((t) => t.name).join(', ')} — take their payment on the Rooms screen, or move them to the next shift`,
        { open_tables: tables }
      );
    // Like the Iki till: each count is optional. Leaving one blank closes the shift without counting it (no difference is recorded).
    const blank = (v) => v === undefined || v === null || String(v).trim() === '';
    const amt = (v) => (blank(v) ? null : roundMoney(num(v, NaN)));
    const cash = amt(body.counted_cash),
      card = amt(body.counted_card);
    let other = amt(body.counted_other);
    const counts = [];
    if (body.transfer_counts != null) {
      const entered = body.transfer_counts;
      const expected = new Map(s.totals.transfers.map((m) => [m.id, m.amount]));
      const allowed = new Set([
        ...validMethods().filter((k) => !['cash', 'card'].includes(k)),
        ...expected.keys(),
      ]);
      if (
        typeof entered !== 'object' ||
        Array.isArray(entered) ||
        Object.keys(entered).some((k) => !allowed.has(k))
      )
        throw new HttpError(400, messageText('Choose a payment method'));
      for (const id of new Set([...expected.keys(), ...Object.keys(entered)])) {
        const counted = amt(entered[id]),
          amount = expected.get(id) || 0;
        if (counted !== null && !(counted >= 0 && counted <= 1e8))
          throw new HttpError(400, messageText('Enter a valid count'));
        if (counted !== null || amount)
          counts.push({
            id,
            expected: amount,
            counted,
            difference: counted === null ? null : roundMoney(counted - amount),
          });
      }
      other =
        counts.length && counts.every((m) => m.counted !== null)
          ? roundMoney(counts.reduce((n, m) => n + m.counted, 0))
          : null;
    }
    for (const [v, name] of [
      [cash, 'cash'],
      [card, 'card'],
      [other, 'online payments'],
    ])
      if (v !== null && !(v >= 0 && v <= 1e8))
        throw new HttpError(400, messageText`Enter the ${name} you counted as a number`);
    const tenders = [];
    let paymentDiff = null;
    if (s.needs_tenders) {
      const methods = validMethods(),
        input = body.shift_tenders,
        settings = getSettings();
      if (
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input) ||
        Object.keys(input).some((k) => !methods.includes(k))
      )
        throw new HttpError(400, messageText('Enter the payment totals for this shift'));
      for (const method of methods) {
        const raw = input[method],
          amount = Number(raw);
        if (
          !['string', 'number'].includes(typeof raw) ||
          blank(raw) ||
          !(amount >= 0 && amount <= 1e8) ||
          roundMoney(amount) !== amount
        )
          throw new HttpError(400, messageText('Enter every payment total. Use 0 for unused methods.'));
        const rate = method === 'cash' ? 0 : Number(settings[method + '_fee'] || 0);
        tenders.push({ method, amount, rate, fee: roundMoney((amount * rate) / 100) });
        if (method === 'cash') s.expected_now = roundMoney(s.expected_now + amount);
        else {
          s.expected_online_now = roundMoney(s.expected_online_now + amount);
          const key = method === 'card' ? 'expected_card_now' : 'expected_other_now';
          s[key] = roundMoney(s[key] + amount);
        }
      }
      paymentDiff = roundMoney(tenders.reduce((n, m) => n + m.amount, 0) - s.totals.deferred);
      if (paymentDiff && !str(body.note, 300).trim())
        throw new HttpError(400, messageText('Add a note explaining the payment difference'));
      if (card !== null || other !== null || counts.some((x) => x.counted !== null))
        throw new HttpError(400, messageText('Enter the payment totals for this shift'));
    } else if (body.shift_tenders != null)
      throw new HttpError(409, messageText('Refresh the shift before closing'));
    const expCash = s.expected_now,
      expCard = s.expected_card_now,
      expOther = s.expected_other_now,
      expOnline = s.expected_online_now;
    const d = (got, exp) => (got === null ? null : roundMoney(got - exp));
    const diff = d(cash, expCash),
      cdiff = d(card, expCard),
      xdiff = d(other, expOther);
    const online = card !== null && other !== null ? roundMoney(card + other) : null,
      odiff = d(online, expOnline); // both counted → their sum, as before
    tx(() => {
      for (const m of tenders)
        db.prepare('INSERT INTO shift_tenders(shift_id,method,amount,fee_rate,fee) VALUES (?,?,?,?,?)').run(
          s.id,
          m.method,
          m.amount,
          m.rate,
          m.fee
        );
      db.prepare(
        `UPDATE shifts SET payment_difference = ?, closed_at = datetime('now'), expected_cash = ?, counted_cash = ?, difference = ?, expected_online = ?, counted_online = ?, online_difference = ?,
      expected_card = ?, counted_card = ?, card_difference = ?, expected_other = ?, counted_other = ?, other_difference = ?, transfer_counts = ?, note = ?, closed_by = ?, moved_tables = ? WHERE id = ?`
      ).run(
        paymentDiff,
        expCash,
        cash,
        diff,
        expOnline,
        online,
        odiff,
        expCard,
        card,
        cdiff,
        expOther,
        other,
        xdiff,
        counts.length ? JSON.stringify(counts) : null,
        str(body.note, 300),
        user.id,
        tables.length ? JSON.stringify(tables) : '',
        s.id
      );
    });
    const sum = shiftSummary(s.id, false, true),
      bad = [paymentDiff, diff, cdiff, xdiff, ...counts.map((m) => m.difference)].some(
        (x) => x !== null && x !== 0
      );
    const paymentNote = tenders.length
      ? '\n' +
        tenders
          .map((m) => (m.method === 'cash' ? 'كاش' : paymentNames()[m.method]) + ' ' + arMoney(m.amount))
          .join(' · ') +
        (paymentDiff ? '\nفرق المدفوعات: ' + arMoney(paymentDiff) + ' · ' + str(body.note, 300) : '')
      : '';
    const line = (label, exp, got, d) =>
      got === null
        ? `${label}: المتوقع ${arMoney(exp)} — لم يتم العد`
        : `${label}: المتوقع ${arMoney(exp)}، المعدود ${arMoney(got)} — ${d === 0 ? 'مظبوط ✓' : (d < 0 ? 'عجز ' : 'زيادة ') + arMoney(Math.abs(d))}`;
    waNotify(
      'important',
      `${bad ? '⚠️' : '✅'} انتهت ${s.label ? shiftLabelAr(s.label) : 'الوردية'} #${s.id} — ${s.label ? 'فتحها ' : ''}${sum.user_name}\nالبداية: ${waWhen(new Date(utcMs(s.opened_at)))}\nالنهاية: ${waWhen()}\nالمبيعات: ${arMoney(sum.totals.revenue)} (${sum.totals.orders} طلب)${paymentNote}\nتكلفة البضاعة: ${arMoney(sum.totals.cogs)}${sum.totals.variance ? ` (منها ${sum.totals.variance < 0 ? 'عجز' : 'زيادة'} الجرد ${arMoney(Math.abs(sum.totals.variance))})` : ''} · إجمالي الربح: ${arMoney(sum.totals.gross)}${sum.totals.missing_costs ? ' (تكلفة بعض الأصناف غير مسجلة)' : ''}\n${line('الكاش', expCash, cash, diff)}\n${line('الفيزا', expCard, card, cdiff)}\n${counts.length ? counts.map((m) => line(paymentNames()[m.id] || (m.id === 'talabat_online' ? 'تحويل توصيل' : m.id), m.expected, m.counted, m.difference)).join('\n') : line('التحويلات والمحافظ', expOther, other, xdiff)}${tables.length ? `\n🎮 حسابات مفتوحة اتنقلت للوردية الجاية: ${tables.map((t) => `${t.name} (${arMoney(t.total)})`).join('، ')}` : ''}`
    );
    {
      // on Telegram the full shift report follows as a PDF (everything sold, cash moves, waste), a few seconds after the message above
      const cfg = waConfig();
      if (cfg.provider === 'telegram' && waReady(cfg) && cfg.important && cfg.shift_pdf !== false)
        setTimeout(
          () => tgSendDoc(cfg, pdfShift(s.id)).catch((e) => logError('shift PDF to Telegram', e)),
          3000
        );
    }
    if (!showShiftProfit(user))
      for (const key of ['sales', 'cogs', 'gross', 'missing_costs', 'variance', 'breakdown'])
        delete sum.totals[key];
    return { shift: blindShift(sum, user) };
  }
  function renameShift({ params, body, user }) {
    const s = ownShift(Number(params.id), user);
    if (s.closed_at && user.role !== 'admin') throw new HttpError(400, messageText('Shift is closed'));
    if (!shiftList().some((s) => s.name === body.label))
      throw new HttpError(400, messageText('Choose one of the shifts'));
    db.prepare('UPDATE shifts SET label = ? WHERE id = ?').run(body.label, s.id);
    if (!s.closed_at && getSettings().number_reset === 'shifts' && getSettings().shift_naming === 'period')
      db.prepare('UPDATE shifts SET numbers_restart = ? WHERE id = ?').run(
        restartsNumbers(body.label, s.id),
        s.id
      ); // switched to (or from) the first shift: the round of numbers follows
    return { shift: blindShift(shiftSummary(s.id, user.role === 'admin', showShiftProfit(user)), user) };
  }
  return { viewCurrentShift, openShift, addMovement, editMovement, deleteMovement, closeShift, renameShift };
};
