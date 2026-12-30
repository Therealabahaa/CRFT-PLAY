'use strict';

// What an item cost the last time it was bought, and what a dearer delivery does to the prices you sell at.
module.exports = function priceChanges({ db, roundMoney, useCost, itemSizes, sizeQty }) {
  db.exec('CREATE INDEX IF NOT EXISTS purchase_item_history ON purchase_items(ingredient_id, purchase_id)');
  const RISE = 5; // per cent: smaller changes are the usual ups and downs of the market

  // the price of one unit (g, ml, piece) in the delivery before this one; free goods say nothing about the price
  const before = db.prepare(
    `SELECT SUM(total_cost) / SUM(base_qty) price FROM purchase_items
    WHERE ingredient_id = @id AND total_cost > 0 AND purchase_id =
      (SELECT MAX(purchase_id) FROM purchase_items WHERE ingredient_id = @id AND purchase_id < @purchase AND total_cost > 0)`
  );
  const previousPrice = (id, purchase) => before.get({ id, purchase })?.price ?? null;

  // the items of a delivery that cost at least 5% more than the time before
  function rises(purchase) {
    return db
      .prepare(
        `SELECT i.ingredient_id id, g.name, g.unit, SUM(i.total_cost) / SUM(i.base_qty) price
      FROM purchase_items i JOIN ingredients g ON g.id = i.ingredient_id
      WHERE i.purchase_id = ? AND i.total_cost > 0 GROUP BY i.ingredient_id ORDER BY MIN(i.id)`
      )
      .all(purchase)
      .map((g) => ({ ...g, was: previousPrice(g.id, purchase) }))
      .filter((g) => g.was > 0)
      .map((g) => ({ ...g, percent: (g.price / g.was - 1) * 100 }))
      .filter((g) => g.percent >= RISE - 1e-6);
  }

  // The items on sale made with them, dearest change first: what one costs at the old and at the new price. The rest of the recipe is
  // priced as it is today. An item sold in sizes is shown in its first size.
  function affected(list) {
    const was = new Map(list.map((g) => [g.id, g.was])),
      now = new Map(list.map((g) => [g.id, g.price]));
    const items = new Map();
    for (const r of db
      .prepare(
        `SELECT i.id, i.name, i.price, i.sizes, r.ingredient_id, r.qty FROM items i JOIN recipes r ON r.item_id = i.id
      WHERE i.active = 1 AND i.inventory_mode != 'none' ORDER BY i.sort, i.name`
      )
      .all()) {
      if (!items.has(r.id)) {
        const size = itemSizes(r)[0];
        items.set(r.id, {
          name: r.name + (size ? ` (${size.name})` : ''),
          price: size?.price ?? r.price,
          size,
          was: 0,
          cost: 0,
        });
      }
      const item = items.get(r.id),
        qty = sizeQty(r, item.size);
      item.was += qty * useCost(r.ingredient_id, 0, was);
      item.cost += qty * useCost(r.ingredient_id, 0, now);
    }
    return [...items.values()]
      .filter((i) => i.cost - i.was > 1e-9)
      .sort((a, b) => b.cost - b.was - (a.cost - a.was))
      .map(({ size, ...i }) => ({
        ...i,
        was: roundMoney(i.was),
        cost: roundMoney(i.cost),
        profit: roundMoney(i.price - i.cost),
      }));
  }

  return { previousPrice, rises, affected };
};
