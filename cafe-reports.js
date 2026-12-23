'use strict';

// Report only the price, discounts and stock movements recorded when a sale was made.
// An order can have several payments. Joining those to items would multiply revenue.
module.exports = function cafeReports({ db, inDays, roundMoney: money, offerMap, q4, addCol }) {
  addCol('order_items', 'market_share', 'REAL DEFAULT NULL');
  db.exec(`CREATE TABLE IF NOT EXISTS sale_changes(
    id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL,
    before_value REAL, after_value REAL, detail TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS change_time ON sale_changes(created_at);`);
  function change(id, action, user, before = null, after = null, detail = '') {
    db.prepare(
      'INSERT INTO sale_changes(order_id,action,actor,before_value,after_value,detail) VALUES(?,?,?,?,?,?)'
    ).run(id, action, user.name, before, after, detail);
  }
  // Round cumulative shares to the currency precision. The last cent always belongs
  // to a qualifying item, even when other lines have zero weight.
  function split(amount, weights) {
    const total = weights.reduce((s, n) => s + n, 0);
    let amountSoFar = 0,
      weight = 0;
    return weights.map((w) => {
      if (!w || !total) return 0;
      weight += w;
      const next = money((amount * weight) / total),
        part = money(next - amountSoFar);
      amountSoFar = next;
      return part;
    });
  }
  function snapshotMarket(id, groups, total) {
    const save = db.prepare('UPDATE order_items SET market_share=? WHERE id=?');
    const lines = db.prepare(
      "SELECT id,qty FROM order_items WHERE order_id=? AND item_id=? AND staff=0 AND size='' ORDER BY id"
    );
    const parts = split(
      total,
      groups.map((g) => g.saving)
    );
    for (const [index, g] of groups.entries()) {
      const rows = lines.all(id, g.id);
      const shares = split(
        parts[index],
        rows.map((l) => l.qty)
      );
      rows.forEach((l, i) => save.run(shares[i], l.id));
    }
  }
  const discountFields = `COALESCE(SUM(o.promo_saving),0) offer_saving,
    COALESCE(SUM(o.market_saving),0) market_saving,
    COALESCE(SUM(CASE WHEN o.channel='talabat' THEN o.discount ELSE 0 END),0) platform_saving,
    COALESCE(SUM(CASE WHEN o.channel!='talabat' THEN o.discount-o.promo_saving-o.market_saving ELSE 0 END),0) manual_saving,
    COALESCE(SUM(o.loyalty_discount),0) points_saving,
    COALESCE(SUM(o.discount+o.loyalty_discount>0),0) discounted_orders,
    COALESCE(SUM(o.promo_saving>0),0) offer_orders,
    COALESCE(SUM(o.delivery_fee),0) delivery_fees,
    COALESCE(SUM(o.tax),0) tax,COALESCE(SUM(CASE WHEN o.tax_incl THEN o.tax ELSE 0 END),0) included_tax,
    COALESCE(SUM(o.paid_total),0) paid,
    COALESCE(SUM(o.paid_total-o.total+o.loyalty_discount),0) payment_adjustment`;
  const totalFields = (where, args) =>
    Object.fromEntries(
      Object.entries(db.prepare(`SELECT ${discountFields} FROM orders o WHERE ${where}`).get(...args)).map(([k, v]) => [
        k,
        money(v),
      ])
    );
  function allocation(o, lines) {
    const amount = lines.map((l) => money(l.unit_price * l.qty));
    const rates = o.channel === 'talabat' ? offerMap(o.offer_items, o.discount_value) : null;
    const fixed = lines.map((l) => l.offer_saving + (o.market_saving ? l.market_share || 0 : 0));
    const remaining = amount.map((a, i) => Math.max(0, money(a - fixed[i])));
    // Older supermarket receipts have only a bill-level saving. Keep their exact
    // bill total and disclose pro-rata allocation in the report.
    const other = money(o.discount - fixed.reduce((n, v) => n + v, 0));
    let weights = rates ? remaining.map((a, i) => a * (rates.get(lines[i].item_id) || 0)) : remaining;
    if (!weights.some(Boolean)) weights = remaining;
    const shares = split(other, weights);
    const after = remaining.map((v, i) => money(v - shares[i]));
    const parts = [...after, o.service, o.delivery_fee];
    const points = split(o.loyalty_discount, parts);
    const tax = split(o.tax_incl ? o.tax : 0, parts);
    return lines.map((l, i) => ({
      before: amount[i],
      discount: money(fixed[i] + shares[i] + points[i]),
      points: points[i],
      tax: tax[i],
      sales: money(after[i] - points[i] - tax[i]),
    }));
  }

  // Purchases use the supplier receipt date. Profit uses paid item lines and the
  // weighted costs saved on those lines. There is no link from a sale to a specific bag.
  function stockPeriod(from, to) {
    const items = new Map(),
      bills = new Set();
    function get(row) {
      const id = row.ingredient_id;
      if (!items.has(id))
        items.set(id, {
          id,
          name: row.name,
          unit: row.unit,
          bought: 0,
          spend: 0,
          outstanding: 0,
          receipts: [],
          products: new Map(),
          used: 0,
          used_cost: 0,
          packed_qty: 0,
          units: 0,
          sales: 0,
          cost: 0,
          discount: 0,
          orders: 0,
          variance: 0,
          diff: 0,
          waste: 0,
          waste_cost: 0,
          prep: 0,
          staff_drinks: 0,
          initial: 0,
          issued: 0,
          produced: 0,
          adjustments: 0,
          untracked: false,
          zero_cost: false,
        });
      return items.get(id);
    }
    let value = 0,
      outstanding = 0;
    const incoming = db.prepare(`SELECT pi.ingredient_id,g.name,g.unit,p.id,p.date,p.supplier,p.paid,
      pi.purchase_qty,pi.purchase_unit,pi.size,pi.base_qty,pi.total_cost
      FROM purchases p JOIN purchase_items pi ON pi.purchase_id=p.id JOIN ingredients g ON g.id=pi.ingredient_id
      WHERE p.date BETWEEN ? AND ? ORDER BY p.date DESC,p.id DESC,pi.id`);
    for (const { ingredient_id, name, unit, ...line } of incoming.iterate(from, to)) {
      const item = get({ ingredient_id, name, unit });
      bills.add(line.id);
      item.receipts.push(line);
      item.bought += line.base_qty;
      item.spend += line.total_cost;
      value += line.total_cost;
      if (!line.paid) {
        item.outstanding += line.total_cost;
        outstanding += line.total_cost;
      }
    }
    const moves = db.prepare(`SELECT l.ingredient_id,g.name,g.unit,
      SUM(CASE WHEN l.reason IN ('initial','opening') THEN l.change ELSE 0 END) initial,
      SUM(CASE WHEN l.reason IN ('sale','sale_reversal') THEN -l.change ELSE 0 END) issued,
      SUM(CASE WHEN l.reason='production' THEN l.change ELSE 0 END) produced,
      SUM(CASE WHEN l.reason='staff_drink' THEN -l.change ELSE 0 END) staff_drinks,
      SUM(CASE WHEN l.reason='adjustment' OR (l.reason='count' AND l.category<>'portion') THEN l.change ELSE 0 END) adjustments,
      SUM(CASE WHEN l.reason='count' AND l.category='portion' THEN l.change ELSE 0 END) diff,
      SUM(CASE WHEN l.reason='count' AND l.category='portion' THEN l.change*l.unit_cost ELSE 0 END) variance,
      SUM(CASE WHEN l.reason='waste' THEN -l.change ELSE 0 END) waste,
      SUM(CASE WHEN l.reason='waste' THEN -l.change*l.unit_cost ELSE 0 END) waste_cost,
      SUM(CASE WHEN l.reason='production_use' THEN -l.change ELSE 0 END) prep,MAX(l.untracked) untracked
      FROM inventory_log l JOIN ingredients g ON g.id=l.ingredient_id
      WHERE ${inDays('l.created_at')} GROUP BY l.ingredient_id`);
    for (const row of moves.iterate(from, to)) {
      const item = get(row);
      for (const key of [
        'diff',
        'variance',
        'waste',
        'waste_cost',
        'prep',
        'staff_drinks',
        'initial',
        'issued',
        'produced',
        'adjustments',
      ])
        item[key] = row[key];
      item.untracked = !!row.untracked;
    }
    function link(line, r, components) {
      // The recipe and an extra can use the same stock item. Count the menu
      // line once per ingredient even if the ledger has several movements.
      const seen = new Set();
      for (const x of components) {
        const item = get(x);
        item.used += x.qty;
        item.used_cost += x.cost;
        if (x.off) item.untracked = true;
        if (x.packed) {
          item.packed_qty += x.qty;
          continue;
        }
        const key = JSON.stringify([line.item_id, line.name]);
        if (!item.products.has(key))
          item.products.set(key, { name: line.name, used: 0, used_cost: 0, units: 0, sales: 0, cost: 0, discount: 0 });
        const p = item.products.get(key);
        p.used += x.qty;
        p.used_cost += x.cost;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        if (item.last_order !== r.order_id) {
          item.orders++;
          item.last_order = r.order_id;
        }
        if (components.some((c) => !c.cost)) item.zero_cost = true;
        for (const target of [p, item]) {
          target.sales += r.sales;
          target.discount += r.discount;
          target.cost += r.cost;
          target.units += line.qty;
        }
      }
    }
    function result() {
      const balance = db.prepare(`SELECT balance_after n FROM inventory_log
        WHERE ingredient_id=? AND created_at < ? AND untracked=0 ORDER BY created_at DESC,id DESC LIMIT 1`);
      const { start, end } = db.prepare('SELECT kur_day_start(?) start,kur_day_end(?) end').get(from, to);
      function finish(p) {
        p.used = q4(p.used);
        for (const k of ['used_cost', 'sales', 'cost', 'discount']) p[k] = money(p[k]);
        p.profit = p.units ? money(p.sales - p.cost) : null;
        p.margin = p.sales ? Math.round((1000 * p.profit) / p.sales) / 10 : null;
        return p;
      }
      const rows = Array.from(items.values(), (item) => {
        delete item.last_order;
        item.products = Array.from(item.products.values(), finish).sort((a, b) => b.sales - a.sales);
        for (const k of ['spend', 'outstanding', 'variance', 'waste_cost']) item[k] = money(item[k]);
        for (const k of ['bought', 'packed_qty', 'waste', 'diff', 'prep', 'staff_drinks', 'issued', 'produced', 'adjustments'])
          item[k] = q4(item[k]);
        // Match Inventory → Stock trace for opening balances entered in this period.
        item.opening = item.untracked ? null : q4((balance.get(item.id, start)?.n ?? 0) + item.initial);
        delete item.initial;
        item.closing = item.untracked ? null : (balance.get(item.id, end)?.n ?? 0);
        const scale = ['g', 'ml'].includes(item.unit) ? 1000 : 1;
        item.price_unit = item.unit === 'g' ? 'kg' : item.unit === 'ml' ? 'L' : item.unit;
        item.avg_price = item.bought > 0 ? money((item.spend * scale) / item.bought) : null;
        finish(item);
        item.adjusted_profit = item.units ? money(item.profit + item.variance) : null;
        return item;
      }).sort((a, b) => b.spend - a.spend || b.sales - a.sales || a.name.localeCompare(b.name));
      return {
        items: rows,
        bills: bills.size,
        bought_items: rows.filter((x) => x.receipts.length).length,
        value: money(value),
        outstanding: money(outstanding),
      };
    }
    return { link, result };
  }

  function analyse(where, args, { detail = false, previous = false, stock = null, audit = false } = {}) {
    const products = new Map(),
      categories = new Map(),
      offers = new Map(),
      offerItems = new Map(),
      modes = new Map(),
      packing = new Map(),
      orders = new Map();
    const details = [],
      packingItems = new Map();
    const totals = { packaging: 0, packed_units: 0, net_items: 0, legacy_market: false };
    const ledger = db.prepare(`SELECT x.order_item_id line,x.ingredient_id,g.name,g.unit,
        MAX(x.category IN ('packing_once','packing_unit')) packed, MAX(x.untracked) off, SUM(-x.change) qty,SUM(-x.change*x.unit_cost) cost
      FROM inventory_log x LEFT JOIN ingredients g ON x.ingredient_id=g.id
      WHERE x.order_id=? AND x.reason IN ('sale','sale_reversal')
        AND x.id>(SELECT COALESCE(MAX(id),0) FROM inventory_log WHERE order_id=? AND order_item_id IS NULL AND reason='sale_reversal')
      GROUP BY x.order_item_id,x.ingredient_id,x.category HAVING ABS(SUM(x.change))>0.000001`);
    const collect = (map, key, meta, r) => {
      let a = map.get(key);
      if (!a) {
        a = {
          ...meta,
          orders: 0,
          qty: 0,
          before: 0,
          discount: 0,
          saving: 0,
          points: 0,
          sales: 0,
          cost: 0,
          packaging: 0,
          missing: 0,
        };
        map.set(key, a);
      }
      if (a.last !== r.order_id) {
        a.last = r.order_id;
        a.orders++;
      }
      for (const k of ['qty', 'before', 'discount', 'points', 'sales', 'cost', 'packaging']) a[k] += r[k];
      a.saving += r.offer_saving;
      if (!r.tracked) a.missing += r.qty;
    };
    const process = (lines) => {
      if (!lines.length) return;
      const o = lines[0],
        alloc = allocation(o, lines);
      const costs = new Map();
      if (!previous)
        for (const x of ledger.iterate(o.order_id, o.order_id)) {
          let c = costs.get(x.line);
          if (!c) {
            c = { total: 0, pack: 0, tracked: false, components: [] };
            costs.set(x.line, c);
          }
          c.total += x.cost;
          if (stock || audit) c.components.push(x);
          if (!x.packed) {
            c.tracked = true;
            continue;
          }
          c.pack += x.cost;
          const list = packingItems.get(x.line) || [];
          list.push(x);
          packingItems.set(x.line, list);
        }
      const entry = { cost: 0, packaging: 0, offers: new Set(), items: 0 };
      let market = 0;
      for (const [i, l] of lines.entries()) {
        const c = costs.get(l.line);
        const mode = l.channel === 'talabat' ? 'talabat' : l.to_go ? 'takeaway' : l.type;
        const r = {
          ...alloc[i],
          order_id: o.order_id,
          qty: l.qty,
          offer_saving: l.offer_saving,
          tracked: !!c?.tracked,
          cost: c?.total || 0,
          packaging: c?.pack || 0,
        };
        collect(products, l.name, { name: l.name }, r);
        if (audit && c) {
          const product = products.get(l.name);
          for (const part of c.components) {
            if (part.cost > 0 || part.qty <= 0) continue;
            product.zeroCost ??= [];
            if (!product.zeroCost.includes(part.name)) product.zeroCost.push(part.name);
          }
        }
        if (previous) continue;
        if (stock && c) stock.link(l, r, c.components);
        market += l.market_share || 0;
        entry.cost += r.cost;
        entry.packaging += r.packaging;
        entry.items += r.sales;
        totals.net_items += r.sales;
        totals.packaging += r.packaging;
        if (mode !== 'dine_in') totals.packed_units += l.qty;
        collect(categories, l.category.toLowerCase(), { name: l.category }, r);
        collect(modes, mode, { mode }, r);
        if (l.offer_id) {
          const k = JSON.stringify([l.offer_id, l.offer_name]);
          const meta = { offer_id: l.offer_id, name: l.offer_name };
          collect(offers, k, meta, r);
          collect(offerItems, JSON.stringify([k, l.name]), { ...meta, item: l.name }, r);
          entry.offers.add(l.offer_name);
        }
        for (const x of packingItems.get(l.line) || []) {
          const key = mode + '-' + x.ingredient_id;
          let p = packing.get(key);
          if (!p) {
            p = { name: x.name, mode, qty: 0, unit: x.unit, cost: 0, orders: 0 };
            packing.set(key, p);
          }
          if (p.last !== o.order_id) {
            p.last = o.order_id;
            p.orders++;
          }
          p.qty += x.qty;
          p.cost += x.cost;
        }
        packingItems.delete(l.line);
        if (detail)
          details.push({
            ...r,
            mode,
            name: l.name,
            offer: l.offer_name,
            number: l.number,
            at: l.at,
            cashier: l.cashier,
            captain: l.captain_name,
            profit: r.tracked ? money(r.sales - r.cost) : null,
            cost: money(r.cost),
            packaging: money(r.packaging),
          });
      }
      if (o.market_saving && money(market) !== o.market_saving) totals.legacy_market = true;
      if (detail)
        orders.set(o.order_id, {
          cost: money(entry.cost),
          packaging: money(entry.packaging),
          offers: [...entry.offers].join(' · '),
          items: money(entry.items),
        });
    };
    const query =
      db.prepare(`SELECT o.id order_id,o.number,datetime(o.paid_at,'localtime') at,o.type,o.channel,o.offer_items,o.discount_value,o.discount,
        o.market_saving,o.loyalty_discount,o.tax_incl,o.tax,o.service,o.delivery_fee,o.captain_name,u.name cashier,
        l.id line,l.item_id,l.unit_price,l.qty,l.name,l.to_go,l.offer_name,l.offer_id,l.offer_saving,l.market_share,
        COALESCE(NULLIF(TRIM(c.name),''),'Other') category
      FROM orders o CROSS JOIN order_items l ON l.order_id=o.id
      LEFT JOIN items i ON i.id=l.item_id LEFT JOIN categories c ON c.id=i.category_id LEFT JOIN users u ON u.id=o.cashier_id
      WHERE ${where} AND l.qty>0 ORDER BY o.paid_at,o.id,l.id`);
    let group = [];
    for (const row of query.iterate(...args)) {
      if (group.length && row.order_id !== group[0].order_id) {
        process(group);
        group = [];
      }
      group.push(row);
    }
    process(group);
    const finish = (map) =>
      Array.from(map.values(), (a) => {
        const { last, ...r } = a;
        for (const k of ['before', 'discount', 'points', 'saving', 'sales', 'cost', 'packaging']) r[k] = money(r[k]);
        r.tracked = !r.missing;
        r.profit = r.tracked ? money(r.sales - r.cost) : null;
        return r;
      }).sort((a, b) => b.sales - a.sales);
    return {
      ...(stock ? { stock_report: stock.result() } : {}),
      products: finish(products),
      categories: finish(categories),
      offers: finish(offers).map((a) => ({ ...a, revenue: a.sales })),
      offer_items: finish(offerItems),
      modes: finish(modes),
      packing: [...packing.values()]
        .map(({ last, ...p }) => ({ ...p, cost: money(p.cost), qty: q4(p.qty) }))
        .sort((a, b) => b.cost - a.cost),
      totals: { ...totals, packaging: money(totals.packaging), net_items: money(totals.net_items) },
      details,
      orders,
    };
  }
  function activity(from, to) {
    const checks = db
      .prepare(
        `SELECT datetime(v.created_at,'localtime') at,g.name,g.unit,v.expected,v.counted,v.cost,u.name actor,v.note
      FROM portion_checks v JOIN ingredients g ON g.id=v.ingredient_id LEFT JOIN users u ON u.id=v.user_id
      WHERE ${inDays('v.created_at')} ORDER BY v.created_at DESC,v.id DESC`
      )
      .all(from, to)
      .map((v) => ({ ...v, diff: q4(v.counted - v.expected), value: money((v.counted - v.expected) * v.cost) }));
    const events = db
      .prepare(
        `SELECT datetime(e.created_at,'localtime') at,o.number,e.order_id,e.action,e.actor,e.before_value,e.after_value,e.detail
      FROM sale_changes e JOIN orders o ON o.id=e.order_id WHERE ${inDays('e.created_at')}
      ORDER BY e.created_at DESC,e.id DESC`
      )
      .all(from, to);
    const openBills = db
      .prepare(
        `SELECT o.id order_id,o.number,datetime(o.created_at,'localtime') at,
      CASE WHEN o.channel='talabat' THEN 'talabat' ELSE o.type END mode, t.name tbl, o.captain_name,
      o.total,o.discount,o.promo_saving,
      (SELECT GROUP_CONCAT(DISTINCT l.offer_name) FROM order_items l WHERE l.order_id=o.id AND l.offer_name!='') offers,
      (SELECT GROUP_CONCAT(l.qty||'× '||l.name,', ') FROM order_items l WHERE l.order_id=o.id) items,
      COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id),0) received
      FROM orders o LEFT JOIN cafe_tables t ON o.table_id=t.id
      WHERE o.payment_status='unpaid' AND o.status!='cancelled' ORDER BY o.created_at DESC`
      )
      .all()
      .map((b) => ({ ...b, owed: money(b.total - b.received) }));
    const outstanding = money(openBills.reduce((s, b) => s + b.owed, 0));
    const pipeline = db
      .prepare(
        `SELECT d.order_id,o.number,datetime(o.created_at,'localtime') at,CASE WHEN d.stage='kitchen' THEN o.prep ELSE d.stage END stage,d.driver,d.zone,d.cod,o.payment_status,
      o.total,o.delivery_fee,d.driver_cost,o.status,COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id),0) received
      FROM dispatches d JOIN orders o ON d.order_id=o.id WHERE o.status!='cancelled' AND
      o.payment_status='unpaid' ORDER BY o.created_at`
      )
      .all()
      .map((d) => ({
        ...d,
        owed: money(d.total - d.received),
      }));
    const deliveries = db
      .prepare(
        `SELECT o.id order_id,o.number,datetime(o.created_at,'localtime') at,d.driver,d.zone,d.cod,
      CASE WHEN o.status='cancelled' THEN 'cancelled' WHEN d.stage='kitchen' THEN o.prep ELSE d.stage END stage, o.payment_status,o.total,o.delivery_fee,d.driver_cost
      FROM dispatches d JOIN orders o ON o.id=d.order_id WHERE ${inDays('o.created_at')} ORDER BY o.created_at DESC`
      )
      .all(from, to);
    const exceptions = db
      .prepare(
        `SELECT o.id order_id,o.number,datetime(COALESCE(o.paid_at,o.created_at),'localtime') at,
      o.payment_status,CASE WHEN o.payment_status='refunded' THEN o.paid_total ELSE o.total END amount,
      o.refund_note,o.refunded_by,o.captain_name,o.promo_saving FROM orders o
      WHERE o.status='cancelled' AND ${inDays('COALESCE(o.paid_at,o.created_at)')} ORDER BY o.id DESC`
      )
      .all(from, to);
    const driverCash = db
      .prepare(
        `SELECT d.driver name,COUNT(DISTINCT p.order_id) orders,SUM(p.amount) received FROM dispatches d
      JOIN orders o ON o.id=d.order_id JOIN order_payments p ON p.order_id=o.id
      WHERE d.cod AND p.method='cash' AND o.status!='cancelled' AND ${inDays('p.paid_at')} GROUP BY d.driver`
      )
      .all(from, to);
    return {
      checks,
      events,
      openBills,
      outstanding,
      pipeline,
      deliveries,
      exceptions,
      driverCash,
      with_driver: money(pipeline.reduce((s, d) => s + d.owed, 0)),
    };
  }
  const paid = (from, to, opts = {}) =>
    analyse(`o.payment_status='paid' AND ${inDays('o.paid_at')}`, [from, to], {
      ...opts,
      stock: opts.stock ? stockPeriod(from, to) : null,
    });
  return { change, totalFields, analyse, paid, activity, snapshotMarket };
};
