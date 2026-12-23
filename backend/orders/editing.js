'use strict';

const { HttpError, num, str } = require('../validation');

module.exports = function editing({
  db,
  tx,
  messageText,
  orderFull,
  broadcast,
  editableOrder,
  hasStaffLines,
  needAbility,
  STAFF_TAB,
  staffLines,
  addItems,
  recalc,
  priceOpenTab,
  printEditedOrder,
  staffAlert,
  checkDiscount,
  getSettings,
  orderServiceRate,
  enforceDiscountCap,
  can,
  notBelowPaid,
  cafe,
  waitersOn,
  orderStarted,
  checkApprover,
  ingredientUse,
  isTaxInvoice,
  requireOwnShift,
  autoTabLine,
  validMethods,
  restoreStock,
  wasteTakenOff,
  repriceTabOrder,
  roundMoney,
  getPlatform,
  paymentNames,
  reporting,
  marketEvent,
  stockWarnings,
  waNotify,
  arMoney,
  waWhen,
}) {
  const lineKey = (itemId, size, options, note) =>
    [Number(itemId), size || '', [...new Set(options)].sort().join(','), str(note)].join('|');
  function linesTakenOff(orderId, items) {
    // does the new list have less of any line than the order has now?
    const now = new Map();
    for (const l of Array.isArray(items) ? items : []) {
      if (!l || typeof l !== 'object') continue;
      const k = lineKey(l.item_id, l.size, Array.isArray(l.options) ? l.options : [], l.note);
      now.set(k, (now.get(k) || 0) + Math.max(1, Math.min(99, parseInt(l.qty) || 1)));
    }
    return db
      .prepare('SELECT item_id, size, options, note, qty FROM order_items WHERE order_id = ?')
      .all(orderId)
      .some(
        (i) =>
          (now.get(
            lineKey(
              i.item_id,
              i.size,
              JSON.parse(i.options || '[]').map((x) => x.name),
              i.note
            )
          ) || 0) < i.qty
      );
  }

  function appendItems({ params, body, user }) {
    const id = Number(params.id);
    const o = editableOrder(id);
    if (o.type === 'delivery')
      throw new HttpError(409, messageText('Cancel and re-enter this delivery to change its items.'));
    if (hasStaffLines(body.items)) {
      needAbility(user, 'staff_sale');
      if (o.account_id) throw new HttpError(400, messageText(STAFF_TAB));
    }
    const hadStaff = staffLines(id);
    const result = tx(() => {
      addItems(id, body.items, user.id);
      if (o.status !== 'new')
        db.prepare(`UPDATE orders SET status = 'new', ready_at = NULL WHERE id = ?`).run(id);
      recalc(id);
      if (o.account_id) priceOpenTab(id);
      return printEditedOrder(orderFull(id));
    });
    staffAlert(id, user, hadStaff);
    broadcast('orders');
    broadcast('menu');
    return result;
  }

  function updateOrder({ params, body, user }) {
    const id = Number(params.id);
    const o = editableOrder(id);
    if (o.type === 'delivery')
      throw new HttpError(409, messageText('Cancel and re-enter this delivery to change its items.'));
    checkDiscount(user, body, o.channel, o);
    const dtype = body.discount_type === 'percent' ? 'percent' : 'amount';
    const result = tx(() => {
      if (body.type && body.type !== o.type && (o.packed || o.promo_rules))
        throw new HttpError(409, messageText('Choose the order type before sending the order.'));
      const type = body.type === undefined ? o.type : body.type;
      if (
        !['dine_in', 'takeaway'].includes(type) ||
        (o.table_id && type !== 'dine_in') ||
        (type !== o.type && (o.channel === 'talabat' || o.online || getSettings().tables_on === '1')) ||
        (body.table_id !== undefined && (Number(body.table_id) || null) !== o.table_id)
      )
        throw new HttpError(400, messageText('This order can no longer be edited'));
      db.prepare(
        'UPDATE orders SET customer_id = ?, type = ?, service_rate = ?, note = ?, discount_type = ?, discount_value = ? WHERE id = ?'
      ).run(
        body.customer_id === undefined ? o.customer_id : body.customer_id ? Number(body.customer_id) : null,
        type,
        type === o.type ? o.service_rate : orderServiceRate(type, o.channel),
        body.note === undefined ? o.note : str(body.note, 300),
        body.discount_value === undefined || o.channel === 'talabat' ? o.discount_type : dtype,
        body.discount_value === undefined || o.channel === 'talabat'
          ? o.discount_value
          : Math.max(0, num(body.discount_value)),
        id
      );
      recalc(id);
      enforceDiscountCap(id, can(user, 'discounts') ? 'admin' : 'cashier'); // a cashier cannot get around the discount limit by editing the order afterwards
      if (o.account_id) priceOpenTab(id);
      notBelowPaid(id);
      const updated = orderFull(id);
      return ['customer_id', 'type', 'note', 'discount_type', 'discount_value'].some(
        (k) => updated[k] !== o[k]
      )
        ? printEditedOrder(updated)
        : updated;
    });
    broadcast('orders');
    return result;
  }

  // ✏️ Edit an order: the customer wants something changed (another drink, one more, one less…). The lines are replaced, the stock of the old lines comes
  // back and the new lines are taken, and the totals are worked out again. A PAID order can be edited only during the shift it was sold in (its money
  // is still in this drawer); its paid amount becomes the new total, so the shift's cash, card and Talabat figures follow by themselves, and the cashier
  // is told to collect the difference or give it back. Giving money back is a refund, so — like a return — a cashier needs the owner or an allowed
  // manager to approve a lower total with their password. A staff drink already taken off a salary is priced again at the staff discount.
  const METHOD_NAME = {
    instapay: 'InstaPay',
    vodafone: 'Vodafone Cash',
    cash: 'cash',
    card: 'card',
    other: 'online',
    mixed: 'split payment',
    talabat: 'Paid through platform',
    talabat_cash: 'Delivery cash',
    talabat_online: 'Delivery transfer',
  };
  function replaceItems({ params, body, user }) {
    const id = Number(params.id),
      hadStaff = staffLines(id);
    if (cafe.details(id))
      throw new HttpError(409, messageText('Cancel and re-enter this delivery to change its items.'));
    let approvedBy = null;
    const out = tx(() => {
      const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!o) throw new HttpError(404, messageText('Order not found'));
      if (o.status === 'cancelled')
        throw new HttpError(400, messageText('This order was cancelled — it can’t be edited'));
      if (o.source === 'staff_drink')
        throw new HttpError(409, messageText('This order can no longer be edited'));
      if (o.payment_status === 'paid' && o.pay_parts)
        throw new HttpError(
          400,
          messageText(
            'This bill was paid in parts, so it can’t be changed — use Return, then ring it up again'
          )
        );
      if (user.role === 'waiter') {
        // a waiter's tablet: only their own table order, not paid, and not sent yet (on hold); only the items and the note
        if (!waitersOn())
          throw new HttpError(
            403,
            messageText('Waiters with tablets are switched off (Settings → Sales → Service)')
          );
        if (o.user_id !== user.id || !o.table_id || o.payment_status !== 'unpaid' || o.account_id)
          throw new HttpError(
            403,
            messageText('A waiter can only change their own orders that are still on the table')
          );
        if (o.prep !== 'held')
          throw new HttpError(
            400,
            messageText('This order has gone to the barista — ask the cashier to change it')
          ); // sent = done for the waiter; a ⏸ held course can still change
        body = { items: body.items, note: body.note };
      }
      checkDiscount(user, body, o.channel, o);
      if (hasStaffLines(body.items)) {
        if (!o.staff_sale) needAbility(user, 'staff_sale');
        if (o.account_id) throw new HttpError(400, messageText(STAFF_TAB));
      }
      const started = orderStarted(o),
        takenOff = started && linesTakenOff(id, body.items);
      if (takenOff && !can(user, 'refunds')) {
        // made drinks taken off: the owner or an allowed manager approves it, like a refund
        if (!body.approver_id)
          throw new HttpError(
            403,
            messageText(
              'This order is already being made — taking something off needs the owner or a manager to approve it with their password'
            )
          );
        approvedBy = checkApprover(body.approver_id, body.approver_pin).name;
      }
      const usedBefore = takenOff ? ingredientUse(id) : null;
      const paid = o.payment_status === 'paid',
        payroll = o.payment_method === 'payroll';
      if (isTaxInvoice(o))
        throw new HttpError(
          400,
          messageText(
            'This sale is a tax invoice, so it can’t be changed — use ↩ Return (it prints a credit note), then ring up the right order as a new sale'
          )
        );
      if (paid && !payroll && o.shift_id !== requireOwnShift(user, 'edit orders').id)
        throw new HttpError(
          400,
          messageText('Only orders of the shift that is open now can be edited — use Return for older ones')
        );
      if (payroll && !autoTabLine(id))
        throw new HttpError(
          400,
          messageText(
            'This drink was taken off a salary in Payroll (or that month is paid) — remove it from that person’s Payroll first'
          )
        );
      // the payment method can be corrected too (paid card but was cash…); an old 'talabat_online' order may keep its method but nothing new gets it
      const methods = o.channel === 'talabat' ? ['talabat', 'talabat_cash'] : validMethods();
      const method =
        paid && !payroll && body.method !== undefined && body.method !== o.payment_method
          ? body.method
          : null;
      if (method && (o.payment_method === 'shift' || !methods.includes(method)))
        throw new HttpError(400, messageText('Choose a payment method'));
      const before = paid ? o.paid_total : o.total,
        oldSummary =
          db
            .prepare(`SELECT group_concat(qty || '× ' || name, ', ') s FROM order_items WHERE order_id = ?`)
            .get(id).s || '';
      const previousItems = orderFull(id).items;
      restoreStock(id, user.id, 'edited');
      db.prepare('DELETE FROM order_items WHERE order_id = ?').run(id);
      const touched = addItems(id, body.items, user.id);
      if (usedBefore) wasteTakenOff(id, usedBefore, user.id);
      if (o.channel !== 'talabat' && body.discount_value !== undefined)
        db.prepare('UPDATE orders SET discount_type = ?, discount_value = ? WHERE id = ?').run(
          body.discount_type === 'percent' ? 'percent' : 'amount',
          Math.max(0, num(body.discount_value)),
          id
        );
      if (body.note !== undefined)
        db.prepare('UPDATE orders SET note = ? WHERE id = ?').run(str(body.note, 300), id);
      recalc(id);
      enforceDiscountCap(id, can(user, 'discounts') ? 'admin' : 'cashier');
      const n = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!paid) {
        if (o.account_id) priceOpenTab(id);
        notBelowPaid(id);
      }
      if (payroll) repriceTabOrder(id);
      else if (paid) {
        const loyalty = Math.min(o.loyalty_discount, n.total),
          due = roundMoney(n.total - loyalty);
        if (due < roundMoney(o.paid_total) && !can(user, 'refunds') && !approvedBy) {
          if (!body.approver_id)
            throw new HttpError(
              403,
              messageText(
                'The new total is lower, so money goes back to the customer — the owner or a manager has to approve it with their password'
              )
            );
          approvedBy = checkApprover(body.approver_id, body.approver_pin).name;
        }
        // Talabat's commission keeps the % it was taken at
        const commission =
          o.channel === 'talabat'
            ? roundMoney((due * (o.commission_rate ?? getPlatform(o.platform_id).commission)) / 100)
            : 0;
        db.prepare(
          'UPDATE orders SET loyalty_discount = ?, paid_total = ?, tendered = ?, change_given = 0, commission = ?, payment_method = ? WHERE id = ?'
        ).run(loyalty, due, roundMoney(due + o.tip), commission, method || o.payment_method, id);
        if (o.customer_id)
          db.prepare('UPDATE customers SET total_spent = MAX(0, total_spent + ?) WHERE id = ?').run(
            roundMoney(due - o.paid_total),
            o.customer_id
          );
      }
      const after = db.prepare('SELECT payment_status, paid_total, total FROM orders WHERE id = ?').get(id),
        now = paid ? after.paid_total : after.total;
      const entry = `${new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${user.name}${approvedBy ? ` (approved by ${approvedBy})` : ''}: ${oldSummary} → ${db.prepare(`SELECT group_concat(qty || '× ' || name, ', ') s FROM order_items WHERE order_id = ?`).get(id).s || ''} · ${roundMoney(before)} → ${roundMoney(now)}${method ? ` · paid by ${METHOD_NAME[o.payment_method] || paymentNames()[o.payment_method] || o.payment_method} → ${METHOD_NAME[method] || paymentNames()[method]}` : ''}`;
      db.prepare(
        `UPDATE orders SET edit_log = CASE WHEN edit_log = '' THEN ? ELSE edit_log || char(10) || ? END WHERE id = ?`
      ).run(entry.slice(0, 400), entry.slice(0, 400), id);
      reporting.change(id, 'edit', user, before, now, entry.slice(0, 400));
      if (getSettings().business_type === 'supermarket') marketEvent(user, 'edit', entry);
      const r = orderFull(id);
      printEditedOrder(r, previousItems);
      return {
        ...r,
        before: roundMoney(before),
        difference: paid && !payroll ? roundMoney(now - before) : 0,
        warnings: stockWarnings(touched),
      };
    });
    broadcast('orders');
    broadcast('menu');
    staffAlert(id, user, hadStaff);
    if (out.difference < 0)
      waNotify(
        'important',
        `✏️ تعديل طلب #${out.number} — رجّع للعميل ${arMoney(-out.difference)}\n${out.items.map((i) => `• ${i.qty}× ${i.name}`).join('\n')}\nكان ${arMoney(out.before)} وبقى ${arMoney(out.paid_total)}\nبواسطة ${user.name}${approvedBy ? ` · موافقة ${approvedBy}` : ''} · ${waWhen()}`
      );
    return out;
  }

  return { appendItems, updateOrder, replaceItems };
};
