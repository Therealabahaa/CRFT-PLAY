'use strict';

const { HttpError, str } = require('../validation');

module.exports = function cancellation({
  db,
  tx,
  messageText,
  orderFull,
  broadcast,
  cafe,
  paidSoFar,
  currentShift,
  kitchenNotice,
  returnSome,
  queueChangeSlips,
  getSettings,
  marketEvent,
  waNotify,
  arMoney,
  waWhen,
  orderStarted,
  can,
  checkApprover,
  validMethods,
  roundMoney,
  returnLine,
  wasteReturned,
  restoreStock,
  isTaxInvoice,
  issueCreditNote,
  reporting,
}) {
  function cancelOrder({ params, user, body }) {
    // body.shelf = the order lines that are shop items put back on the shelf: their stock comes back. The other lines were made (or are damaged): waste.
    // body.lines = [{ id, qty }] returns only those; without it (or with everything on the order) the whole order is returned. preview = only work out the money.
    // mode 'mistake' = CANCEL an order made by mistake (only one of the open shift): stock back, and it counts nowhere — not a sale, not a refund.
    // Otherwise RETURN: the drink was made, the customer gives it back and gets the money (counted as a refund); its ingredients are waste, not stock.
    const id = Number(params.id),
      note = str(body?.reason, 200),
      mistake = body?.mode === 'mistake';
    const shelf = new Set((Array.isArray(body?.shelf) ? body.shelf : []).map(Number));
    let approvedBy = null,
      wasPaid = false,
      some = null,
      notice;
    const print_jobs = [],
      cancelled_at = new Date().toISOString().slice(0, 19);
    const run = () =>
      tx(() => {
        let o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
        if (!o) throw new HttpError(404, messageText('Not found'));
        if (o.status === 'cancelled') throw new HttpError(400, messageText('Already cancelled'));
        if (o.source === 'staff_drink')
          throw new HttpError(409, messageText('This order can no longer be edited'));
        if (o.type === 'delivery' && o.payment_status === 'unpaid' && cafe.details(id)?.stage === 'delivered')
          throw new HttpError(409, messageText('Collect the payment in Sales first.'));
        if (o.payment_status === 'unpaid' && paidSoFar(id) > 0)
          throw new HttpError(
            400,
            messageText`${paidSoFar(id)} is already paid on this bill — take the rest, then use Return`
          );
        if (o.payroll_item_id) {
          // a drink taken off a salary: its payroll line goes, then it is cancelled like any unpaid order
          const it = db.prepare('SELECT * FROM payroll_items WHERE id = ?').get(o.payroll_item_id);
          const shared = db
            .prepare('SELECT COUNT(*) n FROM orders WHERE payroll_item_id = ? AND id != ?')
            .get(o.payroll_item_id, id).n;
          if (!it || shared)
            throw new HttpError(
              400,
              messageText(
                'This drink was taken off a salary together with others — remove it from that person’s Payroll first'
              )
            );
          if (
            db.prepare('SELECT 1 FROM payroll_runs WHERE user_id = ? AND month = ?').get(it.user_id, it.month)
          )
            throw new HttpError(
              400,
              messageText(
                'This drink was taken off a salary that is already paid — reopen that month in Payroll first'
              )
            );
          db.prepare('DELETE FROM payroll_items WHERE id = ?').run(it.id);
          db.prepare(
            `UPDATE orders SET payment_status = 'unpaid', payment_method = NULL, loyalty_discount = 0, paid_total = 0, tendered = 0, change_given = 0, paid_at = NULL, cashier_id = NULL, payroll_item_id = 0 WHERE id = ?`
          ).run(id);
          o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
        }
        if (mistake && o.payment_status === 'paid' && o.shift_id !== currentShift()?.id)
          throw new HttpError(
            400,
            messageText(
              'Only orders of the shift that is open now can be cancelled — use Return for older ones'
            )
          );
        wasPaid = o.payment_status === 'paid';
        if (!mistake && wasPaid && Array.isArray(body?.lines)) {
          const all = db.prepare('SELECT id, qty FROM order_items WHERE order_id = ?').all(id),
            want = new Map();
          for (const l of body.lines) {
            const oi = all.find((i) => i.id === Number(l?.id)),
              qty = Number(l?.qty);
            if (!oi) throw new HttpError(400, messageText('That item is not on this order'));
            if (want.has(oi.id) || !Number.isInteger(qty) || qty < 0 || qty > oi.qty)
              throw new HttpError(400, messageText('Check how many are being returned'));
            want.set(oi.id, qty);
          }
          if (all.some((i) => (want.get(i.id) || 0) < i.qty)) {
            const original = !body.preview && orderFull(id);
            if (!body.preview) notice = kitchenNotice(o, want, print_jobs);
            some = returnSome(o, want, shelf, { user, body, note });
            if (body.preview) throw some; // nothing is saved
            const items = original.items
              .filter((i) => want.get(i.id))
              .map((i) => ({ ...i, qty: want.get(i.id) }));
            queueChangeSlips(
              { ...original, items, cancelled_at, partial_refund: some.amount, refund_note: note },
              'customer',
              getSettings(),
              print_jobs
            );
            if (getSettings().business_type === 'supermarket')
              marketEvent(
                user,
                'refund',
                '#' + o.number + ' · ' + some.names + ' · ' + some.amount + (note ? ' · ' + note : '')
              );
            waNotify(
              'important',
              `↩️ مرتجع جزء من طلب #${o.number}\n${some.names}\nتم رد ${arMoney(some.amount)}\n${note ? 'السبب: ' + note + '\n' : ''}بواسطة ${user.name}${some.approvedBy ? ` · بموافقة ${some.approvedBy}` : ''} · ${waWhen()}`
            );
            return;
          }
        }
        if (body?.preview) throw (some = { amount: o.paid_total });
        const started = orderStarted(o); // already made: cancelling it needs approval, and its ingredients are waste
        if (!wasPaid && started && !can(user, 'refunds')) {
          if (!body?.approver_id)
            throw new HttpError(
              403,
              messageText(
                'This order is already being made — cancelling it needs the owner or a manager to approve it with their password'
              )
            );
          approvedBy = checkApprover(body.approver_id, body.approver_pin).name;
        }
        if (o.payment_status === 'paid') {
          if (!can(user, 'refunds')) {
            if (!body?.approver_id)
              throw new HttpError(
                403,
                messageText`${mistake ? messageText('Cancelling a paid order') : messageText('A return')} needs the owner or a manager to approve it with their password`
              );
            approvedBy = checkApprover(body.approver_id, body.approver_pin).name;
          }
          if (o.customer_id)
            db.prepare(
              'UPDATE customers SET points = MAX(0, points + ? - ?), visits = MAX(0, visits - 1), total_spent = MAX(0, total_spent - ?) WHERE id = ?'
            ).run(o.points_used, o.points_earned, o.paid_total, o.customer_id);
        }
        // A cash sale from an EARLIER shift (already counted and closed) that is refunded now leaves today's drawer: record it as cash out on the open shift,
        // otherwise the cashier would show a false shortage. A sale of the SAME shift needs nothing — a refunded order is simply left out of that shift's totals.
        if (o.payment_status === 'paid') {
          const cs = currentShift(); // ✂ an order paid in parts: each cash part from another shift
          if (o.payment_method === 'shift' && o.shift_id !== cs?.id) {
            if (!cs) throw new HttpError(400, messageText('Open a shift first'));
            if (!validMethods().includes(body.refund_method))
              throw new HttpError(400, messageText('Choose a payment method'));
            const amount = roundMoney(o.paid_total + o.tip);
            db.prepare('INSERT INTO shift_tender_refunds(order_id,method,amount) VALUES (?,?,?)').run(
              id,
              body.refund_method,
              amount
            );
            if (body.refund_method === 'cash')
              db.prepare(
                'INSERT INTO shift_moves(shift_id,amount,reason,user_id,is_refund,recorded_name) VALUES (?,?,?,?,1,?)'
              ).run(
                cs.id,
                -amount,
                `Refund of order #${String(o.number).padStart(3, '0')} (shift #${o.shift_id})`,
                user.id,
                user.name
              );
          }
          for (const p of db
            .prepare(
              `SELECT shift_id, SUM(amount + tip) s FROM order_payments WHERE order_id = ? AND method IN ('cash', 'talabat_cash') GROUP BY shift_id`
            )
            .all(id))
            if (cs && p.shift_id !== cs.id && p.s > 0)
              db.prepare(
                'INSERT INTO shift_moves(shift_id, amount, reason, user_id, is_refund, recorded_name) VALUES (?,?,?,?,1,?)'
              ).run(
                cs.id,
                -roundMoney(p.s),
                `Refund of order #${String(o.number).padStart(3, '0')}${p.shift_id ? ' (shift #' + p.shift_id + ')' : ''}`,
                user.id,
                user.name
              );
        }
        notice = kitchenNotice(o, null, print_jobs);
        // A RETURN is a drink that was made and given back (tasted bad, had an issue): its ingredients are gone, so they do NOT come back —
        // they become waste ("Returned drinks") of this order and the open shift. A cancel (mistake, or an unpaid order) puts the stock back.
        // A shop item (a can, a packet) put back on the shelf is not waste: its stock comes back.
        if ((o.payment_status === 'paid' && !mistake) || started)
          for (const oi of db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(id))
            if (shelf.has(oi.id)) returnLine(o, oi, oi.qty, true, user.id, currentShift()?.id ?? null, note);
        if ((o.payment_status === 'paid' && !mistake) || started)
          wasteReturned(id, user.id, currentShift()?.id ?? null, note); // made (returned, or cancelled after the barista started it): waste
        else restoreStock(id, user.id, 'cancelled');
        if (isTaxInvoice(o)) issueCreditNote(o, note, user.id); // 🧾 the tax invoice stays as it was; this credit note reverses it
        // a mistake becomes 'voided': not paid, not refunded — left out of sales, refunds, the drawer and every report
        db.prepare(
          `UPDATE orders SET status = 'cancelled', payment_status = CASE WHEN payment_status = 'paid' THEN ? ELSE payment_status END, refund_note = ?, refunded_by = ? WHERE id = ?`
        ).run(
          mistake ? 'voided' : 'refunded',
          note,
          user.name + (approvedBy ? ` (approved by ${approvedBy})` : ''),
          id
        );
        queueChangeSlips({ ...orderFull(id), cancelled_at }, 'customer', getSettings(), print_jobs);
        reporting.change(
          id,
          wasPaid && !mistake ? 'refund' : 'cancel',
          user,
          wasPaid ? o.paid_total : o.total,
          0,
          note
        );
        if (getSettings().business_type === 'supermarket')
          marketEvent(
            user,
            wasPaid && !mistake ? 'refund' : 'void',
            '#' + o.number + ' · ' + o.total + ' · ' + note
          );
        const names = db
          .prepare('SELECT qty, name FROM order_items WHERE order_id = ?')
          .all(id)
          .map((i) => `• ${i.qty}× ${i.name}`)
          .join('\n');
        waNotify(
          'important',
          `${wasPaid && !mistake ? '↩️ مرتجع (تم رد الفلوس)' : mistake ? '❌ إلغاء طلب (اتعمل بالغلط)' : '❌ إلغاء طلب'} — طلب #${o.number}\n${names}\n${wasPaid ? (mistake ? 'المبلغ ' + arMoney(o.paid_total) + ' مش محسوب\n' : 'تم رد ' + arMoney(o.paid_total) + '\n') : ''}${note ? 'السبب: ' + note + '\n' : ''}بواسطة ${user.name}${approvedBy ? ` · بموافقة ${approvedBy}` : ''} · ${waWhen()}`
        );
      });
    try {
      run();
    } catch (e) {
      if (body?.preview && e === some) return { amount: some.amount };
      throw e;
    }
    broadcast('orders');
    broadcast('menu');
    return {
      ...orderFull(id),
      print_jobs,
      ...(some ? { returned: some.amount } : {}),
      ...(notice ? { kitchen_notice: notice } : {}),
    };
  }

  return { cancelOrder };
};
