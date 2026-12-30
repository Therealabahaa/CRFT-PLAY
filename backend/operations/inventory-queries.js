'use strict';

const { isDate } = require('../validation');

// Inventory screens and operational reports read recorded movements. Only the
// existing repair endpoint in server.js can apply the differences returned here.
module.exports = function inventoryQueries({ db, roundMoney, stockMode, isStocked, q4, inDays, range }) {
  const expiringLots = () =>
    db
      .prepare(
        `SELECT b.id,b.expires,b.remaining,b.purchase_id,g.name,g.unit,
  CAST(julianday(b.expires)-julianday(date('now','localtime')) AS INTEGER) days
  FROM stock_lots b JOIN ingredients g ON g.id=b.ingredient_id WHERE b.remaining>0 AND g.active=1 ORDER BY b.expires,b.id`
      )
      .all();

  function trackingOverview() {
    const used = new Map(
      db
        .prepare(
          `SELECT ingredient_id id, SUM(-change * unit_cost) c FROM inventory_log WHERE reason IN ('sale', 'sale_reversal', 'production_use') AND created_at >= datetime('now', '-30 days') GROUP BY ingredient_id`
        )
        .all()
        .map((r) => [r.id, r.c || 0])
    );
    const items = db
      .prepare(
        'SELECT id, name, unit, key_item, stock, cost, is_prepared, on_demand FROM ingredients WHERE active = 1 AND product_id IS NULL'
      )
      .all()
      .map((g) => ({
        id: g.id,
        name: g.name,
        unit: g.unit,
        key_item: !!g.key_item,
        on_demand: !!(g.is_prepared && g.on_demand),
        used_30: roundMoney(used.get(g.id) || 0),
        worth: roundMoney(Math.max(g.stock, 0) * g.cost),
      }))
      .sort((a, b) => b.used_30 - a.used_30 || b.worth - a.worth || a.name.localeCompare(b.name));
    return { mode: stockMode(), items };
  }

  function purchaseHistory({ query }) {
    const from = isDate(query.from) ? query.from : '0000-01-01',
      to = isDate(query.to) ? query.to : '9999-12-31';
    const rows = db
      .prepare(
        `SELECT p.*, u.name AS user_name FROM purchases p LEFT JOIN users u ON u.id = p.user_id WHERE p.date BETWEEN ? AND ? ORDER BY p.id DESC LIMIT 200`
      )
      .all(from, to);
    const lines = db.prepare(
      `SELECT pi.*, g.name, g.unit FROM purchase_items pi JOIN ingredients g ON g.id = pi.ingredient_id WHERE pi.purchase_id = ?`
    );
    for (const p of rows) p.lines = lines.all(p.id);
    return {
      purchases: rows,
      suppliers: db
        .prepare(`SELECT DISTINCT supplier FROM purchases WHERE supplier != '' ORDER BY supplier`)
        .all()
        .map((r) => r.supplier),
    };
  }

  const wasteItems = () =>
    db.prepare('SELECT id, name, unit FROM ingredients WHERE active = 1 ORDER BY name').all();

  function countHistory() {
    const rows = db
      .prepare(
        `SELECT c.*, u.name AS user_name FROM stock_counts c LEFT JOIN users u ON u.id = c.user_id ORDER BY c.id DESC LIMIT 30`
      )
      .all();
    const lines = db.prepare(
      `SELECT ci.*, g.name, g.unit FROM stock_count_items ci JOIN ingredients g ON g.id = ci.ingredient_id WHERE ci.count_id = ?`
    );
    for (const c of rows) c.lines = lines.all(c.id);
    return rows;
  }

  // Stock movement history (the ledger). type: purchase | sale | waste | adjustments (adjustment+count) | production … (comma-separated)
  function movementHistory({ query }) {
    const where = [],
      args = [];
    if (isDate(query.from)) {
      where.push(`l.created_at >= kur_day_start(?)`);
      args.push(query.from);
    }
    if (isDate(query.to)) {
      where.push(`l.created_at < kur_day_end(?)`);
      args.push(query.to);
    }
    if (query.ingredient_id) {
      where.push('l.ingredient_id = ?');
      args.push(Number(query.ingredient_id));
    }
    if (query.no_sales) where.push("l.reason NOT IN ('sale', 'sale_reversal')"); // the History list leaves out the one-row-per-ingredient sales noise
    if (query.type) {
      const types = query.type
        .split(',')
        .flatMap((t) =>
          t === 'adjustments'
            ? ['adjustment', 'count']
            : t === 'sale'
              ? ['sale', 'sale_reversal']
              : t === 'production'
                ? ['production', 'production_use']
                : [t]
        );
      where.push(`l.reason IN (${types.map(() => '?').join(',')})`);
      args.push(...types);
    }
    const limit = Math.min(1000, Math.max(1, parseInt(query.limit) || 300));
    return db
      .prepare(
        `SELECT l.id, l.created_at, l.ingredient_id, g.name AS ingredient, g.unit, l.change, l.reason AS type, l.category, l.note, l.ref, l.unit_cost,
      l.balance_after, l.order_id, l.purchase_id, u.name AS user_name,
      -- a delivery paid in cash during the shift that is open now can still be moved to "paid from the counter"
      CASE WHEN l.reason = 'purchase' AND (SELECT CASE WHEN COUNT(*) = 1 THEN MIN(method) END FROM expenses WHERE purchase_id = l.purchase_id) = 'cash'
        AND (SELECT paid FROM purchases WHERE id = l.purchase_id) = 1
        AND (SELECT created_at FROM purchases WHERE id = l.purchase_id) >= (SELECT opened_at FROM shifts WHERE closed_at IS NULL LIMIT 1) THEN 1 ELSE 0 END AS can_drawer
    FROM inventory_log l JOIN ingredients g ON g.id = l.ingredient_id LEFT JOIN users u ON u.id = l.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.created_at DESC, l.id DESC LIMIT ${limit}`
      )
      .all(...args);
  }

  // THE traceability report: Opening + Purchases + Batches made − Batch use − Sales − Waste ± Adjustments = Theoretical closing stock,
  // shown next to the last physical count.
  function stockTrace({ query }) {
    const [from, to] = range(query);
    const items = db.prepare('SELECT * FROM ingredients ORDER BY name').all();
    const inRange = {},
      since = {},
      after = {},
      lastCount = {};
    for (const r of db
      .prepare(
        `SELECT ingredient_id id, reason, SUM(change) c FROM inventory_log WHERE untracked = 0 AND ${inDays('created_at')} GROUP BY ingredient_id, reason`
      )
      .all(from, to))
      (inRange[r.id] ||= {})[r.reason] = r.c;
    for (const r of db
      .prepare(
        `SELECT ingredient_id id, SUM(change) c FROM inventory_log WHERE untracked = 0 AND created_at >= kur_day_start(?) GROUP BY ingredient_id`
      )
      .all(from))
      since[r.id] = r.c;
    for (const r of db
      .prepare(
        `SELECT ingredient_id id, SUM(change) c FROM inventory_log WHERE untracked = 0 AND created_at >= kur_day_end(?) GROUP BY ingredient_id`
      )
      .all(to))
      after[r.id] = r.c;
    for (const r of db
      .prepare(
        `SELECT ci.ingredient_id id, ci.system_qty, ci.counted_qty, ci.difference, c.created_at FROM stock_count_items ci JOIN stock_counts c ON c.id = ci.count_id
    WHERE ci.id IN (SELECT MAX(id) FROM stock_count_items GROUP BY ingredient_id)`
      )
      .all())
      lastCount[r.id] = r;
    const sum = (x, ...types) => types.reduce((a, t) => a + (x[t] || 0), 0);
    return {
      from,
      to,
      rows: items
        .filter((g) => isStocked(g))
        .map((g) => {
          // what is not tracked has no stock to trace
          const x = inRange[g.id] || {};
          const sold = -sum(x, 'sale', 'sale_reversal'),
            waste = -sum(x, 'waste');
          return {
            id: g.id,
            name: g.name,
            unit: g.unit,
            cost: g.cost,
            active: g.active,
            // stock a new item was created with ('initial'/'opening') counts as opening stock, not as a purchase
            opening: q4(g.stock - (since[g.id] || 0) + sum(x, 'initial', 'opening')),
            purchased: q4(sum(x, 'purchase')),
            produced: q4(sum(x, 'production')),
            batch_use: q4(-sum(x, 'production_use')),
            sold: q4(sold),
            staff_drinks: q4(-sum(x, 'staff_drink')),
            waste: q4(waste),
            adjustments: q4(sum(x, 'adjustment', 'count')),
            closing: q4(g.stock - (after[g.id] || 0)),
            sold_cost: roundMoney(sold * g.cost),
            waste_cost: roundMoney(waste * g.cost),
            last_count: lastCount[g.id] || null,
          };
        }),
    };
  }

  // Does the cached stock number equal the sum of the ledger? (It must — this is the integrity check.)
  const driftRows = () =>
    db
      .prepare(
        `SELECT g.id, g.name, g.unit, g.stock, COALESCE((SELECT SUM(change) FROM inventory_log WHERE ingredient_id = g.id AND untracked = 0), 0) AS ledger FROM ingredients g`
      )
      .all()
      .map((r) => ({ ...r, ledger: q4(r.ledger), diff: q4(r.stock - r.ledger) }))
      .filter((r) => Math.abs(r.diff) > 0.001);

  const stockDifferences = () => ({ drift: driftRows() });

  function inventoryDashboard() {
    const items = db
      .prepare('SELECT * FROM ingredients WHERE active = 1')
      .all()
      .filter((g) => isStocked(g));
    const out = items.filter((g) => g.stock <= 0),
      low = items.filter((g) => g.stock > 0 && g.stock <= g.min_stock);
    const mv = (types, n) =>
      db
        .prepare(
          `SELECT l.created_at, g.name AS ingredient, g.unit, l.change, l.reason AS type, l.category, l.note, u.name AS user_name FROM inventory_log l
    JOIN ingredients g ON g.id = l.ingredient_id LEFT JOIN users u ON u.id = l.user_id WHERE l.reason IN (${types.map(() => '?').join(',')}) ORDER BY l.created_at DESC, l.id DESC LIMIT ${n}`
        )
        .all(...types);
    return {
      total: items.length,
      low: low.length,
      out: out.length,
      negative: items.filter((g) => g.stock < 0).length,
      value: roundMoney(items.reduce((a, g) => a + Math.max(g.stock, 0) * g.cost, 0)),
      attention: [...out, ...low]
        .sort((a, b) => a.stock / Math.max(a.min_stock, 0.0001) - b.stock / Math.max(b.min_stock, 0.0001))
        .map((g) => ({ id: g.id, name: g.name, unit: g.unit, stock: g.stock, min_stock: g.min_stock })),
      purchases: db
        .prepare(
          `SELECT p.id, p.date, p.supplier, p.total_cost, (SELECT COUNT(*) FROM purchase_items WHERE purchase_id = p.id) AS lines FROM purchases p ORDER BY p.id DESC LIMIT 5`
        )
        .all(),
      waste: mv(['waste'], 5),
      adjustments: mv(['adjustment', 'count'], 5),
      consumed: db
        .prepare(
          `SELECT g.id, g.name, g.unit, -SUM(l.change) AS used FROM inventory_log l JOIN ingredients g ON g.id = l.ingredient_id
      WHERE l.reason IN ('sale', 'sale_reversal') AND l.created_at >= datetime('now', '-30 days') GROUP BY g.id HAVING used > 0 ORDER BY used DESC LIMIT 8`
        )
        .all(),
      drift: driftRows().length,
    };
  }

  return {
    expiringLots,
    trackingOverview,
    purchaseHistory,
    wasteItems,
    countHistory,
    movementHistory,
    stockTrace,
    driftRows,
    stockDifferences,
    inventoryDashboard,
  };
};
