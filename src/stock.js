// Stock — crft Workspace's inventory, in crft Play.
//
// Stock is a LEDGER: every change is a movement (stock_moves) and an item's quantity is the sum of its movements.
// Movements are never edited or deleted — a mistake is fixed by a new movement — so the quantity cannot drift from its
// history, because it is not stored anywhere to drift from. (The one exception, as in Workspace: "fix starting stock"
// edits the item's opening entry and is logged in stock_edits.)
//
// Everything is counted in a BASE UNIT — grams, millilitres or pieces — so a recipe ("10 g sugar") and the shelf
// ("2,400 g sugar") never need converting. Deliveries are typed the way they arrive ("3 bags of 1 kg") and turned into
// base units here. A base unit's cost follows the WEIGHTED AVERAGE of what is on the shelf and what arrives.
//
// What the till sells is a PRODUCT (with a price). A product is one of:
//   ready — bought and sold as it is (a Pepsi): it has its own stock item, counted in pieces; one sold takes one piece
//   made  — made from a recipe (a tea: 10 g sugar + 1 tea bag + 1 cup); one sold takes its recipe from the shelf
//   plain — not counted (never runs out); its cost is typed by hand
// Ingredients are stock items that are not sold on their own. Some are made in-house in batches (a syrup).
const { db, money, audit, settings, onCommit } = require('./db');
const { bad, notFound, forbidden, currentShift, requireShift, num, int, str } = require('./util');
const tg = require('./telegram');

const UNITS = ['pcs', 'g', 'ml'];
const KINDS = ['opening', 'purchase', 'sale', 'sale_reversal', 'waste', 'adjustment', 'count', 'production', 'production_use'];
const WASTE_CATS = ['spillage', 'expired', 'damaged', 'preparation', 'other'];
const ADJUST_CATS = ['counting', 'measurement', 'unknown', 'other'];
const PRODUCT_KINDS = ['ready', 'made', 'plain'];
const BIG_WASTE = 100;   // a single waste worth at least this is reported to the owners
const MAX_QTY = 10000000;
const r4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;
const r6 = (n) => Math.round((Number(n) || 0) * 1000000) / 1000000;

/* ---------------------------------------------------------------- rules (Workspace's domain/stock.py) -- */
function quantity(value, { what = 'qty', allowZero = false } = {}) {
  if (value == null || (typeof value === 'string' && !value.trim())) throw bad('qty_missing', { what });
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || (n === 0 && !allowZero)) throw bad('invalid_qty', { what });
  if (n > MAX_QTY) throw bad('qty_too_large', { what });
  return r6(n);
}
const amount = (value, what = 'cost') => {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n < 0) throw bad('invalid_amount', { what });
  return n;
};
function weightedAverage({ onHand, currentCost, arriving, arrivingCost }) {
  const have = Math.max(Number(onHand) || 0, 0); // stock below zero counts as none: nothing there to average with
  if (have + arriving <= 0) return Number(currentCost) || 0;
  return r6((have * (Number(currentCost) || 0) + Number(arrivingCost)) / (have + arriving));
}
const level = (qty, min) => (qty < 0 ? 'below_zero' : qty === 0 ? 'out' : min && qty <= min ? 'low' : 'ok');
// 2400 g -> "2.4 كجم", 750 ml -> "750 مل", 3 pcs -> "3 قطعة"
function fmtQty(q, unit, ar = true) {
  let v = r4(q), u = unit;
  if (unit === 'g' && Math.abs(v) >= 1000) { v = r4(v / 1000); u = ar ? 'كجم' : 'kg'; }
  else if (unit === 'ml' && Math.abs(v) >= 1000) { v = r4(v / 1000); u = ar ? 'لتر' : 'L'; }
  else u = ar ? ({ g: 'جم', ml: 'مل', pcs: 'قطعة' }[unit] || unit) : unit;
  return `${v} ${u}`;
}

/* ---------------------------------------------------------------- reading -- */
const ON_HAND = '(SELECT COALESCE(SUM(m.qty), 0) FROM stock_moves m WHERE m.stock_item_id = i.id)';
const onHand = (itemId) => r6(db.prepare('SELECT COALESCE(SUM(qty), 0) s FROM stock_moves WHERE stock_item_id = ?').get(itemId).s);
function getItem(id) {
  const it = db.prepare(`SELECT i.*, ${ON_HAND} on_hand FROM stock_items i WHERE i.id = ?`).get(int(id));
  if (!it) throw notFound('stock_item_not_found');
  it.on_hand = r6(it.on_hand);
  return it;
}
function activeItem(id) {
  const it = getItem(id);
  if (!it.is_active) throw bad('stock_item_off', { item: it.name });
  return it;
}
const readyProductOf = (itemId) => db.prepare("SELECT id, name FROM products WHERE stock_item_id = ? AND kind = 'ready'").get(itemId);
function usedIn(itemId) {
  return db.prepare('SELECT DISTINCT p.name FROM recipe_lines r JOIN products p ON p.id = r.product_id WHERE r.stock_item_id = ?').all(itemId).map((r) => r.name);
}
const DAY = 86400000;

// Every stock item, with what the screen needs: on hand, level, worth, daily use (last 14 days) and how long it lasts.
function listItems({ all = false } = {}) {
  const since = Date.now() - 14 * DAY;
  const items = db.prepare(`SELECT i.*, ${ON_HAND} on_hand,
      (SELECT p.id FROM products p WHERE p.stock_item_id = i.id AND p.kind = 'ready') product_id,
      COALESCE((SELECT -SUM(m.qty) FROM stock_moves m WHERE m.stock_item_id = i.id AND m.kind IN ('sale','sale_reversal','production_use') AND m.created_at >= ?), 0) / 14.0 daily_use,
      (SELECT MAX(c.created_at) FROM stock_count_lines cl JOIN stock_counts c ON c.id = cl.count_id WHERE cl.stock_item_id = i.id) last_count,
      EXISTS(SELECT 1 FROM stock_moves h WHERE h.stock_item_id = i.id AND h.kind != 'opening') has_history
    FROM stock_items i ${all ? '' : 'WHERE i.is_active = 1'} ORDER BY i.category IS NULL, i.category, i.name`).all(since);
  const comps = db.prepare('SELECT b.prepared_id, b.component_id, b.qty, i.name, i.unit FROM batch_components b JOIN stock_items i ON i.id = b.component_id').all();
  const recipes = db.prepare('SELECT r.stock_item_id, p.name FROM recipe_lines r JOIN products p ON p.id = r.product_id').all();
  for (const it of items) {
    it.on_hand = r6(it.on_hand);
    it.level = level(it.on_hand, it.min_level);
    it.value = money(Math.max(it.on_hand, 0) * it.cost);
    it.daily_use = r4(it.daily_use);
    it.lasts_days = it.daily_use > 0 && it.on_hand > 0 ? Math.floor(it.on_hand / it.daily_use) : null;
    it.components = comps.filter((c) => c.prepared_id === it.id);
    it.used_in = [...new Set(recipes.filter((r) => r.stock_item_id === it.id).map((r) => r.name))];
  }
  return items;
}

/* ---------------------------------------------------------------- products: what the till sells -- */
function recipeOf(productId) {
  return db.prepare(`SELECT r.stock_item_id, r.qty, i.name, i.unit, i.cost, i.is_active, ${ON_HAND} on_hand
    FROM recipe_lines r JOIN stock_items i ON i.id = r.stock_item_id WHERE r.product_id = ? ORDER BY r.id`).all(productId);
}
// What one of this product takes from the shelf: [{ stock_item_id, qty, unit_cost }]
function usesOf(p) {
  if (p.kind === 'ready' && p.stock_item_id) {
    const it = db.prepare('SELECT cost FROM stock_items WHERE id = ?').get(p.stock_item_id);
    return [{ stock_item_id: p.stock_item_id, qty: 1, unit_cost: it ? it.cost : 0 }];
  }
  if (p.kind === 'made') return recipeOf(p.id).map((r) => ({ stock_item_id: r.stock_item_id, qty: r.qty, unit_cost: r.cost }));
  return [];
}
// One product with its live stock and cost — the same shape the till has always read (stock, cost_price, low_stock),
// plus kind, recipe, unit and margin. stock: pieces on the shelf (ready), how many can be made (made), null (plain).
function decorate(p, since = Date.now() - 14 * DAY) {
  const out = { ...p };
  out.kind = p.kind || 'ready';
  out.tracked = out.kind !== 'plain';
  if (out.kind === 'ready' && p.stock_item_id) {
    const it = db.prepare(`SELECT i.*, ${ON_HAND} on_hand FROM stock_items i WHERE i.id = ?`).get(p.stock_item_id);
    out.stock = it ? r4(it.on_hand) : 0;
    out.cost_price = it ? money(it.cost) : 0;
    out.low_stock = it ? it.min_level : 0;
    out.unit = 'pcs';
    out.last_count = db.prepare('SELECT MAX(c.created_at) t FROM stock_count_lines cl JOIN stock_counts c ON c.id = cl.count_id WHERE cl.stock_item_id = ?').get(p.stock_item_id).t
      || db.prepare('SELECT MAX(created_at) t FROM stock_edits WHERE stock_item_id = ?').get(p.stock_item_id).t;
  } else if (out.kind === 'made') {
    out.recipe = recipeOf(p.id).map((r) => ({ ...r, on_hand: r6(r.on_hand) }));
    out.cost_price = money(out.recipe.reduce((s, r) => s + r.qty * r.cost, 0));
    // how many could be made with what is on the shelf now
    out.stock = out.recipe.length ? Math.max(0, Math.min(...out.recipe.map((r) => Math.floor((r.on_hand + 1e-9) / r.qty)))) : 0;
    out.low_stock = 0;
    out.unit = 'pcs';
  } else {
    out.stock = null;
    out.cost_price = money(p.cost_price);
    out.low_stock = 0;
  }
  out.sold_14d = db.prepare("SELECT COALESCE(SUM(qty),0) s FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id WHERE it.product_id = ? AND i.status != 'void' AND it.created_at >= ?").get(p.id, since).s;
  out.margin = money(out.sell_price - out.cost_price);
  out.margin_pct = out.sell_price > 0 ? Math.round(((out.sell_price - out.cost_price) / out.sell_price) * 1000) / 10 : null;
  return out;
}
function products({ all = false } = {}) {
  const since = Date.now() - 14 * DAY;
  return db.prepare(`SELECT * FROM products ${all ? '' : 'WHERE active = 1'} ORDER BY category, name`).all().map((p) => decorate(p, since));
}
function product(id) {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(int(id));
  if (!p) throw notFound('product_not_found');
  return decorate(p);
}

/* ---------------------------------------------------------------- writing -- */
function move({ itemId, kind, qty, userId = null, shiftId = null, invoiceId = null, invoiceItemId = null, purchaseId = null, countId = null,
  category = '', ref = '', note = '', unitCost = null, at = null }) {
  if (!KINDS.includes(kind)) throw bad('unknown_move');
  if (unitCost == null) unitCost = db.prepare('SELECT cost FROM stock_items WHERE id = ?').get(itemId)?.cost || 0;
  const id = Number(db.prepare(`INSERT INTO stock_moves(stock_item_id, kind, category, qty, unit_cost, invoice_id, invoice_item_id, purchase_id, count_id,
      ref, note, user_id, shift_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(itemId, kind, category || '', r6(qty), unitCost, invoiceId, invoiceItemId, purchaseId, countId, String(ref || '').slice(0, 200),
      String(note || '').slice(0, 200), userId, shiftId, at || Date.now()).lastInsertRowid);
  alert(itemId);
  return id;
}
// Announce each drop once (ok → low → out), quiet until restocked.
function alert(itemId) {
  const g = db.prepare(`SELECT i.*, ${ON_HAND} on_hand FROM stock_items i WHERE i.id = ?`).get(itemId);
  if (!g || !g.is_active) return;
  const now = g.on_hand <= 0 ? 'out' : g.min_level > 0 && g.on_hand <= g.min_level ? 'low' : '';
  if (now === g.alert_state) return;
  db.prepare('UPDATE stock_items SET alert_state = ? WHERE id = ?').run(now, itemId);
  const rank = { '': 0, low: 1, out: 2 };
  if (rank[now] > rank[g.alert_state || '']) {
    tg.notify('low_stock', now === 'out' ? `🚫 ${g.name} — خلص من المخزون`
      : `⚠️ ${g.name} — قرب يخلص: باقي ${fmtQty(g.on_hand, g.unit)} (التنبيه عند ${fmtQty(g.min_level, g.unit)})`);
  }
}
function applyAverageCost(itemId, arriving, arrivingCost) {
  const it = getItem(itemId);
  db.prepare('UPDATE stock_items SET cost = ? WHERE id = ?').run(weightedAverage({ onHand: it.on_hand, currentCost: it.cost, arriving, arrivingCost }), itemId);
}

/* ---------------------------------------------------------------- categories (one managed list) -- */
function categories() {
  const named = db.prepare('SELECT name FROM stock_categories').all().map((r) => r.name);
  const used = db.prepare("SELECT DISTINCT category c FROM products WHERE COALESCE(category,'') != '' UNION SELECT DISTINCT category FROM stock_items WHERE COALESCE(category,'') != ''").all().map((r) => r.c);
  return [...new Set([...named, ...used])].sort((a, b) => a.localeCompare(b));
}
const cleanName = (s, max) => String(s ?? '').split(/\s+/).filter(Boolean).join(' ').slice(0, max);
function saveCategory(user, { from, name }) {
  const to = cleanName(name, 40);
  if (!to) throw bad('name_required');
  if (from) {
    if (from !== to && categories().includes(to)) throw bad('category_exists');
    db.prepare('UPDATE products SET category = ? WHERE category = ?').run(to, from);
    db.prepare('UPDATE stock_items SET category = ? WHERE category = ?').run(to, from);
    db.prepare('DELETE FROM stock_categories WHERE name = ?').run(from);
  }
  db.prepare('INSERT OR IGNORE INTO stock_categories(name) VALUES(?)').run(to);
  audit(user.id, 'stock.category', { from: from || null, to });
  return to;
}
function deleteCategory(user, name) {
  db.prepare('UPDATE products SET category = NULL WHERE category = ?').run(name);
  db.prepare('UPDATE stock_items SET category = NULL WHERE category = ?').run(name);
  db.prepare('DELETE FROM stock_categories WHERE name = ?').run(name);
  audit(user.id, 'stock.category_delete', { name });
}

/* ---------------------------------------------------------------- stock items (ingredients) -- */
function itemFields(data, cur = {}) {
  const name = cleanName(data.name ?? cur.name, 60);
  if (!name) throw bad('name_required');
  const clash = db.prepare('SELECT id FROM stock_items WHERE name = ? AND id != ?').get(name, cur.id || 0);
  if (clash) throw bad('stock_item_exists', { item: name });
  const unit = String(data.unit ?? cur.unit ?? 'pcs').trim().toLowerCase();
  if (!UNITS.includes(unit)) throw bad('invalid_unit');
  const category = cleanName(data.category ?? cur.category ?? '', 40) || null;
  if (category) db.prepare('INSERT OR IGNORE INTO stock_categories(name) VALUES(?)').run(category);
  return {
    name, unit, category,
    min_level: quantity(data.min_level ?? cur.min_level ?? 0, { what: 'min_level', allowZero: true }),
    pack_name: String(data.pack_name ?? cur.pack_name ?? '').trim().slice(0, 20),
    pack_size: quantity(data.pack_size || cur.pack_size || 1, { what: 'pack_size' }),
  };
}
// A new stock item. opening_qty + opening_paid book its first stock as a delivery (cost = paid ÷ qty);
// opening_qty alone books it as opening stock at the typed cost.
function addItem(user, data) {
  const f = itemFields(data);
  const now = Date.now();
  const id = Number(db.prepare(`INSERT INTO stock_items(name, unit, category, cost, min_level, pack_name, pack_size, created_at) VALUES(?,?,?,?,?,?,?,?)`)
    .run(f.name, f.unit, f.category, r6(amount(data.cost)), f.min_level, f.pack_name, f.pack_size, now).lastInsertRowid);
  openingStock(user, id, data, `${f.name}`);
  audit(user.id, 'stock.item_create', { item: f.name, unit: f.unit });
  return id;
}
function openingStock(user, itemId, data, label) {
  const qty = data.opening_qty === '' || data.opening_qty == null ? 0 : quantity(data.opening_qty, { what: 'opening', allowZero: true });
  if (!(qty > 0)) return;
  const paid = data.opening_paid === '' || data.opening_paid == null ? null : amount(data.opening_paid);
  if (paid != null && paid > 0) {
    // opening stock is typed in base units: it must not change how the item is packed
    purchase(user, { lines: [{ stock_item_id: itemId, packs: qty, pack_size: 1, total_cost: paid, keep_pack: true }], method: data.opening_method || 'outside', note: '' });
  } else {
    const it = getItem(itemId);
    move({ itemId, kind: 'opening', qty, userId: user.id, note: 'Opening stock', unitCost: it.cost });
  }
}
function updateItem(user, id, data) {
  const it = getItem(id);
  const f = itemFields(data, it);
  if (f.unit !== it.unit && db.prepare('SELECT 1 FROM stock_moves WHERE stock_item_id = ?').get(id)) throw bad('unit_locked');
  const active = data.is_active == null ? it.is_active : (data.is_active ? 1 : 0);
  if (!active && it.is_active) {
    const used = usedIn(id);
    if (used.length) throw bad('item_in_recipes', { names: used.slice(0, 5).join('، ') });
    if (db.prepare('SELECT 1 FROM batch_components WHERE component_id = ?').get(id)) throw bad('item_in_batch');
  }
  const cost = data.cost === '' || data.cost == null ? it.cost : r6(amount(data.cost));
  db.prepare('UPDATE stock_items SET name = ?, unit = ?, category = ?, min_level = ?, pack_name = ?, pack_size = ?, is_active = ?, cost = ? WHERE id = ?')
    .run(f.name, f.unit, f.category, f.min_level, f.pack_name, f.pack_size, active, cost, id);
  if (cost !== it.cost) audit(user.id, 'stock.cost', { item: it.name, from: it.cost, to: cost });
  alert(id);
}
function deleteItem(user, id) {
  const it = getItem(id);
  const history = db.prepare("SELECT COUNT(*) n FROM stock_moves WHERE stock_item_id = ? AND kind != 'opening'").get(id).n;
  if (history || usedIn(id).length || readyProductOf(id) || db.prepare('SELECT 1 FROM purchase_lines WHERE stock_item_id = ?').get(id)) throw bad('item_has_history');
  db.prepare('DELETE FROM stock_moves WHERE stock_item_id = ?').run(id);
  db.prepare('DELETE FROM batch_components WHERE prepared_id = ? OR component_id = ?').run(id, id);
  db.prepare('DELETE FROM stock_items WHERE id = ?').run(id);
  audit(user.id, 'stock.item_delete', { item: it.name });
}

/* ---------------------------------------------------------------- prepared batches (a syrup made in-house) -- */
function dependsOn(fromId, targetId, seen = new Set()) {
  if (fromId === targetId) return true;
  if (seen.has(fromId)) return false;
  seen.add(fromId);
  return db.prepare('SELECT component_id FROM batch_components WHERE prepared_id = ?').all(fromId).some((r) => dependsOn(r.component_id, targetId, seen));
}
function setBatch(user, id, data) {
  const g = getItem(id);
  if (!data.enabled) {
    db.prepare('DELETE FROM batch_components WHERE prepared_id = ?').run(id);
    db.prepare('UPDATE stock_items SET is_prepared = 0, batch_yield = 0 WHERE id = ?').run(id);
    return;
  }
  const yld = quantity(data.yield, { what: 'batch_yield' });
  const comps = [];
  for (const c of data.components || []) {
    if (!c || !Number(c.qty)) continue;
    const cg = activeItem(c.stock_item_id);
    if (readyProductOf(cg.id)) throw bad('not_an_ingredient', { item: cg.name });
    if (dependsOn(cg.id, id)) throw bad('batch_loop', { item: cg.name });
    if (comps.some((x) => x[0] === cg.id)) throw bad('appears_twice', { item: cg.name });
    comps.push([cg.id, quantity(c.qty, { what: cg.name })]);
  }
  if (!comps.length) throw bad('batch_needs_components');
  db.prepare('DELETE FROM batch_components WHERE prepared_id = ?').run(id);
  for (const [cid, q] of comps) db.prepare('INSERT INTO batch_components(prepared_id, component_id, qty) VALUES(?,?,?)').run(id, cid, q);
  db.prepare('UPDATE stock_items SET is_prepared = 1, batch_yield = ? WHERE id = ?').run(yld, id);
  audit(user.id, 'stock.batch_recipe', { item: g.name, yield: yld });
}
function produce(user, id, batches, note = '') {
  const g = activeItem(id);
  if (!g.is_prepared) throw bad('not_prepared', { item: g.name });
  const n = quantity(batches, { what: 'batches' });
  const comps = db.prepare('SELECT b.component_id, b.qty, i.cost FROM batch_components b JOIN stock_items i ON i.id = b.component_id WHERE b.prepared_id = ?').all(id);
  const tag = `Batch: ${g.name} ×${n}`;
  const shift = currentShift();
  let total = 0;
  for (const c of comps) {
    const used = c.qty * n;
    total += used * c.cost;
    move({ itemId: c.component_id, kind: 'production_use', qty: -used, userId: user.id, shiftId: shift?.id, ref: tag, note });
  }
  const made = g.batch_yield * n;
  applyAverageCost(id, made, total);
  move({ itemId: id, kind: 'production', qty: made, userId: user.id, shiftId: shift?.id, ref: tag, note, unitCost: made ? r6(total / made) : 0 });
  audit(user.id, 'stock.produce', { item: g.name, batches: n, made });
  tg.notify('important', `⚙️ تم تحضير ${g.name}: +${fmtQty(made, g.unit)} (${n} دفعة)\nبواسطة ${user.name}`);
  return warnings(comps.map((c) => c.component_id));
}

/* ---------------------------------------------------------------- deliveries & bills to pay -- */
// A delivery: stock in, weighted-average cost, and how it was paid — from the drawer (this shift), outside the
// drawer (the owner / the bank), or on account (owed to the supplier until paid from Bills to pay).
function purchase(user, data) {
  const lines = (data.lines || []).filter((l) => l && typeof l === 'object' && (int(l.stock_item_id) || int(l.product_id)));
  if (!lines.length) throw bad('empty_delivery');
  const method = ['drawer', 'outside', 'account'].includes(data.method) ? data.method : data.from_drawer ? 'drawer' : 'outside';
  const supplier = String(data.supplier || '').trim().slice(0, 80);
  if (method === 'account' && !supplier) throw bad('supplier_required');
  const note = String(data.note || '').trim().slice(0, 300);
  const parsed = lines.map((l) => {
    let itemId = int(l.stock_item_id);
    if (!itemId) { // a ready product: its own shelf
      const p = db.prepare('SELECT * FROM products WHERE id = ?').get(int(l.product_id));
      if (!p) throw notFound('product_not_found');
      if (p.kind !== 'ready' || !p.stock_item_id) throw bad('not_counted_product', { item: p.name });
      itemId = p.stock_item_id;
    }
    const g = activeItem(itemId);
    if (g.is_prepared) throw bad('made_in_house', { item: g.name });
    const packs = quantity(l.packs ?? l.qty, { what: g.name });
    const size = quantity(l.pack_size || g.pack_size || 1, { what: g.name });
    const cost = money(amount(l.total_cost ?? (l.unit_cost != null ? Number(l.unit_cost) * packs * size : 0)));
    return { g, packs, size, base: r6(packs * size), cost, packName: String(l.pack_name ?? g.pack_name ?? '').slice(0, 20), newPack: !l.keep_pack && l.pack_size != null && l.pack_size !== '' };
  });
  const total = money(parsed.reduce((s, p) => s + p.cost, 0));
  const shift = method === 'drawer' && total > 0 ? requireShift() : currentShift();
  const now = Date.now();
  const pid = Number(db.prepare('INSERT INTO purchases(supplier, total_cost, paid, method, paid_at, note, user_id, shift_id, created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(supplier, total, method === 'account' ? 0 : 1, method, method === 'account' ? null : now, note, user.id, shift?.id ?? null, now).lastInsertRowid);
  for (const p of parsed) {
    db.prepare('INSERT INTO purchase_lines(purchase_id, stock_item_id, pack_name, packs, pack_size, base_qty, total_cost) VALUES(?,?,?,?,?,?,?)')
      .run(pid, p.g.id, p.packName, p.packs, p.size, p.base, p.cost);
    // a delivery typed with no price keeps the item's cost
    if (p.cost > 0) applyAverageCost(p.g.id, p.base, p.cost);
    move({ itemId: p.g.id, kind: 'purchase', qty: p.base, userId: user.id, purchaseId: pid, shiftId: shift?.id, unitCost: p.base ? r6((p.cost || p.base * p.g.cost) / p.base) : 0,
      ref: `Delivery #${pid}${supplier ? ' · ' + supplier : ''}`, note });
    // a pack size typed on the delivery is remembered for the next one
    if (p.newPack && (p.size !== p.g.pack_size || (p.packName && p.packName !== p.g.pack_name))) db.prepare('UPDATE stock_items SET pack_name = ?, pack_size = ? WHERE id = ?').run(p.packName || p.g.pack_name, p.size, p.g.id);
  }
  if (total > 0 && method !== 'account') payExpense(user, { pid, amount: total, supplier, fromDrawer: method === 'drawer', shift, items: parsed });
  audit(user.id, 'stock.receive', { delivery: pid, supplier, total, method, lines: parsed.map((p) => `${p.g.name} ${fmtQty(p.base, p.g.unit, false)}`) });
  tg.notify('important', `📦 ${method === 'account' ? 'استلام بضاعة بالآجل (لسه متدفعتش)' : 'استلام بضاعة'} — توريد #${pid}${supplier ? ` من ${supplier}` : ''}\n`
    + `${parsed.map((p) => `  • ${p.g.name}: ${fmtQty(p.base, p.g.unit)} — ${tg.egp(p.cost)}`).join('\n')}\n${method === 'account' ? 'المستحق' : 'الإجمالي'}: ${tg.egp(total)}${method === 'drawer' ? ' (من الدرج)' : ''}\nبواسطة ${user.name}`);
  return pid;
}
function payExpense(user, { pid, amount: amt, supplier, fromDrawer, shift, items, label }) {
  const what = label || (items ? items.map((p) => `${p.g.name} × ${fmtQty(p.base, p.g.unit)}`).join('، ') : `توريد #${pid}`);
  db.prepare("INSERT INTO expenses(category, amount, note, spent_at, from_drawer, shift_id, user_id, created_at, purchase_id) VALUES('stock', ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(money(amt), `${what}${supplier ? ' — ' + supplier : ''}`, Date.now(), fromDrawer ? 1 : 0, fromDrawer ? shift.id : (shift?.id ?? null), user.id, Date.now(), pid);
}
function purchases({ from = 0, to = Date.now() + DAY } = {}) {
  const shift = currentShift();
  const list = db.prepare(`SELECT p.*, u.name user_name FROM purchases p LEFT JOIN users u ON u.id = p.user_id
    WHERE p.created_at BETWEEN ? AND ? ORDER BY p.id DESC LIMIT 300`).all(from, to);
  for (const p of list) {
    p.lines = db.prepare('SELECT pl.*, i.name, i.unit FROM purchase_lines pl JOIN stock_items i ON i.id = pl.stock_item_id WHERE pl.purchase_id = ? ORDER BY pl.id').all(p.id);
    p.can_move_to_drawer = !!(p.paid && p.method === 'outside' && p.total_cost > 0 && shift && p.created_at >= shift.opened_at);
    const e = db.prepare('SELECT e.*, s.closed_at FROM expenses e LEFT JOIN shifts s ON s.id = e.shift_id WHERE e.purchase_id = ? ORDER BY e.id LIMIT 1').get(p.id);
    p.can_correct = !(e && e.from_drawer && e.closed_at);
  }
  const suppliers = db.prepare("SELECT DISTINCT supplier FROM purchases WHERE supplier != '' ORDER BY supplier").all().map((r) => r.supplier);
  return { purchases: list, suppliers };
}
// A delivery recorded as paid outside the drawer that really came out of it — only during the shift it was recorded in.
function moveToDrawer(user, pid) {
  const p = db.prepare('SELECT * FROM purchases WHERE id = ?').get(int(pid));
  if (!p) throw notFound();
  const e = db.prepare('SELECT * FROM expenses WHERE purchase_id = ? ORDER BY id LIMIT 1').get(p.id);
  if (!e) throw bad('delivery_not_paid');
  if (e.from_drawer) throw bad('already_from_drawer');
  const shift = requireShift();
  if (p.created_at < shift.opened_at) throw bad('only_this_shift');
  db.prepare('UPDATE expenses SET from_drawer = 1, shift_id = ? WHERE id = ?').run(shift.id, e.id);
  db.prepare("UPDATE purchases SET method = 'drawer', shift_id = ? WHERE id = ?").run(shift.id, p.id);
  audit(user.id, 'stock.to_drawer', { delivery: p.id, amount: e.amount });
  tg.notify('important', `🗄 توريد #${p.id} اتدفع من درج الكاشير — ${tg.egp(e.amount)}\nوردية #${shift.id} · بواسطة ${user.name}`);
}
function payables() {
  const by = new Map();
  for (const p of db.prepare('SELECT id, created_at, supplier, total_cost FROM purchases WHERE paid = 0 ORDER BY supplier, id').all()) {
    p.lines = db.prepare('SELECT i.name, i.unit, pl.base_qty qty FROM purchase_lines pl JOIN stock_items i ON i.id = pl.stock_item_id WHERE pl.purchase_id = ?').all(p.id);
    const k = p.supplier || '';
    if (!by.has(k)) by.set(k, { supplier: k, owed: 0, bills: [] });
    const s = by.get(k);
    s.owed = money(s.owed + p.total_cost);
    s.bills.push(p);
  }
  const suppliers = [...by.values()];
  return { suppliers, total: money(suppliers.reduce((s, x) => s + x.owed, 0)) };
}
function payBills(user, ids, method) {
  const list = [...new Set((ids || []).map(int).filter(Boolean))].sort((a, b) => a - b);
  if (!list.length) throw bad('choose_bills');
  const fromDrawer = method === 'drawer';
  const shift = fromDrawer ? requireShift() : currentShift();
  let total = 0;
  const names = new Set();
  for (const pid of list) {
    const p = db.prepare('SELECT * FROM purchases WHERE id = ?').get(pid);
    if (!p || p.paid) throw bad('bill_not_waiting', { id: pid });
    db.prepare('UPDATE purchases SET paid = 1, paid_at = ?, method = ? WHERE id = ?').run(Date.now(), fromDrawer ? 'drawer' : 'outside', pid);
    if (p.total_cost > 0) payExpense(user, { pid, amount: p.total_cost, supplier: p.supplier, fromDrawer, shift, label: `توريد #${pid} (اتدفع)` });
    total += p.total_cost;
    names.add(p.supplier || '—');
  }
  audit(user.id, 'stock.pay_bills', { bills: list, total: money(total), from_drawer: fromDrawer });
  tg.notify('important', `✅ تم الدفع للمورد — ${[...names].join('، ')}: ${tg.egp(total)} (${fromDrawer ? 'من الدرج' : 'من برة الدرج'})\n${list.length} توريد · بواسطة ${user.name}`);
  return { total: money(total), suppliers: [...names] };
}
// A delivery line typed wrong: stock moves by the difference and the payment follows — unless it was paid from a
// drawer that is already counted and closed.
function correctPurchase(user, lineId, packs, totalCost) {
  const pl = db.prepare('SELECT pl.*, p.paid, p.supplier FROM purchase_lines pl JOIN purchases p ON p.id = pl.purchase_id WHERE pl.id = ?').get(int(lineId));
  if (!pl) throw notFound();
  const g = getItem(pl.stock_item_id);
  const newPacks = quantity(packs, { what: g.name });
  const newBase = r6(newPacks * pl.pack_size);
  const newCost = money(amount(totalCost));
  const e = db.prepare('SELECT e.*, s.closed_at FROM expenses e LEFT JOIN shifts s ON s.id = e.shift_id WHERE e.purchase_id = ? ORDER BY e.id LIMIT 1').get(pl.purchase_id);
  if (e && e.from_drawer && e.closed_at) throw bad('drawer_closed');
  const dq = r6(newBase - pl.base_qty), dc = money(newCost - pl.total_cost);
  if (!dq && !dc) throw bad('nothing_changed');
  if (dq) move({ itemId: g.id, kind: 'adjustment', category: 'counting', qty: dq, userId: user.id, purchaseId: pl.purchase_id, ref: `Delivery #${pl.purchase_id} corrected` });
  db.prepare('UPDATE purchase_lines SET packs = ?, base_qty = ?, total_cost = ? WHERE id = ?').run(newPacks, newBase, newCost, pl.id);
  const total = money(db.prepare('SELECT COALESCE(SUM(total_cost),0) s FROM purchase_lines WHERE purchase_id = ?').get(pl.purchase_id).s);
  db.prepare('UPDATE purchases SET total_cost = ? WHERE id = ?').run(total, pl.purchase_id);
  if (dc) { // the value of what is on the shelf moves by the cost difference
    const after = g.on_hand + dq;
    if (after > 0) db.prepare('UPDATE stock_items SET cost = ? WHERE id = ?').run(r6(Math.max(0, (Math.max(g.on_hand, 0) * g.cost + dc) / after)), g.id);
    if (e) {
      if (total > 0) db.prepare('UPDATE expenses SET amount = ? WHERE id = ?').run(total, e.id);
      else db.prepare('DELETE FROM expenses WHERE id = ?').run(e.id);
    }
  }
  audit(user.id, 'stock.delivery_fix', { delivery: pl.purchase_id, item: g.name, qty: [pl.base_qty, newBase], cost: [pl.total_cost, newCost] });
}

/* ---------------------------------------------------------------- waste & corrections -- */
// Anyone may record waste; a cashier only during the open shift. Managers (inventory permission) any time.
function waste(user, { itemId, qty, category, note = '' }, manager) {
  const shift = currentShift();
  if (!shift && !manager) throw bad('no_open_shift');
  const g = activeItem(itemId);
  const q = quantity(qty, { what: g.name });
  if (!WASTE_CATS.includes(category)) throw bad('choose_reason');
  note = String(note || '').trim().slice(0, 200);
  if (category === 'other' && !note) throw bad('describe_reason');
  move({ itemId: g.id, kind: 'waste', qty: -q, category, note, ref: shift ? `Shift #${shift.id}` : 'Waste', shiftId: shift?.id, userId: user.id });
  const lost = money(q * g.cost);
  audit(user.id, 'stock.waste', { item: g.name, qty: q, reason: category, note });
  tg.notify('important', `🗑 هالك${lost >= BIG_WASTE ? ' كبير' : ''}: ${fmtQty(q, g.unit)} ${g.name} (حوالي ${tg.egp(lost)}) — ${category}${note ? '، ' + note : ''}\nسجّله ${user.name}`);
  return manager ? warnings([g.id]) : [];
}
function adjust(user, { itemId, delta, category, note = '' }) {
  const g = activeItem(itemId);
  const d = r6(Number(delta));
  if (!Number.isFinite(d) || !d) throw bad('enter_delta');
  if (!ADJUST_CATS.includes(category)) throw bad('choose_reason');
  note = String(note || '').trim().slice(0, 200);
  if (category === 'other' && !note) throw bad('describe_reason');
  move({ itemId: g.id, kind: 'adjustment', qty: d, category, note, ref: 'Manual adjustment', userId: user.id });
  audit(user.id, 'stock.adjust', { item: g.name, delta: d, reason: category, note });
  tg.notify('important', `${d > 0 ? '📥 إضافة مخزون' : '📤 خصم مخزون'} (تصحيح يدوي) — ${g.name}: ${d > 0 ? '+' : '−'}${fmtQty(Math.abs(d), g.unit)}\nالرصيد الآن: ${fmtQty(g.on_hand + d, g.unit)}${note ? '\n' + note : ''}\nبواسطة ${user.name}`);
}
// Count the shelf: for each item typed, the difference from the system becomes a count movement.
// A line with no difference is still kept: it shows when the shelf was last counted.
function count(user, lines, category = 'counting', note = '') {
  lines = (lines || []).filter((l) => l && l.counted !== '' && l.counted != null && (int(l.stock_item_id) || int(l.product_id)));
  if (!lines.length) throw bad('empty_count');
  if (!ADJUST_CATS.includes(category)) category = 'counting';
  note = String(note || '').trim().slice(0, 200);
  const cid = Number(db.prepare('INSERT INTO stock_counts(category, note, user_id, created_at) VALUES(?,?,?,?)').run(category, note, user.id, Date.now()).lastInsertRowid);
  const out = lines.map((l) => {
    let itemId = int(l.stock_item_id);
    if (!itemId) {
      const p = db.prepare('SELECT * FROM products WHERE id = ?').get(int(l.product_id));
      if (!p || p.kind !== 'ready') throw bad('not_counted_product', { item: p?.name });
      itemId = p.stock_item_id;
    }
    const g = activeItem(itemId);
    const counted = quantity(l.counted, { what: g.name, allowZero: true });
    const diff = r6(counted - g.on_hand);
    db.prepare('INSERT INTO stock_count_lines(count_id, stock_item_id, system_qty, counted_qty, difference) VALUES(?,?,?,?,?)').run(cid, g.id, g.on_hand, counted, diff);
    if (diff) move({ itemId: g.id, kind: 'count', qty: diff, category, note, ref: `Count #${cid}`, countId: cid, userId: user.id });
    const p = readyProductOf(g.id);
    return { stock_item_id: g.id, product_id: p ? p.id : null, name: g.name, unit: g.unit, system: g.on_hand, counted, difference: diff, value: money(diff * g.cost) };
  });
  const diffs = out.filter((x) => x.difference);
  audit(user.id, 'stock.count_all', { count: cid, counted: out.length, different: diffs.length });
  if (diffs.length) {
    tg.notify('important', `🔢 جرد المخزون — ${diffs.length} فرق (${tg.egp(diffs.reduce((s, x) => s + x.value, 0))})\n`
      + `${diffs.map((x) => `  • ${x.name}: ${x.difference > 0 ? '+' : '−'}${fmtQty(Math.abs(x.difference), x.unit)}`).join('\n')}\nبواسطة ${user.name}`);
  }
  return { id: cid, lines: out, changed: diffs.length };
}
function counts() {
  const list = db.prepare('SELECT c.*, u.name user_name FROM stock_counts c LEFT JOIN users u ON u.id = c.user_id ORDER BY c.id DESC LIMIT 40').all();
  for (const c of list) {
    c.lines = db.prepare('SELECT cl.*, i.name, i.unit, i.cost FROM stock_count_lines cl JOIN stock_items i ON i.id = cl.stock_item_id WHERE cl.count_id = ? ORDER BY i.name').all(c.id);
    c.value = money(c.lines.reduce((s, l) => s + l.difference * l.cost, 0));
  }
  return list;
}
// "It was entered wrong": the difference goes into the item's starting stock — not a loss, not a gain — and the edit is logged.
function fixStart(user, id, target, note = '') {
  const g = getItem(id);
  const want = quantity(target, { what: g.name, allowZero: true });
  const delta = r6(want - g.on_hand);
  if (!delta) throw bad('already_that', { item: g.name });
  const stamp = `Starting stock corrected by ${user.name}`;
  const first = db.prepare("SELECT id, qty FROM stock_moves WHERE stock_item_id = ? AND kind = 'opening' ORDER BY created_at, id LIMIT 1").get(id);
  if (first) {
    db.prepare("UPDATE stock_moves SET qty = ?, note = CASE WHEN note = '' THEN ? ELSE note || ' · ' || ? END WHERE id = ?").run(r6(first.qty + delta), stamp, stamp, first.id);
  } else {
    const earliest = db.prepare('SELECT MIN(created_at) t FROM stock_moves WHERE stock_item_id = ?').get(id).t || Date.now();
    db.prepare("INSERT INTO stock_moves(stock_item_id, kind, qty, unit_cost, note, user_id, created_at) VALUES(?, 'opening', ?, ?, ?, ?, ?)").run(id, delta, g.cost, stamp, user.id, earliest - 1);
  }
  db.prepare('INSERT INTO stock_edits(stock_item_id, old_qty, new_qty, note, user_id, created_at) VALUES(?,?,?,?,?,?)').run(id, g.on_hand, want, String(note || '').slice(0, 200), user.id, Date.now());
  alert(id);
  audit(user.id, 'stock.fix_start', { item: g.name, from: g.on_hand, to: want });
  tg.notify('important', `✏️ تصحيح رقم مخزون — ${g.name}: من ${fmtQty(g.on_hand, g.unit)} إلى ${fmtQty(want, g.unit)} (كان مكتوب غلط — مش عجز ولا زيادة)\nبواسطة ${user.name}`);
  return want;
}
function warnings(ids) {
  return [...new Set(ids)].map((id) => getItem(id)).map((g) => (g.on_hand < 0 ? { name: g.name, level: 'below_zero', on_hand: g.on_hand, unit: g.unit }
    : g.on_hand === 0 ? { name: g.name, level: 'out', unit: g.unit } : g.min_level && g.on_hand <= g.min_level ? { name: g.name, level: 'low', on_hand: g.on_hand, unit: g.unit } : null)).filter(Boolean);
}

/* ---------------------------------------------------------------- the till: sales take stock, refunds put it back -- */
// Is there enough on the shelf for `qty` of this product? Only checked when Settings → refuse a sale when out is on.
function checkAvailable(p, qty) {
  if (settings().refuse_when_out === '0' || p.kind === 'plain') return;
  const need = new Map();
  for (const u of usesOf(p)) need.set(u.stock_item_id, (need.get(u.stock_item_id) || 0) + u.qty * qty);
  for (const [itemId, q] of need) {
    const have = onHand(itemId);
    if (have < q - 1e-9) {
      const d = decorate(p);
      throw bad('insufficient_stock', { product: p.name, stock: d.stock });
    }
  }
}
// The one place a sold line takes its stock — a tea uses the same sugar however it was sold.
function sell({ product: p, qty, invoiceId, invoiceItemId, user, shiftId = null, ref = '' }) {
  for (const u of usesOf(p)) {
    move({ itemId: u.stock_item_id, kind: 'sale', qty: -u.qty * qty, userId: user.id, shiftId, invoiceId, invoiceItemId, unitCost: u.unit_cost,
      ref: `${ref || `#${invoiceId}`} · ${p.name}${qty !== 1 ? ' ×' + qty : ''}` });
  }
}
// Put back what a line took — only what is still outstanding, so the same stock can never come back twice.
// fraction: the part of the line taken off (an invoice edit that removes 1 of 3).
function reverseLine(line, { user, label, fraction = 1 }) {
  const shift = currentShift();
  const rows = db.prepare(`SELECT stock_item_id, SUM(qty) q, MAX(unit_cost) c FROM stock_moves WHERE invoice_item_id = ? AND kind IN ('sale','sale_reversal') GROUP BY stock_item_id`).all(line.id);
  if (rows.length) {
    const taken = db.prepare("SELECT stock_item_id, -SUM(qty) q FROM stock_moves WHERE invoice_item_id = ? AND kind = 'sale' GROUP BY stock_item_id").all(line.id);
    for (const r of rows) {
      if (r.q >= -1e-9) continue;
      const full = taken.find((x) => x.stock_item_id === r.stock_item_id)?.q || -r.q;
      const back = Math.min(-r.q, r6(full * fraction));
      if (back > 1e-9) move({ itemId: r.stock_item_id, kind: 'sale_reversal', qty: back, userId: user.id, shiftId: shift?.id, invoiceId: line.invoice_id, invoiceItemId: line.id, unitCost: r.c, ref: label });
    }
    return;
  }
  // a line sold before stock v2 (no movements of its own): its product's shelf today
  if (!line.product_id) return;
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(line.product_id);
  if (!p) return;
  for (const u of usesOf(p)) {
    move({ itemId: u.stock_item_id, kind: 'sale_reversal', qty: u.qty * line.qty * fraction, userId: user.id, shiftId: shift?.id, invoiceId: line.invoice_id, invoiceItemId: line.id, unitCost: line.cost || u.unit_cost, ref: label });
  }
}

/* ---------------------------------------------------------------- saving products -- */
// Create or update a product with its recipe in one go. A ready product gets its own stock item named after it
// (or adopts one with that name); when new, opening_qty + opening_paid record its first delivery.
function saveProduct(user, data) {
  const name = cleanName(data.name, 80);
  if (!name) throw bad('name_required');
  const kind = PRODUCT_KINDS.includes(data.kind) ? data.kind : 'ready';
  const price = money(amount(data.sell_price ?? data.price, 'price'));
  const category = cleanName(data.category ?? '', 40) || null;
  if (category) db.prepare('INSERT OR IGNORE INTO stock_categories(name) VALUES(?)').run(category);
  const id = int(data.id, null);
  const existing = id ? db.prepare('SELECT * FROM products WHERE id = ?').get(id) : null;
  if (id && !existing) throw notFound('product_not_found');
  const active = data.active == null ? (existing ? existing.active : 1) : (data.active === false || data.active === 0 || data.active === '0' ? 0 : 1);
  const clash = db.prepare('SELECT id FROM products WHERE name = ? AND id != ?').get(name, id || 0);
  if (clash) throw bad('product_exists', { item: name });
  // the recipe: ingredients only, each once
  const recipe = [];
  if (kind === 'made') {
    for (const l of data.recipe || []) {
      if (!l || !int(l.stock_item_id) || !Number(l.qty)) continue;
      const it = getItem(l.stock_item_id);
      if (readyProductOf(it.id) && readyProductOf(it.id).id !== id) throw bad('not_an_ingredient', { item: it.name });
      if (!it.is_active) throw bad('stock_item_off', { item: it.name });
      if (recipe.some((x) => x[0] === it.id)) throw bad('appears_twice', { item: it.name });
      recipe.push([it.id, quantity(l.qty, { what: it.name })]);
    }
    if (!recipe.length) throw bad('recipe_required');
  }
  let stockItemId = existing?.stock_item_id || null;
  let opening = null;
  if (existing && existing.kind === 'ready' && kind !== 'ready' && stockItemId) {
    // no longer bought ready: let go of its shelf (switched off when empty)
    if (onHand(stockItemId) === 0) db.prepare('UPDATE stock_items SET is_active = 0 WHERE id = ?').run(stockItemId);
    stockItemId = null;
  }
  const minLevel = data.low_stock === '' || data.low_stock == null ? null : quantity(data.low_stock, { what: 'min_level', allowZero: true });
  if (kind === 'ready' && !stockItemId) {
    const same = db.prepare('SELECT * FROM stock_items WHERE name = ? AND is_prepared = 0').get(name);
    if (same) {
      if (usedIn(same.id).length) throw bad('used_as_ingredient', { item: same.name });
      db.prepare("UPDATE stock_items SET is_active = 1, unit = 'pcs' WHERE id = ?").run(same.id);
      stockItemId = same.id;
    } else {
      stockItemId = Number(db.prepare("INSERT INTO stock_items(name, unit, category, cost, min_level, pack_name, pack_size, created_at) VALUES(?, 'pcs', ?, ?, ?, '', 1, ?)")
        .run(name, category, r6(amount(data.cost_price)), minLevel ?? 5, Date.now()).lastInsertRowid);
      opening = { opening_qty: data.opening_qty ?? data.stock, opening_paid: data.opening_paid, opening_method: data.opening_method };
    }
  }
  if (kind === 'ready') {
    const it = getItem(stockItemId);
    const cost = data.cost_price === '' || data.cost_price == null || opening ? it.cost : r6(amount(data.cost_price));
    db.prepare('UPDATE stock_items SET name = ?, category = ?, min_level = COALESCE(?, min_level), is_active = ?, cost = ? WHERE id = ?')
      .run(name, category, minLevel, active, cost, stockItemId);
    if (existing && cost !== it.cost) audit(user.id, 'product.price', { product: name, cost: [it.cost, cost] });
  }
  const plainCost = kind === 'plain' ? money(data.cost_price ?? existing?.cost_price ?? 0) : 0;
  if (existing) {
    db.prepare('UPDATE products SET name = ?, category = ?, sell_price = ?, cost_price = ?, active = ?, kind = ?, stock_item_id = ? WHERE id = ?')
      .run(name, category, price, plainCost, active, kind, kind === 'ready' ? stockItemId : null, existing.id);
    if (existing.sell_price !== price) audit(user.id, 'product.price', { product: name, sell: [existing.sell_price, price] });
  }
  const pid = existing ? existing.id : Number(db.prepare('INSERT INTO products(name, category, cost_price, sell_price, stock, low_stock, active, kind, stock_item_id) VALUES(?,?,?,?,0,0,?,?,?)')
    .run(name, category, plainCost, price, active, kind, kind === 'ready' ? stockItemId : null).lastInsertRowid);
  // the recipe is replaced whole; past sales keep what they used
  db.prepare('DELETE FROM recipe_lines WHERE product_id = ?').run(pid);
  for (const [itemId, q] of recipe) db.prepare('INSERT INTO recipe_lines(product_id, stock_item_id, qty) VALUES(?,?,?)').run(pid, itemId, q);
  if (opening) openingStock(user, stockItemId, opening, name);
  if (!existing) audit(user.id, 'product.create', { product: name, kind });
  return pid;
}
function setPrice(user, id, price) {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(int(id));
  if (!p) throw notFound();
  const v = money(amount(price, 'price'));
  db.prepare('UPDATE products SET sell_price = ? WHERE id = ?').run(v, p.id);
  audit(user.id, 'product.price', { product: p.name, sell: [p.sell_price, v] });
}
function setCost(user, { productId, itemId, cost }) {
  const v = r6(amount(cost));
  if (productId) {
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(int(productId));
    if (!p) throw notFound();
    if (p.kind === 'plain') { db.prepare('UPDATE products SET cost_price = ? WHERE id = ?').run(money(v), p.id); audit(user.id, 'product.price', { product: p.name, cost: [p.cost_price, money(v)] }); return; }
    if (p.kind !== 'ready') throw bad('cost_from_recipe');
    itemId = p.stock_item_id;
  }
  const it = getItem(itemId);
  db.prepare('UPDATE stock_items SET cost = ? WHERE id = ?').run(v, it.id);
  audit(user.id, 'stock.cost', { item: it.name, from: it.cost, to: v });
}
// Switched off: gone from the till, history kept. A ready product's shelf follows it.
function setProductActive(user, id, on) {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(int(id));
  if (!p) throw notFound();
  db.prepare('UPDATE products SET active = ? WHERE id = ?').run(on ? 1 : 0, p.id);
  if (p.kind === 'ready' && p.stock_item_id) db.prepare('UPDATE stock_items SET is_active = ? WHERE id = ?').run(on ? 1 : 0, p.stock_item_id);
  audit(user.id, on ? 'product.on' : 'product.off', { product: p.name });
}
function deleteProduct(user, id) {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(int(id));
  if (!p) throw notFound();
  if (db.prepare('SELECT 1 FROM invoice_items WHERE product_id = ?').get(p.id)) throw bad('product_sold_before');
  db.prepare('DELETE FROM recipe_lines WHERE product_id = ?').run(p.id);
  db.prepare('DELETE FROM products WHERE id = ?').run(p.id);
  if (p.kind === 'ready' && p.stock_item_id) {
    try { deleteItem(user, p.stock_item_id); } catch { db.prepare('UPDATE stock_items SET is_active = 0 WHERE id = ?').run(p.stock_item_id); }
  }
  audit(user.id, 'product.delete', { product: p.name });
}

/* ---------------------------------------------------------------- history -- */
const GROUPS = { adjustments: ['adjustment', 'count'], sale: ['sale', 'sale_reversal'], production: ['production', 'production_use'] };
function movements({ from = 0, to = Date.now() + DAY, itemId = null, kinds = null, noSales = false, limit = 500 } = {}) {
  const item = itemId ? int(itemId) : null;
  const ks = kinds ? String(kinds).split(',').flatMap((k) => GROUPS[k] || [k]).filter((k) => KINDS.includes(k)) : null;
  // the balance after each move needs every earlier move of that item, so it is worked out first and filtered after
  const rows = db.prepare(`SELECT m.*, i.name item_name, i.unit, u.name user_name,
      SUM(m.qty) OVER (PARTITION BY m.stock_item_id ORDER BY m.created_at, m.id) balance_after
    FROM stock_moves m JOIN stock_items i ON i.id = m.stock_item_id LEFT JOIN users u ON u.id = m.user_id
    ${item ? 'WHERE m.stock_item_id = ?' : ''} ORDER BY m.created_at DESC, m.id DESC`).all(...(item ? [item] : []));
  const out = [];
  for (const r of rows) {
    if (r.created_at < from || r.created_at > to) continue;
    if (noSales && (r.kind === 'sale' || r.kind === 'sale_reversal')) continue;
    if (ks && ks.length && !ks.includes(r.kind)) continue;
    r.balance_after = r6(r.balance_after);
    out.push(r);
    if (out.length >= Math.min(2000, limit)) break;
  }
  // "fix starting stock" edits show in the history too (they move the balance through the opening entry)
  if (!kinds || String(kinds).split(',').includes('adjustments')) {
    const edits = db.prepare(`SELECT e.*, i.name item_name, i.unit, u.name user_name FROM stock_edits e JOIN stock_items i ON i.id = e.stock_item_id
      LEFT JOIN users u ON u.id = e.user_id WHERE e.created_at BETWEEN ? AND ? ${itemId ? 'AND e.stock_item_id = ?' : ''}`).all(from, to, ...(itemId ? [int(itemId)] : []));
    for (const e of edits) out.push({ id: `e${e.id}`, stock_item_id: e.stock_item_id, kind: 'correction', qty: r6(e.new_qty - e.old_qty), item_name: e.item_name, unit: e.unit, user_name: e.user_name,
      note: e.note, ref: '', created_at: e.created_at, balance_after: e.new_qty, unit_cost: 0 });
    out.sort((a, b) => b.created_at - a.created_at);
  }
  return out;
}
// Day by day (last 90 days): received, used, wasted, corrected, and the balance at the end of each day.
function itemDays(id) {
  const g = getItem(id);
  const days = new Map();
  const key = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  for (const m of db.prepare('SELECT kind, qty, created_at FROM stock_moves WHERE stock_item_id = ? AND created_at >= ? ORDER BY created_at').all(id, Date.now() - 90 * DAY)) {
    const k = key(m.created_at);
    if (!days.has(k)) days.set(k, { date: k, received: 0, used: 0, waste: 0, adjust: 0, net: 0 });
    const d = days.get(k);
    if (['purchase', 'opening', 'production'].includes(m.kind)) d.received += m.qty;
    else if (['sale', 'sale_reversal', 'production_use'].includes(m.kind)) d.used -= m.qty;
    else if (m.kind === 'waste') d.waste -= m.qty;
    else d.adjust += m.qty;
    d.net += m.qty;
  }
  let bal = g.on_hand;
  const out = [];
  for (const d of [...days.values()].sort((a, b) => b.date.localeCompare(a.date))) {
    out.push({ date: d.date, received: r4(d.received), used: r4(d.used), waste: r4(d.waste), adjust: r4(d.adjust), net: r4(d.net), end_balance: r4(bal) });
    bal -= d.net;
  }
  const p = readyProductOf(g.id);
  return { item: { ...g, product_id: p ? p.id : null }, days: out };
}
// Opening + bought + made − batch use − sold − waste ± corrections = closing, for each item, next to its last count.
function trace(from, to) {
  const inRange = new Map();
  for (const r of db.prepare('SELECT stock_item_id id, kind, SUM(qty) q FROM stock_moves WHERE created_at BETWEEN ? AND ? GROUP BY stock_item_id, kind').all(from, to)) {
    if (!inRange.has(r.id)) inRange.set(r.id, {});
    inRange.get(r.id)[r.kind] = r.q;
  }
  const before = new Map(db.prepare('SELECT stock_item_id id, SUM(qty) q FROM stock_moves WHERE created_at < ? GROUP BY stock_item_id').all(from).map((r) => [r.id, r.q]));
  const last = new Map(db.prepare(`SELECT cl.stock_item_id id, cl.system_qty, cl.counted_qty, cl.difference, c.created_at FROM stock_count_lines cl
    JOIN stock_counts c ON c.id = cl.count_id WHERE cl.id IN (SELECT MAX(id) FROM stock_count_lines GROUP BY stock_item_id)`).all().map((r) => [r.id, r]));
  return db.prepare('SELECT * FROM stock_items ORDER BY name').all().map((g) => {
    const x = inRange.get(g.id) || {};
    const s = (...ks) => ks.reduce((a, k) => a + (x[k] || 0), 0);
    const opening = r4((before.get(g.id) || 0) + s('opening'));
    const sold = -s('sale', 'sale_reversal'), wasted = -s('waste');
    return { id: g.id, name: g.name, unit: g.unit, cost: g.cost, active: g.is_active, opening,
      purchased: r4(s('purchase')), produced: r4(s('production')), batch_use: r4(-s('production_use')), sold: r4(sold), waste: r4(wasted),
      adjustments: r4(s('adjustment', 'count')), closing: r4(opening + s('purchase', 'production', 'production_use', 'sale', 'sale_reversal', 'waste', 'adjustment', 'count')),
      sold_cost: money(sold * g.cost), waste_cost: money(wasted * g.cost), last_count: last.get(g.id) || null };
  }).filter((r) => r.active || r.opening || r.closing || r.purchased || r.sold);
}

/* ---------------------------------------------------------------- the screen in one call -- */
function overview({ all = false } = {}) {
  const items = listItems({ all: true });
  const prods = products({ all: true });
  const activeItems = items.filter((i) => i.is_active);
  const counted = prods.filter((p) => p.active && p.tracked);
  const ingredientsOut = activeItems.filter((i) => !i.product_id && i.on_hand <= 0).length;
  const summary = {
    items: prods.filter((p) => p.active).length + activeItems.filter((i) => !i.product_id).length,
    stock_value: money(activeItems.reduce((s, i) => s + i.value, 0)),
    retail_value: money(prods.filter((p) => p.active && p.kind === 'ready').reduce((s, p) => s + Math.max(0, p.stock) * p.sell_price, 0)),
    out: counted.filter((p) => p.kind === 'ready' && p.stock <= 0).length + ingredientsOut,
    low: activeItems.filter((i) => i.level === 'low').length,
    below_cost: prods.filter((p) => p.active && p.sell_price > 0 && p.cost_price > p.sell_price).length,
    owed: money(db.prepare('SELECT COALESCE(SUM(total_cost),0) s FROM purchases WHERE paid = 0').get().s),
  };
  return { items: all ? items : items.filter((i) => i.is_active || i.product_id), products: prods, categories: categories(), summary };
}

/* ---------------------------------------------------------------- one-time move from the old stock (products.stock) -- */
// Every product not converted yet becomes a ready product with its own stock item (same name, cost, low level,
// category). Its whole history is copied into the ledger; if the old history does not add up to the stock it showed
// (sample data, very old copies), an opening entry makes up the difference — so every shop's stock reads exactly as
// before. The old stock_movements table is left as it was.
const OLD_KIND = { purchase: 'purchase', sale: 'sale', return: 'sale_reversal', waste: 'waste', adjust: 'adjustment', count: 'count', correction: 'adjustment' };
function migrate() {
  const todo = db.prepare('SELECT * FROM products WHERE kind IS NULL').all();
  if (!todo.length) return 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const p of todo) {
      const hist = db.prepare('SELECT * FROM stock_movements WHERE product_id = ? ORDER BY created_at, id').all(p.id);
      let name = p.name;
      if (db.prepare('SELECT 1 FROM stock_items WHERE name = ?').get(name)) name = `${p.name} (#${p.id})`;
      const created = hist.length ? hist[0].created_at - 1 : Date.now();
      if (p.category) db.prepare('INSERT OR IGNORE INTO stock_categories(name) VALUES(?)').run(p.category);
      const itemId = Number(db.prepare("INSERT INTO stock_items(name, unit, category, cost, min_level, pack_name, pack_size, is_active, created_at) VALUES(?, 'pcs', ?, ?, ?, '', 1, ?, ?)")
        .run(name, p.category || null, p.cost_price || 0, p.low_stock || 0, p.active ? 1 : 0, created).lastInsertRowid);
      const ins = db.prepare(`INSERT INTO stock_moves(stock_item_id, kind, category, qty, unit_cost, invoice_id, ref, note, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`);
      let sum = 0;
      for (const m of hist) {
        const kind = m.type === 'adjust' && /opening/i.test(m.note || '') ? 'opening' : OLD_KIND[m.type] || 'adjustment';
        ins.run(itemId, kind, m.type === 'correction' ? 'entry' : '', m.qty, m.unit_cost || 0, m.invoice_id, m.supplier ? `· ${m.supplier}` : '', m.note || '', m.user_id, m.created_at);
        sum += m.qty;
      }
      const delta = r6((p.stock || 0) - sum);
      if (Math.abs(delta) > 1e-9) ins.run(itemId, 'opening', '', delta, p.cost_price || 0, null, '', 'Opening stock', null, created);
      db.prepare("UPDATE products SET kind = 'ready', stock_item_id = ? WHERE id = ?").run(itemId, p.id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return todo.length;
}

module.exports = {
  UNITS, WASTE_CATS, ADJUST_CATS, PRODUCT_KINDS, fmtQty, weightedAverage, level,
  onHand, getItem, listItems, products, product, decorate, usesOf, categories, saveCategory, deleteCategory,
  addItem, updateItem, deleteItem, setBatch, produce, purchase, purchases, moveToDrawer, payables, payBills, correctPurchase,
  waste, adjust, count, counts, fixStart, warnings, checkAvailable, sell, reverseLine, saveProduct, setPrice, setCost, deleteProduct, setProductActive,
  movements, itemDays, trace, overview, migrate, readyProductOf,
};
void forbidden; void onCommit; void str; void num;
