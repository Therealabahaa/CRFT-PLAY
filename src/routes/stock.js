// Stock API (src/stock.js): the Inventory screen's /stock routes, plus the till's /products and the older
// /inventory and /products/:id/... routes, now answered from the stock ledger so every older caller keeps working.
const express = require('express');
const { db, tx } = require('../db');
const { h, bad, notFound, int, num, str, range } = require('../util');
const { requirePerm, can } = require('../auth');
const stock = require('../stock');

const r = express.Router();
const manage = requirePerm('inventory');
const isManager = (req) => can(req.user, 'inventory');
const day = 86400000;
const window = (q) => (q.from ? range(q) : { from: 0, to: Date.now() + day });

/* ---------- what the till sells (every screen that sells reads this) ---------- */
r.get('/products', h((req, res) => res.json(stock.products({ all: req.query.all === '1' }))));

/* ---------- the Inventory screen ---------- */
// Cashiers see names, amounts and levels; the money (costs, worth, margins) is for the inventory permission.
const COSTLY = ['cost', 'value', 'cost_price', 'margin', 'margin_pct', 'stock_value', 'retail_value'];
function forCashier(o) {
  for (const k of COSTLY) delete o[k];
  return o;
}
r.get('/stock', h((req, res) => {
  const o = stock.overview({ all: req.query.all === '1' });
  if (!isManager(req)) {
    o.items.forEach(forCashier); o.products.forEach(forCashier);
    o.products.forEach((p) => (p.recipe || []).forEach(forCashier));
    o.summary = { items: o.summary.items, out: o.summary.out, low: o.summary.low };
  }
  res.json(o);
}));

r.post('/stock/items', manage, h((req, res) => res.json(stock.getItem(tx(() => stock.addItem(req.user, req.body || {}))))));
r.put('/stock/items/:id', manage, h((req, res) => { tx(() => stock.updateItem(req.user, int(req.params.id), req.body || {})); res.json(stock.getItem(req.params.id)); }));
r.delete('/stock/items/:id', manage, h((req, res) => { tx(() => stock.deleteItem(req.user, int(req.params.id))); res.json({ ok: true }); }));
r.post('/stock/items/:id/batch', manage, h((req, res) => { tx(() => stock.setBatch(req.user, int(req.params.id), req.body || {})); res.json(stock.getItem(req.params.id)); }));
r.post('/stock/items/:id/produce', manage, h((req, res) => res.json({ warnings: tx(() => stock.produce(req.user, int(req.params.id), req.body.batches, str(req.body.note) || '')) })));
r.post('/stock/items/:id/fix-start', manage, h((req, res) => res.json({ qty: tx(() => stock.fixStart(req.user, int(req.params.id), req.body.qty, str(req.body.note) || '')) })));
r.get('/stock/items/:id/days', manage, h((req, res) => res.json(stock.itemDays(int(req.params.id)))));

r.post('/stock/products', manage, h((req, res) => res.json(stock.product(tx(() => stock.saveProduct(req.user, req.body || {}))))));
r.put('/stock/products/:id', manage, h((req, res) => res.json(stock.product(tx(() => stock.saveProduct(req.user, { ...req.body, id: int(req.params.id) }))))));
r.delete('/stock/products/:id', manage, h((req, res) => { tx(() => stock.deleteProduct(req.user, int(req.params.id))); res.json({ ok: true }); }));
r.post('/stock/products/:id/active', manage, h((req, res) => { tx(() => stock.setProductActive(req.user, int(req.params.id), !!req.body.active)); res.json(stock.product(req.params.id)); }));
r.post('/stock/products/:id/price', manage, h((req, res) => { tx(() => stock.setPrice(req.user, int(req.params.id), req.body.price)); res.json(stock.product(req.params.id)); }));
r.post('/stock/cost', manage, h((req, res) => { tx(() => stock.setCost(req.user, { productId: int(req.body.product_id), itemId: int(req.body.stock_item_id), cost: req.body.cost })); res.json({ ok: true }); }));

r.post('/stock/categories', manage, h((req, res) => res.json({ name: tx(() => stock.saveCategory(req.user, { from: str(req.body.from), name: req.body.name })) })));
r.delete('/stock/categories', manage, h((req, res) => { tx(() => stock.deleteCategory(req.user, String(req.query.name || ''))); res.json({ ok: true }); }));

r.post('/stock/purchases', manage, h((req, res) => res.json({ id: tx(() => stock.purchase(req.user, req.body || {})) })));
r.get('/stock/purchases', manage, h((req, res) => res.json(stock.purchases(window(req.query)))));
r.post('/stock/purchases/:id/to-drawer', manage, h((req, res) => { tx(() => stock.moveToDrawer(req.user, int(req.params.id))); res.json({ ok: true }); }));
r.post('/stock/purchase-lines/:id/correct', manage, h((req, res) => { tx(() => stock.correctPurchase(req.user, int(req.params.id), req.body.packs, req.body.total_cost)); res.json({ ok: true }); }));
r.get('/stock/payables', manage, h((req, res) => res.json(stock.payables())));
r.post('/stock/payables/pay', manage, h((req, res) => res.json(tx(() => stock.payBills(req.user, req.body.ids, req.body.method)))));

// waste: a ready product or any stock item — anyone, a cashier during the open shift
function itemOf(b) {
  if (int(b.stock_item_id)) return int(b.stock_item_id);
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(int(b.product_id));
  if (!p) throw notFound('product_not_found');
  if (p.kind !== 'ready') throw bad('not_counted_product', { item: p.name });
  return p.stock_item_id;
}
r.post('/stock/waste', h((req, res) => {
  const b = req.body || {};
  res.json({ warnings: tx(() => stock.waste(req.user, { itemId: itemOf(b), qty: b.qty, category: b.category, note: b.note }, isManager(req))) });
}));
r.post('/stock/adjust', manage, h((req, res) => { const b = req.body || {}; tx(() => stock.adjust(req.user, { itemId: itemOf(b), delta: b.delta, category: b.category, note: b.note })); res.json({ ok: true }); }));
r.post('/stock/count', manage, h((req, res) => res.json(tx(() => stock.count(req.user, req.body.lines, req.body.category, req.body.note)))));
r.get('/stock/counts', manage, h((req, res) => res.json(stock.counts())));
r.get('/stock/moves', manage, h((req, res) => {
  const w = window(req.query);
  res.json(stock.movements({ ...w, itemId: req.query.item_id, kinds: req.query.kinds, noSales: req.query.no_sales === '1', limit: int(req.query.limit, 500) }));
}));
r.get('/stock/trace', manage, h((req, res) => { const w = range(req.query); res.json({ from: w.from, to: w.to, rows: stock.trace(w.from, w.to) }); }));

/* ---------- the older routes, answered from the ledger ---------- */
const pick = (b, keys) => Object.fromEntries(keys.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
r.post('/products', manage, h((req, res) => {
  const b = req.body || {};
  res.json(stock.product(tx(() => stock.saveProduct(req.user, { kind: 'ready', ...pick(b, ['name', 'category', 'sell_price', 'cost_price', 'low_stock', 'active', 'kind', 'recipe', 'opening_paid', 'opening_method']), opening_qty: b.opening_qty ?? b.stock }))));
}));
r.put('/products/:id', manage, h((req, res) => {
  const old = db.prepare('SELECT * FROM products WHERE id = ?').get(int(req.params.id));
  if (!old) throw notFound();
  const b = req.body || {};
  res.json(stock.product(tx(() => stock.saveProduct(req.user, { kind: old.kind, ...pick(b, ['name', 'category', 'sell_price', 'cost_price', 'low_stock', 'active', 'kind', 'recipe']), id: old.id }))));
}));
r.post('/products/rename-category', manage, h((req, res) => {
  const from = String(req.body.from ?? '');
  const to = str(req.body.to);
  tx(() => (to ? stock.saveCategory(req.user, { from, name: to }) : stock.deleteCategory(req.user, from)));
  res.json({ ok: true });
}));
// receive a delivery of several products, with the total paid for each line
r.post('/inventory/receive', manage, h((req, res) => {
  const b = req.body || {};
  const lines = (b.lines || []).filter((l) => int(l.product_id) && num(l.qty) > 0);
  if (!lines.length) throw bad('empty_delivery');
  const pid = tx(() => stock.purchase(req.user, { supplier: b.supplier, note: b.note, method: b.method || (b.from_drawer ? 'drawer' : 'outside'),
    lines: lines.map((l) => ({ product_id: l.product_id, packs: num(l.qty), pack_size: 1, total_cost: num(l.total_cost, 0) })) }));
  const p = db.prepare('SELECT * FROM purchases WHERE id = ?').get(pid);
  res.json({ id: pid, total: p.total_cost, lines: lines.map((l) => { const x = stock.product(l.product_id); return { name: x.name, qty: num(l.qty), new_cost: x.cost_price, stock: x.stock }; }) });
}));
r.post('/inventory/count', manage, h((req, res) => {
  const b = req.body || {};
  const lines = (b.lines || []).filter((l) => int(l.product_id) && l.counted !== '' && l.counted != null && num(l.counted, -1) >= 0);
  if (!lines.length) throw bad('empty_count');
  const reason = stock.ADJUST_CATS.includes(b.reason) ? b.reason : 'counting';
  const note = [stock.ADJUST_CATS.includes(b.reason) ? '' : str(b.reason), str(b.note)].filter(Boolean).join(' — ');
  res.json(tx(() => stock.count(req.user, lines.map((l) => ({ product_id: l.product_id, counted: l.counted })), reason, note)));
}));
r.post('/products/:id/purchase', manage, h((req, res) => {
  const qty = num(req.body.qty);
  const unitCost = num(req.body.unit_cost, -1);
  if (!(qty > 0) || unitCost < 0) throw bad('invalid_qty');
  tx(() => stock.purchase(req.user, { supplier: req.body.supplier, note: req.body.note, method: req.body.from_drawer ? 'drawer' : 'outside',
    lines: [{ product_id: int(req.params.id), packs: qty, pack_size: 1, total_cost: qty * unitCost }] }));
  res.json(stock.product(req.params.id));
}));
r.post('/products/:id/waste', h((req, res) => {
  const b = req.body || {};
  const category = stock.WASTE_CATS.includes(b.reason) ? b.reason : 'other';
  const note = [category === 'other' ? str(b.reason) : '', str(b.note)].filter(Boolean).join(' — ') || 'waste';
  tx(() => stock.waste(req.user, { itemId: itemOf({ product_id: req.params.id }), qty: b.qty, category, note }, isManager(req)));
  res.json(stock.product(req.params.id));
}));
// mode 'count' = I counted the shelf (a real loss/gain); 'entry' = it was typed wrong (fix the starting stock; owner only)
r.post('/products/:id/count', manage, h((req, res) => {
  const actual = num(req.body.stock, NaN);
  if (!(actual >= 0)) throw bad('invalid_qty');
  if (req.body.mode === 'entry') {
    if (req.user.role !== 'owner') throw bad('only_admin');
    const itemId = itemOf({ product_id: req.params.id });
    if (Math.abs(stock.onHand(itemId) - actual) > 1e-9) tx(() => stock.fixStart(req.user, itemId, actual, str(req.body.note) || ''));
  } else {
    const reason = stock.ADJUST_CATS.includes(req.body.reason) ? req.body.reason : 'counting';
    tx(() => stock.count(req.user, [{ product_id: int(req.params.id), counted: actual }], reason, [str(req.body.note)].filter(Boolean).join(' — ')));
  }
  res.json(stock.product(req.params.id));
}));
// the history in the shape the older screens read
const OLD_TYPE = { opening: 'adjust', purchase: 'purchase', sale: 'sale', sale_reversal: 'return', waste: 'waste', adjustment: 'adjust', count: 'count', correction: 'correction', production: 'adjust', production_use: 'adjust' };
const NEW_KINDS = { purchase: 'purchase', sale: 'sale', return: 'sale_reversal', waste: 'waste', adjust: 'adjustment,opening', count: 'count', correction: 'adjustments' };
r.get('/stock-movements', h((req, res) => {
  const w = req.query.recent ? { from: 0, to: Date.now() + day } : range(req.query);
  let itemId = null;
  if (req.query.product_id) { const p = db.prepare('SELECT stock_item_id FROM products WHERE id = ?').get(int(req.query.product_id)); itemId = p?.stock_item_id || -1; }
  const types = String(req.query.types || req.query.type || '').split(',').filter(Boolean);
  const kinds = types.length ? types.map((x) => NEW_KINDS[x] || x).join(',') : null;
  const list = stock.movements({ ...w, itemId, kinds, limit: int(req.query.limit, 2000) });
  res.json(list.map((m) => ({ id: m.id, type: OLD_TYPE[m.kind] || m.kind, kind: m.kind, qty: m.qty, unit_cost: m.unit_cost, product_name: m.item_name, unit: m.unit,
    user_name: m.user_name, supplier: '', note: [m.ref, m.note].filter(Boolean).join(' — '), invoice_id: m.invoice_id, created_at: m.created_at, balance_after: m.balance_after })));
}));

module.exports = r;
