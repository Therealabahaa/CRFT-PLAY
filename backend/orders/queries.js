'use strict';

module.exports = function orderQueries({
  db,
  roundMoney,
  zatcaInvoice,
  logError,
  creditNoteOf,
  can,
  able,
  inDays,
  currentShift,
  selectedMethod,
  messageText,
  HttpError,
  broadcast,
  cafe,
  phone,
  staffTaken,
}) {
  function markStaffDrink(o) {
    if (o.source === 'staff_drink') {
      o.staff_drink = true;
      if (o.number < 0) o.number = 'FD' + -o.number;
      o.staff_name = o.cashier_name = o.drink_cashier || o.staff_name;
    }
    return o;
  }
  function orderFull(id) {
    const o = db
      .prepare(
        `SELECT o.*, t.name AS table_name, c.name AS customer_name, c.phone AS customer_phone,
      c.points AS customer_points, u.name AS staff_name, u.role AS staff_role, cu.name AS cashier_name, a.name AS account_name
    FROM orders o LEFT JOIN cafe_tables t ON t.id = o.table_id LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN users u ON u.id = o.user_id LEFT JOIN users cu ON cu.id = o.cashier_id LEFT JOIN accounts a ON a.id = o.account_id WHERE o.id = ?`
      )
      .get(id);
    if (!o) return null;
    if (o.type === 'delivery') o.delivery = cafe.details(id);
    o.items = db
      .prepare(
        `SELECT oi.*, COALESCE(c.station, '') station, COALESCE(it.barcode, '') <> '' packet FROM order_items oi LEFT JOIN items it ON it.id = oi.item_id LEFT JOIN categories c ON c.id = it.category_id
    WHERE oi.order_id = ? ORDER BY oi.id`
      )
      .all(id)
      .map((i) => ({ ...i, options: JSON.parse(i.options || '[]') }));
    o.payments = db
      .prepare(
        'SELECT p.method, p.amount, p.tip, p.fee_rate, p.paid_at, u.name AS cashier_name FROM order_payments p LEFT JOIN users u ON u.id = p.cashier_id WHERE p.order_id = ? ORDER BY p.id'
      )
      .all(id);
    if (o.payment_status === 'paid')
      for (const p of o.payments)
        if (p.method.startsWith('pm_')) {
          const key = p.method + '_fee';
          o[key] = Number(
            ((o[key] || 0) + Number((((p.amount + p.tip) * p.fee_rate) / 100).toFixed(3))).toFixed(3)
          );
        }
    o.paid_so_far =
      o.payment_status === 'unpaid' ? roundMoney(o.payments.reduce((a, p) => a + p.amount, 0)) : 0; // ✂ part of the bill paid already; the rest is still owed
    o.owed =
      o.payment_status === 'unpaid' && o.status !== 'cancelled' ? roundMoney(o.total - o.paid_so_far) : 0;
    o.remakes = db
      .prepare(
        'SELECT r.item_name, r.qty, r.reason, r.note, r.created_at, u.name AS staff_name FROM remakes r LEFT JOIN users u ON u.id = r.user_id WHERE r.order_id = ? ORDER BY r.id'
      )
      .all(id);
    if (o.source === 'staff_drink') {
      o.drink_cashier = db.prepare('SELECT cashier FROM staff_drinks WHERE order_id=?').get(id)?.cashier;
      return markStaffDrink(o);
    }
    try {
      const z = zatcaInvoice(o);
      if (z) o.zatca = z;
    } catch (e) {
      logError('ZATCA QR', e);
    } // 🇸🇦 the receipt is a simplified tax invoice (Settings → Payments & tax)
    try {
      const cn = creditNoteOf(o);
      if (cn) o.credit_note = cn;
    } catch (e) {
      logError('credit note', e);
    } // a returned / cancelled tax invoice: its credit note
    try {
      const tu = phone?.trackUrl(o);
      if (tu) {
        o.track_url = tu;
        o.track_qr = phone.trackQr(tu);
      }
    } catch (e) {
      logError('track QR', e);
    } // 📱 the receipt's link QR: order tracking and/or the invoice on the phone
    return o;
  }

  function ordersScope(query, user) {
    // which orders a screen asks for (shared by the list and its totals)
    let where = '1 = 1',
      args = [],
      limit = 400;
    const isD = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || ''),
      todayStr = new Date().toLocaleDateString('sv');
    if (query.scope === 'shift' && (can(user, 'shifts') || can(user, 'reports'))) {
      where = 'o.shift_id = ?';
      args = [Number(query.shift) || 0];
      limit = 3000;
    } // every sale of one shift (managers)
    else if (query.scope === 'delivery_due' && user.role !== 'waiter')
      where = "o.type='delivery' AND o.status!='cancelled' AND o.payment_status='unpaid'";
    else if (query.scope === 'active')
      where = `o.status != 'cancelled' AND (o.status IN ('new','preparing','ready') OR o.payment_status = 'unpaid')`;
    else if (query.scope === 'range' && can(user, 'reports')) {
      // any period: managers only
      const from = isD(query.from) ? query.from : todayStr,
        to = isD(query.to) ? query.to : todayStr;
      where = inDays('o.created_at');
      args = [from <= to ? from : to, from <= to ? to : from];
      limit = 3000;
    } else if (user.role === 'admin') {
      const d = can(user, 'reports') && isD(query.date) ? query.date : todayStr;
      where = inDays('o.created_at');
      args = [d, d];
    } // one day (managers; another day needs Reports)
    else {
      // a cashier only ever sees the open shift: what was paid on it, and what was rung up since it started and is not paid yet (tables, tabs)
      const s = currentShift(),
        opened = s && db.prepare('SELECT opened_at FROM shifts WHERE id = ?').get(s.id).opened_at;
      where = s ? '(o.shift_id = ? OR (o.shift_id IS NULL AND o.created_at >= ?))' : '0';
      args = s ? [s.id, opened] : [];
    }
    if (['dine_in', 'takeaway', 'delivery'].includes(query.channel)) {
      where += " AND o.channel = 'store' AND o.type = ?";
      args.push(query.channel);
    }
    if (query.channel === 'store') where += " AND o.type!='delivery'";
    if (['store', 'talabat'].includes(query.channel)) {
      where += ' AND o.channel = ?';
      args.push(query.channel);
    } // in the café only, or Talabat only
    if (query.channel === 'staff_drink') where += " AND o.source='staff_drink'";
    if (query.number && /^\d+$/.test(query.number)) {
      where += ' AND o.number IN (?,?)';
      args.push(Number(query.number), -Number(query.number));
    }
    const method = selectedMethod(query);
    if (method) {
      where += ' AND EXISTS (SELECT 1 FROM order_payments part WHERE part.order_id=o.id AND part.method=?)';
      args.push(method);
    }
    return { where, args, limit, method };
  }
  // the headline numbers of the Sales screen, counted over EVERY order of the period (the list itself is capped, so adding up the list would under-count a busy period)
  function orderSummary({ query, user }) {
    const { where, args, method } = ordersScope(query, user);
    const amount = method
      ? '(SELECT SUM(part.amount) FROM order_payments part WHERE part.order_id=o.id AND part.method=?)'
      : 'o.paid_total';
    const r = db
      .prepare(
        `SELECT COUNT(*) orders, COUNT(*) FILTER (WHERE o.source='staff_drink') free_orders, COALESCE(SUM(CASE WHEN o.payment_status = 'paid' THEN 1 ELSE 0 END), 0) paid,
      COALESCE(SUM(CASE WHEN o.payment_status = 'paid' THEN ${amount} ELSE 0 END), 0) total,
      COALESCE(SUM(CASE WHEN o.status = 'cancelled' AND o.payment_status = 'refunded' THEN 1 ELSE 0 END), 0) refunded,
      COALESCE(SUM(CASE WHEN o.status = 'cancelled' AND o.payment_status = 'refunded' THEN ${amount} ELSE 0 END), 0) refunded_amount FROM orders o WHERE ${where}`
      )
      .get(...(method ? [method, method, ...args] : args));
    const by = { cash: 0, card: 0, online: 0, talabat: 0, payroll: 0 };
    const breakdown = db
      .prepare(
        `SELECT p.method id, COUNT(DISTINCT o.id) orders, SUM(p.amount) total
    FROM orders o JOIN order_payments p ON p.order_id=o.id WHERE ${where} AND o.payment_status='paid'
    ${method ? 'AND p.method=?' : ''} GROUP BY p.method`
      )
      .all(...args, ...(method ? [method] : []));
    for (const m of breakdown) {
      m.total = roundMoney(m.total);
      const k =
        m.id === 'shift'
          ? 'deferred'
          : m.id === 'talabat_cash'
            ? 'cash'
            : ['cash', 'card', 'talabat', 'payroll'].includes(m.id)
              ? m.id
              : 'online';
      by[k] = roundMoney((by[k] || 0) + m.total);
      by[k + '_n'] = (by[k + '_n'] || 0) + m.orders;
    }
    // 🙈 a cashier who counts blind sees how many orders, never how much money the shift took
    if (!able(user, 'expected_cash'))
      return { orders: r.orders, paid: r.paid, refunded: r.refunded, blind: true };
    return {
      ...r,
      staff_items: staffTaken(where, args),
      total: roundMoney(r.total),
      refunded_amount: roundMoney(r.refunded_amount),
      by_method: by,
      breakdown,
    };
  }

  function listOrders({ query, user }) {
    const { where, args, limit, method } = ordersScope(query, user);
    return db
      .prepare(
        `SELECT o.*, t.name AS table_name, c.name AS customer_name, a.name AS account_name, u.name AS staff_name, cu.name AS cashier_name,
      CASE WHEN o.source='staff_drink' THEN (SELECT cashier FROM staff_drinks WHERE order_id=o.id) END drink_cashier,
      ${method ? '(SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.method=?) AS method_amount,' : ''}
      (SELECT group_concat(qty || '× ' || name, ', ') FROM order_items WHERE order_id = o.id) AS summary
    FROM orders o LEFT JOIN cafe_tables t ON t.id = o.table_id LEFT JOIN customers c ON c.id = o.customer_id LEFT JOIN accounts a ON a.id = o.account_id
    LEFT JOIN users u ON u.id = o.user_id LEFT JOIN users cu ON cu.id = o.cashier_id
    WHERE ${where} ORDER BY o.created_at DESC, o.id DESC LIMIT ${limit}`
      )
      .all(...(method ? [method] : []), ...args)
      .map(markStaffDrink);
  }

  const kitchenOrders = () =>
    db
      .prepare(`SELECT id FROM orders WHERE status IN ('new','preparing','ready') ORDER BY id`)
      .all()
      .map((r) => orderFull(r.id));

  function getOrder({ params }) {
    const o = orderFull(Number(params.id));
    if (!o) throw new HttpError(404, messageText('Not found'));
    return o;
  }

  function setOrderStatus({ params, body }) {
    const id = Number(params.id);
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!o) throw new HttpError(404, messageText('Not found'));
    if (o.status === 'cancelled') throw new HttpError(400, messageText('Order is cancelled'));
    if (o.source === 'staff_drink')
      throw new HttpError(409, messageText('This order can no longer be edited'));
    if (!['new', 'preparing', 'ready', 'completed'].includes(body.status))
      throw new HttpError(400, messageText('Bad status'));
    db.prepare(
      `UPDATE orders SET status = ?, ready_at = CASE WHEN ? = 'ready' THEN datetime('now') ELSE ready_at END WHERE id = ?`
    ).run(body.status, body.status, id);
    broadcast('orders');
    return orderFull(id);
  }

  return { orderFull, orderSummary, listOrders, kitchenOrders, getOrder, setOrderStatus };
};
