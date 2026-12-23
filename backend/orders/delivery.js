'use strict';

module.exports = function delivery({
  db,
  getSettings,
  tx,
  reporting,
  get,
  str,
  requireOn,
  fail,
  assign,
  live,
  money,
  roundMoney,
  requireOwnShift,
  orderFull,
  payOrder,
  payParts,
  queueOrderSlips,
  broadcast,
}) {
  const pending = `o.type='delivery' AND o.status!='cancelled' AND o.payment_status='unpaid'`;
  // The till needs outstanding deliveries across shifts, even after new deliveries are switched off.
  const unpaidDeliveries = `FROM dispatches d JOIN orders o ON o.id=d.order_id WHERE ${pending}`;

  const phone = (v) => str(v, 30).replace(/[\s()+-]/g, '');
  function create(id, b, type, userId, s) {
    assign(id, b, type, userId, s);
    const rules = b.channel === 'talabat' ? [] : live(s);
    db.prepare('UPDATE orders SET promo_rules=?,packed=? WHERE id=?').run(
      rules.length ? JSON.stringify(rules) : '',
      +(s.packaging_on === '1'),
      id
    );
    if (type !== 'delivery') return;
    requireOn('own_delivery_on');
    const d = b.delivery,
      tel = phone(d?.phone),
      name = str(d?.name, 70),
      address = str(d?.address, 300);
    if (!/^\d{5,20}$/.test(tel) || !address || !name)
      fail('Enter a name, phone number and delivery address.');
    if (
      b.channel === 'talabat' ||
      b.account_id ||
      b.table_id ||
      b.phone_order_id ||
      b.pay?.parts ||
      b.pay?.redeem_points
    )
      fail('Check the delivery payment and order type.');
    const zone = get('zones').find((z) => z.name === d.zone);
    if (!zone && s.delivery_zones_only === '1') fail('Choose a listed delivery area.');
    if (d.zone && !zone) fail('Choose a delivery zone again.');
    const fee = zone?.fee ?? money(d.fee ?? 0);
    db.prepare('UPDATE orders SET guest_phone=?,guest_name=?,delivery_fee=? WHERE id=?').run(
      tel,
      name,
      fee,
      id
    );
    db.prepare(
      'INSERT INTO dispatches(order_id,phone,name,address,zone,instructions,driver,driver_cost,cod,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)'
    ).run(
      id,
      tel,
      name,
      address,
      zone?.name || '',
      str(d.instructions),
      str(d.driver, 70),
      zone?.cost ?? 0,
      +!b.pay,
      userId
    );
  }
  function details(id) {
    return db
      .prepare(
        'SELECT phone,name,address,zone,instructions,driver,cod,stage,sent_at,delivered_at FROM dispatches WHERE order_id=?'
      )
      .get(id);
  }

  const unpaidOrders = ({ query }) => {
    if (query.count === '1') return db.prepare(`SELECT COUNT(*) count ${unpaidDeliveries}`).get();
    return db
      .prepare(
        `SELECT o.id,o.number,o.created_at,d.name,d.phone,d.zone,o.total,
      COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id),0) received
      ${unpaidDeliveries} ORDER BY o.id DESC`
      )
      .all()
      .map(({ total, received, ...order }) => ({ ...order, owed: roundMoney(total - received) }));
  };

  const recentAddresses = ({ query }) => {
    requireOn('own_delivery_on');
    const number = phone(query.phone);
    if (!/^\d{5,20}$/.test(number)) return [];
    // Search the indexed phone column across local and international Egyptian mobile formats.
    const mobile = getSettings().currency === 'EGP' && /^(?:0|20|0020)(1[0125]\d{8})$/.exec(number);
    const numbers = mobile ? ['0', '20', '0020'].map((prefix) => prefix + mobile[1]) : [number];
    return db
      .prepare(
        `SELECT name,address,zone FROM dispatches WHERE phone IN (${numbers.map(() => '?').join(',')})
         GROUP BY address,zone ORDER BY MAX(order_id) DESC LIMIT 12`
      )
      .all(...numbers);
  };

  const listDrivers = () =>
    db
      .prepare("SELECT DISTINCT driver FROM dispatches WHERE driver<>'' ORDER BY driver LIMIT 100")
      .all()
      .map((r) => r.driver);
  const dispatchBoard = () => {
    const orders = db
      .prepare(
        `SELECT o.id FROM dispatches d JOIN orders o ON o.id=d.order_id WHERE ${pending} OR o.created_at>=datetime('now','-24 hours') ORDER BY o.id DESC`
      )
      .all()
      .map((r) => orderFull(r.id));
    const drivers = db
      .prepare(
        `SELECT d.driver name, COUNT(*) trips, SUM(o.total) collected, SUM(CASE WHEN o.payment_status='paid' THEN o.paid_total
        ELSE (SELECT COALESCE(SUM(p.amount),0) FROM order_payments p WHERE p.order_id=o.id) END) settled
      FROM dispatches d JOIN orders o ON o.id=d.order_id WHERE d.cod AND d.stage='delivered' AND o.status!='cancelled'
        AND (o.payment_status='unpaid' OR date(d.delivered_at,'localtime')=date('now','localtime')) GROUP BY d.driver ORDER BY d.driver`
      )
      .all();
    return { orders, drivers };
  };

  const updateDispatch = ({ params, body, user, req }) => {
    requireOwnShift(user, 'manage delivery');
    const id = +params.id;
    const result = tx(() => {
      const o = orderFull(id),
        d = o?.delivery,
        action = body.action;
      if (!d || o.status === 'cancelled') fail('Delivery unavailable.', 409);
      if (action === 'send' && d.stage === 'kitchen' && o.prep === 'ready') {
        const driver = str(body.driver ?? d.driver, 70);
        db.prepare(
          "UPDATE dispatches SET driver=?,stage='out',sent_at=datetime('now'),updated_by=? WHERE order_id=?"
        ).run(driver, user.id, id);
        db.prepare("UPDATE orders SET prep='done',prep_at=datetime('now') WHERE id=?").run(id);
      } else if ((action === 'deliver' || action === 'failed') && d.stage === 'out') {
        db.prepare(
          "UPDATE dispatches SET stage=?,delivered_at=datetime('now'),updated_by=? WHERE order_id=?"
        ).run(action === 'failed' ? 'failed' : 'delivered', user.id, id);
      } else if (action === 'retry' && d.stage === 'failed') {
        db.prepare(
          "UPDATE dispatches SET stage='kitchen',delivered_at=NULL,updated_by=? WHERE order_id=?"
        ).run(user.id, id);
        db.prepare("UPDATE orders SET prep='ready',prep_ready_at=datetime('now') WHERE id=?").run(id);
      } else if (action === 'collect' && d.stage === 'delivered' && d.cod && o.payment_status === 'unpaid') {
        const amount = money(body.amount);
        if (o.owed !== body.expected || amount > o.owed || (!amount && o.owed))
          fail('Check the amount still due.', 409);
        if (amount === o.owed && !o.paid_so_far) payOrder(id, { method: 'cash' }, user);
        else payParts([id], [{ amount, method: 'cash' }], user);
        reporting.change(id, 'collect', user, o.owed, roundMoney(o.owed - amount), d.driver);
        const paid = orderFull(id);
        if (paid.payment_status === 'paid') queueOrderSlips(req, paid, 'customer');
        return paid;
      } else fail('Delivery already changed. Refresh and check again.', 409);
      reporting.change(id, action, user, null, null, action === 'send' ? str(body.driver, 70) : d.driver);
      return orderFull(id);
    });
    broadcast('orders');
    broadcast('prep');
    return result;
  };

  return {
    create,
    details,
    unpaidDeliveries,
    unpaidOrders,
    recentAddresses,
    listDrivers,
    dispatchBoard,
    updateDispatch,
  };
};
