'use strict';

const { HttpError } = require('../validation');

module.exports = function recipeQueries({
  db,
  messageText,
  platformPrices,
  itemSizes,
  sizeQty,
  planAllows,
  roundMoney,
  q4,
  isTracked,
  isStocked,
  useCost,
}) {
  const ing = (id) => {
    const g = db.prepare('SELECT * FROM ingredients WHERE id = ?').get(Number(id));
    if (!g) throw new HttpError(404, messageText('Inventory item not found'));
    return g;
  };
  const activeIng = (id) => {
    const g = ing(id);
    if (!g.active) throw new HttpError(400, messageText`${g.name} is disabled`);
    return g;
  };
  const usedInRecipes = (id) =>
    db
      .prepare(
        'SELECT DISTINCT i.name FROM recipes r JOIN items i ON i.id = r.item_id WHERE r.ingredient_id = ?'
      )
      .all(id)
      .map((r) => r.name)
      .concat(
        db
          .prepare('SELECT name, options FROM items')
          .all()
          .flatMap((i) =>
            JSON.parse(i.options || '[]')
              .filter((o) => o.ingredient_id === Number(id))
              .map((o) => `${i.name} (add-on “${o.name}”)`)
          )
      );

  // The recipe book for cashiers and baristas: every item on the menu with what goes into one and how much, plus its add-ons — so anyone at the
  // counter can look up how a drink is made. Read-only, and never the costs or stock levels (those stay with the manager).
  function recipeBook() {
    const items = db
      .prepare(
        'SELECT id, category_id, name, description, price, talabat_price, options, sizes, inventory_mode FROM items WHERE active = 1 ORDER BY sort, name'
      )
      .all();
    const lines = db
      .prepare(
        'SELECT r.item_id, r.ingredient_id, g.name, g.unit, r.qty FROM recipes r JOIN ingredients g ON g.id = r.ingredient_id ORDER BY r.rowid'
      )
      .all();
    const prices = platformPrices();
    const ingName = new Map(
      db
        .prepare('SELECT id, name, unit FROM ingredients')
        .all()
        .map((g) => [g.id, g])
    );
    return {
      categories: db.prepare('SELECT id, name FROM categories ORDER BY sort, id').all(),
      items: items.map((i) => ({
        id: i.id,
        category_id: i.category_id,
        name: i.name,
        description: i.description,
        price: i.price,
        delivery_prices: prices.get(i.id) || {},
        talabat_price: i.talabat_price,
        sizes: itemSizes(i),
        ready: i.inventory_mode === 'simple',
        recipe:
          i.inventory_mode === 'recipe'
            ? lines
                .filter((l) => l.item_id === i.id)
                .map((l) => ({
                  name: l.name,
                  qty: l.qty,
                  unit: l.unit,
                  ...(itemSizes(i).length ? { sizes: itemSizes(i).map((z) => sizeQty(l, z)) } : {}),
                }))
            : [],
        options: JSON.parse(i.options || '[]').map((o) => {
          const g = ingName.get(o.ingredient_id);
          return {
            name: o.name,
            price: o.price,
            pick: !!o.pick,
            multi: !!o.multi,
            ingredient: g?.name || null,
            qty: g ? o.qty : null,
            unit: g?.unit || null,
          };
        }),
      })),
    };
  }

  // ⬇ the recipe sheet: the menu as it is now, in the same columns the import reads — download, fill in or change, import again
  function recipeSheet() {
    const cats = new Map(
      db
        .prepare('SELECT id, name FROM categories')
        .all()
        .map((c) => [c.id, c.name])
    );
    const rec = db
      .prepare(
        'SELECT r.item_id, g.name, g.unit, g.cost, r.qty FROM recipes r JOIN ingredients g ON g.id = r.ingredient_id ORDER BY r.rowid'
      )
      .all();
    const rows = [];
    for (const it of db
      .prepare('SELECT * FROM items ORDER BY (category_id IS NULL), category_id, sort, name')
      .all()) {
      const lines = it.inventory_mode === 'recipe' ? rec.filter((r) => r.item_id === it.id) : [];
      const first = [it.name, cats.get(it.category_id) || '', it.price];
      if (!lines.length) {
        rows.push(first);
        continue;
      }
      lines.forEach((l, n) =>
        rows.push([
          ...(n ? ['', '', ''] : first),
          l.name,
          l.qty,
          l.unit,
          l.cost > 0 ? roundMoney(l.cost * (l.unit === 'pcs' ? 1 : 1000)) : '',
        ])
      );
    }
    return { rows, recipes: planAllows('pro') };
  }

  // Daily usage is the average quantity sold per day over the last 14 days.
  function listIngredients({ user }) {
    const rows = db
      .prepare(
        `SELECT g.*, COALESCE((SELECT -SUM(l.change) FROM inventory_log l WHERE l.ingredient_id = g.id
    AND l.reason IN ('sale', 'sale_reversal') AND l.created_at >= datetime('now', '-14 days')), 0) / 14.0 AS daily_use,
    EXISTS(SELECT 1 FROM inventory_log h WHERE h.ingredient_id = g.id) AS has_history FROM ingredients g ORDER BY g.name`
      )
      .all();
    const comps = db
      .prepare(
        'SELECT c.prepared_id, c.component_id, c.qty, g.name, g.unit FROM batch_components c JOIN ingredients g ON g.id = c.component_id'
      )
      .all();
    // Preserve SQLite row order without rescanning every component for every ingredient.
    const byPrepared = new Map();
    for (const component of comps) {
      if (!byPrepared.has(component.prepared_id)) byPrepared.set(component.prepared_id, []);
      byPrepared.get(component.prepared_id).push(component);
    }
    const codes = new Map(
      db
        .prepare("SELECT id, barcode, more_barcodes FROM items WHERE barcode <> ''")
        .all()
        .map((i) => [i.id, [i.barcode, ...JSON.parse(i.more_barcodes)]])
    );
    for (const g of rows) {
      g.barcodes = codes.get(g.product_id) || []; // 🛒 a delivery is received by scanning
      g.components = byPrepared.get(g.id) || [];
      g.tracked = isTracked(g);
      g.stocked = isStocked(g); // 📦 not tracked: no stock number, no count, no alerts (its cost still counts)
      g.use_cost = useCost(g.id); // what one usable unit costs (trim loss; a made-on-demand item: its ingredients)
      if (user.role !== 'admin') {
        delete g.cost;
        delete g.use_cost;
        g.components = [];
      }
    }
    return rows;
  }

  const ingredientCategories = () => db.prepare('SELECT id, name FROM ing_categories ORDER BY name').all();

  // Day-by-day history of one ingredient (last 90 days) with the balance at the end of each day
  function ingredientLedger({ params }) {
    const g = ing(params.id);
    const rows = db
      .prepare(
        `SELECT date(created_at, 'localtime') d, reason, SUM(change) c FROM inventory_log WHERE ingredient_id = ? AND created_at >= datetime('now', '-90 days')
    GROUP BY d, reason ORDER BY d DESC`
      )
      .all(g.id);
    const byDay = new Map();
    for (const r of rows) {
      const d = byDay.get(r.d) || { date: r.d, received: 0, used: 0, waste: 0, adjust: 0, net: 0 };
      if (['purchase', 'initial', 'opening', 'production'].includes(r.reason)) d.received += r.c;
      else if (['sale', 'sale_reversal', 'production_use', 'staff_drink'].includes(r.reason)) d.used -= r.c;
      else if (r.reason === 'waste') d.waste -= r.c;
      else d.adjust += r.c;
      d.net += r.c;
      byDay.set(r.d, d);
    }
    let bal = g.stock;
    const days = [...byDay.values()].map((d) => {
      const end = bal;
      bal -= d.net;
      return {
        ...d,
        end_balance: roundMoney(end),
        received: q4(d.received),
        used: q4(d.used),
        waste: q4(d.waste),
        adjust: q4(d.adjust),
      };
    });
    return { ingredient: g, days };
  }

  return {
    recipeBook,
    recipeSheet,
    listIngredients,
    ingredientCategories,
    ingredientLedger,
    ing,
    activeIng,
    usedInRecipes,
  };
};
