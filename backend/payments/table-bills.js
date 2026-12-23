'use strict';

const crypto = require('node:crypto');
const { HttpError, num, str } = require('../validation');

// A table's bill: the cashier pays the open orders shown (all of them, the ones ticked, or a share in parts), or moves
// them to a tab. The bill that was confirmed must be the bill that is charged.
module.exports = function tableBills({
  db,
  tx,
  messageText,
  roundMoney,
  OPEN_TABLE,
  requireTabs,
  fireHeld,
  validMethods,
  payParts,
  payOrder,
  owedOn,
  orderFull,
  broadcast,
  autoTabDeduct,
  STAFF_TAB,
  waNotify,
  arMoney,
  waWhen,
}) {
  // a fingerprint of what the cashier is shown for one order: if anything on it changes (an item, a quantity, a price, a discount, sent or held), it changes
  function billRev(id) {
    const o = db
      .prepare(
        'SELECT total, discount, service, tax, prep, status, payment_status, account_id, table_id FROM orders WHERE id = ?'
      )
      .get(id);
    const items = db
      .prepare(
        'SELECT id, item_id, qty, unit_price, options, note, size FROM order_items WHERE order_id = ? ORDER BY id'
      )
      .all(id);
    return crypto
      .createHash('sha1')
      .update(JSON.stringify([o, items]))
      .digest('hex')
      .slice(0, 16);
  }
  // the bill the cashier confirmed must be the bill that is charged: body.seen = { [order id]: { rev, total } } from the table window. Checked inside the
  // payment's transaction; if another device changed an order meanwhile nothing is recorded and the cashier is shown what changed.
  function checkSeen(want, seen) {
    if (!seen || typeof seen !== 'object') return;
    const changed = [];
    for (const oid of want) {
      const s = seen[oid];
      if (s && s.rev === billRev(oid)) continue;
      const o = db.prepare('SELECT number, total FROM orders WHERE id = ?').get(oid);
      changed.push({
        id: oid,
        number: o.number,
        was: s ? roundMoney(num(s.total)) : null,
        now: roundMoney(o.total),
      });
    }
    if (changed.length)
      throw new HttpError(
        409,
        messageText`The bill changed while you were taking the payment: ${changed.map((c) => `#${String(c.number).padStart(3, '0')}${c.was !== null && c.was !== c.now ? ` ${c.was} → ${c.now}` : ''}`).join(', ')}. Nothing was charged — check the bill and confirm again.`,
        { changed }
      );
  }
  function payTable({ params, body, user, req }) {
    const id = Number(params.id);
    const run = () => {
      const open = db
        .prepare(`SELECT o.id FROM orders o WHERE o.table_id = ? AND ${OPEN_TABLE} ORDER BY o.id`)
        .all(id)
        .map((r) => r.id);
      const want = Array.isArray(body.order_ids) && body.order_ids.length ? body.order_ids.map(Number) : open;
      for (const oid of want)
        if (!open.includes(oid))
          throw new HttpError(409, messageText('The bill changed — open the table again'), { changed: [] });
      if (!want.length) throw new HttpError(400, messageText('This table has nothing to pay'));
      checkSeen(want, body.seen);
      // ⏸ a course still on hold has not been made: paying for it would take it off the table without it ever reaching the kitchen
      const held = want.filter((oid) =>
        db.prepare("SELECT 1 FROM orders WHERE id = ? AND prep = 'held'").get(oid)
      );
      if (held.length && body.held !== 'send')
        throw new HttpError(
          409,
          messageText(
            'Some of these orders are on hold and have not gone to the barista yet — send them now, or leave them on the table'
          ),
          { held }
        );
      for (const oid of held) fireHeld(req, oid);
      return { open, want, held };
    };
    if (body.method === 'tab') {
      requireTabs();
      const r = tx(run); // the check and the move to the tab are one step
      return tableOnTab(id, r.want, r.open.length, body, user, r.held);
    }
    if (Array.isArray(body.parts)) {
      // ✂ one person's share of the bill (or part cash, part card): the oldest orders first; the table stays open until it is all paid
      const r = tx(() => {
        const c = run();
        return { ...c, pay: payParts(c.want, body.parts, user) };
      });
      broadcast('orders');
      broadcast('prep');
      broadcast('tables');
      return {
        orders: r.want.map(orderFull),
        total: r.pay.total,
        owed: r.pay.left,
        done: r.pay.left <= 0,
        left: r.open.length - r.want.length,
        sent: r.held.length,
      };
    }
    const method = validMethods().includes(body.method) ? body.method : null;
    if (!method) throw new HttpError(400, messageText('Choose a payment method'));
    const r = tx(() => {
      const c = run();
      return {
        ...c,
        before: c.want.map((oid) => owedOn(oid)),
        orders: c.want.map((oid) => payOrder(oid, { method }, user)),
      };
    });
    broadcast('orders');
    broadcast('prep');
    broadcast('tables');
    return {
      orders: r.orders,
      total: roundMoney(r.before.reduce((a, v) => a + v, 0)),
      left: r.open.length - r.want.length,
      sent: r.held.length,
    };
  }

  // 🧾 the table pays later: its orders (all, or the ones ticked) go on a tab — an existing one, or one opened here under the name typed (a guest the
  // café knows). Like any tab order: the stock is already taken, nothing is counted as sales until it is settled on the Tabs screen; a cashier's or
  // barista's own tab is taken off their pay at once. The orders keep their table, so old sales still say where they were served.
  function tableOnTab(tableId, want, openCount, body, user, sent = []) {
    const r = tx(() => {
      let acc = body.account_id
          ? db.prepare('SELECT id, name, active FROM accounts WHERE id = ?').get(Number(body.account_id))
          : null,
        opened = false;
      if (!body.account_id) {
        const name = str(body.tab_name, 60);
        if (!name) throw new HttpError(400, messageText('Type the name of the person who will pay later'));
        acc = db.prepare('SELECT id, name, active FROM accounts WHERE lower(name) = lower(?)').get(name);
        if (acc && !acc.active) {
          db.prepare('UPDATE accounts SET active = 1 WHERE id = ?').run(acc.id);
          acc.active = 1;
        }
        if (!acc) {
          acc = {
            id: Number(db.prepare('INSERT INTO accounts(name) VALUES (?)').run(name).lastInsertRowid),
            name,
            active: 1,
          };
          opened = true;
        }
      }
      if (!acc || !acc.active) throw new HttpError(400, messageText('Choose a tab to put this on'));
      if (
        [...want].some((oid) => db.prepare('SELECT staff_sale FROM orders WHERE id = ?').get(oid)?.staff_sale)
      )
        throw new HttpError(400, messageText(STAFF_TAB));
      for (const oid of want) {
        db.prepare('UPDATE orders SET account_id = ? WHERE id = ?').run(acc.id, oid);
        autoTabDeduct(oid, user.id);
      }
      const orders = want.map(orderFull);
      return {
        acc,
        opened,
        orders,
        total: roundMoney(orders.reduce((a, o) => a + o.total, 0)),
        payroll: orders.some((o) => o.payment_method === 'payroll'),
      };
    });
    const tname = db.prepare('SELECT name FROM cafe_tables WHERE id = ?').get(tableId)?.name || '';
    waNotify(
      'important',
      `🧾 ${r.payroll ? `اتخصم من مرتب ${r.acc.name}` : `على حساب ${r.acc.name}${r.opened ? ' (حساب جديد)' : ''}`} — ${tname}\nالطلبات ${r.orders.map((o) => '#' + o.number).join('، ')}\nالإجمالي ${arMoney(r.total)}${r.payroll ? '' : ' (يُدفع لاحقًا)'}\nسجّله ${user.name} · ${waWhen()}`
    );
    broadcast('orders');
    broadcast('prep');
    broadcast('tables');
    return {
      tab: { id: r.acc.id, name: r.acc.name, opened: r.opened },
      payroll: r.payroll,
      orders: r.orders,
      total: r.total,
      left: openCount - want.length,
      sent: sent.length,
    };
  }
  return { billRev, checkSeen, payTable, tableOnTab };
};
