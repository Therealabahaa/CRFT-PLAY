'use strict';

const { HttpError, num } = require('../validation');

// Settling a customer or staff tab: an amount paid on account (the oldest orders first, a part covered order keeps the
// rest owing) or chosen orders paid in full, as one transaction in the open shift. Owners are told after it commits.
module.exports = function tabs({
  db,
  tx,
  messageText,
  roundMoney,
  accountRow,
  OPEN_TAB,
  validMethods,
  paymentNames,
  payParts,
  payOrder,
  owedOn,
  broadcast,
  waNotify,
  arMoney,
  waWhen,
  AR_METHOD,
}) {
  function settleTab({ params, body, user }) {
    const a = accountRow(params.id);
    if (body.amount !== undefined) {
      // 💰 an amount on account ("300 now"): it pays the oldest drinks first; a drink only partly covered keeps the rest owing
      const method = validMethods().includes(body.method) ? body.method : null;
      if (!method) throw new HttpError(400, messageText('Choose a payment method'));
      const r = tx(() => {
        const ids = db
          .prepare(
            `SELECT o.id FROM orders o WHERE ${OPEN_TAB} AND o.account_id = ? ORDER BY o.created_at, o.id`
          )
          .all(a.id)
          .map((o) => o.id);
        if (!ids.length) throw new HttpError(400, messageText('This tab owes nothing'));
        return payParts(ids, [{ method, amount: body.amount, tendered: body.tendered }], user);
      });
      const nums = r.paid
        .map((id) => db.prepare('SELECT number FROM orders WHERE id = ?').get(id)?.number)
        .filter(Boolean);
      waNotify(
        'important',
        `✅ ${a.name} دفع ${arMoney(r.total)} من حسابه (${AR_METHOD[method] || paymentNames()[method] || method})${nums.length ? `\nاتقفل ${nums.map((n) => '#' + n).join('، ')}` : ''}\nالباقي عليه ${arMoney(r.left)}\nاستلمه ${user.name} · ${waWhen()}`
      );
      broadcast('orders');
      return {
        paid: r.paid,
        total: r.total,
        owed: r.left,
        change: method === 'cash' && body.tendered ? roundMoney(num(body.tendered) - r.total) : 0,
      };
    }
    const ids = [
      ...new Set((Array.isArray(body.order_ids) ? body.order_ids : []).map(Number).filter(Number.isInteger)),
    ];
    if (!ids.length) throw new HttpError(400, messageText('Choose what is being paid'));
    const method = validMethods().includes(body.method) ? body.method : null;
    if (!method) throw new HttpError(400, messageText('Choose a payment method'));
    const result = tx(() => {
      const rows = ids.map((id) => {
        const o = db.prepare('SELECT * FROM orders WHERE id = ? AND account_id = ?').get(id, a.id);
        if (!o || o.payment_status !== 'unpaid' || o.status === 'cancelled')
          throw new HttpError(400, messageText`Order #${id} is not open on this tab`);
        return o;
      });
      const owed = rows.map((o) => owedOn(o.id)),
        total = roundMoney(owed.reduce((s, v) => s + v, 0));
      const tendered = method === 'cash' ? roundMoney(num(body.tendered, total)) : total;
      if (tendered < total)
        throw new HttpError(400, messageText('Cash received is less than the amount due'));
      rows.forEach((o, i) => payOrder(o.id, { method, tendered: owed[i] }, user));
      return { paid: rows.map((o) => o.id), total, change: roundMoney(tendered - total) };
    });
    const paidOrders = result.paid
      .map((id) => db.prepare('SELECT number FROM orders WHERE id = ?').get(id)?.number)
      .filter(Boolean);
    waNotify(
      'important',
      `✅ ${a.name} دفع حسابه — ${arMoney(result.total)} (${AR_METHOD[method] || paymentNames()[method] || method})\nالطلبات ${paidOrders.map((n) => '#' + n).join('، ')}\nاستلمه ${user.name} · ${waWhen()}`
    );
    broadcast('orders');
    return result;
  }
  return { settleTab };
};
