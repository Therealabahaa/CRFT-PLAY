'use strict';

const crypto = require('node:crypto');
const { ON_ACCOUNT } = require('../finance/supplier-owed');

// A delivery that was typed wrong, or that never arrived. Corrected or removed, it leaves everything as if it had been right from the start:
// the stock, the average cost, what is owed or was paid for it and the reports of its day. It keeps its number and its date, and what it said
// before stays in delivery_changes with who changed it and when.
module.exports = function deliveryFixes({
  db,
  tx,
  q4,
  str,
  HttpError,
  messageText,
  roundMoney,
  ing,
  isTracked,
  isStocked,
  stockAlert,
  previousPrice,
  purchaseLine,
  moneyFrom,
  drawerOut,
  currentShift,
  purchaseNames,
  moneyPosition,
  keepCounted,
  AR_METHOD,
  paymentNames,
  supplierName,
  waNotify,
  arMoney,
  arQ,
  waWhen,
  broadcast,
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS delivery_changes (
    id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), purchase_id INTEGER NOT NULL, kind TEXT NOT NULL,
    date TEXT NOT NULL, supplier TEXT NOT NULL DEFAULT '', was TEXT NOT NULL, now TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '', user_id INTEGER, name TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS delivery_change_of ON delivery_changes(purchase_id);`);
  const sum = (list, of) => list.reduce((a, x) => a + of(x), 0);

  /* ---- the delivery as it stands ---- */
  function read(id) {
    const p = db
      .prepare(`SELECT p.*, ${ON_ACCOUNT} AS account FROM purchases p WHERE p.id = ?`)
      .get(Number(id));
    if (!p) throw new HttpError(404, messageText('This delivery was already removed. Open the list again.'));
    p.items = db
      .prepare(
        `SELECT i.*, g.name, g.unit FROM purchase_items i JOIN ingredients g ON g.id = i.ingredient_id WHERE i.purchase_id = ? ORDER BY i.id`
      )
      .all(p.id);
    p.moves = db
      .prepare("SELECT * FROM inventory_log WHERE purchase_id = ? AND reason = 'purchase' ORDER BY id")
      .all(p.id);
    p.payments = db
      .prepare(
        `SELECT e.id, e.amount, e.method, e.paid_with, e.created_at, m.id AS move, m.shift_id, s.closed_at FROM expenses e
        LEFT JOIN shift_moves m ON m.expense_id = e.id LEFT JOIN shifts s ON s.id = m.shift_id WHERE e.purchase_id = ? ORDER BY e.id`
      )
      .all(p.id);
    // what the page showed: a delivery that changed on another screen meanwhile is not changed again from an old page
    p.version = crypto
      .createHash('sha256')
      .update(
        JSON.stringify([
          p.supplier,
          p.total_cost,
          p.paid,
          p.items.map((i) => [i.ingredient_id, i.base_qty, i.total_cost]),
          p.payments.map((e) => [e.id, e.amount, e.method, e.paid_with]),
        ])
      )
      .digest('hex')
      .slice(0, 16);
    return p;
  }
  function open({ params, body }) {
    const p = read(params.id);
    if (body.version !== p.version)
      throw new HttpError(409, messageText('This delivery changed on another screen. Open it again.'));
    return p;
  }

  /* ---- where its movements stand among the others of the same item ---- */
  const AFTER =
    '(created_at > @on OR (created_at = @on AND id > @last)) AND COALESCE(purchase_id, 0) <> @pid';
  function position(p, id) {
    const own = p.moves.filter((m) => m.ingredient_id === id),
      last = own.at(-1) ?? p.moves.at(-1);
    return { id, pid: p.id, on: last?.created_at ?? p.created_at, last: last?.id ?? 0 };
  }
  // The amount was looked at since: by a stock count, or typed again as "entered wrong". Then the stock is already right, and the mistake sits
  // in that count's difference or in the starting stock.
  function checkedSince(at) {
    const count = db
      .prepare(
        `SELECT i.id, i.count_id, i.cost, c.created_at, c.category, c.note, c.user_id, c.profit, c.shift_id, l.id AS log, l.change
        FROM stock_count_items i JOIN stock_counts c ON c.id = i.count_id
        LEFT JOIN inventory_log l ON l.count_id = i.count_id AND l.ingredient_id = i.ingredient_id AND l.reason = 'count'
        WHERE i.ingredient_id = @id AND (c.created_at > @on OR (c.created_at = @on AND l.id > @last)) ORDER BY c.created_at, c.id LIMIT 1`
      )
      .get({ id: at.id, on: at.on, last: at.last });
    if (count) return { count };
    const typed = db
      .prepare('SELECT 1 FROM stock_edits WHERE ingredient_id = ? AND created_at > ?')
      .get(at.id, at.on);
    const opening =
      typed &&
      db
        .prepare(
          "SELECT id, created_at, change FROM inventory_log WHERE ingredient_id = ? AND reason IN ('initial', 'opening') ORDER BY created_at, id LIMIT 1"
        )
        .get(at.id);
    return opening ? { opening } : null;
  }

  // `by` more (or less) of an item had come in: the balances after the delivery follow, up to where the amount was checked, or up to now
  function follow(at, by) {
    if (!by) return;
    const { count, opening } = checkedSince(at) || {};
    const balances = (where, more, extra = {}) =>
      db
        .prepare(
          `UPDATE inventory_log SET balance_after = ROUND(balance_after + @by, 4) WHERE ingredient_id = @id AND ${where}`
        )
        .run({ by: more, id: at.id, ...extra });
    const here = { on: at.on, last: at.last, pid: at.pid };
    if (count) {
      const before = `(created_at < @till OR (created_at = @till AND id < @log))`,
        till = { till: count.created_at, log: count.log ?? Number.MAX_SAFE_INTEGER };
      balances(`${AFTER} AND ${before}`, by, { ...here, ...till });
      const change = q4((count.change || 0) - by);
      if (count.log && change)
        db.prepare('UPDATE inventory_log SET change = ? WHERE id = ?').run(change, count.log);
      else if (count.log) db.prepare('DELETE FROM inventory_log WHERE id = ?').run(count.log);
      else {
        const now = db
          .prepare(
            'SELECT balance_after FROM inventory_log WHERE ingredient_id = ? AND created_at <= ? ORDER BY created_at DESC, id DESC LIMIT 1'
          )
          .get(at.id, count.created_at);
        db.prepare(
          `INSERT INTO inventory_log(ingredient_id, change, reason, category, note, ref, count_id, shift_id, user_id, unit_cost, balance_after, created_at)
          VALUES (?,?,'count',?,?,?,?,?,?,?,?,?)`
        ).run(
          at.id,
          change,
          count.profit ? 'portion' : count.category,
          count.note,
          `Stock count #${count.count_id}`,
          count.count_id,
          count.shift_id,
          count.user_id,
          count.cost ?? ing(at.id).cost,
          q4((now?.balance_after ?? 0) + change),
          count.created_at
        );
      }
      db.prepare(
        'UPDATE stock_count_items SET system_qty = ROUND(system_qty + ?, 4), difference = ROUND(difference - ?, 4) WHERE id = ?'
      ).run(by, by, count.id);
      return;
    }
    if (opening) {
      balances(
        `(created_at > @from OR (created_at = @from AND id >= @first))
        AND (created_at < @on OR (created_at = @on AND id <= @last) OR purchase_id = @pid)`,
        -by,
        { ...here, from: opening.created_at, first: opening.id }
      );
      db.prepare('UPDATE inventory_log SET change = ROUND(change - ?, 4) WHERE id = ?').run(by, opening.id);
      return;
    }
    balances(AFTER, by, here);
    db.prepare('UPDATE ingredients SET stock = ROUND(stock + ?, 4) WHERE id = ?').run(by, at.id);
  }

  /* ---- the average cost, worked out again from this delivery on ---- */
  const deliveriesFrom = (at) =>
    db
      .prepare(
        `SELECT id, change, unit_cost, balance_after, untracked, cost_was, purchase_id FROM inventory_log
        WHERE ingredient_id = @id AND reason = 'purchase' AND change > 0 AND (purchase_id = @pid OR (${AFTER}))
        ORDER BY COALESCE(purchase_id, 0) = @pid DESC, created_at, id`
      )
      .all(at);
  const had = (r) => (r.untracked ? 0 : Math.max(0, q4(r.balance_after - r.change)));
  const averaged = (r, was) =>
    Math.round(((had(r) * was + r.change * r.unit_cost) / (had(r) + r.change)) * 1e6) / 1e6;
  const near = (a, b) => Math.abs(a - b) <= 2e-6 + Math.abs(b) * 1e-5;
  // What a unit cost before each of these deliveries. Those from before this was kept don't have it: it is worked out backwards, and where
  // nothing was left on the shelf (so it can't be), it is the price of the time before.
  function costsBefore(at) {
    const rows = deliveriesFrom(at),
      was = {},
      typedAfter = {}; // somebody typed another cost for the item after this delivery
    let next = ing(at.id).cost;
    for (const r of [...rows].reverse()) {
      if (r.cost_was === null) {
        const back = had(r) ? (next * (had(r) + r.change) - r.change * r.unit_cost) / had(r) : -1;
        was[r.id] = back >= 0 ? back : (previousPrice(at.id, r.purchase_id) ?? next);
      } else {
        was[r.id] = r.cost_was;
        typedAfter[r.id] = !near(averaged(r, r.cost_was), next);
      }
      next = was[r.id];
    }
    return { rows, was, typedAfter };
  }
  function averageAgain(at, old) {
    let cost = old.rows.length ? old.was[old.rows[0].id] : ing(at.id).cost;
    const typedBefore = new Set(
      old.rows
        .slice(1)
        .filter((r, i) => old.typedAfter[old.rows[i].id])
        .map((r) => r.id)
    );
    for (const r of deliveriesFrom(at)) {
      if (r.purchase_id !== at.pid && typedBefore.has(r.id)) cost = old.was[r.id];
      cost = Math.round(cost * 1e6) / 1e6;
      db.prepare('UPDATE inventory_log SET cost_was = ? WHERE id = ?').run(cost, r.id);
      cost = averaged(r, cost);
    }
    if (!old.typedAfter[old.rows.at(-1)?.id])
      db.prepare('UPDATE ingredients SET cost = ? WHERE id = ?').run(Math.round(cost * 1e6) / 1e6, at.id);
  }

  /* ---- its dated stock ---- */
  function redate(p, id, by, gone) {
    const lots = db
      .prepare('SELECT * FROM stock_lots WHERE purchase_id = ? AND ingredient_id = ? ORDER BY id')
      .all(p.id, id);
    if (gone)
      for (const lot of lots) {
        db.prepare('DELETE FROM lot_sales WHERE lot_id = ?').run(lot.id);
        db.prepare('DELETE FROM stock_lots WHERE id = ?').run(lot.id);
      }
    else if (lots.length && by) {
      const lot = lots.at(-1),
        received = q4(Math.max(0, lot.received + by));
      db.prepare('UPDATE stock_lots SET received = ?, remaining = ? WHERE id = ?').run(
        received,
        q4(Math.min(received, Math.max(0, lot.remaining + by))),
        lot.id
      );
    }
    // no more dated stock than there is stock: what was sold came off the dates that end first
    const left = db
      .prepare(
        'SELECT id, remaining FROM stock_lots WHERE ingredient_id = ? AND remaining > 0 ORDER BY expires, id'
      )
      .all(id);
    let over = q4(sum(left, (l) => l.remaining) - Math.max(0, ing(id).stock));
    for (const lot of left) {
      if (!(over > 0)) break;
      const off = Math.min(over, lot.remaining);
      db.prepare('UPDATE stock_lots SET remaining = ? WHERE id = ?').run(q4(lot.remaining - off), lot.id);
      over = q4(over - off);
    }
  }

  // the movements of the delivery become those of `lines` (none = it is removed)
  function restock(p, lines) {
    const touched = [];
    for (const id of new Set([...p.moves.map((m) => m.ingredient_id), ...lines.map((l) => l.g.id)])) {
      const old = p.moves.filter((m) => m.ingredient_id === id),
        now = lines.filter((l) => l.g.id === id);
      const price = (l) => l.cost / l.baseQty;
      if (
        old.length === now.length &&
        old.every((m, i) => m.change === now[i].baseQty && near(m.unit_cost, price(now[i])))
      )
        continue;
      const at = position(p, id),
        costs = costsBefore(at),
        off = old.length ? !!old[0].untracked : !isTracked(ing(id)); // received while its stock was not tracked: the stock never moved
      let balance = old.length
        ? q4(old[0].balance_after - (off ? 0 : old[0].change))
        : (db
            .prepare(
              `SELECT balance_after FROM inventory_log WHERE ingredient_id = @id AND NOT (${AFTER}) ORDER BY created_at DESC, id DESC LIMIT 1`
            )
            .get(at)?.balance_after ?? 0);
      now.forEach((l, i) => {
        if (!off) balance = q4(balance + l.baseQty);
        if (old[i])
          db.prepare(
            'UPDATE inventory_log SET change = ?, unit_cost = ?, balance_after = ? WHERE id = ?'
          ).run(l.baseQty, price(l), balance, old[i].id);
        else
          db.prepare(
            `INSERT INTO inventory_log(ingredient_id, change, reason, ref, note, purchase_id, user_id, unit_cost, balance_after, untracked, created_at)
            VALUES (?,?,'purchase','',?,?,?,?,?,?,?)`
          ).run(id, l.baseQty, p.note, p.id, p.user_id, price(l), balance, off ? 1 : 0, at.on);
      });
      for (const m of old.slice(now.length)) db.prepare('DELETE FROM inventory_log WHERE id = ?').run(m.id);
      if (!off) {
        const out = q4(sum(old, (m) => m.change)),
          came = q4(sum(now, (l) => l.baseQty));
        follow(at, q4(came - out));
        redate(p, id, q4(came - out), !now.length);
      }
      averageAgain(at, costs);
      touched.push(id);
    }
    return touched;
  }

  /* ---- the money ---- */
  const noteOf = (p, supplier, more = '') =>
    `Delivery #${p.id}${supplier ? ' · ' + str(supplier, 40) : ''}${more}`;
  function takeBack(p, e) {
    const before = moneyPosition();
    if (e.move && e.closed_at)
      // that drawer is counted and closed, so its cash out stays where it is: the money is with the owner, not spent
      db.prepare("UPDATE shift_moves SET expense_id = NULL, cash_kind = 'safe', reason = ? WHERE id = ?").run(
        str(`${noteOf(p, p.supplier)} (removed)`, 100),
        e.move
      );
    else if (e.move) db.prepare('DELETE FROM shift_moves WHERE id = ?').run(e.move);
    db.prepare('DELETE FROM expenses WHERE id = ?').run(e.id);
    keepCounted(before, e.created_at);
  }

  // what was paid for it after a correction. want = null: it stays on account
  function repay(p, total, supplier, want, user) {
    const paid = roundMoney(sum(p.payments, (e) => e.amount)),
      parts = p.account && p.payments.length;
    if (!supplier && (parts ? total > paid : !want))
      throw new HttpError(400, messageText('Say which supplier you owe'));
    if (parts) {
      if (total < paid)
        throw new HttpError(
          400,
          messageText`${paid} is already paid on this delivery. Undo the payment first (Inventory → Bills to pay), then lower the total.`
        );
      const whole = total === paid;
      p.payments.forEach((e, i) =>
        db
          .prepare('UPDATE expenses SET note = ? WHERE id = ?')
          .run(noteOf(p, supplier, whole && i === p.payments.length - 1 ? ' (paid)' : ' (part paid)'), e.id)
      );
      db.prepare(
        "UPDATE purchases SET paid = ?, paid_at = CASE WHEN ? THEN COALESCE(paid_at, datetime('now')) END WHERE id = ?"
      ).run(whole ? 1 : 0, whole ? 1 : 0, p.id);
      return;
    }
    const [e] = p.payments,
      note = noteOf(p, supplier),
      reason = str(`Delivery #${p.id} · ${purchaseNames(p.id)}`, 100);
    db.prepare('UPDATE purchases SET paid = ?, paid_at = NULL WHERE id = ?').run(want ? 1 : 0, p.id);
    const stays = want && e && e.method === want.method && (e.paid_with || null) === (want.paid_with || null);
    if (stays && e.amount === total) {
      db.prepare('UPDATE expenses SET note = ? WHERE id = ?').run(note, e.id);
      if (e.move && !e.closed_at)
        db.prepare('UPDATE shift_moves SET reason = ? WHERE id = ?').run(reason, e.move);
      return;
    }
    if (e?.closed_at)
      throw new HttpError(
        400,
        messageText`This was paid from a drawer that is already counted and closed, so the total has to stay ${e.amount}. If it is wrong, remove the delivery and receive it again.`
      );
    const pay = want && total > 0 ? (stays ? want : moneyFrom(want.method, want.paid_with)) : null;
    if (e && (!pay || !stays)) takeBack(p, e);
    if (!pay) return;
    const before = moneyPosition();
    if (stays) {
      db.prepare('UPDATE expenses SET amount = ?, note = ? WHERE id = ?').run(total, note, e.id);
      if (e.move)
        db.prepare(
          "UPDATE shift_moves SET amount = ?, reason = ?, edited_name = ?, edited_at = datetime('now') WHERE id = ?"
        ).run(-total, reason, user.name, e.move);
      return keepCounted(before, e.created_at);
    }
    if (pay.method === 'drawer') {
      const s = currentShift();
      if (s && p.created_at < db.prepare('SELECT opened_at FROM shifts WHERE id = ?').get(s.id).opened_at)
        throw new HttpError(
          400,
          messageText(
            'Only a delivery recorded during the shift that is open now can be moved to the counter'
          )
        );
    }
    const eid = Number(
      db
        .prepare(
          `INSERT INTO expenses(date, category, amount, note, user_id, purchase_id, method, paid_with, recorded_name, created_at)
          VALUES (?,'Ingredients',?,?,?,?,?,?,?,?)`
        )
        .run(p.date, total, note, user.id, p.id, pay.method, pay.paid_with, user.name, p.created_at)
        .lastInsertRowid
    );
    if (pay.method === 'drawer') drawerOut(eid, total, reason, user);
    keepCounted(before, p.created_at);
  }

  /* ---- what is kept of it, and who is told ---- */
  const told = (p) => ({
    supplier: p.supplier,
    total: p.total_cost,
    account: !!p.account,
    lines: p.items.map((i) => ({ name: i.name, unit: i.unit, qty: i.base_qty, cost: i.total_cost })),
    payments: p.payments.map(({ amount, method, paid_with, shift_id }) => ({
      amount,
      method,
      paid_with,
      shift_id,
    })),
  });
  function keep(kind, p, now, user, reason = '') {
    db.prepare(
      'INSERT INTO delivery_changes(purchase_id, kind, date, supplier, was, now, reason, user_id, name) VALUES (?,?,?,?,?,?,?,?,?)'
    ).run(
      p.id,
      kind,
      p.date,
      p.supplier,
      JSON.stringify(told(p)),
      now ? JSON.stringify(told(now)) : '',
      reason,
      user.id,
      user.name
    );
  }
  const arLines = (items) =>
    items.map((i) => `• ${i.name}: ${arQ(i.base_qty, i.unit)} — ${arMoney(i.total_cost)}`).join('\n');
  const arFrom = (e) =>
    e.paid_with
      ? AR_METHOD[e.paid_with] || paymentNames()[e.paid_with] || e.paid_with
      : moneyFrom(e.method).name;
  function done(touched) {
    for (const id of touched) stockAlert(id);
    broadcast('menu');
    broadcast('expenses');
  }

  /* ---- the routes ---- */
  // everything the window needs, with what removing it would do to the stock and the money
  function deliveryDetails({ params }) {
    const p = read(params.id),
      out = new Map();
    for (const i of p.items) {
      const x = out.get(i.ingredient_id) || { id: i.ingredient_id, name: i.name, unit: i.unit, qty: 0 };
      x.qty = q4(x.qty + i.base_qty);
      out.set(i.ingredient_id, x);
    }
    for (const x of out.values()) {
      const g = ing(x.id),
        own = p.moves.filter((m) => m.ingredient_id === x.id);
      if (!own.length || own[0].untracked || !isStocked(g)) continue; // its stock never moved, or is not followed any more
      x.stock = g.stock;
      x.checked = !!checkedSince(position(p, x.id));
      x.after = x.checked ? g.stock : q4(g.stock - sum(own, (m) => m.change));
    }
    const check = db.prepare('SELECT 1 FROM money_checks WHERE kind = ? AND created_at >= ? LIMIT 1');
    return {
      id: p.id,
      version: p.version,
      date: p.date,
      created_at: p.created_at,
      supplier: p.supplier,
      note: p.note,
      total_cost: p.total_cost,
      account: !!p.account,
      owed: p.paid ? 0 : roundMoney(p.total_cost - sum(p.payments, (e) => e.amount)),
      lines: p.items.map((i) => ({ ingredient_id: i.ingredient_id, qty: i.base_qty, cost: i.total_cost })),
      stock: [...out.values()],
      payments: p.payments.map((e) => ({
        amount: e.amount,
        method: e.method,
        paid_with: e.paid_with,
        shift_id: e.shift_id,
        closed: !!e.closed_at,
        counted: !!check.get(e.method === 'bank' ? 'bank' : 'cash', e.created_at), // the owner counted that money since
      })),
    };
  }

  function removeDelivery({ params, body, user }) {
    const reason = str(body.reason, 200);
    const { p, touched } = tx(() => {
      const d = open({ params, body }),
        items = restock(d, []);
      keep('removed', d, null, user, reason);
      for (const e of d.payments) takeBack(d, e);
      db.prepare('DELETE FROM purchase_items WHERE purchase_id = ?').run(d.id);
      db.prepare('DELETE FROM purchases WHERE id = ?').run(d.id);
      return { p: d, touched: items };
    });
    const closed = p.payments.filter((e) => e.closed_at);
    waNotify(
      'important',
      `🗑 اتمسح توريد #${p.id}${p.supplier ? ' من ' + p.supplier : ''} (بتاريخ ${p.date})\n${arLines(p.items)}\nالإجمالي: ${arMoney(p.total_cost)}${
        p.payments.length
          ? `\nالفلوس اللي كانت متسجلة: ${p.payments.map((e) => `${arMoney(e.amount)} ${arFrom(e)}`).join('، ')}${closed.length ? ' (الدرج اتقفل، فالمبلغ محسوب إنه رجع لك)' : ''}`
          : '\nماكانش مدفوع، واتشال من حساب المورد'
      }${reason ? '\nالسبب: ' + reason : ''}\nبواسطة ${user.name} · ${waWhen()}`
    );
    done(touched);
    return { ok: true, id: p.id };
  }

  function correctDelivery({ params, body, user }) {
    const { p, now, touched } = tx(() => {
      const d = open({ params, body }),
        known = new Set(d.items.map((i) => i.ingredient_id));
      const typed = (Array.isArray(body.lines) ? body.lines : []).filter((l) => l && typeof l === 'object');
      if (!typed.length)
        throw new HttpError(
          400,
          messageText('A delivery needs at least one item. To take it all back, remove it.')
        );
      const lines = typed.map((l) => purchaseLine(l, known)),
        supplier = supplierName(body.supplier),
        total = roundMoney(sum(lines, (l) => l.cost));
      const items = restock(d, lines);
      db.prepare('DELETE FROM purchase_items WHERE purchase_id = ?').run(d.id);
      for (const l of lines)
        db.prepare(
          'INSERT INTO purchase_items(purchase_id, ingredient_id, purchase_unit, purchase_qty, size, base_qty, total_cost) VALUES (?,?,?,?,?,?,?)'
        ).run(d.id, l.g.id, l.unit, l.pq, l.size, l.baseQty, roundMoney(l.cost));
      db.prepare('UPDATE inventory_log SET ref = ? WHERE purchase_id = ?').run(
        `Purchase #${d.id}${supplier ? ' · ' + str(supplier, 40) : ''}`,
        d.id
      );
      db.prepare('UPDATE purchases SET supplier = ?, total_cost = ? WHERE id = ?').run(supplier, total, d.id);
      repay(
        d,
        total,
        supplier,
        body.on_account === true ? null : { method: body.pay_method, paid_with: body.paid_with || null },
        user
      );
      const after = read(d.id);
      if (after.version === d.version) throw new HttpError(400, messageText('Nothing was changed.'));
      keep('corrected', d, after, user);
      return { p: d, now: after, touched: items };
    });
    waNotify(
      'important',
      `✏️ اتعدل توريد #${p.id}${now.supplier ? ' من ' + now.supplier : ''} (بتاريخ ${p.date})\nكان:\n${arLines(p.items)}\nالإجمالي: ${arMoney(p.total_cost)}\nبقى:\n${arLines(now.items)}\nالإجمالي: ${arMoney(now.total_cost)}\nبواسطة ${user.name} · ${waWhen()}`
    );
    done(touched);
    return { ok: true, id: p.id, total: now.total_cost };
  }

  return { deliveryDetails, removeDelivery, correctDelivery };
};
