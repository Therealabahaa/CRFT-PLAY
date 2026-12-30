'use strict';

const { schemaOf, invert, same, into, q, prepared, rowOf, writeRow } = require('./rows');
const bills = require('./bills');
const rooms = require('./rooms');

// The lounge sold with no internet, and meanwhile the main copy may have sold too (a tablet on mobile data, orders from the online menu). Bring the
// lounge's rows (rows.js diff) into the main copy:
//   - what was added at the lounge is added here; a number already taken here changes, and with it everything that points at it;
//   - amounts that both sides move (stock, points) are added up, never overwritten;
//   - anything else changed at the lounge is changed here, unless it was changed here too: then the main copy's stays and the owner is told;
//   - a room's clock both sides worked on is brought in as a whole (rooms.js), and so is a bill (bills.js).

// amounts that are moved, not set
const AMOUNTS = {
  ingredients: ['stock'],
  stock_lots: ['remaining'],
  lot_sales: ['qty'],
  customers: ['points', 'visits', 'total_spent'],
};
const DIGITS = { customers: 2 };
// which table a column that holds another row's number points at (declared foreign keys are read from the database)
const POINTS = {
  ingredient_id: 'ingredients',
  component_id: 'ingredients',
  prepared_id: 'ingredients',
  item_id: 'items',
  product_id: 'items',
  user_id: 'users',
  cashier_id: 'users',
  created_by: 'users',
  edited_by: 'users',
  closed_by: 'users',
  refunded_by: 'users',
  updated_by: 'users',
  handled_by: 'users',
  opened_by: 'users',
  discount_by: 'users',
  paid_by: 'users',
  seen_by: 'users',
  customer_id: 'customers',
  account_id: 'accounts',
  purchase_id: 'purchases',
  expense_id: 'expenses',
  bill_id: 'expense_bills',
  table_id: 'cafe_tables',
  count_id: 'stock_counts',
  payroll_item_id: 'payroll_items',
  custom_role_id: 'custom_roles',
  order_id: 'orders',
  split_from: 'orders',
  visit_id: 'orders',
  orders_before: 'orders',
  order_item_id: 'order_items',
  shift_id: 'shifts',
  lot_id: 'stock_lots',
  session_id: 'play_sessions',
  package_id: 'play_packages',
  reservation_id: 'reservations',
  last_log: 'inventory_log',
};
const POINTS_IN = {
  ingredients: { category_id: 'ing_categories' },
  items: { category_id: 'categories' },
  expense_bills: { rule_id: 'monthly_expenses' },
  staff_drinks: { rule_id: 'staff_drink_rules' },
};
// changed on both sides without it meaning anything to anyone
const QUIET = new Set(['alert_state', 'bring_alert', 'edit_log']);
const PAID = ['paid', 'refunded', 'voided'];

// since: [{ lost, ops }] what the main copy wrote after the lounge went offline (what the lounge could not know). lost = the lounge asked for it, got
// no answer and did it again itself: it is undone here, unless somebody went on with the same bill here (bills.js then picks one of the two).
module.exports = function merge({
  db,
  ops,
  since: written = [],
  maps = {},
  recalc,
  moveStock,
  nextNumber,
  stopRoom, // (session, at): a clock stops and its time goes on the room's bill
  plain = false, // without rooms.js and bills.js
}) {
  const schema = schemaOf(db),
    notes = [],
    told = new Set(),
    refresh = new Set();
  const note = (key, en, ar) => {
    if (told.has(key)) return;
    told.add(key);
    notes.push({ en, ar });
  };
  const targets = {};
  function target(t, col) {
    const known = (targets[t] ??= Object.fromEntries(
      db
        .prepare(`PRAGMA foreign_key_list(${q(t)})`)
        .all()
        .map((f) => [f.from, f.table])
    ));
    return known[col] || POINTS_IN[t]?.[col] || POINTS[col] || null;
  }
  const mapped = (t, id) => maps[t]?.[id] ?? id;
  const remap = (t, row) =>
    Object.fromEntries(
      Object.entries(row).map(([c, v]) => {
        const to = v === null || v === undefined || v === '' ? null : target(t, c);
        if (!to || !maps[to]) return [c, v];
        const id = mapped(to, v);
        return [c, typeof v === 'string' ? String(id) : id];
      })
    );
  const ownKey = (t, k) =>
    schema[t].one && !target(t, schema[t].one) ? { [schema[t].one]: mapped(t, k[schema[t].one]) } : k;
  const label = (o) => {
    const names = {
      items: ['a menu item', 'صنف في المنيو'],
      ingredients: ['a stock item', 'صنف في المخزون'],
      settings: ['a setting', 'إعداد'],
      users: ['a staff account', 'حساب موظف'],
      customers: ['a customer', 'عميل'],
      shifts: ['a shift', 'وردية'],
      expenses: ['an expense', 'مصروف'],
      suppliers: ['a supplier', 'مورد'],
      accounts: ['a tab', 'حساب آجل'],
      cafe_tables: ['a room', 'أوضة'],
      play_packages: ['a package', 'باقة'],
      play_sessions: ['the clock of a room', 'وقت أوضة'],
      play_segments: ['the clock of a room', 'وقت أوضة'],
      reservations: ['a booking', 'حجز'],
      booking_requests: ['an online booking request', 'طلب حجز أونلاين'],
    }[o.t] || ['something', 'حاجة'];
    const row = rowOf(db, o.t, o.k) || {},
      name =
        row.name || row.customer_name || (o.t === 'settings' ? o.k.key : row.id ? '#' + row.id : '');
    return { en: `${names[0]}${name ? ` (${name})` : ''}`, ar: `${names[1]}${name ? ` (${name})` : ''}` };
  };

  let both = null; // what bills.js found
  function changeOrder(o) {
    const now = rowOf(db, 'orders', o.k);
    if (!now) return;
    refresh.add(o.k.id);
    const wins = both?.loungeWins.has(o.k.id),
      b = Object.entries(o.b).filter(
        ([c, v]) => wins || same(now[c] ?? null, o.a[c] ?? null) || same(now[c] ?? null, v)
      );
    if (b.length) writeRow(db, { ...o, b: remap('orders', Object.fromEntries(b)) }, schema);
  }

  const moves = new Map(); // amounts bills.js puts right: 'table{key}column' → { t, k, col, n }
  const extra = (t, k, col) => {
    const at = t + JSON.stringify(k) + col,
      n = moves.get(at)?.n || 0;
    moves.delete(at);
    return n;
  };
  const offsets = {}; // how far each stock item here stands from what the lounge had, for the balance written on each movement
  function change(o) {
    if (o.t === 'orders') return changeOrder(o);
    const now = rowOf(db, o.t, o.k);
    if (!now) return;
    const amounts = AMOUNTS[o.t] || [],
      came = o.t === 'reservations' && o.b.status === 'arrived' ? ['status', 'session_id'] : [], // they are in the room
      b = {};
    for (const [c, v] of Object.entries(o.b)) {
      const old = o.a[c] ?? null;
      if (amounts.includes(c)) {
        const digits = DIGITS[o.t] ?? 4;
        let sum = Number(
          ((Number(now[c]) || 0) + (Number(v) || 0) - (Number(old) || 0) + extra(o.t, o.k, c)).toFixed(digits)
        );
        if (o.t === 'customers') sum = Math.max(0, sum);
        if (o.t === 'ingredients' && c === 'stock')
          offsets[o.k.id] = (Number(now[c]) || 0) - (Number(old) || 0);
        b[c] = sum;
      } else if (same(now[c] ?? null, old) || same(now[c] ?? null, v) || came.includes(c)) b[c] = v;
      else if (!QUIET.has(c)) {
        const l = label(o);
        note(
          o.t + JSON.stringify(o.k),
          `${l.en[0].toUpperCase()}${l.en.slice(1)} was changed at the lounge with no internet and online at the same time. The online change was kept.`,
          `${l.ar} اتغير في المحل من غير نت وأونلاين في نفس الوقت. اتساب التغيير الأونلاين.`
        );
      }
    }
    if (Object.keys(b).length) writeRow(db, { ...o, b: remap(o.t, b) }, schema);
  }
  function remove(o) {
    const now = rowOf(db, o.t, o.k);
    if (!now) return;
    const amounts = AMOUNTS[o.t] || [],
      used =
        o.t === 'cafe_tables' &&
        ['play_sessions', 'reservations', 'booking_requests', 'orders'].some((t) =>
          prepared(db, `SELECT 1 FROM ${q(t)} WHERE table_id = ?`).get(o.k.id)
        ),
      changed =
        used ||
        Object.keys(o.a).some(
        (c) =>
          !amounts.includes(c) &&
          !QUIET.has(c) &&
          c in now &&
          !same(
            now[c] instanceof Uint8Array ? { $b: Buffer.from(now[c]).toString('base64') } : now[c],
            o.a[c]
          )
      );
    if (changed && o.t !== 'order_payments') {
      const l = label(o);
      note(
        o.t + JSON.stringify(o.k),
        `${l.en[0].toUpperCase()}${l.en.slice(1)} was removed at the lounge with no internet, but it was changed online, so it was kept.`,
        `${l.ar} اتمسح في المحل من غير نت، بس اتغير أونلاين، فاتساب.`
      );
      return;
    }
    writeRow(db, o, schema);
  }

  // Money that reached a shift after it was counted: what the shift should hold moves with it.
  const money = (list, shift) => {
    const by = { cash: 0, card: 0, other: 0 };
    for (const o of list) {
      if (o.o === 'u' || (o.t !== 'order_payments' && o.t !== 'shift_moves')) continue;
      const row = o.b || o.a;
      if (row.shift_id !== shift) continue;
      const kind =
        o.t === 'shift_moves' || row.method === 'cash' ? 'cash' : row.method === 'card' ? 'card' : 'other';
      by[kind] += (o.o === 'i' ? 1 : -1) * ((Number(row.amount) || 0) + (Number(row.tip) || 0));
    }
    return by;
  };
  function lateMoney(id, by, quiet = false) {
    const row = rowOf(db, 'shifts', { id }),
      total = by.cash + by.card + by.other;
    if (!row?.closed_at || Math.abs(total) < 0.005) return;
    const two = (n) => Number(n.toFixed(3)),
      next = {},
      move = (expected, counted, difference, amount) => {
        if (row[expected] === null || row[expected] === undefined) return;
        next[expected] = two(row[expected] + amount);
        if (row[counted] !== null) next[difference] = two(row[counted] - next[expected]);
      };
    move('expected_cash', 'counted_cash', 'difference', by.cash);
    move('expected_card', 'counted_card', 'card_difference', by.card);
    move('expected_other', 'counted_other', 'other_difference', by.other);
    move('expected_online', 'counted_online', 'online_difference', by.card + by.other);
    if (Object.keys(next).length) writeRow(db, { t: 'shifts', o: 'u', k: { id }, b: next }, schema);
    if (quiet) return;
    note(
      'shift' + id,
      `Shift #${id} was ended while something was still being sold in the other place (${two(total)}). That money was added to what the shift should have.`,
      `الوردية #${id} اتقفلت وكان لسه في بيع في المكان التاني (${two(total)}). الفلوس دي اتضافت على المفروض يكون في الوردية.`
    );
  }

  function run(list, exact = false) {
    // 1. the numbers of what is added
    // one drawer: the shift that is open here is everyone's. A drawer for each cashier: only the same person's shift is the same one
    const each =
      rowOf(db, 'settings', { key: 'cashier_shifts' })?.value === '1' ||
      list.some((o) => o.t === 'settings' && o.k.key === 'cashier_shifts' && o.b?.value === '1');
    const open = db.prepare('SELECT id, user_id FROM shifts WHERE closed_at IS NULL ORDER BY id').all();
    const openOf = (user) => open.find((s) => !each || s.user_id === user)?.id;
    const closing = new Set(
      list.filter((o) => o.t === 'shifts' && o.o === 'u' && o.b.closed_at).map((o) => o.k.id)
    );
    const added = list.filter((o) => o.o === 'i'),
      skip = new Set(),
      next = {};
    for (const o of added) {
      const one = schema[o.t]?.one;
      if (!one || target(o.t, one)) continue; // keyed by another row: it follows that row's number
      if (exact && !rowOf(db, o.t, o.k)) continue; // put back as it was
      const ids = (maps[o.t] ??= {}),
        id = o.k[one];
      const same = !exact && o.t === 'shifts' && !o.b.closed_at && openOf(mapped('users', o.b.user_id));
      if (same && !closing.has(same)) {
        ids[id] = same; // one drawer, one open shift: the lounge's joins the one that is open here
        skip.add(o);
        continue;
      }
      const twin = twinOf(o);
      if (twin !== undefined) {
        ids[id] = twin;
        skip.add(o);
        continue;
      }
      next[o.t] ??= db.prepare(`SELECT COALESCE(MAX(${q(one)}), 0) n FROM ${q(o.t)}`).get().n;
      ids[id] = id > next[o.t] ? id : next[o.t] + 1;
      next[o.t] = ids[id];
    }
    // the shift the lounge sold on was ended here meanwhile: its sales go to the one that is open now
    const late = new Set(); // ended here, and nothing else is open: they still belong to it
    for (const o of exact ? [] : added) {
      const shift = o.b.shift_id;
      if (!shift || maps.shifts?.[shift]) continue;
      const row = rowOf(db, 'shifts', { id: shift });
      if (!row?.closed_at) continue;
      const now = openOf(row.user_id);
      if (now) (maps.shifts ??= {})[shift] = now;
      else late.add(shift);
    }
    for (const m of both?.adjust || []) {
      const k = m.lounge ? ownKey(m.t, remap(m.t, m.k)) : m.k,
        at = m.t + JSON.stringify(k) + m.col;
      moves.set(at, { t: m.t, k, col: m.col, n: (moves.get(at)?.n || 0) + m.n });
    }
    const ended = [...closing].filter((id) => rowOf(db, 'shifts', { id })?.closed_at === null);
    // 2. what changed and went, then what was added (stock first moves, so each movement can carry the right balance)
    for (const o of list) if (o.o === 'u') change({ ...o, k: ownKey(o.t, remap(o.t, o.k)) });
    for (const o of list) if (o.o === 'd') remove({ ...o, k: ownKey(o.t, remap(o.t, o.k)) });
    for (const o of added) {
      if (skip.has(o)) continue;
      const one = schema[o.t]?.one,
        b = remap(o.t, o.b);
      if (one && !target(o.t, one)) b[one] = mapped(o.t, o.k[one]);
      if (o.t === 'inventory_log' && typeof b.balance_after === 'number' && offsets[o.b.ingredient_id])
        b.balance_after = Number((b.balance_after + offsets[o.b.ingredient_id]).toFixed(4));
      if (!exact && o.t === 'orders' && !b.invoice_ref)
        b.invoice_ref = `INV-${String(o.k.id).padStart(6, '0')}-P`; // the number on the receipt the customer has
      if (o.t === 'order_items' && !maps.orders?.[o.b.order_id]) refresh.add(b.order_id); // more on a bill that was already open
      const key = Object.fromEntries(Object.keys(o.k).map((c) => [c, b[c]]));
      const there = rowOf(db, o.t, key);
      if (there) {
        const a = Object.fromEntries((AMOUNTS[o.t] || []).map((c) => [c, 0]));
        if (Object.keys(a).length)
          change({ t: o.t, o: 'u', k: key, a, b: Object.fromEntries(Object.keys(a).map((c) => [c, b[c]])) });
        else
          change({
            t: o.t,
            o: 'u',
            k: key,
            a: {},
            b: Object.fromEntries(Object.entries(b).filter(([c]) => !(c in key))),
          });
        continue;
      }
      try {
        writeRow(db, { t: o.t, o: 'i', k: key, b }, schema);
      } catch (e) {
        if (!/UNIQUE/i.test(e.message)) throw e;
        if (o.t === 'orders') {
          writeRow(db, { t: o.t, o: 'i', k: key, b: { ...b, client_ref: null } }, schema); // a sale is never left out
          continue;
        }
        note(
          o.t + JSON.stringify(o.k),
          `Something added at the lounge with no internet was already there online (${b.name || o.t}). The online one was kept.`,
          `حاجة اتضافت في المحل من غير نت كانت موجودة أونلاين (${b.name || o.t}). اتساب بتاع الأونلاين.`
        );
      }
    }
    if (exact) return;
    for (const { t, k, col, n } of moves.values()) {
      const row = rowOf(db, t, k);
      if (!row) continue;
      const sum = Number(((Number(row[col]) || 0) + n).toFixed(DIGITS[t] ?? 4));
      writeRow(db, { t, o: 'u', k, b: { [col]: t === 'customers' ? Math.max(0, sum) : sum } }, schema);
    }
    moves.clear();
    for (const id of ended) lateMoney(id, money(both.since, id));
    for (const id of late) lateMoney(id, money(list, id));
    // a payment that does not count any more was in what its shift should have, if the shift was counted there
    const minus = (rows, id) =>
      lateMoney(id, Object.fromEntries(Object.entries(money(rows, id)).map(([c, n]) => [c, -n])), true);
    const closedThere = new Map(
      list
        .filter((o) => o.t === 'shifts' && o.b?.closed_at && (o.o === 'i' || ended.includes(o.k.id)))
        .map((o) => [mapped('shifts', o.k.id), o.k.id])
    );
    for (const id of new Set(both.lost.lounge.map((o) => o.b.shift_id)))
      if ([...closedThere.values()].includes(id))
        minus(
          both.lost.lounge.map((o) => ({ ...o, b: { ...o.b, shift_id: mapped('shifts', o.b.shift_id) } })),
          mapped('shifts', id)
        );
    for (const id of new Set(both.lost.main.map((o) => o.b.shift_id)))
      if (!closedThere.has(id)) minus(both.lost.main, id);
  }
  // the same thing added on both sides under a name that can only be there once
  function twinOf(o) {
    for (const ix of db.prepare(`PRAGMA index_list(${q(o.t)})`).all()) {
      if (!ix.unique || ix.partial || ix.origin === 'pk') continue;
      const cols = db
        .prepare(`PRAGMA index_info(${q(ix.name)})`)
        .all()
        .map((c) => c.name);
      if (cols.some((c) => !c || o.b[c] === null || o.b[c] === undefined)) continue;
      const row = prepared(
        db,
        `SELECT ${q(schema[o.t].one)} id FROM ${q(o.t)} WHERE ${cols.map((c) => `${q(c)} = ?`).join(' AND ')}`
      ).get(...cols.map((c) => into(remap(o.t, { [c]: o.b[c] })[c])));
      if (row) return row.id;
    }
  }

  // the bills, and the rooms' clocks
  const billsIn = (list) =>
    list.flatMap((o) => {
      if (o.t === 'orders') return [o.k.id];
      const ids = [o.k.order_id, o.a?.order_id, o.b?.order_id].filter(Boolean);
      if (o.t === 'play_sessions') ids.push('clock' + o.k.id);
      if (o.t === 'play_segments')
        ids.push('clock' + (o.b?.session_id ?? o.a?.session_id ?? rowOf(db, o.t, o.k)?.session_id));
      return ids;
    });
  const tighten = rooms.loosen(db);
  const undo = [],
    again = []; // done twice, and both stay for bills.js
  written.forEach((w, n) => {
    if (!w.lost) return;
    const ids = new Set(billsIn(w.ops)),
      later = written.slice(n + 1).some((x) => !x.lost && billsIn(x.ops).some((id) => ids.has(id)));
    if (later && !plain) again.push(w);
    else undo.unshift(...invert(w.ops));
  });
  const since = written.filter((w) => !w.lost || again.includes(w)).flatMap((w) => w.ops);
  if (undo.length) {
    const kept = structuredClone(maps);
    for (const t of Object.keys(maps)) delete maps[t]; // these are the main copy's own rows
    run(undo, true);
    for (const t of Object.keys(maps)) delete maps[t]; // nothing in the lounge's rows points at what was undone
    Object.assign(maps, kept);
    for (const k of Object.keys(offsets)) delete offsets[k];
  }
  const clocks = rooms({ db, ops, since, again: again.flatMap((w) => w.ops), maps, note, stopRoom, plain });
  both = plain
    ? { ops, since, loungeWins: new Set(), adjust: [], lost: { lounge: [], main: [] }, after() {} }
    : bills({
        db,
        ops: clocks.ops,
        since: clocks.since,
        again: again.flatMap((w) => w.ops),
        clocks: clocks.pairs,
        playLines: clocks.playLines,
        maps,
        remap,
        note,
        moveStock,
        nextNumber,
        recalc,
      });
  run(both.ops);
  for (const id of refresh) {
    const row = rowOf(db, 'orders', { id });
    if (row && !PAID.includes(row.payment_status) && row.status !== 'cancelled') recalc(id);
  }
  both.after();
  clocks.after();
  tighten();
  return { notes, maps };
};
