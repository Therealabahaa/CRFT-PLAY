'use strict';

const crypto = require('node:crypto');
const { HttpError, num, str } = require('../validation');

module.exports = function placement({
  customerForSale,
  db,
  tx,
  messageText,
  getSettings,
  roundMoney,
  getPlatform,
  offerMap,
  nextOrderNumber,
  orderServiceRate,
  waitersOn,
  currentShift,
  requireOwnShift,
  requireTabs,
  planAllows,
  restaurantPlan,
  requireRestaurantPlan,
  hasStaffLines,
  STAFF_TAB,
  checkDiscount,
  needAbility,
  can,
  cafe,
  addItems,
  recalc,
  enforceDiscountCap,
  autoTabDeduct,
  stockWarnings,
  orderFull,
  payOrder,
  queueNewOrder,
  broadcast,
  staffAlert,
  waNotify,
  arMoney,
  waWhen,
}) {
  function createOrderRaw(b, { userId = null, source = 'pos', role = 'admin' } = {}) {
    {
      if (b.type !== undefined && !['dine_in', 'takeaway', 'delivery'].includes(b.type))
        throw new HttpError(400, messageText('Choose Dine in or Takeaway'));
      const settings = getSettings();
      let type = 'takeaway';
      if (
        settings.business_type !== 'supermarket' &&
        b.channel !== 'talabat' &&
        (settings.tables_on !== '1' || b.phone_order_id)
      ) {
        type = b.type ?? (settings.counter_type === 'dine_in' ? 'dine_in' : 'takeaway');
      }
      if (b.delivery && b.type !== 'delivery')
        throw new HttpError(400, messageText('Check the delivery payment and order type.'));
      if (b.type === 'delivery') {
        if (b.table_id || b.channel === 'talabat')
          throw new HttpError(400, messageText('Check the delivery payment and order type.'));
        type = 'delivery';
      }
      let tableId = null;
      if (b.table_id) {
        // 🍽 sent to a table: made now, paid when the table asks for the bill (Tables screen)
        if (settings.tables_on !== '1')
          throw new HttpError(400, messageText('Table service is switched off (Settings → Sales → Tables)'));
        if (!db.prepare('SELECT 1 FROM cafe_tables WHERE id = ? AND active = 1').get(Number(b.table_id)))
          throw new HttpError(400, messageText('Unknown table'));
        if (b.channel === 'talabat' || b.account_id || b.pay || b.phone_order_id)
          throw new HttpError(
            400,
            messageText('A table order is an in-café order, paid when the table asks for the bill')
          );
        tableId = Number(b.table_id);
        type = 'dine_in';
      }
      const customerId = customerForSale(b, settings, source);
      const channel = b.channel === 'talabat' ? 'talabat' : 'store';
      // a Talabat order gets no manual discount, only Talabat's current offer (% from Settings), kept on the order so a later change of the offer never rewrites it
      const platform = channel === 'talabat' ? getPlatform(b.platform_id ?? 1) : null;
      if (platform && !platform.active)
        throw new HttpError(400, messageText('Choose an active delivery platform in Settings'));
      const dtype = channel === 'talabat' ? 'percent' : b.discount_type === 'percent' ? 'percent' : 'amount';
      const dval =
        channel === 'talabat'
          ? platform.offer_on
            ? platform.discount
            : 0
          : source === 'pos'
            ? Math.max(0, num(b.discount_value))
            : 0;
      const number = nextOrderNumber(); // 🔢 numbers start again every night at midnight, or once all the shifts are over (Settings → Sales → Shifts)
      const token = crypto.randomBytes(8).toString('hex');
      const id = Number(
        db
          .prepare(
            `INSERT INTO orders(number, token, type, table_id, customer_id, guest_name, source, discount_type, discount_value, note, user_id, client_ref, channel, channel_ref)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
          )
          .run(
            number,
            token,
            type,
            tableId,
            customerId,
            str(b.guest_name, 60),
            source,
            dtype,
            dval,
            str(b.note, 300),
            userId,
            b.client_ref ? str(b.client_ref, 60) : null,
            channel,
            channel === 'talabat' ? str(b.channel_ref, 40) : ''
          ).lastInsertRowid
      );
      // only the till sells at staff prices
      if (source !== 'pos' || b.phone_order_id)
        b = {
          ...b,
          items: Array.isArray(b.items)
            ? b.items.map((l) => (l && typeof l === 'object' ? { ...l, staff: false } : l))
            : b.items,
        };
      else if (b.account_id && hasStaffLines(b.items)) throw new HttpError(400, messageText(STAFF_TAB));
      if (platform) {
        const offers = dval > 0 ? offerMap(platform.offer_items, dval) : null;
        db.prepare(
          'UPDATE orders SET platform_id = ?, platform_name = ?, commission_rate = ?, payout_schedule = ?, offer_items = ? WHERE id = ?'
        ).run(
          platform.id,
          platform.name,
          platform.commission,
          platform.payout_schedule,
          offers ? JSON.stringify(Object.fromEntries(offers)) : null,
          id
        );
      }
      if (b.account_id) {
        const acc = db.prepare('SELECT id, active FROM accounts WHERE id = ?').get(Number(b.account_id));
        if (!acc || !acc.active) throw new HttpError(400, messageText('Choose a tab to put this on'));
        db.prepare("UPDATE orders SET account_id = ?, status = 'completed' WHERE id = ?").run(acc.id, id);
      }
      const rate = orderServiceRate(type, channel);
      if (rate) db.prepare('UPDATE orders SET service_rate = ? WHERE id = ?').run(rate, id);
      if (tableId) {
        const guests = restaurantPlan() ? Math.min(99, Math.max(0, parseInt(b.guests) || 0)) : 0;
        if (guests) db.prepare('UPDATE orders SET guests = ? WHERE id = ?').run(guests, id);
        if (b.hold) {
          requireRestaurantPlan(messageText('Holding a course to send later'));
          db.prepare("UPDATE orders SET prep = 'held' WHERE id = ?").run(id);
        } // ⏸ a later course: no ticket, not on the board, until 🔥 Send to the kitchen
      }
      cafe.create(id, b, type, userId, settings);
      const touched = addItems(id, b.items, userId);
      recalc(id);
      enforceDiscountCap(id, role);
      if (b.account_id) autoTabDeduct(id, userId); // a cashier's / barista's drink comes straight off their pay
      const o = orderFull(id);
      o.warnings = stockWarnings(touched); // low / out / negative stock caused by this sale (the sale itself is never blocked unless the setting says so)
      return o;
    }
  }

  // Waiters can enter contact details when enabled but cannot choose an arbitrary customer ID.
  function waiterOrder(b) {
    if (!waitersOn())
      throw new HttpError(
        403,
        messageText('Waiters with tablets are switched off (Settings → Sales → Service)')
      );
    if (!b.table_id) throw new HttpError(400, messageText('Choose the table this order is for'));
    return {
      type: 'dine_in',
      table_id: b.table_id,
      items: b.items,
      note: b.note,
      client_ref: b.client_ref,
      customer_contact: b.customer_contact,
      customer_declined: b.customer_declined,
      guests: b.guests,
      hold: b.hold,
    };
  }

  // Create an order and (optionally) take payment in one atomic step: body.pay = { method, tendered, tip, redeem_points }
  function placeOrder({ body, user, req }) {
    if (user.role === 'waiter') body = waiterOrder(body); // a waiter's tablet can only send an order to a table: nothing paid, no tab, no discount
    if (body.client_ref) {
      // the same sale sent twice (double-click) returns the first one instead of charging again
      const prior = db
        .prepare('SELECT id FROM orders WHERE client_ref = ? AND user_id = ?')
        .get(str(body.client_ref, 60), user.id);
      if (prior) {
        const dup = orderFull(prior.id);
        dup.warnings = [];
        return dup;
      }
    }
    if (user.role === 'waiter' && !currentShift())
      throw new HttpError(
        400,
        messageText(
          'The till has no open shift — ask the cashier to start the shift, then send the order again'
        )
      );
    requireOwnShift(user, 'take orders');
    if (body.account_id) requireTabs();
    if (body.account_id && body.pay)
      throw new HttpError(400, messageText('An order on a tab is paid later, not now'));
    if (body.channel === 'talabat' && !planAllows('pro'))
      throw new HttpError(
        403,
        messageText('Delivery orders are in the Pro bundle of crft Play. Ask crft to upgrade.')
      );
    if (body.account_id && body.channel === 'talabat')
      throw new HttpError(400, messageText('Delivery orders cannot be put on a tab'));
    const o = tx(() => {
      const ph = body.phone_order_id
        ? db
            .prepare('SELECT id, status, type FROM phone_orders WHERE id = ?')
            .get(Number(body.phone_order_id))
        : null; // 🛒 a customer's phone order being charged
      if (body.phone_order_id && ph?.status !== 'pending')
        throw new HttpError(
          400,
          messageText(
            'This phone order was already charged or rejected — clear the order and check the phone orders list'
          )
        );
      if (ph && (body.channel === 'talabat' || body.account_id))
        throw new HttpError(400, messageText('A phone order is charged as a normal in-café sale'));
      checkDiscount(user, body);
      if (hasStaffLines(body.items)) needAbility(user, 'staff_sale');
      if (ph?.type) body.type = ph.type;
      const created = createOrderRaw(body, {
        userId: user.id,
        role: can(user, 'discounts') ? 'admin' : 'cashier',
      });
      if (
        body.expected_total !== undefined &&
        !body.account_id &&
        roundMoney(+body.expected_total) !== created.total
      )
        throw new HttpError(409, messageText('Price changed. Review the basket before charging.'));
      if (ph) {
        // 📱 an online order: accepted, it goes to the barista now and is paid when it is handed over (Orders board → 💳 Take payment)
        db.prepare(
          `UPDATE phone_orders SET status = 'accepted', order_id = ?, handled_by = ?, handled_at = datetime('now') WHERE id = ?`
        ).run(created.id, user.id, ph.id);
        db.prepare(
          'UPDATE orders SET online = 1, guest_phone = (SELECT phone FROM phone_orders WHERE id = ?) WHERE id = ?'
        ).run(ph.id, created.id);
      }
      const result = body.pay ? payOrder(created.id, body.pay, user) : orderFull(created.id);
      result.warnings = created.warnings;
      queueNewOrder(req, result, { payment: body.pay, fromPhone: !!ph });
      return result;
    });
    broadcast('orders');
    broadcast('menu');
    if (body.phone_order_id) broadcast('phone');
    if (user.role === 'waiter')
      broadcast('waiter', { name: user.name, table: o.table_name, number: o.number }); // the cashier's screen says a waiter sent an order
    staffAlert(o.id, user);
    if (o.account_id && o.payment_method === 'payroll')
      waNotify(
        'important',
        `🧾 مشروب ${o.account_name} اتخصم من مرتبه — طلب #${o.number}\n${o.items.map((i) => `• ${i.qty}× ${i.name}`).join('\n')}\n${arMoney(o.paid_total)} من المرتب (سعر المنيو ${arMoney(o.total)})\nسجّله ${user.name} · ${waWhen()}`
      );
    else if (o.account_id && o.payment_status === 'unpaid')
      waNotify(
        'important',
        `🧾 على حساب ${o.account_name} — طلب #${o.number}\n${o.items.map((i) => `• ${i.qty}× ${i.name}`).join('\n')}\nالإجمالي ${arMoney(o.total)} (يُدفع لاحقًا)\nسجّله ${user.name} · ${waWhen()}`
      );
    return o;
  }

  return { placeOrder };
};
