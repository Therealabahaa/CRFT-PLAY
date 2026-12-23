'use strict';

/* The first time crft Play 2 opens on a PC that had crft Play 1, it brings everything over from the old file (cyber.db): people and their passwords, rooms,
   packages, products and stock with its history, customers and what they owe, reservations, shifts, bills, payments and expenses.
   The old file is copied and only the copy is read, so going back to version 1 finds it exactly as it was. All of it comes over, or none of it. */
module.exports = function importOldPlay({ db, tx, DATA_DIR, logError, roundMoney, q4, KINDS }) {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), { DatabaseSync } = require('node:sqlite');
  const file = path.join(DATA_DIR, 'cyber.db');
  const count = t => db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
  if (process.env.KUR_PLAIN || !fs.existsSync(file) || db.prepare("SELECT 1 FROM settings WHERE key = 'old_play'").get()) return null;
  if (count('orders') || count('items') || count('cafe_tables') || count('users') > 1) return null; // already in use: never mixed into it
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crft-play-import-'));
  let old = null;
  try {
    for (const end of ['', '-wal']) if (fs.existsSync(file + end)) fs.copyFileSync(file + end, path.join(dir, 'cyber.db' + end));
    old = new DatabaseSync(path.join(dir, 'cyber.db'));
    const done = tx(() => bring(old));
    return done;
  } catch (e) {
    logError('bringing over the data of crft Play 1', e);
    db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('old_play_failed', '1')").run(); // the owner is told at sign-in; it is tried again at the next start, while this file is still empty
    return { error: e.message };
  } finally {
    try { old?.close(); fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a leftover copy in the temp folder */ }
  }

  function bring(old) {
    const tables = new Set(old.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(t => t.name));
    const all = (t, order = 'id') => (tables.has(t) ? old.prepare(`SELECT * FROM ${t} ORDER BY ${order}`).all() : []);
    const at = ms => (ms ? new Date(Number(ms)).toISOString().slice(0, 19).replace('T', ' ') : null);
    const day = ms => new Date(Number(ms)).toLocaleDateString('sv');
    const add = (table, row) => { const k = Object.keys(row); return Number(db.prepare(`INSERT INTO ${table}(${k.join(', ')}) VALUES (${k.map(() => '?').join(', ')})`).run(...k.map(x => row[x] ?? null)).lastInsertRowid); };
    const unique = () => { const seen = new Set(); return name => { let n = String(name || '').trim() || '—', i = 2; while (seen.has(n.toLowerCase())) n = `${String(name).trim()} (${i++})`; seen.add(n.toLowerCase()); return n; }; };
    const token = () => crypto.randomBytes(8).toString('hex');
    const s = Object.fromEntries(all('settings', 'key').map(r => [r.key, r.value ?? ''])), ar = s.language !== 'en', say = (en, arabic) => (ar ? arabic : en);

    // people: the same passwords (both apps hash them the same way; the till keeps the first half of it)
    const users = all('users');
    if (!users.some(u => u.role === 'owner' && u.active)) throw new Error('the old file has no owner account');
    db.exec('DELETE FROM sessions; DELETE FROM users');
    for (const u of users) {
      const [salt, hash = ''] = String(u.password_hash).split(':');
      add('users', { id: u.id, name: u.name || u.username, role: { owner: 'owner', manager: 'admin' }[u.role] || 'cashier', pin_hash: hash.slice(0, 64), salt, active: u.active });
    }
    const user = id => (users.some(u => u.id === id) ? id : null);

    const set = (k, v) => db.prepare('INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
    if (s.shop_name) set('cafe_name', s.shop_name.slice(0, 60));
    set('language', ar ? 'ar' : 'en');
    if (s.currency) set('currency', s.currency);
    for (const [from, to] of [['round_to', 'play_round_to'], ['min_minutes', 'play_min_minutes'], ['grace_minutes', 'play_grace_minutes'], ['online_booking', 'online_booking'], ['receipt_footer', 'receipt_footer'], ['fee_card', 'card_fee'], ['fee_online', 'other_fee'], ['max_discount_pct', 'max_discount']])
      if (s[from]) set(to, s[from]);
    if (/^data:image\/png;base64,/.test(s.receipt_logo || '') && s.receipt_logo.length <= 400000) set('receipt_logo', s.receipt_logo);
    if (s.pay_credit === '0') set('tabs_on', '0');
    const method = m => (m === 'cash' || m === 'card' ? m : 'other');
    db.prepare("INSERT OR IGNORE INTO payment_methods(id, name, active) VALUES ('card', 'Card', ?)").run(s.pay_card === '0' ? 0 : 1);
    db.prepare("INSERT OR IGNORE INTO payment_methods(id, name, active) VALUES ('other', ?, ?)").run(say('InstaPay / wallet', 'إنستاباي / محفظة'), s.pay_online === '0' ? 0 : 1);

    // rooms (a room's old price for 3+ controllers was already the same as its price) and packages
    const roomName = unique(), consoles = all('consoles', 'deleted, sort, id'), roomOf = new Map();
    for (const c of consoles) {
      const name = roomName(c.name);
      add('cafe_tables', { id: c.id, name: name.slice(0, 40), seats: c.controllers || 2, active: c.deleted ? 0 : 1, kind: KINDS.includes(c.type) ? c.type : 'other', rate: c.rate_single, status: c.status === 'maintenance' ? 'maintenance' : 'active', notes: c.notes || '', sort: c.sort });
      roomOf.set(c.id, name);
    }
    for (const p of all('packages')) add('play_packages', { id: p.id, name: p.name.slice(0, 40), kind: KINDS.includes(p.console_type) ? p.console_type : '', minutes: p.minutes, price: p.price, active: p.active });

    // products and stock
    const cats = new Map(), catOf = name => { const n = String(name || '').trim(); if (!n) return null; if (!cats.has(n)) cats.set(n, add('categories', { name: n, sort: cats.size })); return cats.get(n); };
    const products = all('products'), stock = all('stock_items'), moves = all('stock_moves', 'created_at, id');
    const hand = new Map(); for (const m of moves) hand.set(m.stock_item_id, q4((hand.get(m.stock_item_id) || 0) + m.qty));
    const itemName = unique(), ingName = unique(), shelf = new Map(products.filter(p => p.stock_item_id && (p.kind || 'ready') === 'ready').map(p => [p.stock_item_id, p.id]));
    for (const p of products) add('items', { id: p.id, category_id: catOf(p.category), name: itemName(p.name), price: p.sell_price, active: p.active });
    for (const g of stock) add('ingredients', { id: g.id, name: ingName(g.name), unit: g.unit, stock: hand.get(g.id) || 0, min_stock: g.min_level, cost: g.cost, purchase_unit: g.pack_name || (g.pack_size > 1 ? 'Pack' : 'Piece'), purchase_size: g.pack_size || 1, active: g.is_active, is_prepared: g.is_prepared, batch_yield: g.batch_yield, alert_state: g.alert_state || '', product_id: shelf.get(g.id) ?? null });
    const uses = new Map(products.map(p => [p.id, (p.kind || 'ready') === 'ready' && p.stock_item_id ? [[p.stock_item_id, 1]] : []]));
    for (const l of all('recipe_lines')) if (products.find(p => p.id === l.product_id)?.kind === 'made') uses.get(l.product_id).push([l.stock_item_id, l.qty]);
    for (const [id, lines] of uses) if (lines.length) {
      const sum = new Map(); for (const [g, q] of lines) sum.set(g, q4((sum.get(g) || 0) + q));
      for (const [g, q] of sum) add('recipes', { item_id: id, ingredient_id: g, qty: q });
      db.prepare("UPDATE items SET inventory_mode = 'recipe' WHERE id = ?").run(id);
    }
    for (const b of all('batch_components')) db.prepare('INSERT OR IGNORE INTO batch_components(prepared_id, component_id, qty) VALUES (?,?,?)').run(b.prepared_id, b.component_id, b.qty);
    for (const p of all('purchases')) add('purchases', { id: p.id, supplier: p.supplier, date: day(p.created_at), note: p.note, total_cost: p.total_cost, user_id: user(p.user_id), created_at: at(p.created_at), paid: p.paid, paid_at: at(p.paid_at) });
    for (const l of all('purchase_lines')) add('purchase_items', { purchase_id: l.purchase_id, ingredient_id: l.stock_item_id, purchase_unit: l.pack_name, purchase_qty: l.packs, size: l.pack_size, base_qty: l.base_qty, total_cost: l.total_cost });

    // customers, their open debts further down
    const customers = all('customers'), customer = id => (customers.some(c => c.id === id) ? id : null);
    for (const c of customers) add('customers', { id: c.id, name: c.name, phone: c.phone || '', notes: c.notes || '', created_at: at(c.created_at) });

    for (const h of all('shifts')) add('shifts', { id: h.id, user_id: user(h.user_id) ?? users[0].id, opened_at: at(h.opened_at), opening_cash: h.opening_cash, closed_at: at(h.closed_at), closed_by: user(h.closed_by), note: h.notes || '',
      expected_cash: h.expected_cash, counted_cash: h.counted_cash, difference: h.difference, expected_card: h.expected_card, counted_card: h.counted_card, card_difference: h.card_difference,
      expected_other: h.expected_online, counted_other: h.counted_online, other_difference: h.online_difference });
    const shifts = new Set(all('shifts').map(h => h.id)), shift = id => (shifts.has(id) ? id : null);

    // bills: what was paid for each, in the shift that took the money. What was left unpaid is on the customer's tab.
    const sessions = all('sessions'), sessionOf = new Map(sessions.map(x => [x.id, x])), segs = all('session_segments'), items = Map.groupBy(all('invoice_items'), i => i.invoice_id);
    const payments = Map.groupBy(all('payments').filter(p => p.invoice_id && p.kind !== 'debt'), p => p.invoice_id), orderOf = new Map(), numbers = new Map(), money = { bills: 0, refunded: 0 };
    const number = ms => { const d = day(ms), n = (numbers.get(d) || 0) + 1; numbers.set(d, n); return n; };
    const hm = m => `${Math.floor(m / 60)}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
    function order(row, lines, pays) { // pays: [{method, amount, fee, shift_id, user_id, created_at}], empty = unpaid
      const sub = roundMoney(lines.reduce((n, l) => n + l.price * l.qty, 0)), byMethod = new Map();
      for (const p of pays) { const k = method(p.method), g = byMethod.get(k) || { ...p, method: k, amount: 0, fee: 0 }; g.amount = roundMoney(g.amount + p.amount); g.fee += p.fee || 0; byMethod.set(k, g); }
      const taken = [...byMethod.values()].filter(p => p.amount > 0), paid = roundMoney(taken.reduce((n, p) => n + p.amount, 0)), total = pays.length ? paid : sub, first = taken[0], parts = taken.length > 1 ? 1 : 0;
      const rate = p => (p.amount ? Math.round((p.fee / p.amount) * 1e4) / 100 : 0);
      const id = add('orders', { number: number(row.created), token: token(), type: row.table_id ? 'dine_in' : 'takeaway', table_id: row.table_id, customer_id: row.customer_id, guest_name: row.guest || '', source: 'pos', status: 'completed', prep: 'done', subtotal: sub,
        discount_type: 'amount', discount_value: roundMoney(Math.max(0, sub - total)), discount: roundMoney(Math.max(0, sub - total)), total, note: row.note || '', user_id: row.user_id, created_at: at(row.created), account_id: row.account_id, pay_parts: parts,
        ...(first ? { payment_status: 'paid', payment_method: first.method, paid_total: paid, tendered: paid, cashier_id: user(first.user_id), paid_at: at(first.created_at), shift_id: shift(first.shift_id), ...(!parts && first.method !== 'cash' ? { [first.method + '_fee_rate']: rate(first) } : {}) } : {}) });
      for (const l of lines) add('order_items', { order_id: id, item_id: l.item_id, name: l.name, unit_price: l.price, qty: l.qty, note: l.note || '' });
      if (parts) for (const p of taken) add('order_payments', { order_id: id, method: p.method, amount: p.amount, tendered: p.amount, shift_id: shift(p.shift_id), cashier_id: user(p.user_id), paid_at: at(p.created_at), fee_rate: p.method === 'cash' ? 0 : rate(p) });
      return id;
    }
    const known = id => (products.some(p => p.id === id) ? id : null);
    for (const v of all('invoices', 'created_at, id')) {
      const x = sessionOf.get(v.session_id), room = x && roomOf.get(x.console_id);
      const lines = (items.get(v.id) || []).map(i => ({ item_id: known(i.product_id), name: i.name, price: i.price, qty: i.qty }));
      if (v.status === 'open') { // still playing: the drinks go on the room's bill
        if (x && x.status !== 'ended' && lines.length) orderOf.set(v.id, order({ created: v.created_at, table_id: x.console_id, customer_id: customer(v.customer_id), guest: x.customer_name, user_id: user(v.user_id) }, lines, []));
        continue;
      }
      const pays = payments.get(v.id) || [], net = roundMoney(pays.reduce((n, p) => n + p.amount, 0));
      if (v.status === 'void' || net <= 0) { if (pays.length) money.refunded++; continue; } // given back, or all of it on the tab
      if (v.time_amount > 0) lines.unshift({ item_id: null, name: `${say('Playtime', 'وقت اللعب')} — ${room || ''} (${hm(x?.minutes || 0)})`, price: v.time_amount, qty: 1 });
      orderOf.set(v.id, order({ created: v.created_at, table_id: x ? x.console_id : null, customer_id: customer(v.customer_id), guest: x?.customer_name, user_id: user(v.user_id), note: v.total - net > 0.009 ? say('The rest went on the tab', 'الباقي اتسجل على الحساب') : '' }, lines, pays));
      money.bills++;
    }
    // money customers paid later for old debts
    for (const p of all('payments').filter(p => p.kind === 'debt' && p.amount > 0)) order({ created: p.created_at, customer_id: customer(p.customer_id), guest: customers.find(c => c.id === p.customer_id)?.name, user_id: user(p.user_id) }, [{ item_id: null, name: say('Paid from an old tab', 'سداد من حساب قديم'), price: p.amount, qty: 1 }], [p]);
    // what is still owed: one open bill on each customer's tab
    const tabName = unique(); let owed = 0;
    for (const c of customers) {
      const due = roundMoney(all('customer_ledger').filter(l => l.customer_id === c.id).reduce((n, l) => n + l.amount, 0));
      if (due <= 0) continue;
      const last = Math.max(...all('customer_ledger').filter(l => l.customer_id === c.id).map(l => l.created_at));
      order({ created: last, customer_id: c.id, guest: c.name, user_id: null, account_id: add('accounts', { name: tabName(c.name), created_at: at(c.created_at) }) }, [{ item_id: null, name: say('Balance from crft Play 1', 'رصيد من crft Play القديم'), price: due, qty: 1 }], []);
      owed = roundMoney(owed + due);
    }

    // playtime: what was played, and the clocks still running
    for (const x of sessions) {
      const live = x.status !== 'ended';
      add('play_sessions', { id: x.id, table_id: x.console_id, order_id: live ? null : orderOf.get(x.invoice_id), customer_id: customer(x.customer_id), customer_name: x.customer_name || '', package_id: x.package_id, package_name: all('packages').find(p => p.id === x.package_id)?.name || '', package_minutes: x.package_minutes, package_price: x.package_price,
        planned_minutes: x.planned_minutes, players: x.players || 0, status: x.status, started_at: x.started_at, ended_at: x.ended_at, minutes: x.minutes || 0, amount: x.time_amount || 0, opened_by: user(x.opened_by), closed_by: user(x.closed_by), note: x.notes || '' });
    }
    for (const g of segs) add('play_segments', { session_id: g.session_id, table_id: g.console_id, rate: g.rate, start_at: g.start_at, end_at: g.end_at });
    for (const r of all('reservations')) add('reservations', { id: r.id, table_id: r.console_id, customer_name: r.customer_name, phone: r.phone || '', start_at: r.start_at, end_at: r.end_at, status: r.status, notes: r.notes || '', user_id: user(r.user_id), session_id: r.session_id, created_at: r.created_at });
    for (const b of all('booking_requests')) add('booking_requests', { token: b.token, status: b.status, table_id: b.console_id, name: b.name, phone: b.phone, start_at: b.start_at, end_at: b.end_at, notes: b.notes, device: b.device, ip: b.ip, created_at: b.created_at, reservation_id: b.reservation_id, handled_by: user(b.handled_by), reason: b.reason || '' });

    // the stock's history: every movement, with the cost it had — the profit of old days stays right
    const bal = new Map();
    for (const m of moves) {
      const b = q4((bal.get(m.stock_item_id) || 0) + m.qty); bal.set(m.stock_item_id, b);
      add('inventory_log', { ingredient_id: m.stock_item_id, change: m.qty, reason: m.kind, order_id: orderOf.get(m.invoice_id), user_id: user(m.user_id), created_at: at(m.created_at), category: m.category || '', note: m.note || '', ref: m.ref || '', unit_cost: m.unit_cost, balance_after: b, purchase_id: m.purchase_id, shift_id: shift(m.shift_id) });
    }

    const CAT = { rent: 'Rent', electricity: 'Utilities', internet: 'Utilities', maintenance: 'Maintenance', controllers: 'Equipment', salaries: 'Salaries', stock: 'Ingredients' };
    const WHAT = { electricity: say('Electricity', 'كهربا'), internet: say('Internet', 'إنترنت'), controllers: say('Controllers', 'دراعات') };
    const names = new Map(users.map(u => [u.id, u.name]));
    for (const e of all('expenses')) {
      const id = add('expenses', { date: day(e.spent_at), category: CAT[e.category] || 'Other', amount: e.amount, note: e.note || WHAT[e.category] || '', user_id: user(e.user_id), created_at: at(e.created_at), purchase_id: e.purchase_id, method: 'cash', recorded_name: names.get(e.user_id) });
      if (e.from_drawer && shift(e.shift_id)) add('shift_moves', { shift_id: e.shift_id, amount: -e.amount, reason: e.note || WHAT[e.category] || CAT[e.category] || say('Expense', 'مصروف'), created_at: at(e.created_at), user_id: user(e.user_id), expense_id: id, recorded_name: names.get(e.user_id) });
    }
    for (const m of all('cash_moves')) add('shift_moves', { shift_id: m.shift_id, amount: m.amount, reason: m.reason || '', created_at: at(m.created_at), user_id: user(m.user_id), cash_kind: 'safe', recorded_name: names.get(m.user_id) });

    db.exec(`UPDATE customers SET visits = (SELECT COUNT(*) FROM orders o WHERE o.customer_id = customers.id AND o.payment_status = 'paid'), total_spent = (SELECT COALESCE(SUM(paid_total), 0) FROM orders o WHERE o.customer_id = customers.id AND o.payment_status = 'paid')`);
    const done = { rooms: consoles.filter(c => !c.deleted).length, products: products.length, customers: customers.length, bills: money.bills, refunded: money.refunded, owed, at: new Date().toISOString() };
    db.prepare("DELETE FROM settings WHERE key = 'old_play_failed'").run();
    set('old_play', JSON.stringify(done));
    return done;
  }
};
