'use strict';

const { HttpError, str, num } = require('../validation');

// The till and the phone menu share this query.
function buildMenuQuery(STOCKED_SQL) {
  return `SELECT i.*,
  (SELECT hash FROM item_photos WHERE item_id = i.id) AS photo,
  CASE WHEN i.barcode<>'' AND i.inventory_mode='simple' THEN (SELECT g.stock FROM ingredients g WHERE g.product_id=i.id LIMIT 1) END barcode_stock,
  (i.barcode<>'' AND (i.inventory_mode='none' OR NOT EXISTS(SELECT 1 FROM recipes r JOIN ingredients g ON g.id=r.ingredient_id WHERE r.item_id=i.id AND (${STOCKED_SQL()} OR (g.is_prepared AND g.on_demand)) AND r.qty>0))) AS barcode_untracked,
  (i.inventory_mode != 'none' AND EXISTS(SELECT 1 FROM recipes r JOIN ingredients g ON g.id = r.ingredient_id WHERE r.item_id = i.id AND ${STOCKED_SQL()} AND g.stock < r.qty * 100.0 / g.yield_pct)) AS out_of_stock FROM items i`;
}

function createCatalog({
  db,
  tx,
  broadcast,
  getSettings,
  messageText,
  menuQuery,
  useCost,
  itemSizes,
}) {
  function menuData(all) {
    const categories = db.prepare('SELECT * FROM categories ORDER BY sort, id').all();
    const items = db
      .prepare(menuQuery + (all ? '' : ' WHERE i.active = 1') + ' ORDER BY i.sort, i.name')
      .all()
      .map((i) => ({
        ...i,
        more_barcodes: JSON.parse(i.more_barcodes),
        options: JSON.parse(i.options || '[]'),
        sizes: itemSizes(i),
        out_of_stock: !!i.barcode_untracked || !!i.out_of_stock,
      }));
    if (all) {
      const rec = db
        .prepare(
          'SELECT r.item_id, r.ingredient_id, r.qty, g.name, g.unit, g.cost, g.stock FROM recipes r JOIN ingredients g ON g.id = r.ingredient_id'
        )
        .all(); // cost/stock: the Menu list shows each item's cost, margin and stock
      const uc = new Map();
      for (const r of rec) {
        if (!uc.has(r.ingredient_id)) uc.set(r.ingredient_id, useCost(r.ingredient_id));
        r.cost = uc.get(r.ingredient_id);
      } // per usable unit (trim loss, made on demand)
      const grouped = new Map();
      for (const r of rec) {
        if (!grouped.has(r.item_id)) grouped.set(r.item_id, []);
        grouped.get(r.item_id).push(r);
      }
      for (const i of items) i.recipe = grouped.get(i.id) || [];
    }
    return {
      categories,
      items,
      staff_drinks:
        getSettings().staff_drinks_on === '1' &&
        !!db.prepare('SELECT 1 FROM staff_drink_rules LIMIT 1').get(),
    };
  }

  function addCategory({ body }) {
    if (!str(body.name)) throw new HttpError(400, messageText('Name required'));
    const id = Number(
      db
        .prepare('INSERT INTO categories(name, sort) VALUES (?,?)')
        .run(str(body.name, 60), num(body.sort)).lastInsertRowid
    );
    broadcast('menu');
    return { id };
  }

  function editCategory({ params, body }) {
    db.prepare('UPDATE categories SET name = ?, sort = ? WHERE id = ?').run(
      str(body.name, 60),
      num(body.sort),
      Number(params.id)
    );
    broadcast('menu');
    return { ok: true };
  }

  function deleteCategory({ params }) {
    if (db.prepare('SELECT COUNT(*) c FROM items WHERE category_id = ?').get(Number(params.id)).c)
      throw new HttpError(400, messageText('Move or delete the items in this category first'));
    db.prepare('DELETE FROM categories WHERE id = ?').run(Number(params.id));
    broadcast('menu');
    return { ok: true };
  }

  // 📋 Duplicate: a copy of an item with its price, category, sizes, choices and recipe, hidden until it is checked
  // ("Chicken burger" → "Spicy chicken burger": copy it, then change one line). A ready-made product's own stock is not copied.
  function duplicateItem({ params, body }) {
    const it = db.prepare('SELECT * FROM items WHERE id = ?').get(Number(params.id));
    if (!it) throw new HttpError(404, messageText('Product not found'));
    const taken = (n) => db.prepare('SELECT 1 FROM items WHERE lower(name) = lower(?)').get(n);
    let name = str(body?.name, 80);
    if (!name) {
      name = messageText`${it.name} (copy)`.slice(0, 80);
      for (let n = 2; taken(name) && n < 50; n++) name = messageText`${it.name} (copy ${n})`.slice(0, 80);
    }
    const id = tx(() => {
      const cols = db
        .prepare('PRAGMA table_info(items)')
        .all()
        .map((c) => c.name)
        .filter((c) => !['id', 'name', 'active', 'inventory_mode', 'barcode', 'more_barcodes'].includes(c)); // 🛒 a copy is another product: no barcode
      const nid = Number(
        db
          .prepare(
            `INSERT INTO items(name, active, inventory_mode, ${cols.join(', ')}) SELECT ?, 0, ?, ${cols.join(', ')} FROM items WHERE id = ?`
          )
          .run(name, it.inventory_mode === 'recipe' ? 'recipe' : 'none', it.id).lastInsertRowid
      );
      if (it.inventory_mode === 'recipe')
        db.prepare(
          'INSERT INTO recipes(item_id, ingredient_id, qty) SELECT ?, ingredient_id, qty FROM recipes WHERE item_id = ?'
        ).run(nid, it.id);
      db.prepare(
        'INSERT INTO item_photos(item_id, hash, data) SELECT ?, hash, data FROM item_photos WHERE item_id = ?'
      ).run(nid, it.id);
      return nid;
    });
    broadcast('menu');
    return { id, name };
  }

  return { menuData, addCategory, editCategory, deleteCategory, duplicateItem };
}

module.exports = { buildMenuQuery, createCatalog };
