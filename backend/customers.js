'use strict';

const { HttpError, num, str } = require('./validation');

module.exports = function registerCustomers({ db, route, messageText, getSettings, can, able, planAllows }) {
  const isLounge = () => getSettings().business_type === 'lounge';
  const say = (en, ar) => (getSettings().language === 'ar' ? ar : en);
  const digits = (value) => String(value ?? '').replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15));
  function phoneKey(value, currency) {
    let phone = digits(value).replace(/[\s()+.-]/g, '');
    if (currency === 'EGP' && /^(?:00)?201[0125]\d{8}$/.test(phone)) phone = '0' + phone.slice(-10);
    return /^\d{5,20}$/.test(phone) ? phone : '';
  }
  db.function('kur_customer_phone', { deterministic: true }, phoneKey);
  const nameKey = (s) =>
    digits(s)
      .trim()
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\p{M}ـ]/gu, '');
  db.function('kur_customer_name', { deterministic: true }, nameKey);
  const paidOrders =
    "o.customer_id = c.id AND o.payment_status = 'paid' AND o.status <> 'cancelled' AND o.paid_total > 0";
  let exact, legacy;
  function find(phone, currency) {
    exact ??= db.prepare('SELECT id, name FROM customers WHERE phone = ? ORDER BY id LIMIT 1');
    const match = exact.get(phone);
    if (match) return match;
    // Only older contacts with formatting, international prefixes or non-ASCII digits need normalization.
    legacy ??= db.prepare(`SELECT id, name FROM customers
      WHERE (phone GLOB '*[^0-9]*' OR phone LIKE '201%' OR phone LIKE '00201%')
        AND kur_customer_phone(phone, ?) = ? ORDER BY id LIMIT 1`);
    return legacy.get(currency, phone);
  }

  // 🎮 Everyone's visits: the days they played in a room or bought something at the counter. at = when, in UTC.
  const VISITS = `SELECT customer_id, date(started_at / 1000, 'unixepoch', 'localtime') day, datetime(started_at / 1000, 'unixepoch') at, minutes
      FROM play_sessions WHERE customer_id IS NOT NULL AND cancelled = ''
    UNION ALL SELECT customer_id, date(created_at, 'localtime'), created_at, 0
      FROM orders WHERE customer_id IS NOT NULL AND table_id IS NULL AND payment_status = 'paid' AND status <> 'cancelled'`;
  const visitsOf = (id) =>
    db
      .prepare(
        `SELECT COUNT(DISTINCT day) visits, COALESCE(SUM(minutes), 0) minutes, MAX(at) last_visit FROM (${VISITS}) WHERE customer_id = ?`
      )
      .get(id);

  // At the counter the owner chooses whether to ask. Starting a room or booking one always looks the customer up.
  route('POST', '/api/pos/customer-match', ['cashier', 'waiter'], ({ user, body }) => {
    const settings = getSettings();
    const room = body.room === true && isLounge() && planAllows('pro');
    if (room ? !able(user, 'rooms_clock') : user.role === 'waiter')
      throw new HttpError(403, messageText('Not allowed for your role'));
    if (!room && settings.ask_customer_info !== '1')
      throw new HttpError(403, messageText('Customer collection is off.'));
    const phone = phoneKey(body.phone, settings.currency);
    const known = phone && find(phone, settings.currency);
    const name = known?.name;
    if (name && room) return { name, ...visitsOf(known.id) };
    if (name || !body.query) return { name: name || '' };

    const query = nameKey(str(body.query, 80));
    if (!query) return { matches: [] };
    const raw = query.replace(/[\s()+.-]/g, '');
    const number = /^\d+$/.test(raw) ? raw : '';
    const prefix =
      settings.currency === 'EGP' ? number.replace(/^(?:00)?201(?=[0125]\d{0,8}$)/, '01') : number;
    // Rank the match first, then use the same paid order count as the Customers screen.
    const matches = db
      .prepare(
        `
      WITH contacts AS MATERIALIZED (
        SELECT id, name, kur_customer_name(name) folded, kur_customer_phone(phone, ?) phone
        FROM customers WHERE name <> '' AND phone <> ''
      ), ranked AS (
        SELECT *, CASE
          WHEN folded = ? OR phone = ? THEN 0
          WHEN instr(folded, ?) = 1 OR instr(phone, NULLIF(?, '')) = 1 THEN 1
          WHEN instr(folded, ?) THEN 2
          WHEN instr(phone, NULLIF(?, '')) THEN 3
        END AS score FROM contacts WHERE phone <> '' AND folded <> ''
      )
      SELECT c.name, c.phone, COUNT(o.id) purchases${room ? ', c.id' : ''}
      FROM ranked c LEFT JOIN orders o ON ${paidOrders}
      WHERE c.score IS NOT NULL
      GROUP BY c.id ORDER BY c.score, purchases DESC, c.folded, c.id LIMIT 8
    `
      )
      .all(settings.currency, query, prefix, query, prefix, query, number);
    return { matches: room ? matches.map(({ id, ...m }) => ({ ...m, ...visitsOf(id) })) : matches };
  });

  route('GET', '/api/reports/customers/:id', [], ({ user, params, query }) => {
    if (!can(user, 'reports')) throw new HttpError(403, messageText('Not allowed for your role'));
    const id = Number(params.id);
    const customer = db
      .prepare(
        `
      SELECT c.id, c.name, c.phone, c.points, COUNT(o.id) purchases,
        COALESCE(SUM(o.paid_total),0) spent, MAX(o.paid_at) last_purchase
      FROM customers c LEFT JOIN orders o ON ${paidOrders}
      WHERE c.id = ? GROUP BY c.id`
      )
      .get(id);
    if (!customer) throw new HttpError(404, messageText('Customer not found'));
    const paid = `FROM customers c JOIN orders o ON ${paidOrders}`;
    const favorites = db
      .prepare(
        `
      SELECT l.name, COUNT(DISTINCT o.id) purchases, SUM(l.qty) qty, MAX(o.paid_at) latest
      ${paid} JOIN order_items l ON l.order_id = o.id
      WHERE c.id = ? AND l.qty > 0 AND l.item_id IS NOT NULL GROUP BY l.item_id, l.name
      ORDER BY purchases DESC, qty DESC, latest DESC, l.name LIMIT 3`
      )
      .all(id);
    const offset = Math.max(0, Math.trunc(num(query.offset)));
    const orders = db
      .prepare(
        `
      SELECT o.id, o.number, o.paid_at, o.paid_total, o.type
      ${paid} WHERE c.id = ? ORDER BY o.paid_at DESC, o.id DESC LIMIT 11 OFFSET ?`
      )
      .all(id, offset);
    const more = orders.length > 10;
    if (more) orders.pop();
    const lines = db.prepare(
      'SELECT name, qty, options FROM order_items WHERE order_id = ? AND qty > 0 ORDER BY id'
    );
    for (const order of orders) {
      order.items = lines.all(order.id).map((line) => ({
        name: line.name,
        qty: line.qty,
        options: JSON.parse(line.options || '[]').map((o) => o.name),
      }));
    }
    if (isLounge()) Object.assign(customer, visitsOf(id));
    return { customer, favorites, orders, more };
  });

  route('GET', '/api/reports/customers', [], ({ user, query }) => {
    if (!can(user, 'reports')) throw new HttpError(403, messageText('Not allowed for your role'));
    const q = digits(str(query.q, 80)).toLowerCase();
    const lounge = isLounge();
    const order =
      query.sort === 'spent'
        ? 'spent DESC, purchases DESC'
        : lounge && query.sort === 'hours'
          ? 'minutes DESC, spent DESC'
          : lounge
            ? 'visits DESC, spent DESC'
            : 'purchases DESC, spent DESC';
    const offset = Math.max(0, Math.trunc(num(query.offset)));
    const rows = db
      .prepare(
        `
      SELECT c.id, c.name, c.phone, COUNT(o.id) purchases, COALESCE(SUM(o.paid_total),0) spent,
             MAX(o.paid_at) last_purchase${lounge ? ', COALESCE(v.visits, 0) visits, COALESCE(v.minutes, 0) minutes, v.last_visit' : ''}
      FROM customers c LEFT JOIN orders o ON ${paidOrders}
      ${lounge ? `LEFT JOIN (SELECT customer_id, COUNT(DISTINCT day) visits, SUM(minutes) minutes, MAX(at) last_visit FROM (${VISITS}) GROUP BY customer_id) v ON v.customer_id = c.id` : ''}
      WHERE instr(lower(c.name), ?) OR instr(c.phone, ?) OR c.phone = NULLIF(?, '')
      GROUP BY c.id ORDER BY ${order}, c.name COLLATE NOCASE, c.id LIMIT 51 OFFSET ?
    `
      )
      .all(q, q, phoneKey(q, getSettings().currency), offset);
    return { customers: rows.slice(0, 50), more: rows.length > 50 };
  });
  route('GET', '/api/customers', ['cashier'], ({ query }) => {
    const q = '%' + str(query.q, 50) + '%';
    return db
      .prepare('SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? ORDER BY name LIMIT 200')
      .all(q, q);
  });

  route('POST', '/api/customers', ['cashier'], ({ body }) => {
    if (!str(body.name)) throw new HttpError(400, messageText('Name required'));
    const phone = str(body.phone, 30);
    if (phone && db.prepare('SELECT 1 FROM customers WHERE phone = ?').get(phone))
      throw new HttpError(400, messageText('A customer with this phone already exists'));
    return {
      id: Number(
        db
          .prepare('INSERT INTO customers(name, phone, email, notes) VALUES (?,?,?,?)')
          .run(str(body.name, 80), phone, str(body.email, 80), str(body.notes, 300)).lastInsertRowid
      ),
    };
  });

  route('PUT', '/api/customers/:id', ['cashier'], ({ params, body }) => {
    db.prepare('UPDATE customers SET name = ?, phone = ?, email = ?, notes = ? WHERE id = ?').run(
      str(body.name, 80),
      str(body.phone, 30),
      str(body.email, 80),
      str(body.notes, 300),
      Number(params.id)
    );
    return { ok: true };
  });

  route('POST', '/api/customers/:id/points', [], ({ params, body }) => {
    db.prepare('UPDATE customers SET points = MAX(0, points + ?) WHERE id = ?').run(
      Math.trunc(num(body.change)),
      Number(params.id)
    );
    return { ok: true };
  });

  route('DELETE', '/api/customers/:id', [], ({ params }) => {
    db.prepare('UPDATE orders SET customer_id = NULL WHERE customer_id = ?').run(Number(params.id));
    db.prepare('DELETE FROM customers WHERE id = ?').run(Number(params.id));
    return { ok: true };
  });

  // A room started for someone: their number finds them, a new number is saved with the name. No number = nobody to save.
  customerForSale.forRoom = (name, given) => {
    if (!str(given)) return null;
    const currency = getSettings().currency,
      phone = phoneKey(given, currency);
    if (!phone) throw new HttpError(400, say('Check the mobile number', 'راجع رقم الموبايل'));
    const match = find(phone, currency);
    if (match) return match;
    if (!str(name)) throw new HttpError(400, say('A new number: write the customer’s name to save them', 'رقم جديد: اكتب اسم العميل عشان يتحفظ'));
    const id = Number(
      db.prepare('INSERT INTO customers(name, phone) VALUES (?, ?)').run(str(name, 80), phone).lastInsertRowid
    );
    return { id, name: str(name, 80) };
  };
  // Runs inside the existing order transaction. A failed or cancelled checkout creates no profile.
  return customerForSale;
  function customerForSale(order, settings, source) {
    if (order.customer_declined === true) return null;
    // drinks sent to a room belong to whoever is playing there: nobody is asked twice
    if (order.table_id && isLounge())
      return db.prepare("SELECT customer_id FROM play_sessions WHERE table_id = ? AND status <> 'ended'").get(Number(order.table_id))?.customer_id ?? null;
    if (
      order.customer_id &&
      db.prepare('SELECT 1 FROM customers WHERE id = ?').get(Number(order.customer_id))
    )
      return Number(order.customer_id);
    if (source !== 'pos' || settings.ask_customer_info !== '1') return null;
    if (Array.isArray(order.items) && order.items.every((line) => line?.staff === true)) return null;
    const contact = order.customer_contact;
    const name = typeof contact?.name === 'string' && str(contact.name, 80);
    const phone = typeof contact?.phone === 'string' && phoneKey(contact.phone, settings.currency);
    if (!name || !phone)
      throw new HttpError(
        400,
        messageText('Enter a customer name and valid phone number or mark that the customer declined.')
      );
    const match = find(phone, settings.currency);
    if (match) return match.id;
    return Number(
      db.prepare('INSERT INTO customers(name, phone) VALUES (?, ?)').run(name, phone).lastInsertRowid
    );
  }
};
