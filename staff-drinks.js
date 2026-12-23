'use strict';
const { randomBytes } = require('node:crypto');

module.exports = function staffDrinks({ db, addCol, route, tx, can, needAbility, HttpError, messageText, itemSizes,
  resolveItemLines, moveStock, requireOwnShift, addDays, broadcast, getSettings, nextOrderNumber, orderFull, queueOrderSlips, notify }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_drink_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      size TEXT NOT NULL, choice TEXT NOT NULL, qty INTEGER NOT NULL, days INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS staff_drinks (
      id INTEGER PRIMARY KEY, client_ref TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id), employee TEXT NOT NULL,
      item_id INTEGER REFERENCES items(id) ON DELETE SET NULL, drink TEXT NOT NULL,
      rule_id INTEGER NOT NULL, qty INTEGER NOT NULL, cost REAL NOT NULL,
      cashier_id INTEGER NOT NULL REFERENCES users(id), cashier TEXT NOT NULL, shift_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS drink_usage ON staff_drinks(user_id,item_id,created_at);
    CREATE INDEX IF NOT EXISTS staff_drink_dates ON staff_drinks(created_at);
  `);
  tx(() => {
    addCol('staff_drinks', 'order_id', 'INTEGER REFERENCES orders(id)');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS staff_drink_order ON staff_drinks(order_id)');
    // Preserve original #FD receipts without consuming current order numbers,
    // taking stock again, printing, or notifying the owner.
    for (const drink of db.prepare('SELECT * FROM staff_drinks WHERE order_id IS NULL ORDER BY id').all()) {
      const { id } = createDrinkOrder(drink, -drink.id);
      db.prepare('UPDATE staff_drinks SET order_id=? WHERE id=?').run(id, drink.id);
      db.prepare('UPDATE order_print_jobs SET order_id=? WHERE order_id=?').run(id, -drink.id);
    }
    addCol('staff_drink_rules', 'role', 'TEXT');
    addCol('staff_drink_rules', 'custom_role_id', 'INTEGER REFERENCES custom_roles(id) ON DELETE CASCADE');
    db.exec(`DROP INDEX IF EXISTS drink_per_person;
      CREATE UNIQUE INDEX IF NOT EXISTS drink_per_target ON staff_drink_rules(
        item_id, COALESCE(user_id,0), COALESCE(role,''), COALESCE(custom_role_id,0)
      )`);
  });
  const builtInRoles = ['owner', 'admin', 'cashier', 'waiter', 'staff'];
  const customRoles = () => db.prepare("SELECT 'c'||id AS key, name FROM custom_roles ORDER BY name").all();
  const people = () => db.prepare('SELECT id, name FROM users WHERE active=1 ORDER BY name').all();
  const item = db.prepare('SELECT id, name, active, by_weight, sizes, options FROM items WHERE id=?');
  const ruleQuery = `SELECT r.*, i.name, i.active, i.sizes, i.options, i.by_weight, u.name employee
    FROM staff_drink_rules r JOIN items i ON i.id=r.item_id LEFT JOIN users u ON u.id=r.user_id
  `;
  const rules = db.prepare(ruleQuery + ' ORDER BY i.name, r.role, r.custom_role_id, u.name');
  const forEmployee = db.prepare(`SELECT * FROM (
    SELECT candidates.*, ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY
      user_id IS NOT NULL DESC, (role IS NOT NULL OR custom_role_id IS NOT NULL) DESC) AS priority
    FROM (${ruleQuery}) candidates
    WHERE user_id=? OR (user_id IS NULL AND (
      (role IS NULL AND custom_role_id IS NULL) OR role=? OR custom_role_id=?
    ))
  ) WHERE priority=1 ORDER BY name`);
  const preferencesChanged = () => new HttpError(409, messageText('Drink allowances changed. Reopen the list and try again.'));
  function requireEnabled() {
    if (getSettings().staff_drinks_on !== '1') throw new HttpError(409, messageText('Free drinks are off in Settings → Staff & shifts.'));
  }
  function createDrinkOrder(drink, number) {
    const id = Number(db.prepare(`INSERT INTO orders(number, token, type, guest_name, source, status, payment_status,
      user_id, cashier_id, shift_id, created_at) VALUES (?, ?, 'dine_in', ?, 'staff_drink', 'completed', 'free',
      ?, ?, ?, COALESCE(?, datetime('now')))`).run(number, randomBytes(8).toString('hex'), drink.employee,
      drink.cashier_id, drink.cashier_id, drink.shift_id, drink.created_at ?? null).lastInsertRowid);
    const lineId = Number(db.prepare(`INSERT INTO order_items(order_id,item_id,name,unit_price,qty)
      VALUES (?,?,?,0,?)`).run(id, drink.item_id, drink.drink, drink.qty).lastInsertRowid);
    return { id, lineId };
  }
  function manage(user) {
    if (!can(user, 'staff')) throw new HttpError(403, messageText('Not allowed for your role'));
  }
  function employee(id) {
    const person = db.prepare('SELECT id,name,role,custom_role_id FROM users WHERE active=1 AND id=?').get(id);
    if (!person) throw new HttpError(400, messageText('Choose an active employee.'));
    return person;
  }
  function choices(it) {
    return { sizes: itemSizes(it).map(s => s.name), picks: JSON.parse(it.options).filter(o => o.pick).map(o => o.name) };
  }
  function valid(it, size, choice) {
    if (!it?.active || it.by_weight) return false;
    const { sizes, picks } = choices(it);
    return (sizes.length ? sizes.includes(size) : size === '') && (picks.length ? picks.includes(choice) : choice === '');
  }
  function label(rule) {
    return [rule.name, rule.size, rule.choice].filter(Boolean).join(' · ');
  }
  function positive(value) {
    return Number.isSafeInteger(value) && value > 0;
  }

  route('GET', '/api/staff-drinks/rules', true, ({ user }) => {
    manage(user);
    const items = db.prepare('SELECT id,name,sizes,options FROM items WHERE active=1 AND by_weight=0 ORDER BY name').all();
    return {
      people: people(),
      roles: [...builtInRoles.map(key => ({ key })), ...customRoles()],
      items: items.map(i => ({ id: i.id, name: i.name, ...choices(i) })),
      rules: rules.all().map(r => ({ id: r.id, user_id: r.user_id, employee: r.employee, item_id: r.item_id,
        role: r.custom_role_id ? 'c' + r.custom_role_id : r.role,
        drink: label(r), size: r.size, choice: r.choice, qty: r.qty, days: r.days, available: valid(r, r.size, r.choice) })),
      recent: db.prepare('SELECT employee,drink,qty,cashier,created_at FROM staff_drinks ORDER BY id DESC LIMIT 100').all(),
    };
  });
  route('POST', '/api/staff-drinks/rules', true, ({ body, user }) => {
    manage(user);
    requireEnabled();
    const { user_id, role = null, item_id, size = '', choice = '', qty, days } = body;
    let base = null, custom = null;
    if (role !== null) {
      if (user_id !== null) throw new HttpError(400, messageText('Choose one employee or one role.'));
      if (builtInRoles.includes(role)) base = role;
      else if (customRoles().some(r => r.key === role)) custom = Number(role.slice(1));
      else throw new HttpError(400, messageText('That role no longer exists'));
    }
    if (user_id !== null) {
      if (!positive(user_id)) throw new HttpError(400, messageText('Choose an active employee.'));
      employee(user_id);
    }
    if (!positive(item_id) || !valid(item.get(item_id), size, choice)) throw new HttpError(400, messageText('Check the drink, size and choice.'));
    if (!positive(qty) || !positive(days) || days > 3650) throw new HttpError(400, messageText('Enter a whole quantity and a period of 1 to 3650 days.'));
    const id = tx(() => {
      if (body.id !== undefined) {
        if (!positive(body.id) || !db.prepare('DELETE FROM staff_drink_rules WHERE id=? AND item_id=?').run(body.id, item_id).changes)
          throw preferencesChanged();
      }
      if (db.prepare('SELECT 1 FROM staff_drink_rules WHERE item_id=? AND user_id IS ? AND role IS ? AND custom_role_id IS ?')
        .get(item_id, user_id, base, custom)) throw preferencesChanged();
      return Number(db.prepare('INSERT INTO staff_drink_rules(user_id,role,custom_role_id,item_id,size,choice,qty,days) VALUES (?,?,?,?,?,?,?,?)')
        .run(user_id, base, custom, item_id, size, choice, qty, days).lastInsertRowid);
    });
    broadcast('menu');
    return { id };
  });
  route('DELETE', '/api/staff-drinks/rules/:id', true, ({ params, user }) => {
    manage(user);
    requireEnabled();
    db.prepare('DELETE FROM staff_drink_rules WHERE id=?').run(Number(params.id));
    broadcast('menu');
    return { ok: true };
  });

  // Personal > current role > everyone. Usage follows the person across role changes.
  function allowances({ id: uid, role, custom_role_id }) {
    const today = new Date().toLocaleDateString('sv');
    const usage = db.prepare(`SELECT date(created_at,'localtime') day, SUM(qty) qty FROM staff_drinks
      WHERE user_id=? AND item_id=? AND created_at>=kur_day_start(?) GROUP BY day ORDER BY day`);
    return forEmployee.all(uid, custom_role_id ? null : role, custom_role_id).filter(r => valid(r, r.size, r.choice))
      .map(r => {
        const used = usage.all(uid, r.item_id, addDays(today, 1 - r.days));
        const left = r.qty - used.reduce((sum, row) => sum + row.qty, 0);
        let balance = left, next = null;
        for (const row of used) {
          balance += row.qty;
          if (balance > 0) { next = addDays(row.day, r.days); break; }
        }
        return { id: r.id, item_id: r.item_id, drink: label(r), size: r.size, choice: r.choice,
          qty: r.qty, days: r.days, left: Math.max(0, left), next };
      });
  }
  route('GET', '/api/staff-drinks', ['cashier'], ({ user, query }) => {
    needAbility(user, 'staff_sale');
    requireEnabled();
    if (!query.user_id) return { people: people() };
    return { drinks: allowances(employee(Number(query.user_id))) };
  });
  route('POST', '/api/staff-drinks', ['cashier'], ({ req, user, body }) => {
    needAbility(user, 'staff_sale');
    const { client_ref, user_id, rule_id, qty } = body;
    if (typeof client_ref !== 'string' || !client_ref || client_ref.length > 100 || !positive(user_id) || !positive(rule_id) || !positive(qty) || qty > 99)
      throw new HttpError(400, messageText('Choose an employee and 1 to 99 drinks.'));
    const { record, receipt, left, repeated } = tx(() => {
      const prior = db.prepare('SELECT * FROM staff_drinks WHERE client_ref=?').get(client_ref);
      if (prior) {
        if (prior.user_id !== user_id || prior.cashier_id !== user.id || prior.rule_id !== rule_id || prior.qty !== qty) throw preferencesChanged();
        return { record: prior, receipt: orderFull(prior.order_id), repeated: true };
      }
      requireEnabled();
      const shift = requireOwnShift(user, 'record free drinks');
      const person = employee(user_id);
      const rule = allowances(person).find(r => r.id === rule_id);
      if (!rule) throw preferencesChanged();
      if (rule.left < qty) throw new HttpError(409, messageText('This exceeds the remaining drink allowance.'));
      const [line] = resolveItemLines({ type: 'dine_in', channel: 'store' }, [{
        item_id: rule.item_id, qty, size: rule.size, options: rule.choice ? [rule.choice] : [],
      }]);
      const order = createDrinkOrder({ employee: person.name, cashier_id: user.id, shift_id: shift.id,
        item_id: rule.item_id, drink: rule.drink, qty }, nextOrderNumber());
      let cost = 0;
      for (const use of line.uses) {
        const movement = moveStock({ ingredient_id: use.ingredient_id, change: -use.qty * (use.once ? 1 : qty), type: 'staff_drink',
          order_id: order.id, order_item_id: order.lineId,
          ref: person.name + ' · ' + rule.drink + ' ×' + qty, shift_id: shift.id, user_id: user.id });
        if (movement) cost += movement.cost;
      }
      const record = db.prepare(`INSERT INTO staff_drinks(client_ref,user_id,employee,item_id,drink,rule_id,qty,cost,cashier_id,cashier,shift_id,order_id,created_at)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,id,created_at FROM orders WHERE id=? RETURNING *`).get(client_ref, person.id, person.name, rule.item_id, rule.drink, rule.id,
        qty, cost, user.id, user.name, shift.id, order.id);
      const receipt = queueOrderSlips(req, orderFull(order.id), 'both');
      return { record, receipt, left: rule.left - qty, repeated: false };
    });
    if (!repeated) {
      notify(record, left, receipt.number);
      broadcast('menu');
      broadcast('orders');
    }
    return { id: record.id, order_id: record.order_id, drink: record.drink, employee: record.employee, qty, receipt, repeated };
  });
};
