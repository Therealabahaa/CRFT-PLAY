'use strict';

const { isDate } = require('../validation');
const { LEFT, WAITING } = require('../finance/supplier-owed');
const DAILY_USE = require('../inventory/daily-use');

// The figures behind the Inventory pages: what to buy, what was bought and at what price, what the counts found and what was wasted.
// They only read what was recorded; money is always the cost written on the movement when it happened.
module.exports = function inventoryPages({ db, roundMoney, q4, inDays, isStocked, previousPrice }) {
  const DAYS = 30; // the losses on the first page
  const limitOf = (query, usual) => Math.min(1000, Math.max(1, parseInt(query.limit) || usual));
  const localDay = (back = 0) => {
    const d = new Date();
    d.setDate(d.getDate() - back);
    return d.toLocaleDateString('sv');
  };
  const period = (query) => [
    isDate(query.from) ? query.from : localDay(DAYS - 1),
    isDate(query.to) ? query.to : localDay(),
  ];

  /* ---- losses: thrown away, and missing (or found) when the shelf was counted or an amount was fixed ---- */
  const CORRECTED = `reason IN ('count', 'adjustment') AND untracked = 0`;
  function losses(from, to) {
    const x = db
      .prepare(
        `SELECT SUM(CASE WHEN reason = 'waste' THEN -change * unit_cost END) waste,
        SUM(CASE WHEN ${CORRECTED} AND change < 0 THEN -change * unit_cost END) missing,
        SUM(CASE WHEN ${CORRECTED} AND change > 0 THEN change * unit_cost END) found
      FROM inventory_log WHERE reason IN ('waste', 'count', 'adjustment') AND ${inDays('created_at')}`
      )
      .get(from, to);
    return {
      waste: roundMoney(x.waste || 0),
      missing: roundMoney(x.missing || 0),
      found: roundMoney(x.found || 0),
    };
  }

  // the figures on top of the Stock page that the stock list itself does not know
  function overview() {
    const owed = db
      .prepare(
        `SELECT COALESCE(SUM(${LEFT}), 0) total, COUNT(DISTINCT p.supplier) suppliers FROM purchases p WHERE ${WAITING}`
      )
      .get();
    return {
      owed: roundMoney(owed.total),
      suppliers: owed.suppliers,
      days: DAYS,
      losses: losses(localDay(DAYS - 1), localDay()),
      lots: db.prepare('SELECT COUNT(*) n FROM stock_lots WHERE remaining > 0').get().n,
    };
  }

  /* ---- prices: what each item cost in its last deliveries; free goods say nothing about the price ---- */
  function lastDeliveries(most) {
    const items = new Map();
    for (const r of db
      .prepare(
        `SELECT * FROM (SELECT d.*, p.date, p.supplier, ROW_NUMBER() OVER (PARTITION BY d.id ORDER BY d.purchase_id DESC) nth,
          COUNT(*) OVER (PARTITION BY d.id) times
        FROM (SELECT ingredient_id id, purchase_id, SUM(base_qty) qty, SUM(total_cost) cost FROM purchase_items
          WHERE total_cost > 0 GROUP BY ingredient_id, purchase_id) d JOIN purchases p ON p.id = d.purchase_id)
      WHERE nth <= ? ORDER BY id, nth`
      )
      .all(most)) {
      if (!items.has(r.id)) items.set(r.id, { times: r.times, list: [] });
      items.get(r.id).list.push({
        purchase_id: r.purchase_id,
        date: r.date,
        supplier: r.supplier,
        qty: r.qty,
        cost: r.cost,
        price: r.cost / r.qty,
      });
    }
    return items;
  }
  const change = (now, was) => (was > 0 ? Math.round((now / was - 1) * 1000) / 10 : null);
  function prices() {
    const bought = lastDeliveries(12);
    return db
      .prepare('SELECT id, name, unit, cost, active, category_id FROM ingredients ORDER BY name')
      .all()
      .filter((g) => bought.has(g.id))
      .map((g) => {
        const { times, list } = bought.get(g.id),
          [last, before] = list;
        return {
          ...g,
          active: !!g.active,
          times,
          price: last.price,
          was: before?.price ?? null,
          percent: before ? change(last.price, before.price) : null,
          date: last.date,
          supplier: last.supplier,
          list,
        };
      });
  }

  /* ---- what to buy: enough for the days asked for, on top of the level the owner wants to be warned at ---- */
  // whole packs when the item comes in packs; otherwise a round amount a supplier can weigh
  function rounded(g, need) {
    if (!(need > 0)) return 0;
    const weighed = g.unit === 'g' || g.unit === 'ml',
      pack = g.purchase_size > 0 ? g.purchase_size : 1;
    const step =
      pack > 1 && !(weighed && pack === 1000)
        ? pack
        : !weighed
          ? 1
          : need > 20000
            ? 1000
            : need > 5000
              ? 500
              : need > 1000
                ? 250
                : need > 200
                  ? 50
                  : 10;
    return q4(Math.ceil(q4(need / step)) * step);
  }
  function toBuy({ query }) {
    const days = Math.min(60, Math.max(1, parseInt(query.days) || 7));
    const bought = lastDeliveries(1);
    const named = new Map(
      db
        .prepare(
          `SELECT i.ingredient_id id, p.supplier, MAX(p.id) FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id
        WHERE p.supplier != '' GROUP BY i.ingredient_id`
        )
        .all()
        .map((r) => [r.id, r.supplier])
    );
    const items = db
      .prepare(
        `SELECT g.*, ${DAILY_USE('g')} AS daily_use FROM ingredients g WHERE g.active = 1 ORDER BY g.name`
      )
      .all()
      .filter((g) => isStocked(g) && !g.is_prepared)
      .map((g) => {
        const use = Math.max(0, g.daily_use),
          need = q4(days * use + g.min_stock - g.stock),
          price = bought.get(g.id)?.list[0].price ?? g.cost;
        return {
          id: g.id,
          name: g.name,
          unit: g.unit,
          stock: g.stock,
          min_stock: g.min_stock,
          daily_use: q4(use),
          status: g.stock <= 0 ? 'out' : g.stock <= g.min_stock ? 'low' : 'soon',
          qty: rounded(g, need),
          price,
          supplier: named.get(g.id) || '',
        };
      })
      .filter((g) => g.qty > 0 || g.status !== 'soon');
    return { days, items };
  }

  /* ---- deliveries ---- */
  function deliveries({ query }) {
    const from = isDate(query.from) ? query.from : '0000-01-01',
      to = isDate(query.to) ? query.to : '9999-12-31';
    const id = Number(query.id) || null, // one delivery, opened from another page
      one = (query.supplier !== undefined ? ' AND p.supplier = ?' : '') + (id ? ' AND p.id = ?' : ''),
      args = [from, to, ...(query.supplier !== undefined ? [query.supplier] : []), ...(id ? [id] : [])];
    const all = db
      .prepare(
        `SELECT COUNT(*) n, COALESCE(SUM(p.total_cost), 0) bought, COALESCE(SUM(${LEFT}), 0) owed FROM purchases p WHERE p.date BETWEEN ? AND ?${one}`
      )
      .get(...args);
    const lines = db.prepare(
      `SELECT i.ingredient_id id, g.name, g.unit, SUM(i.base_qty) qty, SUM(i.total_cost) cost FROM purchase_items i
      JOIN ingredients g ON g.id = i.ingredient_id WHERE i.purchase_id = ? GROUP BY i.ingredient_id ORDER BY MIN(i.id)`
    );
    // what was corrected on it, or that it was removed (backend/inventory/delivery-fixes.js), the last one first
    const entry = (c) => {
      const was = JSON.parse(c.was);
      return { id: c.purchase_id, at: c.created_at, date: c.date, by_name: c.name, reason: c.reason, ...was };
    };
    const corrected = db.prepare(
      "SELECT * FROM delivery_changes WHERE purchase_id = ? AND kind = 'corrected' ORDER BY id DESC"
    );
    const paid = db.prepare(
      'SELECT method, paid_with, SUM(amount) amount FROM expenses WHERE purchase_id = ? GROUP BY method, paid_with ORDER BY MIN(id)'
    );
    return {
      from,
      to,
      count: all.n,
      bought: roundMoney(all.bought),
      owed: roundMoney(all.owed),
      suppliers: db
        .prepare(
          `SELECT p.supplier name, COUNT(*) n, SUM(p.total_cost) bought, SUM(${LEFT}) owed FROM purchases p
        WHERE p.date BETWEEN ? AND ? GROUP BY p.supplier ORDER BY p.supplier = '', bought DESC`
        )
        .all(from, to)
        .map((s) => ({ ...s, bought: roundMoney(s.bought), owed: roundMoney(s.owed) })),
      rows: db
        .prepare(
          `SELECT p.id, p.date, p.created_at, p.supplier, p.note, p.total_cost, p.paid, ${LEFT} AS owed, u.name AS user_name
        FROM purchases p LEFT JOIN users u ON u.id = p.user_id WHERE p.date BETWEEN ? AND ?${one} ORDER BY p.id DESC LIMIT ${limitOf(query, 40)}`
        )
        .all(...args)
        .map((p) => ({
          ...p,
          paid: !!p.paid,
          owed: roundMoney(p.owed),
          from: paid.all(p.id),
          changes: corrected.all(p.id).map(entry),
          lines: lines.all(p.id).map((l) => {
            const price = l.cost > 0 && l.qty > 0 ? l.cost / l.qty : 0;
            return { ...l, price, percent: price ? change(price, previousPrice(l.id, p.id)) : null };
          }),
        })),
      removed: db
        .prepare(
          `SELECT p.* FROM delivery_changes p WHERE p.kind = 'removed' AND p.date BETWEEN ? AND ?${one.replace('p.id', 'p.purchase_id')} ORDER BY p.id DESC LIMIT 100`
        )
        .all(...args)
        .map(entry),
    };
  }

  /* ---- counts: what each one found, in money, and what has not been counted for a while ---- */
  function counted({ query }) {
    const [from, to] = period(query);
    const worth = new Map(
      db
        .prepare(
          `SELECT count_id c, ingredient_id i, SUM(change * unit_cost) v FROM inventory_log
        WHERE reason = 'count' AND count_id IS NOT NULL AND ${inDays('created_at')} GROUP BY count_id, ingredient_id`
        )
        .all(from, to)
        .map((r) => [r.c + ':' + r.i, r.v])
    );
    const counts = [];
    for (const r of db
      .prepare(
        `SELECT c.id, c.created_at, c.category, c.note, c.profit, c.user_id, u.name AS user_name, i.ingredient_id, i.system_qty, i.counted_qty,
        i.difference, g.name, g.unit FROM stock_counts c JOIN stock_count_items i ON i.count_id = c.id JOIN ingredients g ON g.id = i.ingredient_id
        LEFT JOIN users u ON u.id = c.user_id WHERE ${inDays('c.created_at')} ORDER BY c.id DESC, i.id`
      )
      .all(from, to)) {
      const value = r.difference ? roundMoney(worth.get(r.id + ':' + r.ingredient_id) ?? 0) : 0;
      let c = counts.at(-1);
      if (c?.id !== r.id)
        counts.push(
          (c = {
            id: r.id,
            created_at: r.created_at,
            category: r.category,
            note: r.note,
            profit: !!r.profit, // its differences are part of the profit
            user_name: r.user_name,
            missing: 0,
            found: 0,
            lines: [],
          })
        );
      c.lines.push({
        id: r.ingredient_id,
        name: r.name,
        unit: r.unit,
        system: r.system_qty,
        counted: r.counted_qty,
        difference: r.difference,
        value,
      });
      if (value < 0) c.missing = roundMoney(c.missing - value);
      else c.found = roundMoney(c.found + value);
    }
    const last = new Map(
      db
        .prepare(
          `SELECT i.ingredient_id id, MAX(c.created_at) at FROM stock_count_items i JOIN stock_counts c ON c.id = i.count_id GROUP BY i.ingredient_id`
        )
        .all()
        .map((r) => [r.id, r.at])
    );
    return {
      from,
      to,
      counts,
      missing: roundMoney(counts.reduce((a, c) => a + c.missing, 0)),
      found: roundMoney(counts.reduce((a, c) => a + c.found, 0)),
      items: db
        .prepare('SELECT * FROM ingredients WHERE active = 1 ORDER BY name')
        .all()
        .filter((g) => isStocked(g))
        .map((g) => ({
          id: g.id,
          name: g.name,
          unit: g.unit,
          stock: g.stock,
          worth: roundMoney(Math.max(g.stock, 0) * g.cost),
          last: last.get(g.id) || null,
        })),
    };
  }

  /* ---- waste ---- */
  function wasted({ query }) {
    const [from, to] = period(query),
      where = `l.reason = 'waste' AND ${inDays('l.created_at')}`;
    const sum = '-SUM(l.change * l.unit_cost) cost';
    const money = (list) =>
      list.map((x) => ({ ...x, cost: roundMoney(x.cost || 0) })).sort((a, b) => b.cost - a.cost);
    const used = db
      .prepare(
        `SELECT -SUM(change * unit_cost) c FROM inventory_log WHERE reason IN ('sale', 'sale_reversal', 'staff_drink') AND ${inDays('created_at')}`
      )
      .get(from, to).c;
    const reasons = money(
      db
        .prepare(
          `SELECT l.category, COUNT(*) n, ${sum} FROM inventory_log l WHERE ${where} GROUP BY l.category`
        )
        .all(from, to)
    );
    return {
      from,
      to,
      total: roundMoney(reasons.reduce((a, r) => a + r.cost, 0)),
      count: reasons.reduce((a, r) => a + r.n, 0),
      used: roundMoney(Math.max(0, used || 0)),
      reasons,
      items: money(
        db
          .prepare(
            `SELECT g.id, g.name, g.unit, COUNT(*) n, -SUM(l.change) qty, ${sum} FROM inventory_log l JOIN ingredients g ON g.id = l.ingredient_id
          WHERE ${where} GROUP BY g.id`
          )
          .all(from, to)
      ),
      rows: db
        .prepare(
          `SELECT l.id, l.created_at, l.ingredient_id, g.name AS ingredient, g.unit, l.change, l.reason AS type, l.category, l.note, l.ref,
          l.unit_cost, u.name AS user_name FROM inventory_log l JOIN ingredients g ON g.id = l.ingredient_id LEFT JOIN users u ON u.id = l.user_id
        WHERE ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT ${limitOf(query, 40)}`
        )
        .all(from, to)
        .map((x) => ({
          ...x,
          cost: roundMoney(-x.change * x.unit_cost),
        })),
    };
  }

  return { overview, prices, toBuy, deliveries, counted, wasted };
};
