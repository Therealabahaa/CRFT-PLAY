'use strict';

const pricing = require('./public/cafe-pricing');
const { randomUUID } = require('node:crypto');

module.exports = function cafeService({
  db,
  reporting,
  addCol,
  route,
  tx,
  can,
  getSettings,
  HttpError,
  messageText,
  str,
  roundMoney,
  q4,
  isStocked,
  currentShift,
  requireOwnShift,
  orderFull,
  payOrder,
  payParts,
  moveStock,
  inDays,
  broadcast,
  queueOrderSlips,
  OPEN_TABLE,
  planAllows,
}) {
  const fail = (msg, code = 400) => {
    throw new HttpError(code, messageText(msg));
  };
  const requireOn = (key) => {
    if (getSettings()[key] !== '1')
      fail(
        key === 'own_delivery_on'
          ? 'Enable delivery in Settings → Delivery first.'
          : 'Enable this option in Sales settings first.',
        403
      );
  };
  const money = (v) => {
    if (v == null || String(v).trim() === '' || !(Number(v) >= 0 && Number(v) <= 1e7))
      fail('Check the amount.');
    return roundMoney(+v);
  };
  const list = (values, max = 100) => {
    if (!Array.isArray(values) || values.length > max) fail('Check the selected items.');
    return values;
  };
  function ids(values) {
    const result = [...new Set(list(values, 500).map(Number))];
    if (result.some((v) => !Number.isSafeInteger(v))) fail('Check the selected items.');
    return result;
  }
  const get = (key, fallback = []) =>
    JSON.parse(
      db.prepare('SELECT value FROM settings WHERE key=?').get('manager_' + key)?.value ||
        JSON.stringify(fallback)
    );
  const put = (key, value) =>
    db
      .prepare('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)')
      .run('manager_' + key, JSON.stringify(value));
  const flags = [
    'packaging_on',
    'own_delivery_on',
    'delivery_zones_only',
    'captains_on',
    'captain_required',
    'captain_remember',
    'offers_on',
    'variance_on',
  ];
  const has = (user, area) => {
    if (!can(user, area)) fail('Permission required.', 403);
  };

  for (const [key, def] of Object.entries({
    captain_id: 'INTEGER',
    captain_name: "TEXT DEFAULT ''",
    visit_id: 'INTEGER',
    delivery_fee: 'REAL DEFAULT 0',
    promo_rules: "TEXT DEFAULT ''",
    promo_saving: 'REAL DEFAULT 0',
    packed: 'INTEGER DEFAULT 0',
  }))
    addCol('orders', key, def);
  for (const [key, def] of Object.entries({
    to_go: 'INTEGER DEFAULT 0',
    offer_name: "TEXT DEFAULT ''",
    offer_id: "TEXT DEFAULT ''",
    offer_saving: 'REAL DEFAULT 0',
  }))
    addCol('order_items', key, def);
  db.exec(`CREATE TABLE IF NOT EXISTS item_packing (
    item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, price REAL, rules TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS dispatches (
      order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
      phone TEXT NOT NULL, name TEXT NOT NULL, address TEXT NOT NULL, zone TEXT NOT NULL, instructions TEXT NOT NULL,
      driver TEXT NOT NULL, driver_cost REAL NOT NULL, cod INTEGER NOT NULL, stage TEXT NOT NULL DEFAULT 'kitchen',
      sent_at TEXT, delivered_at TEXT, updated_by INTEGER);
    CREATE INDEX IF NOT EXISTS dispatch_phone ON dispatches(phone, order_id);
    CREATE INDEX IF NOT EXISTS orders_delivery_unpaid ON orders(id)
      WHERE type='delivery' AND status!='cancelled' AND payment_status='unpaid';
    CREATE TABLE IF NOT EXISTS captain_rates (
      order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE, rate REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS portion_checks (
      id INTEGER PRIMARY KEY, ingredient_id INTEGER NOT NULL REFERENCES ingredients(id), shift_id INTEGER,
      user_id INTEGER NOT NULL, counted REAL NOT NULL, expected REAL NOT NULL, cost REAL NOT NULL,
      last_log INTEGER NOT NULL, note TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS portion_shift ON portion_checks(shift_id,ingredient_id);`);

  function settings(body, up, user) {
    for (const key of flags)
      if (body[key] !== undefined) {
        if (!['1', '0'].includes(body[key])) fail('Check the selected options.');
        if (body[key] === '1' && ['packaging_on', 'variance_on'].includes(key) && !planAllows('pro'))
          fail('Inventory is required.', 403);
        up.run(key, body[key]);
      }
    if (body.delivery_zones !== undefined) {
      if (
        body.previous_zones !== undefined &&
        JSON.stringify(body.previous_zones) !== JSON.stringify(get('zones'))
      )
        fail('Delivery areas changed. Reopen Settings and try again.', 409);
      const seen = new Set();
      put(
        'zones',
        list(body.delivery_zones).map((z) => {
          const name = str(z?.name, 60);
          if (!name || seen.has(name.toLowerCase())) fail('Use a different name for each delivery zone.');
          seen.add(name.toLowerCase());
          return { name, fee: money(z.fee), cost: money(z.cost ?? 0) };
        })
      );
    }
    if (
      (body.delivery_zones_only !== undefined || body.delivery_zones !== undefined) &&
      getSettings().delivery_zones_only === '1' &&
      !get('zones').length
    )
      fail('Add a delivery area before restricting delivery.');
    if (body.count_at_close !== undefined) {
      has(user, 'inventory');
      const required = ids(body.count_at_close);
      for (const id of required) ingredient(id);
      put('close_counts', required);
    }
    if (body.captain_percent !== undefined) {
      has(user, 'payroll');
      const rate = Number(body.captain_percent);
      if (!planAllows('pro') || !(rate >= 0 && rate <= 100)) fail('Enter a percentage from 0 to 100.');
      put('captain_percent', Math.round(rate * 100) / 100);
    }
    if (body.captain_staff !== undefined) {
      const staff = ids(body.captain_staff);
      if (staff.some((id) => !db.prepare('SELECT 1 FROM users WHERE id=? AND active=1').get(id)))
        fail('Choose active staff.');
      put('captains', staff);
    }
  }
  function captains() {
    const more = new Set(get('captains'));
    return db
      .prepare('SELECT id,name,role FROM users WHERE active=1 ORDER BY name')
      .all()
      .filter((u) => u.role === 'waiter' || more.has(u.id));
  }
  const {
    create,
    details,
    unpaidDeliveries,
    unpaidOrders,
    recentAddresses,
    listDrivers,
    dispatchBoard,
    updateDispatch,
  } = require('./backend/orders/delivery')({
    db,
    getSettings,
    tx,
    reporting,
    get,
    str,
    requireOn,
    fail,
    assign,
    live: (settings) => live(settings),
    money,
    roundMoney,
    requireOwnShift,
    orderFull,
    payOrder,
    payParts,
    queueOrderSlips,
    broadcast,
  });
  route('GET', '/api/delivery/unpaid', ['cashier'], unpaidOrders);
  function client(s) {
    if (s.own_delivery_on === '1') s.delivery_zones = get('zones').map(({ name, fee }) => ({ name, fee }));
    if (s.captains_on === '1') s.captains = captains();
    s.delivery_pending = !!db.prepare(`SELECT 1 ${unpaidDeliveries} LIMIT 1`).get();
    return s;
  }
  route('GET', '/api/service-options', [], ({ user }) => {
    has(user, 'settings');
    return {
      zones: get('zones'),
      captains: get('captains'),
      counts: get('close_counts'),
      ...(planAllows('pro') && can(user, 'payroll') ? { rate: get('captain_percent', 0) } : {}),
    };
  });
  function ingredient(id) {
    if (!Number.isSafeInteger(+id)) fail('Choose an active tracked stock item.');
    const g = db.prepare('SELECT * FROM ingredients WHERE active=1 AND id=?').get(+id);
    if (!g || !isStocked(g)) fail('Choose an active tracked stock item.');
    return g;
  }

  route('PUT', '/api/items/:id/packaging', [], ({ params, body, user }) => {
    has(user, 'menu');
    requireOn('packaging_on');
    const item = db.prepare('SELECT * FROM items WHERE id=?').get(+params.id);
    if (!item) fail('Item not found.', 404);
    const sizes = JSON.parse(item.sizes || '[]');
    const rules = list(body.rules).map((r) => {
      const g = ingredient(r?.ingredient_id);
      if (
        g.product_id ||
        !['takeaway', 'delivery', 'both'].includes(r.use) ||
        !(+r.qty > 0 && +r.qty <= 10000 && q4(+r.qty) > 0) ||
        (r.size && !sizes.some((z) => z.name === r.size))
      )
        fail('Check the packaging, size and quantity.');
      return { ingredient_id: g.id, qty: q4(+r.qty), use: r.use, size: r.size || '', once: !!r.once };
    });
    const price = body.price == null || body.price === '' ? null : money(body.price);
    db.prepare('INSERT OR REPLACE INTO item_packing VALUES (?,?,?)').run(
      item.id,
      price,
      JSON.stringify(rules)
    );
    broadcast('menu');
    return { ok: true };
  });
  const packing = (id) => db.prepare('SELECT price,rules FROM item_packing WHERE item_id=?').get(id);
  function packageLine(ord, it, l, used) {
    const toGo = ord.type === 'dine_in' && !!l.to_go;
    const kind =
      ord.channel === 'talabat' || ord.type === 'delivery' ? 'delivery' : toGo ? 'takeaway' : ord.type;
    if (!ord.packed || kind === 'dine_in') return { uses: [], toGo: false };
    const p = packing(it.id),
      uses = [];
    for (const r of JSON.parse(p?.rules || '[]')) {
      if ((r.use !== 'both' && r.use !== kind) || (r.size && r.size !== l.size)) continue;
      if (r.once && used.has(r.ingredient_id)) continue;
      ingredient(r.ingredient_id);
      if (r.once) used.add(r.ingredient_id);
      uses.push({
        ingredient_id: r.ingredient_id,
        qty: r.qty,
        once: r.once,
        option: messageText('Packaging'),
      });
    }
    return { toGo, price: p?.price, uses };
  }

  function validateOffer(body, id) {
    const items = ids(body.items),
      types = [...new Set(list(body.types))],
      days = ids(body.days);
    const rule = {
      id,
      name: str(body.name, 80),
      enabled: body.enabled !== false,
      kind: body.kind,
      items,
      types,
      days,
      value: money(body.value),
      min: money(body.min || 0),
      from: str(body.from),
      to: str(body.to),
      start: str(body.start),
      end: str(body.end),
    };
    if (
      !rule.name ||
      !items.length ||
      !types.length ||
      types.some((t) => !['takeaway', 'dine_in', 'delivery'].includes(t)) ||
      items.some((i) => !db.prepare('SELECT 1 FROM items WHERE id=?').get(i)) ||
      days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
    )
      fail('Choose a name, items and order types.');
    if (
      !['percent', 'fixed', 'price', 'combo', 'free', 'basket'].includes(rule.kind) ||
      (rule.kind === 'combo' && items.length < 2) ||
      (rule.kind === 'free' && (!Number.isInteger(rule.value) || rule.value < 1)) ||
      (rule.kind === 'percent' && rule.value > 100) ||
      (!rule.value && rule.kind !== 'price')
    )
      fail('Check the offer type and value.');
    if (
      [rule.from, rule.to].some(
        (v) =>
          v &&
          (!/^\d{4}-\d\d-\d\d$/.test(v) ||
            !Number.isFinite(Date.parse(v)) ||
            new Date(v).toISOString().slice(0, 10) !== v)
      ) ||
      [rule.start, rule.end].some((v) => v && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) ||
      (rule.to && rule.from > rule.to) ||
      (rule.end && rule.start >= rule.end)
    )
      fail('Check the offer dates and hours.');
    return rule;
  }
  route('GET', '/api/items/offers', [], ({ user }) => {
    has(user, 'menu');
    return get('offers');
  });
  route('POST', '/api/items/offers', [], ({ body, user }) => {
    has(user, 'menu');
    requireOn('offers_on');
    const offers = get('offers'),
      index = offers.findIndex((r) => r.id === body.id);
    if (body.id && index < 0) fail('Offer no longer exists.', 409);
    if (body.remove && index >= 0) offers.splice(index, 1);
    else {
      const r = validateOffer(body, body.id || randomUUID());
      if (index < 0) offers.push(r);
      else offers[index] = r;
    }
    put('offers', list(offers));
    broadcast('menu');
    return offers;
  });
  const live = (s) => (s.offers_on === '1' ? pricing.active(get('offers')) : []);
  function menu(items, all) {
    const s = getSettings();
    if (s.packaging_on === '1') {
      const map = new Map(
        db
          .prepare('SELECT * FROM item_packing')
          .all()
          .map((p) => [p.item_id, p])
      );
      for (const it of items) {
        const p = map.get(it.id);
        if (!p) continue;
        it.takeaway_price = p.price;
        if (all) it.packaging = JSON.parse(p.rules);
      }
    }
    return s.offers_on === '1' ? { offers: live(s) } : {};
  }
  function promotion(o, manual) {
    if (!o.promo_rules) return 0;
    const lines = db.prepare('SELECT * FROM order_items WHERE order_id=? ORDER BY id').all(o.id);
    for (const l of lines) l.extras = JSON.parse(l.options).reduce((n, x) => n + x.price, 0);
    const result = pricing.evaluate(JSON.parse(o.promo_rules), lines, o.type, roundMoney, manual);
    const save = db.prepare('UPDATE order_items SET offer_name=?,offer_id=?,offer_saving=? WHERE id=?');
    lines.forEach((l, i) => {
      const d = result.lines[i];
      save.run(d?.name || '', d?.id || '', d?.saving || 0, l.id);
    });
    db.prepare('UPDATE orders SET promo_saving=? WHERE id=?').run(result.saving, o.id);
    return result.saving;
  }

  // A measurement correction moves stock and offsets recipe cost exactly once.
  // No purchase, supplier bill, cash movement or revision of an old sale.
  function lastLog(id) {
    return db.prepare('SELECT COALESCE(MAX(id),0) id FROM inventory_log WHERE ingredient_id=?').get(id).id;
  }
  function checks() {
    const shift = currentShift(),
      required = new Set(get('close_counts'));
    const checked = db.prepare(
      'SELECT last_log FROM portion_checks WHERE ingredient_id=? AND shift_id=? ORDER BY id DESC LIMIT 1'
    );
    return db
      .prepare('SELECT * FROM ingredients WHERE active=1 ORDER BY stock<=0 DESC,name')
      .all()
      .filter(isStocked)
      .map((g) => {
        const log = lastLog(g.id);
        return {
          id: g.id,
          name: g.name,
          stock: g.stock,
          cost: g.cost,
          unit: g.unit,
          log,
          required: required.has(g.id),
          verified: !!shift && checked.get(g.id, shift.id)?.last_log === log,
        };
      });
  }
  route('GET', '/api/inventory/portions', [], ({ user }) => {
    has(user, 'inventory');
    requireOn('variance_on');
    return checks();
  });
  route('POST', '/api/inventory/portions', [], ({ user, body }) => {
    has(user, 'inventory');
    requireOn('variance_on');
    const lines = list(body.lines, 500);
    if (!lines.length) fail('Enter the measured amount left.');
    if (new Set(lines.map((l) => Number(l?.id))).size !== lines.length) fail('Check the selected items.');
    const result = tx(() =>
      lines.map((l) => {
        const g = ingredient(l?.id),
          shift = currentShift()?.id ?? null;
        if (lastLog(g.id) !== l.log || g.stock !== l.expected || g.cost !== l.cost)
          fail('Stock changed. Reopen and count again.', 409);
        if (l.counted == null || String(l.counted).trim() === '' || !(+l.counted >= 0 && +l.counted <= 1e9))
          fail('Enter the measured amount left.');
        const counted = q4(+l.counted),
          change = q4(counted - g.stock),
          note = str(body.note);
        const cid = db
          .prepare("INSERT INTO stock_counts(category,note,user_id) VALUES ('measurement',?,?)")
          .run(note, user.id).lastInsertRowid;
        db.prepare(
          'INSERT INTO stock_count_items(count_id,ingredient_id,system_qty,counted_qty,difference) VALUES (?,?,?,?,?)'
        ).run(cid, g.id, g.stock, counted, change);
        if (change)
          moveStock({
            ingredient_id: g.id,
            change,
            type: 'count',
            category: 'portion',
            note,
            ref: 'Stock count #' + cid,
            count_id: cid,
            shift_id: shift,
            user_id: user.id,
            unit_cost: g.cost,
          });
        db.prepare(
          'INSERT INTO portion_checks(ingredient_id,shift_id,user_id,counted,expected,cost,last_log,note) VALUES (?,?,?,?,?,?,?,?)'
        ).run(g.id, shift, user.id, counted, g.stock, g.cost, lastLog(g.id), note);
        return { id: g.id, counted, change, value: roundMoney(change * g.cost) };
      })
    );
    broadcast('menu');
    return result;
  });
  function requireCounts() {
    if (getSettings().variance_on !== '1' || !get('close_counts').length) return;
    const missing = checks().filter((x) => x.required && !x.verified);
    if (missing.length)
      fail(
        messageText('Ask a manager to verify remaining stock before closing') +
          ' — ' +
          missing.map((g) => g.name).join(', '),
        409
      );
  }
  const variance = (filter, ...args) =>
    roundMoney(
      db
        .prepare(
          `SELECT COALESCE(SUM(change*unit_cost),0) v FROM inventory_log WHERE reason='count' AND category='portion' AND ${filter}`
        )
        .get(...args).v
    );
  function remembered(table) {
    if (!table) return null;
    return db
      .prepare(
        `SELECT o.captain_id id FROM orders o WHERE o.table_id=? AND o.captain_id IS NOT NULL AND ${OPEN_TABLE} ORDER BY o.id DESC LIMIT 1`
      )
      .get(table)?.id;
  }
  function assign(id, b, type, userId, s) {
    if (s.captains_on !== '1' || type !== 'dine_in') {
      if (b.captain_id) fail('Captain assignment is only available for dine-in orders.');
      return;
    }
    const waiter = db.prepare('SELECT role FROM users WHERE id=?').get(userId)?.role === 'waiter';
    const staff = captains(),
      prior = s.captain_remember === '1' && remembered(b.table_id);
    const picked = waiter ? userId : Number(b.captain_id ?? (staff.some((u) => u.id === prior) ? prior : 0));
    const person = staff.find((u) => u.id === picked);
    if (!person && (picked || s.captain_required === '1')) fail('Choose a captain for this order.');
    const visit = b.table_id
      ? db
          .prepare(
            `SELECT COALESCE(o.visit_id,o.id) visit FROM orders o WHERE o.table_id=? AND ${OPEN_TABLE} ORDER BY o.id LIMIT 1`
          )
          .get(b.table_id)?.visit
      : null;
    if (visit) db.prepare('UPDATE orders SET visit_id=? WHERE id=?').run(visit, id);
    const rate = planAllows('pro') ? get('captain_percent', 0) : 0;
    if (rate) db.prepare('INSERT INTO captain_rates VALUES (?,?)').run(id, rate);
    if (person)
      db.prepare('UPDATE orders SET captain_id=?,captain_name=? WHERE id=?').run(person.id, person.name, id);
  }
  route('POST', '/api/orders/:id/captain', [], ({ user, params, body }) => {
    has(user, 'settings');
    requireOn('captains_on');
    const person = captains().find((u) => u.id === +body.id);
    if (!person) fail('Choose a captain for this order.');
    const update =
      db.prepare(`UPDATE orders SET captain_id=?,captain_name=?,edit_log=edit_log||char(10)||datetime('now')||' · '||?||' · '||COALESCE(captain_name,'')||' → '||?
      WHERE id=? AND type='dine_in' AND status!='cancelled' AND payment_status='unpaid'`);
    if (!update.run(person.id, person.name, user.name, person.name, +params.id).changes)
      fail('Only open dine-in orders can be reassigned.');
    reporting.change(+params.id, 'captain', user, null, null, person.name);
    broadcast('orders');
    return orderFull(+params.id);
  });

  route('GET', '/api/dispatch/addresses', ['cashier'], recentAddresses);
  route('GET', '/api/dispatch/drivers', ['cashier'], listDrivers);
  route('GET', '/api/dispatch', ['cashier'], dispatchBoard);
  route('POST', '/api/dispatch/:id', ['cashier'], updateDispatch);
  function commission(user, month) {
    // Paid, net of tax, service and discounts. Closed payroll snapshots stay frozen.
    const row = db
      .prepare(
        `SELECT SUM(MAX(0,o.paid_total-o.tax-o.service)*c.rate/100) AS due
      FROM captain_rates c JOIN orders o ON o.id=c.order_id
      WHERE o.captain_id=? AND o.payment_status='paid' AND strftime('%Y-%m',o.paid_at,'localtime')=?`
      )
      .get(user, month);
    return roundMoney(row.due || 0);
  }
  function copyCommission(order, split) {
    db.prepare('INSERT INTO captain_rates SELECT ?,rate FROM captain_rates WHERE order_id=?').run(
      split,
      order
    );
  }
  function report(from, to, user) {
    const paid = `o.payment_status='paid' AND ${inDays('o.paid_at')}`;
    const captains = db
      .prepare(
        `SELECT o.captain_id id, o.captain_name name, COUNT(*) orders, COUNT(DISTINCT o.visit_id) visits, SUM(o.paid_total-o.tax) sales,
      SUM(o.discount+o.loyalty_discount) discounts,SUM(o.promo_saving) offers,
      SUM(MAX(0,o.paid_total-o.tax-o.service)*COALESCE(c.rate,0)/100) earned,
      SUM((SELECT SUM(qty) FROM order_items WHERE order_id=o.id)) items FROM orders o LEFT JOIN captain_rates c ON c.order_id=o.id WHERE ${paid} AND o.captain_id IS NOT NULL GROUP BY o.captain_id`
      )
      .all(from, to);
    for (const row of db
      .prepare(
        `SELECT o.captain_id id,o.captain_name name,
      SUM(o.payment_status='refunded') refunds,SUM(o.payment_status!='refunded') cancellations
      FROM orders o WHERE o.status='cancelled' AND o.captain_id IS NOT NULL AND ${inDays('COALESCE(o.paid_at,o.created_at)')} GROUP BY o.captain_id`
      )
      .all(from, to)) {
      const captain = captains.find((c) => c.id === row.id);
      if (captain) Object.assign(captain, row);
      else captains.push({ ...row, orders: 0, visits: 0, items: 0, sales: 0 });
    }
    for (const c of captains) {
      if (!can(user, 'payroll')) delete c.earned;
      else c.earned = roundMoney(c.earned || 0);
    }
    const drivers = db
      .prepare(
        `SELECT d.driver name,COUNT(*) orders,SUM(o.delivery_fee) fee,SUM(d.driver_cost) cost,SUM(o.paid_total-o.tax) sales,
      SUM(CASE WHEN d.cod THEN 0 ELSE o.paid_total END) prepaid,
      SUM(CASE WHEN d.cod THEN o.paid_total ELSE 0 END) cash FROM dispatches d JOIN orders o ON o.id=d.order_id WHERE ${paid} GROUP BY d.driver`
      )
      .all(from, to);
    const portions = db
      .prepare(
        `SELECT g.name,g.unit,SUM(CASE WHEN l.category='portion' THEN l.change ELSE 0 END) diff,
      SUM(CASE WHEN l.category='portion' THEN l.change*l.unit_cost ELSE 0 END) value,
      SUM(CASE WHEN l.reason IN ('sale','sale_reversal') THEN -l.change ELSE 0 END) expected
      FROM inventory_log l JOIN ingredients g ON g.id=l.ingredient_id WHERE ${inDays('l.created_at')}
      GROUP BY l.ingredient_id HAVING SUM(l.category='portion')>0`
      )
      .all(from, to);
    return { captains, drivers, portions };
  }
  const driverCosts = (from, to) =>
    roundMoney(
      db
        .prepare(
          `SELECT COALESCE(SUM(d.driver_cost),0) cost FROM dispatches d JOIN orders o ON o.id=d.order_id
    WHERE o.payment_status='paid' AND ${inDays('o.paid_at')}`
        )
        .get(from, to).cost
    );
  return {
    commission,
    copyCommission,
    settings,
    client,
    menu,
    create,
    packageLine,
    details,
    promotion,
    variance,
    report,
    driverCosts,
    requireCounts,
    live,
    packing,
  };
};
