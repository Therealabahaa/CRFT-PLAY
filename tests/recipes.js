'use strict';
// 🍽 Recipes made easier: import the menu and recipes from Excel, the recipe sheet, duplicate an item, trim loss, made-on-demand items,
// and tracking only the important items (or none: recipes for the cost only). Food cost stays right whatever is tracked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { readSheet } = require('../sheet-read.js');

async function cafe(t, plan = 'max') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-recipes-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  let log = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: plan }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', text => { log += text; });
  t.after(async () => { if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  const as = token => async (method, endpoint, body, status = 200) => {
    const r = await fetch('http://127.0.0.1:' + port + endpoint, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, status, method + ' ' + endpoint + ' ' + JSON.stringify(data));
    return data;
  };
  const owner = as((await as('')('POST', '/api/login', { user_id: 1, pin: '1234' })).token);
  await owner('PUT', '/api/settings', { language: 'en' });
  return owner;
}
const { xlsxBlob } = require('../public/workbook');
async function xlsx(headers, rows) {
  return Buffer.from(await xlsxBlob(headers, rows).arrayBuffer());
}
const b64 = s => Buffer.from(s, 'utf8').toString('base64');
const ing = async (owner, name) => (await owner('GET', '/api/ingredients')).find(g => g.name === name);

test('the sheet reader reads the app’s own .xlsx and Excel-style .csv files', async () => {
  const rows = readSheet(await xlsx(['Dish', 'Price'], [['Latte & co <b>', 55], ['شاي', 20.5]]));
  assert.deepEqual(rows, [['Dish', 'Price'], ['Latte & co <b>', '55'], ['شاي', '20.5']]);
  assert.deepEqual(readSheet(Buffer.from('﻿Dish;Price\n"Big; ""burger""";120\r\nFries;40\n')), [['Dish', 'Price'], ['Big; "burger"', '120'], ['Fries', '40']]);
});

// the parts of a zip whose files are stored as they are (method 0 — how xlsxBlob writes them), and a zip made that way
function storedParts(buf) {
  const out = new Map();
  for (let p = 0; buf.readUInt32LE(p) === 0x04034b50;) {
    const size = buf.readUInt32LE(p + 18), nlen = buf.readUInt16LE(p + 26), xlen = buf.readUInt16LE(p + 28);
    out.set(buf.toString('utf8', p + 30, p + 30 + nlen), buf.toString('utf8', p + 30 + nlen + xlen, p + 30 + nlen + xlen + size));
    p += 30 + nlen + xlen + size;
  }
  return out;
}
function storedZip(files) { // the sheet reader does not check CRCs, so they are left 0 here
  const parts = [], dir = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, n, d); dir.push(c, n); off += 30 + n.length + d.length;
  }
  const end = Buffer.alloc(22), dirBuf = Buffer.concat(dir);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(dir.length / 2, 8); end.writeUInt16LE(dir.length / 2, 10); end.writeUInt32LE(dirBuf.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, dirBuf, end]);
}

test('every Excel file the app downloads is well-formed, so Excel opens it', async () => {
  // a bare "&" in the sheet's name (as crft Café had) made Excel refuse every download, the recipe sheet included
  for (const [name, text] of storedParts(await xlsx(['Dish', 'Price'], [['Latte & co <b>', 55]]))) {
    assert.doesNotMatch(text, /&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i, name + ' has a bare & — Excel cannot open the file');
  }
  assert.match(storedParts(await xlsx(['Dish'], [])).get('xl/workbook.xml'), /<sheet name="crft Play"/);
});

test('the sheet reader keeps Excel’s row numbers when it saved an empty row as <row … />', () => {
  // Excel writes an empty row that has a height or a format as <row r="3" … />; it must not swallow the row after it
  const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
    + '<row r="2" spans="1:2" ht="24" customHeight="1"/><row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>120</v></c></row>'
    + '<row r="4" ht="20" customHeight="1"/><row r="5" ht="20"/><row r="6"><c r="A6" t="inlineStr"><is><t>Tea</t></is></c><c r="B6" s="2"/><c r="C6"><v>15</v></c></row></sheetData></worksheet>';
  const buf = storedZip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Menu" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Dish</t></si><si><t>Price</t></si><si/><si><r><t>Bur</t></r><r><t>ger</t></r></si></sst>', // <si/> = an empty text that keeps its place
    'xl/worksheets/sheet1.xml': sheet });
  assert.deepEqual(readSheet(buf), [['Dish', 'Price'], [], ['Burger', '120'], [], [], ['Tea', '', '15']]);
});

test('import from Excel: dry run, row problems, apply, recipe sheet, duplicate', async t => {
  const owner = await cafe(t);
  await owner('POST', '/api/ingredients', { name: 'Bun', unit: 'pcs', cost: 4 });
  const oldItem = await owner('POST', '/api/items', { name: 'Chicken burger', price: 100 });

  // problems are listed by row and nothing is saved
  const bad = await owner('POST', '/api/items/import', { file: b64('Dish,Category,Price,Ingredient,Amount,Unit\nVeggie wrap,Wraps,,Tortilla,1,cup\nFries,Sides,45,Potato,,kg\n,,,Salt,2,g\n') });
  assert.equal(bad.applied, false);
  assert.deepEqual(bad.errors.map(e => e.row), [2, 2, 3]);
  assert.match(bad.errors.map(e => e.msg).join(' | '), /Unknown unit “cup”.*new — give it a price|new — give it a price.*Unknown unit/);
  assert.equal((await owner('GET', '/api/menu?all=1')).items.length, 1);

  // a real .xlsx: Arabic headers too, a kg amount, a price for 1 kg, the dish name only on its first row
  const file = (await xlsx(['الصنف', 'القسم', 'السعر', 'الخامة', 'الكمية', 'الوحدة', 'سعر الخامة (للكيلو / اللتر / القطعة)'], [
    ['Chicken burger', 'Burgers', 120, 'Chicken breast', 0.15, 'kg', 300],
    ['', '', '', 'Bun', 1, 'pcs', 6],
    ['', '', '', 'Cheese slice', 1, 'قطعة', 5],
    ['Lemonade', 'Drinks', 35, 'Lemon juice', 50, 'ml', 80],
    ['Water', 'Drinks', 10],
  ])).toString('base64');
  const dry = await owner('POST', '/api/items/import', { file });
  assert.deepEqual(dry.errors, []);
  assert.deepEqual(dry.dishes_new, ['Lemonade', 'Water']);
  assert.deepEqual(dry.dishes_updated, ['Chicken burger']);
  assert.deepEqual(dry.ingredients_new, ['Chicken breast', 'Cheese slice', 'Lemon juice']);
  assert.equal(dry.recipes, 2);
  assert.equal(dry.applied, false);
  assert.equal((await owner('GET', '/api/menu?all=1')).items.length, 1, 'a dry run saves nothing');
  const done = await owner('POST', '/api/items/import', { file, apply: true });
  assert.equal(done.applied, true);
  const menu = await owner('GET', '/api/menu?all=1');
  const burger = menu.items.find(i => i.id === oldItem.id);
  assert.equal(burger.price, 120);
  assert.equal(burger.inventory_mode, 'recipe');
  assert.deepEqual(burger.recipe.map(r => [r.name, r.qty]).sort(), [['Bun', 1], ['Cheese slice', 1], ['Chicken breast', 150]]);
  assert.equal(menu.categories.find(c => c.id === burger.category_id).name, 'Burgers');
  const chicken = await ing(owner, 'Chicken breast');
  assert.equal(chicken.unit, 'g'); assert.equal(chicken.cost, 0.3, '300 for 1 kg = 0.3 a gram');
  assert.equal((await ing(owner, 'Bun')).cost, 4, 'a price already known is kept');
  assert.equal((await ing(owner, 'Lemon juice')).cost, 0.08);
  assert.equal(menu.items.find(i => i.name === 'Water').inventory_mode, 'none');

  // the recipe sheet gives the same back, ready to import again
  const sheet = await owner('GET', '/api/items/recipe-sheet');
  assert.deepEqual(sheet.rows.find(r => r[0] === 'Chicken burger'), ['Chicken burger', 'Burgers', 120, 'Chicken breast', 150, 'g', 300]);
  assert.ok(sheet.rows.some(r => r[0] === '' && r[3] === 'Bun' && r[4] === 1 && r[5] === 'pcs' && r[6] === 4));
  const again = await owner('POST', '/api/items/import', { file: (await xlsx(['Dish', 'Category', 'Price', 'Ingredient', 'Amount', 'Unit', 'Ingredient price (1 kg / 1 L / 1 piece)'], sheet.rows)).toString('base64') });
  assert.deepEqual(again.errors, []); assert.deepEqual(again.dishes_new, []); assert.deepEqual(again.ingredients_new, []);

  // a unit that does not match the item in Inventory
  const clash = await owner('POST', '/api/items/import', { file: b64('Dish,Price,Ingredient,Amount,Unit\nShake,50,Lemon juice,100,g\n') });
  assert.match(clash.errors[0].msg, /measured in ml/);

  // 📋 duplicate: the recipe comes along, the copy waits hidden
  const copy = await owner('POST', `/api/items/${oldItem.id}/duplicate`, {});
  assert.equal(copy.name, 'Chicken burger (copy)');
  const c = (await owner('GET', '/api/menu?all=1')).items.find(i => i.id === copy.id);
  assert.equal(c.active, 0); assert.equal(c.price, 120); assert.equal(c.recipe.length, 3); assert.equal(c.category_id, burger.category_id);
  assert.equal((await owner('POST', `/api/items/${oldItem.id}/duplicate`, {})).name, 'Chicken burger (copy 2)');
});

test('recipes are in Pro: a Starter lounge imports names and prices only', async t => {
  const owner = await cafe(t, 'starter');
  const r = await owner('POST', '/api/items/import', { file: b64('Dish,Price,Ingredient,Amount,Unit\nTea,15,Tea leaves,3,g\n'), apply: true });
  assert.equal(r.applied, true); assert.equal(r.recipes, 0);
  assert.match(r.warnings.join(' '), /Pro bundle/);
  assert.equal((await owner('GET', '/api/menu')).items[0].name, 'Tea');
});

test('trim loss, made on demand, and tracking only the important items', async t => {
  const owner = await cafe(t);
  const mk = async (name, unit, cost, stock, extra = {}) => (await owner('POST', '/api/ingredients', { name, unit, cost, stock, ...extra })).id;
  const beef = await mk('Beef', 'g', 0.4, 10000, { yield_pct: 80 });
  const bun = await mk('Bun', 'pcs', 5, 100);
  const tomato = await mk('Tomato', 'g', 0.02, 5000);
  const sauce = await mk('Burger sauce', 'ml', 0, 0);
  await owner('PUT', `/api/ingredients/${sauce}/batch`, { enabled: true, yield: 1000, components: [{ ingredient_id: tomato, qty: 1200 }], on_demand: true });
  const burger = await owner('POST', '/api/items', { name: 'Burger', price: 150 });
  await owner('PUT', `/api/items/${burger.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: beef, qty: 160 }, { ingredient_id: bun, qty: 1 }, { ingredient_id: sauce, qty: 50 }] });

  // costs: beef 160 g usable = 200 g bought (×0.4 = 80); sauce 50 ml = 60 g tomato (×0.02 = 1.2); bun 5 → 86.2
  const menuItem = (await owner('GET', '/api/menu?all=1')).items.find(i => i.id === burger.id);
  assert.equal(Math.round(menuItem.recipe.reduce((a, r) => a + r.qty * r.cost, 0) * 100) / 100, 86.2);
  assert.equal(menuItem.out_of_stock, false, 'the sauce holds no stock, but it is made when sold');
  assert.equal((await ing(owner, 'Beef')).use_cost, 0.5);

  await owner('POST', '/api/shifts/open', {});
  const sell = ref => owner('POST', '/api/orders', { items: [{ item_id: burger.id, qty: 1 }], pay: { method: 'cash' }, client_ref: ref });
  const o1 = await sell('s1');
  assert.equal((await ing(owner, 'Beef')).stock, 9800, '160 g on the plate takes 200 g of beef');
  assert.equal((await ing(owner, 'Tomato')).stock, 4940, '50 ml of sauce = 60 g of tomato');
  assert.equal((await ing(owner, 'Burger sauce')).stock, 0);
  assert.equal((await ing(owner, 'Bun')).stock, 99);
  const day = new Date().toLocaleDateString('sv');
  const cogs = async () => (await owner('GET', `/api/reports/overview?from=${day}&to=${day}`)).current.cogs;
  assert.equal(await cogs(), 86.2);

  // ⭐ only the important items: beef stays tracked, the bun and tomato do not move any more — but their cost still counts
  let tr = await owner('GET', '/api/inventory/tracking');
  assert.equal(tr.mode, 'all');
  assert.equal(tr.items[0].name, 'Beef', 'sorted by what was used, most expensive first');
  await owner('PUT', '/api/inventory/tracking', { mode: 'key', key_ids: [] }, 400);
  await owner('PUT', '/api/inventory/tracking', { mode: 'key', key_ids: [beef] });
  const o2 = await sell('s2');
  assert.equal((await ing(owner, 'Beef')).stock, 9600);
  assert.equal((await ing(owner, 'Bun')).stock, 99, 'not tracked: the stock number stays');
  assert.equal((await ing(owner, 'Tomato')).stock, 4940);
  assert.equal(await cogs(), 172.4, 'the food cost is still complete');
  const g = await ing(owner, 'Bun');
  assert.equal(g.tracked, false); assert.equal(g.stocked, false);
  assert.deepEqual((await owner('GET', '/api/inventory/reconcile')).drift, [], 'the ledger check ignores rows that did not move stock');
  await owner('POST', '/api/inventory/count', { category: 'counting', lines: [{ ingredient_id: bun, counted: 50 }] }, 400);
  assert.ok(!(await owner('GET', `/api/inventory/trace?from=${day}&to=${day}`)).rows.some(r => r.id === bun));

  // cancelling gives back only what really went out: o1 (all tracked then) returns its bun, o2 (bun not tracked) does not
  await owner('POST', `/api/orders/${o2.id}/cancel`, { mode: 'mistake' });
  assert.equal((await ing(owner, 'Beef')).stock, 9800);
  assert.equal((await ing(owner, 'Bun')).stock, 99);
  await owner('PUT', '/api/inventory/tracking', { mode: 'all' });
  await owner('POST', `/api/orders/${o1.id}/cancel`, { mode: 'mistake' });
  assert.equal((await ing(owner, 'Bun')).stock, 100);
  assert.equal((await ing(owner, 'Tomato')).stock, 5000);
  assert.deepEqual((await owner('GET', '/api/inventory/reconcile')).drift, []);

  // nothing tracked: recipes only work out the cost
  await owner('PUT', '/api/inventory/tracking', { mode: 'off' });
  await sell('s3');
  assert.equal((await ing(owner, 'Beef')).stock, 10000);
  assert.equal(await cogs(), 86.2, 'the two cancelled sales count nowhere; the new one has its full cost');
  // a delivery of an untracked item sets its price (no stock to average with)
  await owner('POST', '/api/purchases', { lines: [{ ingredient_id: bun, purchase_unit: 'Piece', purchase_qty: 10, size: 1, total_cost: 70 }] });
  assert.equal((await ing(owner, 'Bun')).cost, 7);
  assert.equal((await ing(owner, 'Bun')).stock, 100);

  // trim % is checked
  await owner('PUT', `/api/ingredients/${beef}`, { yield_pct: 0 }, 400);
  await owner('PUT', `/api/ingredients/${beef}`, { yield_pct: 101 }, 400);
});
