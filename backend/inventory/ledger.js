'use strict';

module.exports = function ledger({
  db,
  q4,
  HttpError,
  messageText,
  isTracked,
  stockAlert,
  isStocked,
  resolveItemLines,
  roundMoney,
}) {
  // what a use really takes from stock: the trim loss (a recipe says how much ends up on the plate; 80% usable = 1.25× that comes off) and a
  // made-on-demand item replaced by its own ingredients (scaled from one batch, nested items too). Each use keeps its add-on name; via = the made item.
  function realUses(uses, depth = 0) {
    const out = [];
    for (const u of uses) {
      const g = db
        .prepare(
          'SELECT id, name, yield_pct, is_prepared, on_demand, batch_yield FROM ingredients WHERE id = ?'
        )
        .get(u.ingredient_id);
      if (!g) continue;
      const q = (u.qty * 100) / (g.yield_pct > 0 ? g.yield_pct : 100);
      if (g.is_prepared && g.on_demand && g.batch_yield > 0 && depth < 6) {
        const comps = db
          .prepare('SELECT component_id, qty FROM batch_components WHERE prepared_id = ?')
          .all(g.id);
        for (const x of realUses(
          comps.map((c) => ({ ingredient_id: c.component_id, qty: (q * c.qty) / g.batch_yield })),
          depth + 1
        ))
          out.push({ ...x, option: u.option, via: x.via || g.name });
      } else out.push({ ...u, qty: q4(q) });
    }
    return out;
  }
  // what ONE unit of an item (as a recipe writes it: usable after trimming) costs: its price with the trim loss, or for a made-on-demand item
  // what its ingredients cost per unit made. `prices` (id → cost of a unit) asks "what if it cost this much": then a batch kept in stock is
  // priced from its ingredients too, as the next one made will be
  function useCost(id, depth = 0, prices = null) {
    const g = db
      .prepare(
        'SELECT id, cost, yield_pct, is_prepared, on_demand, batch_yield FROM ingredients WHERE id = ?'
      )
      .get(id);
    if (!g) return 0;
    let base = prices?.get(g.id) ?? g.cost;
    if (g.is_prepared && (g.on_demand || prices) && g.batch_yield > 0 && depth < 6)
      base =
        db
          .prepare('SELECT component_id, qty FROM batch_components WHERE prepared_id = ?')
          .all(g.id)
          .reduce((a, c) => a + c.qty * useCost(c.component_id, depth + 1, prices), 0) / g.batch_yield;
    return (base * 100) / (g.yield_pct > 0 ? g.yield_pct : 100);
  }

  function checkExpiry(day) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      throw new HttpError(400, messageText('Invalid expiry date'));
  }
  function moveLots(gid, change, balance, type, order, purchase, expiry) {
    if (expiry) {
      checkExpiry(expiry);
      const qty = Math.max(0, Math.min(change, balance));
      db.prepare(
        'INSERT INTO stock_lots(ingredient_id,expires,received,remaining,purchase_id) VALUES (?,?,?,?,?)'
      ).run(gid, expiry, change, qty, purchase);
    } else if (change < 0) {
      let need = -change;
      for (const lot of db
        .prepare(
          'SELECT id,remaining FROM stock_lots WHERE ingredient_id=? AND remaining>0 ORDER BY expires,id'
        )
        .all(gid)) {
        const used = Math.min(need, lot.remaining);
        db.prepare('UPDATE stock_lots SET remaining=? WHERE id=?').run(q4(lot.remaining - used), lot.id);
        if (order && type === 'sale')
          db.prepare(
            'INSERT INTO lot_sales VALUES (?,?,?) ON CONFLICT(order_id,lot_id) DO UPDATE SET qty=qty+excluded.qty'
          ).run(order, lot.id, used);
        need = q4(need - used);
        if (!need) break;
      }
    } else if (type === 'sale_reversal' && order) {
      let room = Math.max(0, Math.min(balance, change)),
        back = change;
      for (const l of db
        .prepare(
          'SELECT s.* FROM lot_sales s JOIN stock_lots b ON b.id=s.lot_id WHERE s.order_id=? AND b.ingredient_id=? ORDER BY b.expires'
        )
        .all(order, gid)) {
        const part = Math.min(back, l.qty),
          restored = Math.min(room, part); // only some of it may come back: the rest of the sale stays on its batch
        db.prepare('UPDATE stock_lots SET remaining=ROUND(remaining+?,4) WHERE id=?').run(restored, l.lot_id);
        if (q4(l.qty - part) > 0)
          db.prepare('UPDATE lot_sales SET qty=? WHERE order_id=? AND lot_id=?').run(
            q4(l.qty - part),
            order,
            l.lot_id
          );
        else db.prepare('DELETE FROM lot_sales WHERE order_id=? AND lot_id=?').run(order, l.lot_id);
        room = q4(room - restored);
        back = q4(back - part);
      }
    }
  }
  function moveStock({
    ingredient_id,
    expiry = '',
    change,
    type,
    category = '',
    note = '',
    ref = '',
    order_id = null,
    order_item_id = null,
    purchase_id = null,
    count_id = null,
    shift_id = null,
    user_id = null,
    unit_cost = null,
    untracked = null,
    cost_was = null, // a delivery: the average cost before it, so a wrong one can be taken back
  }) {
    change = q4(change);
    if (!change) return null;
    const g = db
      .prepare('SELECT stock, cost, key_item, product_id FROM ingredients WHERE id = ?')
      .get(ingredient_id);
    if (!g) throw new HttpError(404, messageText('Inventory item not found'));
    const off = untracked ?? !isTracked(g); // a reversal follows the row it reverses (untracked set), so stock comes back only if it went out
    const balance = off ? q4(g.stock) : q4(g.stock + change);
    if (!off) db.prepare('UPDATE ingredients SET stock = ? WHERE id = ?').run(balance, ingredient_id);
    const id = Number(
      db
        .prepare(
          `INSERT INTO inventory_log(ingredient_id, change, reason, category, note, ref, order_id, order_item_id, purchase_id, count_id, shift_id, user_id, unit_cost, balance_after, untracked, cost_was)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          ingredient_id,
          change,
          type,
          category,
          note,
          ref,
          order_id,
          order_item_id,
          purchase_id,
          count_id,
          shift_id,
          user_id,
          unit_cost ?? g.cost,
          balance,
          off ? 1 : 0,
          cost_was
        ).lastInsertRowid
    );
    if (!off) {
      moveLots(ingredient_id, change, balance, type, order_id, purchase_id, expiry);
      stockAlert(ingredient_id);
    }
    return { id, balance, cost: -change * (unit_cost ?? g.cost) };
  }
  // Weighted-average cost: new cost per base unit = (value of stock on hand + cost of what arrives) / (quantity on hand + quantity arriving).
  // Negative/zero stock counts as 0 on hand, so the new purchase price simply becomes the cost. Returns the cost before it.
  function applyAverageCost(ingredientId, addQty, totalCost) {
    const g = db
      .prepare('SELECT stock, cost, key_item, product_id FROM ingredients WHERE id = ?')
      .get(ingredientId);
    const onHand = isTracked(g) ? Math.max(g.stock, 0) : 0; // not tracked: no stock to average with, so the latest price is the cost
    const cost = onHand + addQty > 0 ? (onHand * g.cost + totalCost) / (onHand + addQty) : g.cost;
    db.prepare('UPDATE ingredients SET cost = ? WHERE id = ?').run(
      Math.round(cost * 1e6) / 1e6,
      ingredientId
    );
    return g.cost;
  }
  function stockWarnings(ids) {
    const out = [];
    for (const id of ids) {
      const g = db
        .prepare(
          'SELECT name, unit, stock, min_stock, key_item, is_prepared, on_demand, product_id FROM ingredients WHERE id = ?'
        )
        .get(id);
      if (!g || !isStocked(g)) continue;
      if (g.stock < 0) out.push(`${g.name} is below zero (${q4(g.stock)} ${g.unit}) — check the stock`);
      else if (g.stock === 0) out.push(`${g.name} is out of stock`);
      else if (g.stock <= g.min_stock) out.push(`${g.name} is low (${q4(g.stock)} ${g.unit})`);
    }
    return out;
  }

  function addItems(orderId, lines, userId) {
    const ord = db
      .prepare('SELECT number, type FROM orders WHERE id = ?')
      .get(orderId);
    const resolved = resolveItemLines(lines);
    const ins = db.prepare(
      'INSERT INTO order_items(order_id, item_id, name, unit_price, qty, options, note, size, size_factor, staff, list_price) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
    );
    const number = ord.number;
    const touched = new Set();
    for (const x of resolved) {
      const lineId = Number(
        ins.run(
          orderId,
          x.it.id,
          x.name,
          roundMoney(x.price),
          x.qty,
          JSON.stringify(x.chosen),
          x.note,
          x.size,
          x.factor,
          x.staff,
          x.list === null ? null : roundMoney(x.list)
        ).lastInsertRowid
      );
      for (const r of x.uses) {
        // the recipe as it is NOW is written into the ledger with this line: changing the recipe later never touches this sale
        moveStock({
          ingredient_id: r.ingredient_id,
          change: -r.qty * x.qty,
          type: 'sale',
          order_id: orderId,
          order_item_id: lineId,
          user_id: userId ?? null,
          ref: `Order #${String(number).padStart(3, '0')} · ${x.name}${r.option ? ' + ' + r.option : ''}${r.via ? ' (' + r.via + ')' : ''}${x.qty > 1 ? ' ×' + x.qty : ''}`,
        });
        touched.add(r.ingredient_id);
      }
    }
    return touched;
  }

  // Reverse the stock used by an order (cancel / refund / void). Adds NEW movements — the original sale rows are left untouched.
  // It reverses only what is still outstanding (sales minus earlier reversals), so running it twice can never double-restore.
  function restoreStock(orderId, userId, label) {
    const number = db.prepare('SELECT number FROM orders WHERE id = ?').get(orderId)?.number ?? 0;
    const rows = db
      .prepare(
        `SELECT ingredient_id, untracked, SUM(change) c, SUM(change * unit_cost)/NULLIF(SUM(change),0) uc FROM inventory_log WHERE order_id = ? AND reason IN ('sale', 'sale_reversal') GROUP BY ingredient_id, untracked`
      )
      .all(orderId);
    for (const r of rows) {
      if (r.c < -0.00001)
        moveStock({
          ingredient_id: r.ingredient_id,
          change: -r.c,
          unit_cost: r.uc,
          type: 'sale_reversal',
          order_id: orderId,
          user_id: userId ?? null,
          untracked: !!r.untracked,
          ref: `Order #${String(number).padStart(3, '0')} ${label}`,
        });
    }
  }
  // Some of one order line comes back: `shelf` = a shop item put back on the shelf (stock up again), else made or damaged = waste (stock stays down).
  function returnLine(o, oi, qty, shelf, userId, shiftId, note = '') {
    const no = String(o.number).padStart(3, '0'),
      rows = db
        .prepare(
          `SELECT ingredient_id, untracked, MAX(category) category, SUM(change) c, COALESCE(SUM(change * unit_cost) / NULLIF(SUM(change), 0), 0) uc
    FROM inventory_log WHERE order_id = ? AND order_item_id = ? AND reason IN ('sale', 'sale_reversal')
      AND id > (SELECT COALESCE(MAX(id),0) FROM inventory_log WHERE order_id=? AND order_item_id IS NULL AND reason='sale_reversal')
      AND (category<>'packing_once' OR ?) GROUP BY ingredient_id, untracked, category`
        )
        .all(o.id, oi.id, o.id, +(qty === oi.qty));
    for (const r of rows) {
      const back = q4((-r.c * qty) / oi.qty);
      if (!(back > 0.00001)) continue;
      const row = {
        ingredient_id: r.ingredient_id,
        order_id: o.id,
        user_id: userId ?? null,
        unit_cost: r.uc,
        untracked: !!r.untracked,
      };
      moveStock({
        ...row,
        change: back,
        type: 'sale_reversal',
        category: r.category,
        order_item_id: oi.id,
        ref: `Order #${no} returned`,
      });
      if (!shelf)
        moveStock({
          ...row,
          change: -back,
          type: 'waste',
          category: 'return',
          note,
          shift_id: shiftId,
          ref: `Return of Order #${no}`,
        });
    }
  }
  // A returned order (made, given back, money refunded, not remade): the stock stays down — what it used is moved from "sold" to waste.
  // Each ingredient gets a sale_reversal (+) and a waste (−) of the same amount, so the stock does not change, the cost leaves the cost of sales
  // and shows as a loss in the waste reports. Like restoreStock, only what is still outstanding is moved, so it can never happen twice.
  function wasteReturned(orderId, userId, shiftId, note = '') {
    const no = String(
      db.prepare('SELECT number FROM orders WHERE id = ?').get(orderId)?.number ?? 0
    ).padStart(3, '0');
    const rows = db
      .prepare(
        `SELECT ingredient_id, untracked, SUM(change) c FROM inventory_log WHERE order_id = ? AND reason IN ('sale', 'sale_reversal') GROUP BY ingredient_id, untracked`
      )
      .all(orderId);
    for (const r of rows) {
      if (!(r.c < -0.00001)) continue;
      const cost = db
        .prepare(
          `SELECT COALESCE(SUM(change * unit_cost) / NULLIF(SUM(change), 0), 0) uc FROM inventory_log WHERE order_id = ? AND ingredient_id = ? AND reason IN ('sale','sale_reversal')`
        )
        .get(orderId, r.ingredient_id).uc;
      moveStock({
        ingredient_id: r.ingredient_id,
        change: -r.c,
        type: 'sale_reversal',
        order_id: orderId,
        user_id: userId ?? null,
        unit_cost: cost,
        ref: `Order #${no} returned`,
        untracked: !!r.untracked,
      });
      moveStock({
        ingredient_id: r.ingredient_id,
        change: r.c,
        type: 'waste',
        category: 'return',
        note,
        order_id: orderId,
        shift_id: shiftId,
        user_id: userId ?? null,
        unit_cost: cost,
        ref: `Return of Order #${no}`,
        untracked: !!r.untracked,
      });
    }
  }

  return {
    realUses,
    useCost,
    moveStock,
    applyAverageCost,
    stockWarnings,
    addItems,
    restoreStock,
    returnLine,
    wasteReturned,
    checkExpiry,
  };
};
