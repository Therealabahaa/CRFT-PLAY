'use strict';

const { HttpError, str } = require('../validation');

// Menu from an Excel sheet: a check first, then the same file saved.
module.exports = function sheetImport({
  messageText,
  planAllows,
  roundMoney,
  db,
  q4,
  itemSizes,
  tx,
  broadcast,
  route,
  getSettings,
  itemBarcode,
  checkExpiry,
  createProduct,
}) {
  // ⬆ Menu → Import from Excel: dishes, prices and recipes from one sheet (an .xlsx or .csv), so a 80-dish restaurant is set up in minutes instead of
  // days. One row per ingredient line; the dish name (with its category and price) on its first row, blank on the rows under it. Missing categories and
  // ingredients are made; a dish that exists gets the new price / category and its recipe replaced. First a dry run (what would change, row by row
  // problems), then the same file again with apply: true. Nothing is saved if any row has a problem. Headers in English or Arabic, any column order.
  const sheetRead = require('../../sheet-read.js');
  const IMPORT_COLS = {
    // a header is matched after lower-casing and squashing spaces; the first rule that fits wins
    cost: (h) => /ingredient (price|cost)|price of 1|cost of 1|سعر الخام|تكلفة الخام|سعر المكو/.test(h),
    ingredient: (h) =>
      /^(ingredient|ingredients|stock item|الخامة|الخامات|المكون|المكوّن|المكونات)$/.test(h) ||
      /^ingredient\b/.test(h),
    dish: (h) => /^(dish|item|product|menu item|item name|name|الصنف|الطبق|المنتج|اسم الصنف|الوجبة)$/.test(h),
    category: (h) => /^(category|section|القسم|الفئة|التصنيف)$/.test(h),
    price: (h) => /^(price|menu price|selling price|السعر|سعر البيع)$/.test(h),
    qty: (h) => /^(amount|quantity|qty|الكمية|المقدار)$/.test(h),
    unit: (h) => /^(unit|الوحدة)$/.test(h),
  };
  const IMPORT_UNITS = [
    [/^(g|gr|gm|gram|grams|جم|جرام|غ|غرام)$/, 'g', 1],
    [/^(kg|kilo|kilos|kilogram|kilograms|كيلو|كجم|كغ|كيلوجرام)$/, 'g', 1000],
    [/^(ml|millilitre|milliliter|مل|ملي)$/, 'ml', 1],
    [/^(l|lt|ltr|litre|liter|litres|liters|لتر)$/, 'ml', 1000],
    [/^(pcs|pc|piece|pieces|unit|units|each|قطعة|قطع|حبة|حبات|عدد)$/, 'pcs', 1],
  ];
  const sheetNum = (v) => {
    const t = String(v ?? '')
      .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
      .replace(/[٬,](?=\d{3}\b)/g, '')
      .replace('٫', '.')
      .replace(/[^\d.\-]/g, '');
    return t === '' ? null : Number(t);
  };
  function importMenuSheet(rows, apply) {
    const norm = (h) =>
      String(h || '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
    let head = -1,
      col = {};
    for (let r = 0; r < Math.min(rows.length, 10) && head < 0; r++) {
      const c = {};
      (rows[r] || []).forEach((h, i) => {
        const k = Object.keys(IMPORT_COLS).find((k) => c[k] === undefined && IMPORT_COLS[k](norm(h)));
        if (k) c[k] = i;
      });
      if (c.dish !== undefined && (c.price !== undefined || c.ingredient !== undefined)) {
        head = r;
        col = c;
      }
    }
    if (head < 0)
      throw new HttpError(
        400,
        messageText(
          'The first row must name the columns: Item, Category, Price, Ingredient, Amount, Unit — download the recipe sheet to see how'
        )
      );
    const cell = (row, k) => (col[k] === undefined ? '' : String(row[col[k]] ?? '').trim());
    const withRecipes = planAllows('pro'),
      errors = [],
      warnings = [],
      dishes = new Map();
    let cur = null,
      skipped = 0;
    for (let r = head + 1; r < rows.length; r++) {
      const row = rows[r] || [],
        n = r + 1; // n = the row number Excel shows
      if (!row.some((c) => String(c).trim())) continue;
      const dish = cell(row, 'dish').slice(0, 80);
      if (dish) {
        const k = dish.toLowerCase();
        cur = dishes.get(k) || { name: dish, row: n, category: '', price: null, lines: [] };
        dishes.set(k, cur);
        if (cell(row, 'category')) cur.category = cell(row, 'category').slice(0, 60);
        if (cell(row, 'price')) {
          const p = sheetNum(cell(row, 'price'));
          if (!(p >= 0 && p <= 1e6))
            errors.push({ row: n, msg: messageText`The price of ${dish} is not a number` });
          else cur.price = roundMoney(p);
        }
      }
      const ingName = cell(row, 'ingredient').slice(0, 60);
      if (!ingName) continue;
      if (!withRecipes) {
        skipped++;
        continue;
      }
      if (!cur) {
        errors.push({
          row: n,
          msg: messageText`${ingName} has no item — put the item name on this row or on a row above it`,
        });
        continue;
      }
      const qty = sheetNum(cell(row, 'qty'));
      if (!(qty > 0)) {
        errors.push({ row: n, msg: messageText`Say how much ${ingName} goes into ${cur.name}` });
        continue;
      }
      const u = norm(cell(row, 'unit')).replace(/\.$/, ''),
        unit = u ? IMPORT_UNITS.find(([re]) => re.test(u)) : null;
      if (u && !unit) {
        errors.push({
          row: n,
          msg: messageText`Unknown unit “${cell(row, 'unit')}” for ${ingName} — use g, kg, ml, L or pcs`,
        });
        continue;
      }
      const price = cell(row, 'cost') ? sheetNum(cell(row, 'cost')) : null;
      if (price !== null && !(price >= 0 && price <= 1e7)) {
        errors.push({ row: n, msg: messageText`The price of ${ingName} is not a number` });
        continue;
      }
      cur.lines.push({ name: ingName, qty, kind: unit?.[1] || null, factor: unit?.[2] || 1, price, row: n });
    }
    if (skipped)
      warnings.push(
        messageText('Recipes are in the Pro bundle — only the items, categories and prices were read')
      );
    // ingredients: the ones in Inventory (by name), else new ones made from the sheet (their unit from the first row that says it)
    const known = new Map(
        db
          .prepare('SELECT * FROM ingredients')
          .all()
          .map((g) => [g.name.toLowerCase(), g])
      ),
      fresh = new Map(),
      costFix = new Map();
    for (const d of dishes.values())
      for (const l of d.lines) {
        const k = l.name.toLowerCase(),
          g = known.get(k);
        if (g) {
          if (g.product_id) {
            errors.push({
              row: l.row,
              msg: messageText`${g.name} is a ready-made product on the menu, not an ingredient`,
            });
            continue;
          }
          if (!g.active) {
            errors.push({
              row: l.row,
              msg: messageText`${g.name} is switched off in Inventory — switch it on first`,
            });
            continue;
          }
          if (l.kind && l.kind !== g.unit) {
            errors.push({
              row: l.row,
              msg: messageText`${g.name} is measured in ${g.unit} in Inventory, not ${l.kind}`,
            });
            continue;
          }
          if (l.price > 0 && !(g.cost > 0)) costFix.set(g.id, l.price / (g.unit === 'pcs' ? 1 : 1000)); // a price only fills in a missing one; a known (averaged) price is kept
          l.ingredient_id = g.id;
          l.base = q4(l.qty * l.factor);
          continue;
        }
        const f = fresh.get(k);
        if (!f && !l.kind) {
          errors.push({
            row: l.row,
            msg: messageText`${l.name} is new — say its unit (g, kg, ml, L or pcs)`,
          });
          continue;
        }
        if (f && l.kind && l.kind !== f.unit) {
          errors.push({
            row: l.row,
            msg: messageText`${l.name} is in ${f.unit} on row ${f.row} and in ${l.kind} here — use one kind of unit`,
          });
          continue;
        }
        if (!f) fresh.set(k, { name: l.name, unit: l.kind, cost: 0, row: l.row });
        const nf = fresh.get(k);
        if (l.price > 0 && !nf.cost) nf.cost = l.price / (nf.unit === 'pcs' ? 1 : 1000);
        l.fresh = k;
        l.base = q4(l.qty * l.factor);
      }
    const items = new Map(
      db
        .prepare('SELECT id, name, price, sizes, inventory_mode FROM items')
        .all()
        .map((i) => [i.name.toLowerCase(), i])
    );
    const plan = {
      dishes_new: [],
      dishes_updated: [],
      ingredients_new: [...fresh.values()].map((f) => f.name),
      recipes: 0,
    };
    for (const d of dishes.values()) {
      const it = items.get(d.name.toLowerCase());
      if (!it && d.price === null)
        errors.push({ row: d.row, msg: messageText`${d.name} is new — give it a price` });
      d.recipe = d.lines.length > 0;
      if (it && d.recipe && itemSizes(it).length) {
        warnings.push(
          messageText`${d.name} is sold in sizes — its recipe was not changed (set each size’s amounts in Menu)`
        );
        d.recipe = false;
      } else if (it && d.recipe && it.inventory_mode === 'simple') {
        warnings.push(messageText`${d.name} is bought ready to sell — its recipe was not changed`);
        d.recipe = false;
      }
      if (d.recipe && !d.lines.some((l) => l.ingredient_id || l.fresh)) d.recipe = false;
      (it ? plan.dishes_updated : plan.dishes_new).push(d.name);
      if (d.recipe) plan.recipes++;
    }
    if (!dishes.size)
      errors.push({ row: head + 2, msg: messageText('No items found under the column names') });
    const result = {
      ...plan,
      errors: errors.sort((a, b) => a.row - b.row).slice(0, 60),
      error_count: errors.length,
      warnings: [...new Set(warnings)].slice(0, 30),
      applied: false,
    };
    if (!apply || errors.length) return result;
    tx(() => {
      const cats = new Map(
        db
          .prepare('SELECT id, name FROM categories')
          .all()
          .map((c) => [c.name.toLowerCase(), c.id])
      );
      let sort = db.prepare('SELECT COALESCE(MAX(sort), 0) m FROM categories').get().m;
      const catId = (name) => {
        if (!name) return undefined;
        const k = name.toLowerCase();
        if (!cats.has(k))
          cats.set(
            k,
            Number(
              db.prepare('INSERT INTO categories(name, sort) VALUES (?,?)').run(name, ++sort).lastInsertRowid
            )
          );
        return cats.get(k);
      };
      for (const f of fresh.values())
        f.id = Number(
          db
            .prepare(
              `INSERT INTO ingredients(name, unit, stock, min_stock, cost, purchase_unit, purchase_size) VALUES (?,?,0,0,?,?,?)`
            )
            .run(
              f.name,
              f.unit,
              Math.round(f.cost * 1e6) / 1e6,
              { g: 'Bag', ml: 'Carton', pcs: 'Piece' }[f.unit],
              f.unit === 'pcs' ? 1 : 1000
            ).lastInsertRowid
        );
      for (const [id, cost] of costFix)
        db.prepare('UPDATE ingredients SET cost = ? WHERE id = ?').run(Math.round(cost * 1e6) / 1e6, id);
      for (const d of dishes.values()) {
        let it = items.get(d.name.toLowerCase());
        const cid = catId(d.category);
        if (!it)
          it = {
            id: Number(
              db
                .prepare('INSERT INTO items(category_id, name, price) VALUES (?,?,?)')
                .run(cid ?? null, d.name, d.price).lastInsertRowid
            ),
          };
        else {
          if (d.price !== null && !itemSizes(it).length)
            db.prepare('UPDATE items SET price = ? WHERE id = ?').run(d.price, it.id); // an item in sizes keeps its size prices
          if (cid !== undefined) db.prepare('UPDATE items SET category_id = ? WHERE id = ?').run(cid, it.id);
        }
        if (!d.recipe) continue;
        const lines = new Map(); // the same ingredient twice in one dish: the amounts add up
        for (const l of d.lines) {
          const gid = l.ingredient_id || fresh.get(l.fresh)?.id;
          if (gid) lines.set(gid, q4((lines.get(gid) || 0) + l.base));
        }
        db.prepare('DELETE FROM recipes WHERE item_id = ?').run(it.id);
        for (const [gid, q] of lines)
          db.prepare('INSERT INTO recipes(item_id, ingredient_id, qty) VALUES (?,?,?)').run(it.id, gid, q);
        db.prepare(`UPDATE items SET inventory_mode = 'recipe' WHERE id = ?`).run(it.id);
      }
    });
    broadcast('menu');
    return { ...result, applied: true };
  }
  route('POST', '/api/items/import', [], ({ body, user }) => {
    let buf;
    try {
      buf = Buffer.from(String(body.file || ''), 'base64');
    } catch {
      buf = null;
    }
    if (!buf || !buf.length) throw new HttpError(400, messageText('Choose an Excel file (.xlsx) or a .csv'));
    let rows;
    try {
      rows = sheetRead.readSheet(buf);
    } catch {
      throw new HttpError(
        400,
        messageText('That file could not be read — save it from Excel as .xlsx (or .csv) and try again')
      );
    }
    if (body.products) {
      if (
        getSettings().barcode_sales !== '1' ||
        rows.length < 2 ||
        rows.length > 5001 ||
        rows[0]
          .slice(0, 5)
          .map((x) => String(x).trim().toLowerCase())
          .join(',') !== 'barcode,name,price,cost,stock'
      )
        throw new HttpError(400, messageText('Use the product template with up to 5000 rows.'));
      const known = new Set(
        db
          .prepare(
            "SELECT barcode||'|'||name k FROM items WHERE barcode<>'' UNION SELECT j.value||'|'||i.name FROM items i, json_each(i.more_barcodes) j"
          )
          .all()
          .map((x) => x.k.toLowerCase())
      );
      const products = rows.slice(1).map((r, n) => {
        const [barcode, name, price, unit_cost, opening_qty, expiry] = r.map((v) => str(v));
        const key = (barcode + '|' + (name || barcode)).toLowerCase();
        if (
          !barcode ||
          !itemBarcode(barcode) ||
          known.has(key) ||
          [price, unit_cost, opening_qty].some((v) => !v || !(+v >= 0 && +v <= 1e9)) ||
          !Number.isInteger(+opening_qty)
        )
          throw new HttpError(400, messageText('Invalid or duplicate product row') + ' ' + (n + 2));
        known.add(key);
        if (expiry) checkExpiry(expiry);
        return { barcode, name, price, unit_cost, opening_qty, expiry };
      });
      if (body.apply === true) {
        tx(() => {
          for (const p of products) createProduct(p, user);
        });
        broadcast('menu');
      }
      return { count: products.length, preview: products.slice(0, 10) };
    }
    return importMenuSheet(rows.slice(0, 5000), body.apply === true);
  });
};
