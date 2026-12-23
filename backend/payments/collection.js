'use strict';

const { HttpError, num } = require('../validation');

// Taking payment for orders: one payment, a bill paid in parts (split, part cash part card, an amount on a tab) and the
// last part that completes it. Every caller runs these inside its own transaction, so a failure records nothing.
module.exports = function paymentCollection({
  db,
  tx,
  messageText,
  getSettings,
  roundMoney,
  getPlatform,
  validMethods,
  requireOwnShift,
  editableOrder,
  orderFull,
  queueOrderSlips,
  broadcast,
}) {
  function collectOrder({ params, body, user, req }) {
    const id = Number(params.id);
    const out = tx(() => {
      if (body.expected_owed !== undefined) {
        editableOrder(id);
        if (Number(body.expected_owed) !== owedOn(id))
          throw new HttpError(
            409,
            messageText('The amount due changed. Reopen the order to check the balance.')
          );
      }
      const paid = payOrder(id, body, user);
      if (paid.delivery && paid.payment_status === 'unpaid') return paid;
      return queueOrderSlips(req, paid, 'customer');
    });
    broadcast('orders');
    broadcast('prep');
    return out;
  }
  function payOrder(id, body, user) {
    // ✂ paid in parts (body.parts), or the rest of an order already part-paid: one row per part
    if (Array.isArray(body.parts) || paidSoFar(id) > 0) {
      payParts(
        [id],
        Array.isArray(body.parts)
          ? body.parts
          : [{ method: body.method, amount: owedOn(id), tendered: body.tendered }],
        user,
        { tip: body.tip }
      );
      return orderFull(id);
    }
    {
      const shift = requireOwnShift(user, 'take payments'); // one till = one open shift, and it belongs to the cashier who is signed in
      const o = editableOrder(id);
      const s = getSettings();
      // a Talabat order is either paid by card through Talabat ('talabat': they pay us at the end of the month, nothing in the drawer) or in cash ('talabat_cash': the money is in the drawer now;
      // Talabat only takes its commission later). In-store orders can't use these methods.
      // ('talabat_online' — Instapay / Vodafone Cash straight to us — is no longer offered; old orders paid that way still count as online money.)
      const method =
        o.channel === 'talabat'
          ? body.method === 'talabat_cash'
            ? 'talabat_cash'
            : 'talabat'
          : s.shift_payments === '1' && !o.table_id && !o.account_id && !o.online && o.type !== 'delivery'
            ? 'shift'
            : validMethods().includes(body.method)
              ? body.method
              : null;
      if (!method) throw new HttpError(400, messageText('Choose a payment method'));
      const cust = o.customer_id
        ? db.prepare('SELECT * FROM customers WHERE id = ?').get(o.customer_id)
        : null;
      const value = num(s.loyalty_value, 0.05);
      let pts = Math.max(0, parseInt(body.redeem_points) || 0);
      if (pts && (!cust || value <= 0))
        throw new HttpError(400, messageText('Attach a customer to redeem points'));
      if (cust) pts = Math.min(pts, cust.points, value > 0 ? Math.floor(o.total / value) : 0);
      const loyalty = roundMoney(pts * value);
      const due = roundMoney(o.total - loyalty);
      const tip = Math.max(0, roundMoney(num(body.tip)));
      if (tip > 100000) throw new HttpError(400, messageText('That tip is too large — check the amount'));
      const tendered = method === 'cash' ? roundMoney(num(body.tendered, due + tip)) : roundMoney(due + tip);
      if (tendered > 1e8)
        throw new HttpError(400, messageText('The cash received is too large — check the amount'));
      if (tendered < roundMoney(due + tip))
        throw new HttpError(400, messageText('Cash received is less than the amount due'));
      const earned = cust ? Math.floor(due * num(s.loyalty_earn, 1)) : 0;
      const commission =
        o.channel === 'talabat'
          ? roundMoney((due * (o.commission_rate ?? getPlatform(o.platform_id).commission)) / 100)
          : 0; // fixed now, so a later change of the % never rewrites history
      db.prepare(
        `UPDATE orders SET status = 'completed', payment_status = 'paid', payment_method = ?, loyalty_discount = ?, points_used = ?, points_earned = ?,
      paid_total = ?, tip = ?, tendered = ?, change_given = ?, paid_at = datetime('now'), cashier_id = ?, shift_id = ?, commission = ? WHERE id = ?`
      ).run(
        method,
        loyalty,
        pts,
        earned,
        due,
        tip,
        tendered,
        roundMoney(tendered - due - tip),
        user.id,
        shift.id,
        commission,
        id
      );
      if (cust)
        db.prepare(
          'UPDATE customers SET points = points - ? + ?, visits = visits + 1, total_spent = total_spent + ? WHERE id = ?'
        ).run(pts, earned, due, cust.id);
      return orderFull(id);
    }
  }
  // ✂ What is already paid on an order still open (parts of a split bill, an amount paid on a tab), and what is left to pay.
  const paidSoFar = (id) =>
    roundMoney(
      db
        .prepare(
          `SELECT COALESCE(SUM(p.amount), 0) s FROM order_payments p JOIN orders o ON o.id = p.order_id WHERE p.order_id = ? AND o.payment_status = 'unpaid'`
        )
        .get(id).s
    );
  const owedOn = (id) =>
    roundMoney(db.prepare('SELECT total FROM orders WHERE id = ?').get(id).total - paidSoFar(id));
  function notBelowPaid(id) {
    // a part-paid order can grow, but not drop below what was already paid on it
    const paid = paidSoFar(id);
    if (paid > 0 && db.prepare('SELECT total FROM orders WHERE id = ?').get(id).total < paid - 0.0001)
      throw new HttpError(
        400,
        messageText`${roundMoney(paid)} is already paid on this bill, so its total can’t go below that`
      );
  }
  // Takes payments for these orders, oldest first: each part ({ method, amount, tendered? }) pays what is still owed on the first order, then the next…
  // An order is paid (sales, receipt, points) once its parts reach its total; until then it stays open with what is left to pay. The cash, card and
  // transfer of each part count in the shift that took it. Never more than is owed: a part bigger than the bill is refused (cash: the change is given).
  function payParts(ids, parts, user, { tip = 0 } = {}) {
    const shift = requireOwnShift(user, 'take payments');
    const list = parts
      .map((p) => ({
        method: p?.method,
        amount: roundMoney(num(p?.amount)),
        tendered:
          p?.tendered === undefined || p?.tendered === null || p?.tendered === ''
            ? null
            : roundMoney(num(p.tendered)),
      }))
      .filter((p) => p.amount > 0);
    if (!list.length) throw new HttpError(400, messageText('Enter an amount above 0'));
    const methods = validMethods();
    if (list.some((p) => !methods.includes(p.method)))
      throw new HttpError(400, messageText('Choose a payment method'));
    const orders = ids.map((id) => {
      const o = editableOrder(id);
      if (o.channel === 'talabat')
        throw new HttpError(400, messageText('A delivery-app order is paid in one go'));
      if (o.payroll_item_id > 0) throw new HttpError(400, messageText('This drink is taken off a salary'));
      return o;
    });
    const owed = new Map(orders.map((o) => [o.id, owedOn(o.id)]));
    const total = roundMoney([...owed.values()].reduce((a, v) => a + v, 0));
    const paying = roundMoney(list.reduce((a, p) => a + p.amount, 0));
    if (paying > total + 0.0001)
      throw new HttpError(400, messageText`That is more than is owed (${roundMoney(total)})`);
    tip = Math.max(0, roundMoney(num(tip)));
    if (tip > 100000) throw new HttpError(400, messageText('That tip is too large — check the amount'));
    for (const p of list)
      if (p.tendered !== null && p.method === 'cash' && p.tendered < p.amount)
        throw new HttpError(400, messageText('Cash received is less than the amount due'));
    const s = getSettings();
    const add = db.prepare(
      'INSERT INTO order_payments(order_id, method, amount, tip, tendered, change_given, shift_id, cashier_id, fee_rate) VALUES (?,?,?,?,?,?,?,?,?)'
    );
    const touched = [];
    for (const p of list) {
      let left = p.amount,
        first = true;
      for (const o of orders) {
        const due = owed.get(o.id);
        if (left <= 0) break;
        if (due <= 0) continue;
        const take = roundMoney(Math.min(left, due)),
          extra = first && p === list[0] ? tip : 0;
        const tendered = first && p.tendered !== null ? p.tendered : take + extra;
        if (!o.pay_parts) {
          db.prepare('UPDATE orders SET pay_parts = 1 WHERE id = ?').run(o.id);
          o.pay_parts = 1;
        }
        add.run(
          o.id,
          p.method,
          take,
          extra,
          tendered,
          first && p.tendered !== null ? roundMoney(p.tendered - p.amount - extra) : 0,
          shift.id,
          user.id,
          Number(s[p.method + '_fee'] || 0)
        );
        owed.set(o.id, roundMoney(due - take));
        left = roundMoney(left - take);
        first = false;
        if (!touched.includes(o.id)) touched.push(o.id);
      }
    }
    for (const id of touched) if (owed.get(id) <= 0.0001) finishParts(id, user, shift, s);
    return {
      orders: touched,
      paid: touched.filter((id) => owed.get(id) <= 0.0001),
      total: paying,
      left: roundMoney(total - paying),
    };
  }
  // the last part is in: the order is paid — one method, or 'mixed' when the parts were paid in different ways
  function finishParts(id, user, shift, s = getSettings()) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    const ps = db
      .prepare('SELECT method, amount, tip, tendered, change_given FROM order_payments WHERE order_id = ?')
      .all(id);
    const sum = (k) => roundMoney(ps.reduce((a, p) => a + p[k], 0)),
      methods = [...new Set(ps.map((p) => p.method))];
    const cust = o.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(o.customer_id) : null;
    const due = sum('amount'),
      earned = cust ? Math.floor(due * num(s.loyalty_earn, 1)) : 0;
    db.prepare(
      `UPDATE orders SET status = 'completed', payment_status = 'paid', payment_method = ?, loyalty_discount = 0, points_used = 0, points_earned = ?, paid_total = ?, tip = ?,
    tendered = ?, change_given = ?, paid_at = datetime('now'), cashier_id = ?, shift_id = ?, commission = 0 WHERE id = ?`
    ).run(
      methods.length === 1 ? methods[0] : 'mixed',
      earned,
      due,
      sum('tip'),
      sum('tendered'),
      sum('change_given'),
      user.id,
      shift.id,
      id
    );
    if (cust)
      db.prepare(
        'UPDATE customers SET points = points + ?, visits = visits + 1, total_spent = total_spent + ? WHERE id = ?'
      ).run(earned, due, cust.id);
  }
  return { collectOrder, payOrder, paidSoFar, owedOn, notBelowPaid, payParts, finishParts };
};
