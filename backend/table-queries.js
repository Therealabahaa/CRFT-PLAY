'use strict';

const { HttpError } = require('./validation');

// Read the current service settings and open orders each time a screen asks.
module.exports = function tableQueries({
  db,
  getSettings,
  messageText,
  roundMoney,
  OPEN_TABLE,
  OWED,
  orderFull,
  billRev,
}) {
  // a lounge always has its attendants (the same role under another name); elsewhere: waiters with tablets (Settings → Sales → Service): only with table service on, since a waiter can do nothing but send an order to a table
  function waitersOn() {
    const s = getSettings();
    return s.tables_on === '1' && (s.waiters_on === '1' || s.business_type === 'lounge');
  }

  const listTables = () =>
    db
      .prepare(
        `SELECT t.id, t.name, t.seats, COUNT(o.id) AS open_orders, COALESCE(SUM(${OWED}), 0) AS total, MIN(o.created_at) AS since
  FROM cafe_tables t LEFT JOIN orders o ON o.table_id = t.id AND ${OPEN_TABLE} WHERE t.active = 1 GROUP BY t.id ORDER BY t.id`
      )
      .all()
      .map((t) => ({ ...t, total: roundMoney(t.total) }));

  function tableDetails({ params }) {
    const t = db.prepare('SELECT id, name, seats FROM cafe_tables WHERE id = ?').get(Number(params.id));
    if (!t) throw new HttpError(404, messageText('Not found'));
    const orders = db
      .prepare(`SELECT o.id FROM orders o WHERE o.table_id = ? AND ${OPEN_TABLE} ORDER BY o.id`)
      .all(t.id)
      .map((r) => ({ ...orderFull(r.id), rev: billRev(r.id) }));
    return {
      ...t,
      orders,
      total: roundMoney(orders.reduce((a, o) => a + o.owed, 0)),
    };
  }

  return { waitersOn, listTables, tableDetails };
};
