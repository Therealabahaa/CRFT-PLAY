'use strict';

const { schemaOf, invert, rowOf, writeRow, q } = require('./rows');

// The same bill, changed at the lounge with no internet and on the main copy meanwhile (part of merge.js).
//
// Both only added to it: it gets what both added. Otherwise one of the two stands as a whole: the one that finished the bill (paid, returned,
// cancelled), and the main copy's when both did. The other side's work on it is taken out completely (its payment, the stock it moved, the
// customer's points), so nothing counts twice. What only the other side had put on the bill becomes a bill of its own, still to be paid.
//
// again: what the lounge asked for, got no answer to, and did again itself, on a bill that somebody then went on with here. Those bills never get
// what both have (it would be there twice): one of the two stands.

// rows that are part of a bill, and go with it
const PARTS = new Set([
  'orders',
  'order_items',
  'order_payments',
  'inventory_log',
  'lot_sales',
  'credit_notes',
  'shift_tender_refunds',
  'staff_drinks',
  'play_sessions', // the clock that was stopped onto it (rooms.js)
  'play_segments',
]);
const MONEY = [
  'subtotal',
  'discount_type',
  'discount_value',
  'discount',
  'tax',
  'total',
  'service',
  'tip',
  'paid_total',
  'points_used',
  'customer_id',
  'account_id',
];
// 0 = still open, 1 = paid, 2 = given back or cancelled
const rank = (o) =>
  o.status === 'cancelled' || ['refunded', 'voided'].includes(o.payment_status)
    ? 2
    : o.payment_status === 'paid' || o.account_id
      ? 1
      : 0;
const name = (o) => '#' + String(o?.number ?? '').padStart(3, '0');
const keyOf = (o) => o.t + JSON.stringify(o.k);

// many changes of a row → one
function net(list) {
  const rows = new Map();
  for (const o of list) {
    const id = keyOf(o),
      p = rows.get(id);
    if (!p) rows.set(id, { ...o });
    else if (o.o === 'u') {
      p.b = { ...p.b, ...o.b };
      if (p.o === 'u') p.a = { ...o.a, ...p.a };
    } else if (o.o === 'd') {
      if (p.o === 'i') rows.delete(id);
      else rows.set(id, { t: o.t, o: 'd', k: o.k, a: { ...o.a, ...p.a } });
    } else rows.set(id, { t: o.t, o: 'u', k: o.k, a: p.a || {}, b: o.b });
  }
  return [...rows.values()];
}

function bills({
  db,
  ops,
  since,
  again = [],
  clocks = new Map(), // the same clock stopped in both places: the lounge's bill for it → the one here
  playLines = new Set(), // and the lounge's line for that time on it
  maps,
  remap,
  note,
  moveStock,
  nextNumber,
  recalc,
}) {
  const schema = schemaOf(db),
    main = net(since);
  const out = {
    ops,
    since,
    loungeWins: new Set(), // finished at the lounge, and nothing that matters changed here
    adjust: [], // amounts to put right: { lounge, t, k, col, n }
    lost: { lounge: [], main: [] }, // payments that do not count
    after: () => {},
  };
  // A bill is named by its number here; one made at the lounge with no internet is 'c' + its number there.
  const madeThere = new Set(ops.filter((o) => o.t === 'orders' && o.o === 'i').map((o) => o.k.id)),
    madeHere = new Set(main.filter((o) => o.t === 'orders' && o.o === 'i').map((o) => o.k.id));
  const twice = new Set(
      again.flatMap((o) => (o.t === 'orders' ? [o.k.id] : [o.k.order_id, o.a?.order_id, o.b?.order_id]))
    ),
    pair = new Map(); // a bill made in both places by the same request: its number there → here
  for (const o of ops)
    if (o.t === 'orders' && o.o === 'i' && o.b.client_ref)
      for (const m of again)
        if (m.t === 'orders' && m.o === 'i' && m.b.client_ref === o.b.client_ref) pair.set(o.k.id, m.k.id);
  const played = new Set(clocks.values());
  for (const [lounge, here] of clocks) {
    pair.set(lounge, here);
    twice.add(here);
    if (again.some((o) => o.t === 'orders' && o.o === 'i' && o.k.id === here)) continue;
    const at = since.findIndex((o) => o.t === 'orders' && o.o === 'i' && o.k.id === here);
    again = [
      ...again,
      since[at],
      since.find((o) => o.t === 'order_items' && o.o === 'i' && o.b.order_id === here),
    ].filter(Boolean);
  }
  const paired = new Set(pair.values());
  const nameOf = (id, lounge) =>
    !lounge ? id : pair.has(id) ? pair.get(id) : madeThere.has(id) ? 'c' + id : (maps.orders?.[id] ?? id);
  const billsOf = (o, lounge) => {
    if (o.t === 'orders') return [nameOf(o.k.id, lounge)];
    if (!PARTS.has(o.t)) return [];
    if (o.t === 'play_segments') {
      const sid = o.b?.session_id ?? o.a?.session_id ?? rowOf(db, o.t, o.k)?.session_id,
        s = (lounge ? ops : main).find((x) => x.t === 'play_sessions' && x.k.id === sid),
        bill = s ? (s.b?.order_id ?? s.a?.order_id) : rowOf(db, 'play_sessions', { id: sid })?.order_id;
      return bill ? [nameOf(bill, lounge)] : [];
    }
    if (o.t === 'play_sessions' && !o.a?.order_id && !o.b?.order_id) return [];
    const ids = [o.k.order_id, o.a?.order_id, o.b?.order_id].filter((v) => v !== null && v !== undefined);
    if (ids.length) return ids.map((v) => nameOf(v, lounge));
    const k = lounge ? remap(o.t, o.k) : o.k,
      moved =
        !lounge && o.o === 'u'
          ? null
          : main.find(
              (m) => m.t === o.t && m.o !== 'i' && m.a?.order_id && keyOf(m) === keyOf({ t: o.t, k })
            ),
      id = moved?.a.order_id ?? rowOf(db, o.t, k)?.order_id;
    return id === null || id === undefined ? [] : [id];
  };
  const byBill = (list, lounge) => {
    const map = new Map();
    for (const o of list)
      for (const id of new Set(billsOf(o, lounge))) map.set(id, [...(map.get(id) || []), o]);
    return map;
  };
  const loungeRows = byBill(ops, true),
    mainRows = byBill(main, false);
  // the bill, and what was split off it there
  const family = (id, list, lounge) => {
    const ids = new Set([id]);
    for (let n = 0; n !== ids.size; ) {
      n = ids.size;
      for (const o of list)
        if (o.t === 'orders' && o.o === 'i' && o.b.split_from && ids.has(nameOf(o.b.split_from, lounge)))
          ids.add(nameOf(o.k.id, lounge));
    }
    return ids;
  };
  const gone = new Set(),
    moved = [],
    extras = [];

  for (const [id, loungeOwn] of loungeRows) {
    if (typeof id === 'string' || (madeHere.has(id) && !paired.has(id)) || !mainRows.has(id)) continue;
    const now = rowOf(db, 'orders', { id });
    if (!now) continue;
    const orderOp = (list) => list.find((o) => o.t === 'orders' && o.o === 'u');
    const co = orderOp(loungeOwn),
      mo = orderOp(mainRows.get(id)),
      made =
        paired.has(id) && loungeOwn.find((o) => o.t === 'orders' && o.o === 'i' && pair.get(o.k.id) === id),
      first = again.find((o) => made && o.t === 'orders' && o.o === 'i' && o.k.id === id),
      base = made ? { ...first.b } : { ...now, ...mo?.a, ...(co ? remap('orders', co.a) : {}) },
      there = made ? { ...remap('orders', made.b), id } : { ...base, ...(co ? remap('orders', co.b) : {}) };
    const side = (map, list, lounge, order) => {
      const ids = family(id, list, lounge),
        rows = [...new Set([...ids].flatMap((x) => map.get(x) || []))],
        items = rows.filter((o) => o.t === 'order_items'),
        whole = rows.some(
          (o) =>
            o.t === 'inventory_log' && o.o === 'i' && o.b.reason === 'sale_reversal' && !o.b.order_item_id
        ),
        own = orderOp(map.get(id));
      return {
        lounge,
        ids,
        rows,
        order,
        whole,
        lines: new Set(items.filter((o) => o.o !== 'i').map((o) => JSON.stringify(o.k))),
        pays: rows.some((o) => o.t === 'order_payments'),
        rank: rank(order),
        heavy:
          rank(order) > rank(base) ||
          ids.size > 1 ||
          rows.some((o) => o.t !== 'orders') ||
          MONEY.some((c) => own && c in own.b),
      };
    };
    const C = side(loungeRows, ops, true, there),
      M = side(mainRows, main, false, now),
      // where both stood: with what was done twice already in it
      asked = again.filter((o) => billsOf(o, false).some((x) => M.ids.has(x))),
      known = asked.reduce(
        (o, x) => (x.t === 'orders' && x.o === 'u' && x.k.id === id ? { ...o, ...x.b } : o),
        base
      ),
      was = rank(known);
    if (!C.heavy || !M.heavy) {
      if (C.rank > was) out.loungeWins.add(id);
      continue;
    }
    const sameLines =
      (C.whole && (M.whole || M.lines.size)) ||
      (M.whole && C.lines.size) ||
      [...C.lines].some((l) => M.lines.has(l));
    const loser =
      M.rank > was ? C : C.rank > was || twice.has(id) ? M : sameLines || (C.pays && M.pays) ? C : null;
    if (!loser) continue;

    // --- what only the loser had on the bill ---
    const before = new Map(); // the lines both started from
    for (const x of M.ids)
      for (const l of db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(x)) before.set(l.id, l);
    for (const o of M.rows)
      if (o.t === 'order_items') {
        if (o.o === 'i') before.delete(o.k.id);
        else before.set(o.k.id, { ...(o.o === 'd' ? {} : rowOf(db, 'order_items', o.k)), ...o.a });
      }
    const theirs = new Map([...before].map(([x, l]) => [x, { l, bill: id }]));
    for (const o of loser.rows)
      if (o.t === 'order_items') {
        const x = o.o === 'i' ? 'new' + o.k.id : o.k.id;
        if (o.o === 'd') theirs.delete(x);
        else {
          const l = { ...theirs.get(x)?.l, ...o.b };
          theirs.set(x, { l, bill: nameOf(l.order_id, loser.lounge), added: o.o === 'i' });
        }
      }
    const dead = new Set(
      [...loser.ids].filter((x) => {
        const row =
          x === id
            ? loser.order
            : loser.rows.find((o) => o.t === 'orders' && o.o === 'i' && nameOf(o.k.id, loser.lounge) === x)?.b;
        return row?.status === 'cancelled';
      })
    );
    const kind = (l) => JSON.stringify([l.item_id, l.name, l.unit_price, l.size, l.options]),
      more = {};
    const both = new Map(before);
    for (const o of asked)
      if (o.t === 'order_items') {
        if (o.o === 'd') both.delete(o.k.id);
        else both.set(o.k.id, { ...both.get(o.k.id), ...o.b });
      }
    for (const l of both.values()) more[kind(l)] = (more[kind(l)] || 0) - l.qty;
    for (const { l, bill } of theirs.values())
      if (!dead.has(bill)) more[kind(l)] = (more[kind(l)] || 0) + l.qty;
    const lines = [];
    if (was === 0)
      for (const { l, bill, added } of theirs.values()) {
        const qty = Math.min(l.qty, more[kind(l)] || 0);
        if (!added || dead.has(bill) || !(qty > 0) || (loser.lounge && playLines.has(l.id))) continue;
        more[kind(l)] -= qty;
        const log = loser.rows.filter((o) => o.t === 'inventory_log' && o.o === 'i').map((o) => o.b),
          from = Math.max(
            0,
            ...log
              .filter((r) => r.reason === 'sale_reversal' && !r.order_item_id && r.order_id === l.order_id)
              .map((r) => r.id)
          ),
          used = new Map();
        for (const r of log) {
          if (r.order_item_id !== l.id || !(r.id > from) || !['sale', 'sale_reversal'].includes(r.reason))
            continue;
          const k = [r.ingredient_id, r.untracked, r.category].join('|'),
            u = used.get(k) || { ...r, change: 0 };
          u.change += r.change * (r.category === 'packing_once' ? 1 : qty / l.qty);
          used.set(k, u);
        }
        lines.push({ l: { ...l, qty }, used: [...used.values()] });
      }

    // --- its work comes out ---
    const adjust = (t, k, col, n) => n && out.adjust.push({ lounge: loser.lounge, t, k, col, n });
    const customer = (row, sign, lounge) => {
      if (!row?.customer_id || rank(row) !== 1 || row.payment_status !== 'paid') return;
      const put = (col, n) =>
        n && out.adjust.push({ lounge, t: 'customers', k: { id: row.customer_id }, col, n: sign * n });
      put('visits', 1);
      put('total_spent', row.paid_total || 0);
      put('points', (row.points_earned || 0) - (row.points_used || 0));
    };
    if (!made) {
      customer(base, 1, false);
      customer(loser.lounge && co ? { ...base, ...co.b } : loser.order, -1, loser.lounge);
    }
    for (const o of loser.rows) {
      const diff = (col) => (Number(o.b?.[col]) || 0) - (Number(o.a?.[col]) || 0);
      if (o.t === 'orders' && o.o === 'i') customer(o.b, -1, loser.lounge);
      if (o.t === 'inventory_log' && (o.o !== 'u' || 'change' in o.b)) {
        const row = { ...(o.o === 'u' ? rowOf(db, o.t, o.k) : {}), ...(o.a || {}), ...(o.b || {}) };
        if (!row.untracked) adjust('ingredients', { id: row.ingredient_id }, 'stock', -diff('change'));
      }
      if (o.t === 'lot_sales') adjust('stock_lots', { id: o.k.lot_id }, 'remaining', diff('qty'));
      if (o.t === 'order_payments' && o.o === 'i') out.lost[loser.lounge ? 'lounge' : 'main'].push(o);
    }
    if (loser.lounge) {
      for (const o of loser.rows) gone.add(o);
      for (const o of loser.rows) if (o.t === 'orders' && o.o === 'i') (maps.orders ??= {})[o.k.id] = id;
    } else {
      if (made) moved.push({ from: -id, to: made.k.id }); // the bill gets the number the lounge's has
      for (const x of loser.ids)
        if (x !== id || made)
          for (const [t, s] of Object.entries(schema))
            if (!PARTS.has(t) && s.cols.includes('order_id'))
              db.prepare(`UPDATE OR IGNORE ${q(t)} SET order_id = ? WHERE order_id = ?`).run(
                made ? -id : id,
                x
              );
      for (const o of invert(loser.rows)) if (o.o === 'i' || rowOf(db, o.t, o.k)) writeRow(db, o, schema);
    }
    if (lines.length) extras.push({ id, made: !loser.lounge && made, base, lines, lounge: loser.lounge });

    // --- what the owner must know ---
    const sum = (rows) =>
      rows.filter((o) => o.t === 'order_payments' && o.o === 'i').reduce((n, o) => n + o.b.amount, 0);
    const paid = sum(loser.rows) - sum(asked),
      amount = Number(paid.toFixed(3));
    if (paid > 0 && M.rank === 1 && C.rank === 1)
      note(
        'order' + id,
        `Order ${name(now)} was paid twice: once at the lounge with no internet, and once online. Only the online payment is counted. Check the ${amount} taken at the lounge.`,
        `الطلب ${name(now)} اتدفع مرتين: مرة في المحل من غير نت ومرة أونلاين. اتحسبت دفعة الأونلاين بس. راجع الـ ${amount} اللي اتاخدت في المحل.`
      );
    else if (paid > 0)
      note(
        'order' + id,
        `Order ${name(now)} was changed at the lounge with no internet and online at the same time. ${amount} taken ${loser.lounge ? 'at the lounge' : 'online'} is not counted. Check it.`,
        `الطلب ${name(now)} اتغير في المحل من غير نت وأونلاين في نفس الوقت. فيه ${amount} اتاخدت ${loser.lounge ? 'في المحل' : 'أونلاين'} ومش محسوبة. راجعه.`
      );
    else if (!lines.length && M.rank !== C.rank && !played.has(id))
      note(
        'order' + id,
        `Order ${name(now)} was changed at the lounge with no internet and online at the same time. What was done ${loser.lounge ? 'online' : 'at the lounge'} was kept. Check it.`,
        `الطلب ${name(now)} اتغير في المحل من غير نت وأونلاين في نفس الوقت. اتساب اللي اتعمل ${loser.lounge ? 'أونلاين' : 'في المحل'}. راجعه.`
      );
  }

  const newId = (t) => db.prepare(`SELECT COALESCE(MAX(id), 0) + 1 n FROM ${q(t)}`).get().n;
  out.ops = ops.filter((o) => !gone.has(o));
  const lostHere = new Set(out.lost.main.map((o) => o.k.id));
  out.since = since.filter((o) => o.t !== 'order_payments' || !lostHere.has(o.k.id));
  // the bills of their own, once everything else is in
  out.after = () => {
    for (const { from, to } of moved)
      for (const [t, s] of Object.entries(schema))
        if (s.cols.includes('order_id'))
          db.prepare(`UPDATE OR IGNORE ${q(t)} SET order_id = ? WHERE order_id = ?`).run(
            maps.orders?.[to] ?? to,
            from
          );
    for (const x of extras) {
      const own = (row, t) => (x.lounge ? remap(t, row) : row),
        id = newId('orders'),
        number = nextNumber(x.base);
      const b = {
        ...x.base,
        id,
        number,
        token: require('node:crypto').randomBytes(8).toString('hex'),
        split_from: x.made ? maps.orders?.[x.made.k.id] : x.id,
        client_ref: null,
        invoice_ref: '',
        discount_type: 'amount',
        discount_value: 0,
        discount: 0,
        loyalty_discount: 0,
        points_used: 0,
        paid_total: 0,
        tip: 0,
        pay_parts: 0,
        tab_full: null,
        edit_log: '',
      };
      writeRow(db, { t: 'orders', o: 'i', k: { id }, b }, schema);
      for (const { l, used } of x.lines) {
        const line = newId('order_items');
        writeRow(
          db,
          {
            t: 'order_items',
            o: 'i',
            k: { id: line },
            b: { ...own(l, 'order_items'), id: line, order_id: id },
          },
          schema
        );
        for (const r of used)
          moveStock({
            ingredient_id: own(r, 'inventory_log').ingredient_id,
            change: r.change,
            type: 'sale',
            category: r.category,
            order_id: id,
            order_item_id: line,
            user_id: own(r, 'inventory_log').user_id,
            unit_cost: r.unit_cost,
            untracked: !!r.untracked,
            ref: `Order ${name({ number })} · ${l.name}`,
          });
      }
      recalc(id);
      note(
        'extra' + x.id,
        `More was added to order ${name(x.base)} ${x.lounge ? 'at the lounge with no internet' : 'online'} while it was being closed in the other place. It is now a separate bill, ${name({ number })}, not paid yet.`,
        `اتضاف على الطلب ${name(x.base)} حاجات ${x.lounge ? 'في المحل من غير نت' : 'أونلاين'} وهو بيتقفل في المكان التاني. بقت فاتورة لوحدها ${name({ number })} ولسه ما اتدفعتش.`
      );
    }
  };
  return out;
}

module.exports = Object.assign(bills, { net });
