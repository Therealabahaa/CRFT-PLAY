'use strict';

module.exports = function productStock({
  db,
  tx,
  num,
  HttpError,
  messageText,
  itemSizes,
  q4,
  sizeQty,
  broadcast,
  recordPurchase,
  moveStock,
}) {
  function saveRecipe(itemId, lines) {
    db.prepare('DELETE FROM recipes WHERE item_id = ?').run(itemId);
    const ins = db.prepare('INSERT OR REPLACE INTO recipes(item_id, ingredient_id, qty) VALUES (?,?,?)');
    for (const l of (Array.isArray(lines) ? lines : []).filter((x) => x && typeof x === 'object'))
      if (num(l.qty) > 0 && db.prepare('SELECT 1 FROM ingredients WHERE id = ?').get(Number(l.ingredient_id)))
        ins.run(itemId, Number(l.ingredient_id), num(l.qty));
  }
  // Recipe / stock-tracking mode of a product. mode: 'recipe' (several ingredients), 'simple' (one stock item, e.g. a can of Pepsi), 'none' (no inventory).
  // Changing a recipe only affects FUTURE sales — movements already recorded for past sales are never rewritten.

  function setProductRecipe({ params, body }) {
    const id = Number(params.id);
    if (!db.prepare('SELECT 1 FROM items WHERE id = ?').get(id))
      throw new HttpError(404, messageText('Product not found'));
    const mode = ['recipe', 'none'].includes(body.mode) ? body.mode : null; // 'simple' (ready-made) goes through PUT /api/items/:id/ready
    if (!mode) throw new HttpError(400, messageText('Choose how this product uses stock'));
    const item = db.prepare('SELECT sizes FROM items WHERE id = ?').get(id),
      sizes = itemSizes(item);
    const lines = [];
    for (const l of (Array.isArray(body.lines) ? body.lines : []).filter((x) => x && typeof x === 'object')) {
      const qty = q4(num(l.qty));
      // with sizes, l.qty is the first size's amount and l.sizes = { "Large": amount, … } the others'; an ingredient may be in some sizes only
      const per =
        sizes.length && l.sizes && typeof l.sizes === 'object'
          ? Object.fromEntries(sizes.slice(1).map((z) => [z.name, Math.max(0, q4(num(l.sizes[z.name])))]))
          : null;
      if (!(qty > 0) && !(per && Object.values(per).some((q) => q > 0))) continue;
      if (!(qty >= 0)) continue;
      const g = db
        .prepare('SELECT id, name, active, product_id FROM ingredients WHERE id = ?')
        .get(Number(l.ingredient_id));
      if (!g) throw new HttpError(400, messageText('Unknown inventory item in recipe'));
      if (g.product_id)
        throw new HttpError(400, messageText`${g.name} is a ready-made product, not an ingredient`);
      if (!g.active) throw new HttpError(400, messageText`${g.name} is disabled — pick another item`);
      if (lines.some((x) => x.ingredient_id === g.id))
        throw new HttpError(400, messageText`${g.name} appears twice in the recipe`);
      lines.push({ ingredient_id: g.id, qty, per });
    }
    if (mode === 'recipe' && !lines.length)
      throw new HttpError(400, messageText('Add at least one ingredient, or choose "No inventory tracking"'));
    tx(() => {
      db.prepare('UPDATE items SET inventory_mode = ? WHERE id = ?').run(mode, id);
      if (mode === 'recipe') {
        // no longer a ready-made product: let go of its own stock item (hidden if empty, kept as a normal item if not)
        db.prepare(
          'UPDATE ingredients SET product_id = NULL, active = CASE WHEN stock = 0 THEN 0 ELSE active END WHERE product_id = ?'
        ).run(id);
      }
      if (mode !== 'none') {
        db.prepare('DELETE FROM recipes WHERE item_id = ?').run(id);
        const ins = db.prepare('INSERT INTO recipes(item_id, ingredient_id, qty) VALUES (?,?,?)');
        for (const l of lines) ins.run(id, l.ingredient_id, l.qty);
      }
      if (mode === 'recipe' && sizes.length && lines.some((l) => l.per)) {
        // each size's own amounts; the first size is the recipe itself
        const next = sizes.map((z, n) => {
          const { factor, recipe, ...rest } = z;
          return n
            ? {
                ...rest,
                recipe: Object.fromEntries(
                  lines.map((l) => [l.ingredient_id, l.per ? l.per[z.name] : sizeQty(l, z)])
                ),
              }
            : rest;
        });
        db.prepare('UPDATE items SET sizes = ? WHERE id = ?').run(JSON.stringify(next), id);
      }
    });
    broadcast('menu');
    return { ok: true };
  }

  // "Bought ready to sell" (a can of Pepsi, a packaged cookie): the product owns its stock + cost directly. Under the hood it is one inventory
  // item named after the product (so deliveries, counts, waste and history all work), flagged product_id so it is never offered as an ingredient.
  // Body for a NEW ready-made product: { bought: how many you bought, total_paid: what you paid in total, min_stock }. The per-item cost is worked out
  // (total ÷ how many) and the purchase is recorded like any delivery (stock movement + Expense). For an existing one: { cost, min_stock }.
  function setReadyStock({ params, body, user }) {
    const out = tx(() => saveReadyStock(Number(params.id), body, user));
    broadcast('menu');
    return { ok: true, ingredient_id: out };
  }

  function saveReadyStock(id, body, user, fresh = false) {
    const it = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    if (!it) throw new HttpError(404, messageText('Product not found'));
    const min = num(body.min_stock),
      bought = num(body.bought ?? body.stock),
      totalPaid = num(body.total_paid);
    const hasTotal = body.total_paid !== undefined && body.total_paid !== null && body.total_paid !== '';
    if (min < 0 || bought < 0 || totalPaid < 0 || num(body.cost) < 0)
      throw new HttpError(400, messageText('Numbers cannot be negative'));
    let g = db.prepare('SELECT * FROM ingredients WHERE product_id = ?').get(id),
      purchased = false;
    if (!g) {
      const same =
        !fresh &&
        db
          .prepare(
            'SELECT * FROM ingredients WHERE lower(name) = lower(?) AND product_id IS NULL AND is_prepared = 0'
          )
          .get(it.name);
      if (same) {
        // an inventory item with this name already exists: adopt it as this product's stock instead of making a duplicate
        if (db.prepare('SELECT 1 FROM recipes WHERE ingredient_id = ? AND item_id != ?').get(same.id, id))
          throw new HttpError(
            400,
            messageText`“${same.name}” is already used as an ingredient in other recipes`
          );
        db.prepare('UPDATE ingredients SET product_id = ?, active = 1 WHERE id = ?').run(id, same.id);
        g = same;
      } else {
        // ⚖️ sold by weight: the stock is in grams and bought by the kg ("bought" and the costs typed are per kg)
        const kg = it.by_weight ? 1000 : 1,
          pu = it.by_weight ? 'kg' : 'Piece';
        const gid = Number(
          db
            .prepare(
              `INSERT INTO ingredients(name, unit, stock, min_stock, cost, purchase_unit, purchase_size, product_id) VALUES (?,?,0,?,0,?,?,?)`
            )
            .run(it.name, it.by_weight ? 'g' : 'pcs', min * kg, pu, kg, id).lastInsertRowid
        );
        if (bought > 0 && totalPaid > 0) {
          recordPurchase(
            {
              lines: [
                {
                  ingredient_id: gid,
                  purchase_unit: pu,
                  expiry: body.expiry,
                  purchase_qty: bought,
                  size: kg,
                  total_cost: totalPaid,
                },
              ],
              note: `Set up ${it.name}`,
            },
            user
          );
          purchased = true;
        } else if (bought > 0)
          moveStock({
            ingredient_id: gid,
            change: bought * kg,
            expiry: body.expiry,
            type: 'initial',
            note: 'Opening stock',
            user_id: user.id,
          });
        g = { id: gid };
      }
    }
    const kg = it.by_weight ? 1000 : 1; // ⚖️ a weight item: min stock and cost are typed per kg, kept per gram
    db.prepare('UPDATE ingredients SET name = ?, min_stock = ?, active = 1 WHERE id = ?').run(
      it.name,
      min * kg,
      g.id
    );
    if (!purchased) {
      // cost per item: total ÷ how many, or a cost typed directly when editing
      const c0 = hasTotal
          ? bought > 0
            ? totalPaid / bought
            : null
          : body.cost !== undefined
            ? num(body.cost)
            : null,
        c = c0 === null ? null : c0 / kg;
      if (c !== null)
        db.prepare('UPDATE ingredients SET cost = ? WHERE id = ?').run(Math.round(c * 1e6) / 1e6, g.id);
    }
    db.prepare('DELETE FROM recipes WHERE item_id = ?').run(id);
    db.prepare('INSERT INTO recipes(item_id, ingredient_id, qty) VALUES (?,?,?)').run(id, g.id, kg);
    db.prepare(`UPDATE items SET inventory_mode = 'simple' WHERE id = ?`).run(id);
    return g.id;
  }

  return { saveRecipe, setProductRecipe, setReadyStock, saveReadyStock };
};
