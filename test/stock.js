// Stock v2 (crft Workspace's inventory) against a throwaway database: node test/stock.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

process.env.PSM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'psm-stock-'));
process.env.PSM_NO_BACKUP = '1';
process.env.PSM_NO_TG = '1';
process.env.PORT = '0';

const { db } = require('../src/db');
// an older copy's data, from before stock v2: a product with a stored stock and its old movement history
db.prepare("INSERT INTO products(name, category, cost_price, sell_price, stock, low_stock, active) VALUES('Old Cola', 'Drinks', 10, 15, 7, 3, 1)").run();
const oldId = db.prepare("SELECT id FROM products WHERE name = 'Old Cola'").get().id;
db.prepare("INSERT INTO stock_movements(product_id, type, qty, unit_cost, created_at) VALUES(?, 'purchase', 12, 10, ?)").run(oldId, Date.now() - 86400000 * 3);
db.prepare("INSERT INTO stock_movements(product_id, type, qty, unit_cost, created_at) VALUES(?, 'sale', -4, 10, ?)").run(oldId, Date.now() - 86400000 * 2);
// (12 − 4 = 8, but it showed 7: one went missing without a record)

const { start: startServer } = require('../server');
let base, token, passed = 0;
async function api(method, url, body, expect = 200) {
  const res = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  assert.strictEqual(res.status, expect, `${method} ${url} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}
const ok = (name) => { passed++; console.log('  ✓ ' + name); };
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.0001, `${msg}: ${a} != ${b}`);

async function main() {
  const { server } = await startServer(0);
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await api('POST', '/login', { username: 'admin', password: 'admin' })).token;
  await api('POST', '/me/password', { current: 'admin', password: 'owner-pass' }); // nothing opens on the factory password
  await api('POST', '/shifts/open', { opening_cash: 1000 });

  // ---- the move from the old stock
  const cola = (await api('GET', '/products?all=1')).find((p) => p.name === 'Old Cola');
  assert.strictEqual(cola.kind, 'ready');
  assert.strictEqual(cola.stock, 7);
  assert.strictEqual(cola.cost_price, 10);
  assert.strictEqual(cola.low_stock, 3);
  const colaItem = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(cola.stock_item_id);
  assert.strictEqual(colaItem.category, 'Drinks');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM stock_moves WHERE stock_item_id = ?').get(colaItem.id).n, 3); // purchase, sale, the missing one as opening
  require('../src/stock').migrate(); // twice: nothing happens the second time
  assert.strictEqual((await api('GET', '/products?all=1')).find((p) => p.name === 'Old Cola').stock, 7);
  ok('an older copy\'s products move to the ledger with their history; the stock reads exactly as before');

  // ---- ingredients in grams, bought by the bag
  const sugar = await api('POST', '/stock/items', { name: 'Sugar', unit: 'g', category: 'Kitchen', min_level: 500, pack_name: 'bag', pack_size: 1000, opening_qty: 2000, opening_paid: 60, opening_method: 'outside' });
  assert.strictEqual(sugar.on_hand, 2000);
  near(sugar.cost, 0.03, 'sugar cost per gram'); // 60 EGP for 2 kg
  const bags = await api('GET', '/stock/purchases');
  assert.strictEqual(bags.purchases[0].total_cost, 60);
  const teaBag = await api('POST', '/stock/items', { name: 'Tea bag', unit: 'pcs', opening_qty: 100, cost: 0.5 });
  const cup = await api('POST', '/stock/items', { name: 'Paper cup', unit: 'pcs', opening_qty: 50, cost: 1 });
  await api('POST', '/stock/items', { name: 'Sugar', unit: 'g' }, 400); // the same name twice
  await api('POST', '/stock/purchases', { method: 'drawer', supplier: 'Metro', lines: [{ stock_item_id: sugar.id, packs: 3, total_cost: 105 }] }); // 3 bags of 1 kg
  const sugar2 = (await api('GET', '/stock')).items.find((i) => i.id === sugar.id);
  assert.strictEqual(sugar2.on_hand, 5000);
  near(sugar2.cost, (2000 * 0.03 + 105) / 5000, 'weighted average per gram');
  ok('ingredients are counted in grams and bought by the pack (3 bags of 1 kg = 3000 g) at the weighted average cost');

  // ---- a product made from a recipe
  const tea = await api('POST', '/stock/products', { name: 'Tea', kind: 'made', sell_price: 10, category: 'Hot drinks',
    recipe: [{ stock_item_id: sugar.id, qty: 10 }, { stock_item_id: teaBag.id, qty: 1 }, { stock_item_id: cup.id, qty: 1 }] });
  near(tea.cost_price, Math.round((10 * sugar2.cost + 0.5 + 1) * 100) / 100, 'tea cost from its recipe');
  assert.strictEqual(tea.stock, 50); // the cups run out first
  const sale = await api('POST', '/sales', { items: [{ product_id: tea.id, qty: 3 }], payments: [{ method: 'cash', amount: 30 }] });
  const after = (await api('GET', '/stock')).items;
  assert.strictEqual(after.find((i) => i.id === sugar.id).on_hand, 4970);
  assert.strictEqual(after.find((i) => i.id === teaBag.id).on_hand, 97);
  assert.strictEqual(after.find((i) => i.id === cup.id).on_hand, 47);
  assert.ok(sale.items[0].cost > 1.5);
  await api('POST', `/invoices/${sale.id}/refund`, { reason: 'wrong order', restock: true });
  assert.strictEqual((await api('GET', '/stock')).items.find((i) => i.id === cup.id).on_hand, 50);
  await api('POST', `/stock/items/${sugar.id}`, null, 404);
  await api('PUT', `/stock/items/${sugar.id}`, { is_active: false }, 400); // still in the tea recipe
  ok('a tea takes 10 g sugar, a tea bag and a cup from the shelf; a refund puts exactly that back');

  // ---- not counted, and refusing a sale when out
  const shisha = await api('POST', '/stock/products', { name: 'Shisha', kind: 'plain', sell_price: 40, cost_price: 12 });
  assert.strictEqual(shisha.stock, null);
  assert.strictEqual(shisha.cost_price, 12);
  await api('POST', '/sales', { items: [{ product_id: shisha.id, qty: 5 }], payments: [{ method: 'cash', amount: 200 }] });
  const pepsiLike = await api('POST', '/stock/products', { name: 'Juice', kind: 'ready', sell_price: 15, low_stock: 2, opening_qty: 1, opening_paid: 8 });
  const refused = await api('POST', '/sales', { items: [{ product_id: pepsiLike.id, qty: 2 }], payments: [{ method: 'cash', amount: 30 }] }, 400);
  assert.strictEqual(refused.error, 'insufficient_stock');
  ok('a product that is not counted never runs out; a counted one is refused when the shelf is short');

  // ---- bills to pay: received on account, paid later
  await api('POST', '/stock/purchases', { method: 'account', lines: [{ stock_item_id: cup.id, packs: 2, pack_size: 50, total_cost: 90 }] }, 400); // whom do we owe?
  const billA = (await api('POST', '/stock/purchases', { method: 'account', supplier: 'Cups & Co', lines: [{ stock_item_id: cup.id, packs: 2, pack_size: 50, total_cost: 90 }] })).id;
  const billB = (await api('POST', '/stock/purchases', { method: 'account', supplier: 'Cups & Co', lines: [{ stock_item_id: teaBag.id, packs: 1, pack_size: 100, total_cost: 45 }] })).id;
  let owed = await api('GET', '/stock/payables');
  assert.strictEqual(owed.total, 135);
  assert.strictEqual(owed.suppliers[0].bills.length, 2);
  assert.strictEqual((await api('GET', '/stock')).summary.owed, 135);
  const cashBefore = (await api('GET', '/shifts/current')).expected_cash;
  await api('POST', '/stock/payables/pay', { ids: [billA, billB], method: 'drawer' });
  assert.strictEqual((await api('GET', '/shifts/current')).expected_cash, cashBefore - 135);
  owed = await api('GET', '/stock/payables');
  assert.strictEqual(owed.total, 0);
  await api('POST', '/stock/payables/pay', { ids: [billA], method: 'drawer' }, 400); // already paid
  ok('deliveries on account wait in Bills to pay; paying them from the drawer takes the cash out of the shift');

  // ---- a delivery line typed wrong
  const del = (await api('GET', '/stock/purchases')).purchases.find((p) => p.id === billA);
  const cupsBefore = (await api('GET', '/stock')).items.find((i) => i.id === cup.id).on_hand;
  await api('POST', `/stock/purchase-lines/${del.lines[0].id}/correct`, { packs: 1, total_cost: 45 });
  assert.strictEqual((await api('GET', '/stock')).items.find((i) => i.id === cup.id).on_hand, cupsBefore - 50);
  assert.strictEqual((await api('GET', '/stock/purchases')).purchases.find((p) => p.id === billA).total_cost, 45);
  ok('correcting a delivery line moves the stock and the bill by the difference');

  // ---- waste with a reason, corrections, fixing the starting stock
  await api('POST', '/stock/waste', { stock_item_id: sugar.id, qty: 200, category: 'other' }, 400); // "other" needs a description
  const w = await api('POST', '/stock/waste', { stock_item_id: sugar.id, qty: 200, category: 'spillage' });
  assert.ok(Array.isArray(w.warnings));
  await api('POST', '/stock/adjust', { stock_item_id: teaBag.id, delta: -3, category: 'counting' });
  const fixed = await api('POST', `/stock/items/${cup.id}/fix-start`, { qty: 80, note: 'typed 30 instead of 80' });
  assert.strictEqual(fixed.qty, 80);
  assert.strictEqual((await api('GET', '/stock')).items.find((i) => i.id === cup.id).on_hand, 80);
  const moves = await api('GET', `/stock/moves?item_id=${sugar.id}`);
  assert.ok(moves.some((m) => m.kind === 'waste' && m.category === 'spillage' && m.balance_after === 4800));
  const days = await api('GET', `/stock/items/${sugar.id}/days`);
  assert.strictEqual(days.days[0].end_balance, 4800);
  assert.ok(days.days[0].waste >= 200);
  ok('waste needs a reason, corrections are recorded, and a wrong starting figure is fixed without counting as a loss');

  // ---- a cashier records waste only in the open shift, and never sees costs
  await api('POST', '/users', { username: 'kim', name: 'Kim', password: '1234', role: 'cashier', perms: [] });
  const owner = token;
  token = (await api('POST', '/login', { username: 'kim', password: '1234' })).token;
  const seen = await api('GET', '/stock');
  assert.ok(!('cost' in seen.items[0]) && !('stock_value' in seen.summary));
  await api('POST', '/stock/waste', { stock_item_id: cup.id, qty: 1, category: 'damaged' });
  await api('POST', '/stock/purchases', { lines: [{ stock_item_id: cup.id, packs: 1, total_cost: 1 }] }, 403);
  token = owner;
  ok('a cashier can record waste but sees no costs and cannot receive deliveries');

  // ---- a syrup made in-house in batches
  const water = await api('POST', '/stock/items', { name: 'Water', unit: 'ml', opening_qty: 5000, cost: 0.001 });
  const syrup = await api('POST', '/stock/items', { name: 'Syrup', unit: 'ml' });
  await api('POST', `/stock/items/${syrup.id}/batch`, { enabled: true, yield: 1000, components: [{ stock_item_id: sugar.id, qty: 500 }, { stock_item_id: water.id, qty: 600 }] });
  await api('POST', `/stock/items/${sugar.id}/batch`, { enabled: true, yield: 10, components: [{ stock_item_id: syrup.id, qty: 1 }] }, 400); // a loop
  await api('POST', `/stock/items/${syrup.id}/produce`, { batches: 2 });
  const s2 = (await api('GET', '/stock')).items;
  assert.strictEqual(s2.find((i) => i.id === syrup.id).on_hand, 2000);
  assert.strictEqual(s2.find((i) => i.id === sugar.id).on_hand, 3800);
  assert.strictEqual(s2.find((i) => i.id === water.id).on_hand, 3800);
  ok('a batch of syrup uses its sugar and water and adds the syrup at their cost');

  // ---- counting the shelf, the trace, and the categories
  const cnt = await api('POST', '/stock/count', { category: 'counting', lines: [{ stock_item_id: teaBag.id, counted: 190 }, { stock_item_id: cup.id, counted: '' }] });
  assert.strictEqual(cnt.lines.length, 1);
  assert.ok((await api('GET', '/stock/counts'))[0].lines.length === 1);
  const today = new Date(); const k = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const tr = await api('GET', `/stock/trace?from=${k}&to=${k}`);
  const sugarRow = tr.rows.find((r) => r.id === sugar.id);
  near(sugarRow.closing, 3800, 'trace closing');
  await api('POST', '/stock/categories', { from: 'Kitchen', name: 'Bar' });
  assert.strictEqual((await api('GET', '/stock')).items.find((i) => i.id === sugar.id).category, 'Bar');
  ok('counts, the trace (opening + in − out = closing) and renaming a category all follow the ledger');

  console.log(`\n✓ ${passed} passed, 0 failed`);
  server.close();
  process.exit(0);
}
main().catch((e) => { console.error('✗', e.message); process.exit(1); });
