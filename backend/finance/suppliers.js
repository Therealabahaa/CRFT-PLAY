'use strict';

const { LEFT, WAITING } = require('./supplier-owed');

// The suppliers' accounts (Inventory → Suppliers): who they are, what came from them, what was paid and what is still owed.
// A delivery carries the name of an account (purchases.supplier), and a name belongs to one account only: every report that groups by the name
// follows the account, also when it is renamed.
module.exports = function suppliers({ db, tx, str, HttpError, messageText, roundMoney, broadcast }) {
  db.exec(`CREATE TABLE IF NOT EXISTS suppliers (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, phone TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS purchases_supplier ON purchases(supplier);`);
  adopt();

  // Names written on deliveries before there were accounts get one each.
  function adopt() {
    const loose = db
      .prepare(
        `SELECT name, at FROM (SELECT supplier AS name, MIN(id) AS first, MIN(created_at) AS at FROM purchases WHERE supplier != '' GROUP BY supplier)
        WHERE name NOT IN (SELECT name COLLATE BINARY FROM suppliers) ORDER BY first`
      )
      .all();
    if (!loose.length) return;
    const add = db.prepare(
      'INSERT INTO suppliers(name, created_at) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM suppliers WHERE name = ?)'
    );
    tx(() => {
      for (const { name, at } of loose) add.run(name, at, name);
      // "nile" and "Nile" are one supplier: the deliveries take the spelling of the account
      for (const { name } of loose)
        db.prepare(
          'UPDATE purchases SET supplier = (SELECT name FROM suppliers WHERE name = ?) WHERE supplier = ?'
        ).run(name, name);
    });
  }

  const byName = (name) => db.prepare('SELECT * FROM suppliers WHERE name = ?').get(name);
  function row(id) {
    const s = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(id));
    if (!s) throw new HttpError(404, messageText('This supplier was removed. Open the list again.'));
    return s;
  }
  // The supplier named on a delivery, as the account spells it; '' = nobody was named
  function supplierName(typed) {
    const name = str(typed, 80);
    if (!name) return '';
    const s = byName(name);
    if (!s)
      throw new HttpError(
        400,
        messageText`There is no supplier account called “${name}”. Add it in Inventory → Suppliers, then choose it.`
      );
    return s.name;
  }

  const shown = ({ id, name, phone, note, active }) => ({ id, name, phone, note, active: !!active });
  // what is not owed any more was paid
  const cash = (bought, owed) => ({
    bought: roundMoney(bought),
    paid: roundMoney(bought - owed),
    owed: roundMoney(owed),
  });

  const list = () =>
    db
      .prepare(
        `SELECT s.*, COUNT(p.id) deliveries, COALESCE(SUM(p.total_cost), 0) bought, COALESCE(SUM(p.owed), 0) owed, MAX(p.date) last FROM suppliers s
        LEFT JOIN (SELECT p.id, p.supplier, p.date, p.total_cost, ${LEFT} AS owed FROM purchases p) p ON p.supplier = s.name
        GROUP BY s.id ORDER BY s.name COLLATE NOCASE`
      )
      .all()
      .map((s) => ({ ...shown(s), deliveries: s.deliveries, last: s.last, ...cash(s.bought, s.owed) }));

  // One account: the totals, what came from them item by item, and every delivery and payment with what was owed after it
  function account({ params, query }) {
    const s = row(params.id);
    const deliveries = db
      .prepare(
        `SELECT p.id, p.date, p.created_at at, p.total_cost total, ${LEFT} AS owed, ${WAITING} AS waits FROM purchases p
        WHERE p.supplier = ? ORDER BY p.created_at, p.id`
      )
      .all(s.name);
    const items = db
      .prepare(
        `WITH got AS (SELECT i.ingredient_id id, SUM(i.base_qty) qty, SUM(i.total_cost) cost, COUNT(DISTINCT p.id) times, MAX(p.id) last
          FROM purchases p JOIN purchase_items i ON i.purchase_id = p.id WHERE p.supplier = ? GROUP BY i.ingredient_id)
        SELECT g.id, g.name, g.unit, got.qty, got.cost, got.times, p.date last,
          (SELECT SUM(x.total_cost) / SUM(x.base_qty) FROM purchase_items x WHERE x.purchase_id = got.last AND x.ingredient_id = got.id) price
        FROM got JOIN ingredients g ON g.id = got.id JOIN purchases p ON p.id = got.last ORDER BY got.cost DESC, g.name`
      )
      .all(s.name)
      .map((i) => ({ ...i, cost: roundMoney(i.cost) }));
    const lines = db.prepare(
      `SELECT g.name, g.unit, SUM(i.base_qty) qty FROM purchase_items i JOIN ingredients g ON g.id = i.ingredient_id
      WHERE i.purchase_id = ? GROUP BY i.ingredient_id ORDER BY MIN(i.id)`
    );
    // one payment can cover several bills: it is one line here, as it was made
    const payments = new Map();
    for (const { bill, key, ...e } of db
      .prepare(
        `SELECT e.id, e.date, e.created_at at, e.amount, e.method, e.paid_with, e.purchase_id bill, COALESCE(e.pay_ref, 'e' || e.id) key,
        COALESCE(e.recorded_name, u.name) by_name, m.shift_id FROM expenses e JOIN purchases p ON p.id = e.purchase_id
        LEFT JOIN users u ON u.id = e.user_id LEFT JOIN shift_moves m ON m.expense_id = e.id WHERE p.supplier = ? ORDER BY e.id`
      )
      .all(s.name)) {
      const x = payments.get(key);
      if (!x) payments.set(key, { kind: 'payment', ...e, bills: [bill] });
      else {
        x.amount += e.amount;
        x.bills.push(bill);
      }
    }
    const entries = [
      ...deliveries.map((p) => ({ kind: 'delivery', id: p.id, date: p.date, at: p.at, amount: p.total })),
      ...payments.values(),
    ].sort((a, b) => a.at.localeCompare(b.at) || a.kind.localeCompare(b.kind) || a.id - b.id);
    let balance = 0;
    for (const e of entries) {
      balance += e.kind === 'delivery' ? e.amount : -e.amount;
      e.amount = roundMoney(e.amount);
      e.balance = roundMoney(balance); // what was owed after it
    }
    const sum = (of) => deliveries.reduce((n, p) => n + p[of], 0),
      limit = Math.min(1000, Math.max(1, parseInt(query.limit) || 30));
    return {
      supplier: shown(s),
      deliveries: deliveries.length,
      last: deliveries.at(-1)?.date || null,
      ...cash(sum('total'), sum('owed')),
      items,
      bills: deliveries.filter((p) => p.waits).map((p) => ({ id: p.id, owed: roundMoney(p.owed) })),
      count: entries.length,
      entries: entries
        .reverse()
        .slice(0, limit)
        .map((e) => (e.kind === 'delivery' ? { ...e, lines: lines.all(e.id) } : e)),
    };
  }

  function fields(body, s) {
    const name = str(body.name ?? s?.name, 80);
    if (!name) throw new HttpError(400, messageText('Write the supplier’s name'));
    const same = byName(name);
    if (same && same.id !== s?.id)
      throw new HttpError(
        400,
        messageText(
          same.active
            ? 'There is already a supplier with this name'
            : 'A hidden account has this name. Open it in Inventory → Suppliers and show it again.'
        )
      );
    return { name, phone: str(body.phone ?? s?.phone, 40), note: str(body.note ?? s?.note, 300) };
  }
  function create({ body }) {
    const f = fields(body);
    const id = Number(
      db.prepare('INSERT INTO suppliers(name, phone, note) VALUES (?,?,?)').run(f.name, f.phone, f.note)
        .lastInsertRowid
    );
    broadcast('menu');
    return shown(row(id));
  }
  function edit({ params, body }) {
    const s = row(params.id),
      f = fields(body, s),
      active = body.active === undefined ? s.active : body.active ? 1 : 0;
    if (!active && s.active) {
      const { owed } = db
        .prepare(`SELECT COALESCE(SUM(${LEFT}), 0) owed FROM purchases p WHERE p.supplier = ?`)
        .get(s.name);
      if (owed > 0)
        throw new HttpError(
          400,
          messageText('You still owe this supplier. Pay the bills first, then hide the account.')
        );
    }
    tx(() => {
      db.prepare('UPDATE suppliers SET name = ?, phone = ?, note = ?, active = ? WHERE id = ?').run(
        f.name,
        f.phone,
        f.note,
        active,
        s.id
      );
      if (f.name !== s.name)
        db.prepare('UPDATE purchases SET supplier = ? WHERE supplier = ?').run(f.name, s.name);
    });
    broadcast('menu');
    return shown(row(s.id));
  }
  function remove({ params }) {
    const s = row(params.id);
    if (db.prepare('SELECT 1 FROM purchases WHERE supplier = ? LIMIT 1').get(s.name))
      throw new HttpError(
        400,
        messageText('This supplier has deliveries, so the account is kept. Hide it instead.')
      );
    db.prepare('DELETE FROM suppliers WHERE id = ?').run(s.id);
    broadcast('menu');
    return { ok: true };
  }

  return { supplierName, adopt, list, account, create, edit, remove };
};
