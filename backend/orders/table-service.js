'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../validation');

module.exports = function tableService({
  db,
  tx,
  messageText,
  orderFull,
  queueOrderSlips,
  broadcast,
  waitersOn,
  paidSoFar,
  nextOrderNumber,
  cafe,
  q4,
  moveStock,
  roundMoney,
  recalc,
}) {
  // the guests moved: every open order of the table goes to another one (it may already have a bill — they are then one bill)
  function moveTableOrders({ params, body }) {
    const from = Number(params.id),
      to = Number(body.to);
    if (from === to) throw new HttpError(400, messageText('Choose a different table'));
    if (!db.prepare('SELECT 1 FROM cafe_tables WHERE id = ? AND active = 1').get(to))
      throw new HttpError(400, messageText('Unknown table'));
    const moved = db
      .prepare(
        `UPDATE orders SET table_id = ? WHERE table_id = ? AND payment_status = 'unpaid' AND status != 'cancelled' AND account_id IS NULL`
      )
      .run(to, from).changes;
    if (!moved) throw new HttpError(400, messageText('This table has nothing to move'));
    broadcast('orders');
    broadcast('tables');
    return { moved };
  }

  // 🔥 a held course (⏸ Hold when it was sent) goes to the kitchen now: its ticket prints and it joins the 🔔 Orders board as a new order
  // the change from held to waiting is one conditional UPDATE, so a double tap or a retry sends it (and prints its tickets) once only
  function fireHeld(req, id) {
    if (
      !db
        .prepare(
          "UPDATE orders SET prep = 'waiting', prep_at = datetime('now') WHERE id = ? AND prep = 'held' AND status != 'cancelled'"
        )
        .run(id).changes
    )
      throw new HttpError(400, messageText('This order is not on hold — it has already gone to the barista'));
    return queueOrderSlips(req, orderFull(id), 'ticket');
  }
  function sendCourse({ params, user, req }) {
    const id = Number(params.id);
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!o) throw new HttpError(404, messageText('Order not found'));
    if (user.role === 'waiter' && (!waitersOn() || !o.table_id))
      throw new HttpError(403, messageText('A waiter can only send orders that are on a table'));
    const out = tx(() => fireHeld(req, id));
    broadcast('prep');
    broadcast('orders');
    broadcast('tables');
    return out;
  }

  // ✂ split an unpaid order by item (every plan): the lines picked (all of a line, or some of its quantity) move to a new order — on the same table, if it
  // has one — so one guest can pay for what they had. Nothing is made again and nothing is printed: the stock used moves with the lines.
  class SplitPreview {
    constructor(result) {
      this.result = result;
    }
  }
  const MONEY_COLS = ['subtotal', 'discount', 'service', 'tax', 'total'];
  function splitOrder({ params, body, user }) {
    const id = Number(params.id),
      dry = body.preview === true; // preview: the same calculation, rolled back — the dialog shows exactly what will be saved
    let out;
    try {
      out = tx(() => {
        const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
        if (!o) throw new HttpError(404, messageText('Order not found'));
        if (
          o.payment_status !== 'unpaid' ||
          o.account_id ||
          o.status === 'cancelled' ||
          o.channel === 'talabat'
        )
          throw new HttpError(400, messageText('Only an unpaid order can be split'));
        if (o.type === 'delivery' || o.promo_saving)
          throw new HttpError(
            400,
            messageText('Split this bill by amount to keep the offer or delivery fee.')
          );
        if (paidSoFar(o.id) > 0)
          throw new HttpError(
            400,
            messageText('Part of this bill is already paid — take the rest as amounts')
          );
        const lines = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(id),
          pick = new Map();
        for (const l of Array.isArray(body.lines) ? body.lines : []) {
          const line = lines.find((x) => x.id === Number(l?.id)),
            q = parseInt(l?.qty);
          if (!line || !(q >= 1)) continue;
          pick.set(line.id, Math.min(line.qty, (pick.get(line.id) || 0) + q));
        }
        const moving = [...pick.values()].reduce((a, q) => a + q, 0),
          all = lines.reduce((a, l) => a + l.qty, 0);
        if (!moving) throw new HttpError(400, messageText('Pick what goes on the separate bill'));
        if (moving >= all)
          throw new HttpError(
            400,
            messageText('Leave at least one item on this order — or just pay this order on its own')
          );
        const before = db.prepare(`SELECT ${MONEY_COLS.join(', ')} FROM orders WHERE id = ?`).get(id);
        // the separate bill belongs to the same round: it keeps the round's time (board timers, reports, the day it is listed under) and takes the next number
        // of THAT day — a number from today on yesterday's time would be given out again to today's next order
        const number = nextOrderNumber(o);
        // every column is copied (the note with allergies, service %, prep state, table, who took it…) except what belongs to one bill only
        const cols = db
          .prepare('PRAGMA table_info(orders)')
          .all()
          .map((c) => c.name)
          .filter(
            (c) =>
              ![
                'id',
                'number',
                'token',
                'client_ref',
                'discount_type',
                'discount_value',
                'discount',
                'edit_log',
                'guests',
                'split_from',
              ].includes(c)
          );
        const nid = Number(
          db
            .prepare(
              `INSERT INTO orders(number, token, split_from, ${cols.join(', ')}) SELECT ?, ?, ?, ${cols.join(', ')} FROM orders WHERE id = ?`
            )
            .run(number, crypto.randomBytes(8).toString('hex'), id, id).lastInsertRowid
        );
        cafe.copyCommission(id, nid);
        const ref = `Split from order #${String(o.number).padStart(3, '0')} to #${String(number).padStart(3, '0')}`;
        const lineCols = db
          .prepare('PRAGMA table_info(order_items)')
          .all()
          .map((c) => c.name)
          .filter((c) => !['id', 'order_id', 'qty'].includes(c)); // size, recipe factor, add-ons, note, price…
        // what a line uses now: its stock rows since the order was last reversed as a whole (an edit gives the whole order back, then takes every line again)
        const since = db
          .prepare(
            "SELECT COALESCE(MAX(id), 0) m FROM inventory_log WHERE order_id = ? AND order_item_id IS NULL AND reason = 'sale_reversal'"
          )
          .get(id).m;
        for (const [lid, q] of pick) {
          const line = lines.find((x) => x.id === lid);
          if (q === line.qty) {
            // the whole line moves, and the stock it used with it
            db.prepare('UPDATE order_items SET order_id = ? WHERE id = ?').run(nid, lid);
            if (!dry)
              db.prepare(
                "UPDATE inventory_log SET order_id = ? WHERE order_item_id = ? AND id > ? AND reason IN ('sale', 'sale_reversal')"
              ).run(nid, lid, since);
            continue;
          }
          db.prepare('UPDATE order_items SET qty = ? WHERE id = ?').run(line.qty - q, lid);
          const nl = Number(
            db
              .prepare(
                `INSERT INTO order_items(order_id, qty, ${lineCols.join(', ')}) SELECT ?, ?, ${lineCols.join(', ')} FROM order_items WHERE id = ?`
              )
              .run(nid, q, lid).lastInsertRowid
          );
          if (dry) continue;
          for (const r of db
            .prepare(
              `SELECT ingredient_id, untracked, MAX(category) category, SUM(change) c, COALESCE(SUM(change * unit_cost) / NULLIF(SUM(change), 0), 0) uc FROM inventory_log WHERE order_item_id = ? AND id > ? AND category<>'packing_once' AND reason IN ('sale', 'sale_reversal') GROUP BY ingredient_id, untracked, category`
            )
            .all(lid, since)) {
            const part = q4((r.c * q) / line.qty);
            if (!(part < 0)) continue; // what that share of the line used: off the old order, onto the new one (the stock itself does not change)
            moveStock({
              ingredient_id: r.ingredient_id,
              change: -part,
              type: 'sale_reversal',
              order_id: id,
              category: r.category,
              order_item_id: lid,
              user_id: user.id,
              unit_cost: r.uc,
              ref,
              untracked: !!r.untracked,
            });
            moveStock({
              ingredient_id: r.ingredient_id,
              change: part,
              type: 'sale',
              order_id: nid,
              category: r.category,
              order_item_id: nl,
              user_id: user.id,
              unit_cost: r.uc,
              ref,
              untracked: !!r.untracked,
            });
          }
        }
        // the discount agreed on the bill is shared out by value: a % stays a %; an amount is split in proportion (the separate bill's share is rounded,
        // the rest stays here), so the two bills together still owe exactly what the table was told
        const subNew = roundMoney(
          db
            .prepare('SELECT COALESCE(SUM(unit_price * qty), 0) s FROM order_items WHERE order_id = ?')
            .get(nid).s
        );
        if (o.discount_type === 'percent' && o.discount_value)
          db.prepare("UPDATE orders SET discount_type = 'percent', discount_value = ? WHERE id = ?").run(
            o.discount_value,
            nid
          );
        else if (before.discount > 0) {
          const share = before.subtotal > 0 ? roundMoney((before.discount * subNew) / before.subtotal) : 0;
          db.prepare("UPDATE orders SET discount_type = 'amount', discount_value = ? WHERE id = ?").run(
            share,
            nid
          );
          db.prepare("UPDATE orders SET discount_type = 'amount', discount_value = ? WHERE id = ?").run(
            roundMoney(before.discount - share),
            id
          );
        }
        recalc(nid);
        recalc(id);
        // rounding: each bill's service and tax are rounded on their own, which can leave a cent (or a fils) between the two and the bill before;
        // the remainder stays on the original order, so subtotal, discount, service, tax and total add up exactly to what they were
        const n = db.prepare(`SELECT ${MONEY_COLS.join(', ')} FROM orders WHERE id = ?`).get(nid);
        db.prepare(`UPDATE orders SET ${MONEY_COLS.map((c) => c + ' = ?').join(', ')} WHERE id = ?`).run(
          ...MONEY_COLS.map((c) => roundMoney(before[c] - n[c])),
          id
        );
        const when = new Date().toLocaleString('en-GB', {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });
        const log = db.prepare(
          `UPDATE orders SET edit_log = CASE WHEN edit_log = '' THEN ? ELSE edit_log || char(10) || ? END WHERE id = ?`
        );
        const e1 = `${when} · ${user.name}: ✂ split — ${moving} item${moving > 1 ? 's' : ''} moved to #${String(number).padStart(3, '0')} · ${roundMoney(before.total)} → ${roundMoney(before.total - n.total)}`;
        const e2 = `${when} · ${user.name}: ✂ split from #${String(o.number).padStart(3, '0')}`;
        log.run(e1, e1, id);
        log.run(e2, e2, nid);
        const money = (r) => Object.fromEntries(MONEY_COLS.map((c) => [c, roundMoney(r[c])]));
        const result = {
          order: orderFull(id),
          split: orderFull(nid),
          before: money(before),
          moving: money(n),
          staying: money(db.prepare(`SELECT ${MONEY_COLS.join(', ')} FROM orders WHERE id = ?`).get(id)),
        };
        if (dry)
          throw new SplitPreview({
            preview: true,
            before: result.before,
            moving: result.moving,
            staying: result.staying,
          });
        return result;
      });
    } catch (e) {
      if (e instanceof SplitPreview) return e.result;
      throw e;
    }
    broadcast('orders');
    broadcast('tables');
    broadcast('prep');
    return out;
  }

  return { moveTableOrders, sendCourse, splitOrder, fireHeld };
};
