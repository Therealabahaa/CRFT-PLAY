'use strict';

const { HttpError, num, str } = require('./validation');

module.exports = function registerCustomers({ db, route, messageText, getSettings, can }) {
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

  route('POST', '/api/pos/customer-match', ['cashier'], ({ body }) => {
    const settings = getSettings();
    if (settings.ask_customer_info !== '1')
      throw new HttpError(403, messageText('Customer collection is off.'));
    const phone = phoneKey(body.phone, settings.currency);
    const name = phone && find(phone, settings.currency)?.name;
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
      SELECT c.name, c.phone, COUNT(o.id) purchases
      FROM ranked c LEFT JOIN orders o ON ${paidOrders}
      WHERE c.score IS NOT NULL
      GROUP BY c.id ORDER BY c.score, purchases DESC, c.folded, c.id LIMIT 8
    `
      )
      .all(settings.currency, query, prefix, query, prefix, query, number);
    return { matches };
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
      WHERE c.id = ? AND l.qty > 0 GROUP BY l.item_id, l.name
      ORDER BY purchases DESC, qty DESC, latest DESC, l.name LIMIT 3`
      )
      .all(id);
    // Only include deliveries linked to this profile. A shared phone number is not enough.
    const addresses = db
      .prepare(
        `
      SELECT d.zone, d.address FROM dispatches d JOIN orders o ON o.id = d.order_id
      WHERE o.customer_id = ? AND o.status <> 'cancelled'
      GROUP BY d.zone, d.address ORDER BY MAX(o.id) DESC LIMIT 12`
      )
      .all(id);
    const offset = Math.max(0, Math.trunc(num(query.offset)));
    const orders = db
      .prepare(
        `
      SELECT o.id, o.number, o.paid_at, o.paid_total, o.type, o.channel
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
    return { customer, favorites, addresses, orders, more };
  });

  route('GET', '/api/reports/customers', [], ({ user, query }) => {
    if (!can(user, 'reports')) throw new HttpError(403, messageText('Not allowed for your role'));
    const q = digits(str(query.q, 80)).toLowerCase();
    const order = query.sort === 'spent' ? 'spent DESC, purchases DESC' : 'purchases DESC, spent DESC';
    const offset = Math.max(0, Math.trunc(num(query.offset)));
    const rows = db
      .prepare(
        `
      SELECT c.id, c.name, c.phone, COUNT(o.id) purchases, COALESCE(SUM(o.paid_total),0) spent,
             MAX(o.paid_at) last_purchase
      FROM customers c LEFT JOIN orders o ON ${paidOrders}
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

  // Runs inside the existing order transaction. A failed or cancelled checkout creates no profile.
  // a room started for someone: their number finds them, a new number is saved with the name
  customerForSale.byPhone = (name, given) => {
    const currency = getSettings().currency,
      phone = phoneKey(given, currency);
    if (!phone) return null;
    const match = find(phone, currency);
    if (match) return match.id;
    if (!str(name)) return null;
    return Number(
      db.prepare('INSERT INTO customers(name, phone) VALUES (?, ?)').run(str(name, 80), phone).lastInsertRowid
    );
  };
  return customerForSale;
  function customerForSale(order, settings, source) {
    if (order.customer_declined === true) return null;
    if (
      order.customer_id &&
      db.prepare('SELECT 1 FROM customers WHERE id = ?').get(Number(order.customer_id))
    )
      return Number(order.customer_id);
    if (source !== 'pos' || settings.ask_customer_info !== '1') return null;
    if (Array.isArray(order.items) && order.items.every((line) => line?.staff === true)) return null;
    const contact = order.type === 'delivery' ? order.delivery : order.customer_contact;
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
  };
};
