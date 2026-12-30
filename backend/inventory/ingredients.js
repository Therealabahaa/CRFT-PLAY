'use strict';

module.exports = function ingredients({
  db,
  str,
  HttpError,
  messageText,
  broadcast,
  tx,
  num,
  round2,
  roundMoney,
  moveStock,
  waNotify,
  arQ,
  waWhen,
  ing,
  usedInRecipes,
  q4,
  activeIng,
  stockMode,
  realUses,
  applyAverageCost,
  stockWarnings,
  recordPurchase,
  announceDelivery,
}) {
  function createIngredientCategory({ body }) {
    const name = str(body.name, 40);
    if (!name) throw new HttpError(400, messageText('Give the category a name'));
    if (db.prepare('SELECT 1 FROM ing_categories WHERE name = ?').get(name))
      throw new HttpError(400, messageText('There is already a category with this name'));
    return {
      id: Number(db.prepare('INSERT INTO ing_categories(name) VALUES (?)').run(name).lastInsertRowid),
    };
  }

  function editIngredientCategory({ params, body }) {
    const name = str(body.name, 40);
    if (!name) throw new HttpError(400, messageText('Give the category a name'));
    if (db.prepare('SELECT 1 FROM ing_categories WHERE name = ? AND id != ?').get(name, Number(params.id)))
      throw new HttpError(400, messageText('There is already a category with this name'));
    db.prepare('UPDATE ing_categories SET name = ? WHERE id = ?').run(name, Number(params.id));
    broadcast('menu');
    return { ok: true };
  }

  function deleteIngredientCategory({ params }) {
    // the items in it simply become uncategorised
    tx(() => {
      db.prepare('UPDATE ingredients SET category_id = NULL WHERE category_id = ?').run(Number(params.id));
      db.prepare('DELETE FROM ing_categories WHERE id = ?').run(Number(params.id));
    });
    broadcast('menu');
    return { ok: true };
  }

  function ingredientFields(body, g) {
    const name = str(body.name ?? g?.name, 60);
    if (!name) throw new HttpError(400, messageText('Name required'));
    const dup = db
      .prepare('SELECT id FROM ingredients WHERE lower(name) = lower(?) AND id != ?')
      .get(name, g?.id ?? 0);
    if (dup) throw new HttpError(400, messageText('An inventory item with this name already exists'));
    const min = num(body.min_stock ?? g?.min_stock),
      cost = num(body.cost ?? g?.cost),
      size = num(body.purchase_size ?? g?.purchase_size ?? 1, 1);
    if (min < 0 || cost < 0) throw new HttpError(400, messageText('Minimum and cost cannot be negative'));
    if (!(size > 0)) throw new HttpError(400, messageText('Purchase size must be more than zero'));
    let cat =
      body.category_id === undefined
        ? (g?.category_id ?? null)
        : body.category_id
          ? Number(body.category_id)
          : null;
    if (cat !== null && !db.prepare('SELECT 1 FROM ing_categories WHERE id = ?').get(cat)) cat = null;
    const yieldPct =
      body.yield_pct === undefined || body.yield_pct === '' || body.yield_pct === null
        ? (g?.yield_pct ?? 100)
        : num(body.yield_pct, NaN);
    if (!(yieldPct >= 1 && yieldPct <= 100))
      throw new HttpError(400, messageText('Usable after trimming is a % from 1 to 100'));
    const key = body.key_item === undefined ? (g?.key_item ?? 0) : body.key_item ? 1 : 0;
    return {
      name,
      unit: str(body.unit ?? g?.unit, 12) || 'pcs',
      min,
      cost,
      size,
      pu: str(body.purchase_unit ?? g?.purchase_unit, 20) || 'Pack',
      cat,
      yieldPct: round2(yieldPct),
      key,
    };
  }

  // stock: what there is of it. bought: it was bought now, so it goes in as a delivery and its money is recorded with it, in one go:
  // { pay_method, paid_with } where the money is from, or { on_account: true } = owed to the supplier. Without it the stock was
  // already there before the system: opening stock, and no money moves
  function createIngredient({ body, user }) {
    const f = ingredientFields(body, null),
      bought = body.bought && typeof body.bought === 'object' ? body.bought : null;
    let delivery = null;
    const id = tx(() => {
      const id = Number(
        db
          .prepare(
            'INSERT INTO ingredients(name, unit, stock, min_stock, cost, purchase_unit, purchase_size, category_id, yield_pct, key_item) VALUES (?,?,0,?,?,?,?,?,?,?)'
          )
          .run(f.name, f.unit, f.min, f.cost, f.pu, f.size, f.cat, f.yieldPct, f.key).lastInsertRowid
      );
      if (bought)
        delivery = recordPurchase(
          {
            ...bought,
            lines: [
              {
                ingredient_id: id,
                purchase_unit: f.pu,
                purchase_qty: num(body.stock) / f.size,
                size: f.size,
                total_cost: roundMoney(num(body.stock) * f.cost),
              },
            ],
          },
          user
        );
      else if (num(body.stock))
        moveStock({
          ingredient_id: id,
          change: num(body.stock),
          type: 'initial',
          note: 'Opening stock',
          user_id: user.id,
        });
      return id;
    });
    if (delivery) announceDelivery(delivery, bought, user);
    else if (num(body.stock) > 0)
      waNotify(
        'important',
        `📥 صنف جديد بمخزون — ${f.name}: ${arQ(num(body.stock), f.unit)}\nبواسطة ${user.name} · ${waWhen()}`
      );
    broadcast('menu');
    return delivery ? { id, purchase_id: delivery } : { id };
  }

  function editIngredient({ params, body }) {
    const g = ing(params.id);
    const f = ingredientFields(body, g);
    if (f.unit !== g.unit && db.prepare('SELECT 1 FROM inventory_log WHERE ingredient_id = ?').get(g.id))
      throw new HttpError(
        400,
        messageText(
          'The base unit cannot change once this item has stock movements — create a new item instead'
        )
      );
    const active = body.active === undefined ? g.active : body.active ? 1 : 0;
    if (!active && g.active) {
      const rec = usedInRecipes(g.id);
      if (rec.length)
        throw new HttpError(
          400,
          messageText`Still used in recipes: ${rec.slice(0, 5).join(', ')}. Remove it from them first.`
        );
      if (db.prepare('SELECT 1 FROM batch_components WHERE component_id = ?').get(g.id))
        throw new HttpError(400, messageText('Still used in a prepared batch recipe'));
    }
    db.prepare(
      'UPDATE ingredients SET name = ?, unit = ?, min_stock = ?, cost = ?, purchase_unit = ?, purchase_size = ?, active = ?, category_id = ?, yield_pct = ?, key_item = ? WHERE id = ?'
    ).run(f.name, f.unit, f.min, f.cost, f.pu, f.size, active, f.cat, f.yieldPct, f.key, g.id);
    broadcast('menu');
    return { ok: true };
  }

  function deleteIngredient({ params }) {
    const g = ing(params.id);
    const moves = db
      .prepare(
        `SELECT COUNT(*) c FROM inventory_log WHERE ingredient_id = ? AND reason NOT IN ('initial', 'opening')`
      )
      .get(g.id).c;
    if (
      moves ||
      usedInRecipes(g.id).length ||
      db.prepare('SELECT 1 FROM purchase_items WHERE ingredient_id = ?').get(g.id) ||
      db.prepare('SELECT 1 FROM stock_count_items WHERE ingredient_id = ?').get(g.id)
    )
      throw new HttpError(
        400,
        messageText(
          'This item has history, so it cannot be deleted. Disable it instead — the history stays traceable.'
        )
      );
    db.prepare('DELETE FROM ingredients WHERE id = ?').run(g.id);
    broadcast('menu');
    return { ok: true };
  }

  // Prepared batches (sub-recipes): e.g. Caramel Syrup = sugar + water + flavour. Making a batch consumes the components and adds the
  // syrup to stock, so recipes (Caramel Latte) simply use "Caramel Syrup" like any other ingredient. No recursion at sale time.
  function dependsOn(fromId, targetId, seen = new Set()) {
    if (fromId === targetId) return true;
    if (seen.has(fromId)) return false;
    seen.add(fromId);
    return db
      .prepare('SELECT component_id FROM batch_components WHERE prepared_id = ?')
      .all(fromId)
      .some((c) => dependsOn(c.component_id, targetId, seen));
  }

  function configureBatch({ params, body }) {
    const g = ing(params.id);
    if (!body.enabled) {
      db.prepare('DELETE FROM batch_components WHERE prepared_id = ?').run(g.id);
      db.prepare('UPDATE ingredients SET is_prepared = 0, batch_yield = 0, on_demand = 0 WHERE id = ?').run(
        g.id
      );
      broadcast('menu');
      return { ok: true };
    }
    const yieldQty = q4(num(body.yield));
    if (!(yieldQty > 0)) throw new HttpError(400, messageText`Enter how much ${g.name} one batch makes`);
    const comps = [];
    for (const c of (Array.isArray(body.components) ? body.components : []).filter(
      (x) => x && typeof x === 'object'
    )) {
      const qty = q4(num(c.qty));
      if (!(qty > 0)) continue;
      const cg = activeIng(c.ingredient_id);
      if (cg.product_id)
        throw new HttpError(400, messageText`${cg.name} is a ready-made product, not an ingredient`);
      if (dependsOn(cg.id, g.id))
        throw new HttpError(400, messageText`${cg.name} cannot be part of ${g.name} (it would loop)`);
      if (comps.some((x) => x.id === cg.id)) throw new HttpError(400, messageText`${cg.name} appears twice`);
      comps.push({ id: cg.id, qty });
    }
    if (!comps.length) throw new HttpError(400, messageText('Add at least one component'));
    tx(() => {
      db.prepare('DELETE FROM batch_components WHERE prepared_id = ?').run(g.id);
      for (const c of comps)
        db.prepare('INSERT INTO batch_components(prepared_id, component_id, qty) VALUES (?,?,?)').run(
          g.id,
          c.id,
          c.qty
        );
      db.prepare('UPDATE ingredients SET is_prepared = 1, batch_yield = ?, on_demand = ? WHERE id = ?').run(
        yieldQty,
        body.on_demand ? 1 : 0,
        g.id
      );
    });
    broadcast('menu');
    return { ok: true };
  }

  function updateTracking({ body, user }) {
    const mode = ['all', 'key', 'off'].includes(body.mode) ? body.mode : null;
    if (!mode) throw new HttpError(400, messageText('Choose what to track'));
    const ids = Array.isArray(body.key_ids) ? body.key_ids.map(Number).filter(Number.isInteger) : null;
    if (mode === 'key' && ids && !ids.length)
      throw new HttpError(400, messageText('Tick at least one item to keep tracking — or choose “Nothing”'));
    const before = stockMode();
    tx(() => {
      if (ids) {
        db.prepare('UPDATE ingredients SET key_item = 0').run();
        const set = db.prepare('UPDATE ingredients SET key_item = 1 WHERE id = ?');
        for (const id of ids) set.run(id);
      }
      db.prepare(
        "INSERT INTO settings(key, value) VALUES ('stock_tracking', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      ).run(mode);
    });
    if (before !== mode)
      waNotify(
        'important',
        `📦 تتبع المخزون اتغير: ${{ all: 'كل الأصناف', key: 'الأصناف المهمة بس', off: 'ولا حاجة (التكلفة بس)' }[mode]}\nبواسطة ${user.name} · ${waWhen()}`
      );
    broadcast('settings');
    broadcast('menu');
    return { mode };
  }

  function produceBatch({ params, body, user }) {
    const g = activeIng(params.id);
    const batches = num(body.batches);
    if (!g.is_prepared) throw new HttpError(400, messageText`${g.name} is not set up as a prepared item`);
    if (!(batches > 0)) throw new HttpError(400, messageText('Enter how many batches you made'));
    const comps = realUses(
      db
        .prepare('SELECT component_id AS ingredient_id, qty FROM batch_components WHERE prepared_id = ?')
        .all(g.id)
        .map((c) => ({ ...c, qty: c.qty * batches }))
    ); // trim loss, items made on demand
    const touched = new Set();
    tx(() => {
      let totalCost = 0;
      const tag = `Batch of ${g.name} ×${batches}`;
      for (const c of comps) {
        const used = c.qty,
          cost = db.prepare('SELECT cost FROM ingredients WHERE id = ?').get(c.ingredient_id).cost;
        totalCost += used * cost;
        moveStock({
          ingredient_id: c.ingredient_id,
          change: -used,
          type: 'production_use',
          ref: tag,
          note: str(body.note),
          user_id: user.id,
        });
        touched.add(c.ingredient_id);
      }
      const made = g.batch_yield * batches;
      applyAverageCost(g.id, made, totalCost);
      moveStock({
        ingredient_id: g.id,
        change: made,
        type: 'production',
        ref: tag,
        note: str(body.note),
        user_id: user.id,
        unit_cost: made ? totalCost / made : 0,
      });
    });
    waNotify(
      'important',
      `⚙️ تم تحضير ${g.name}: +${arQ(g.batch_yield * batches, g.unit)} (${batches} دفعة)\nبواسطة ${user.name} · ${waWhen()}`
    );
    broadcast('menu');
    return { ok: true, warnings: stockWarnings(touched) };
  }

  return {
    createIngredientCategory,
    editIngredientCategory,
    deleteIngredientCategory,
    createIngredient,
    editIngredient,
    deleteIngredient,
    configureBatch,
    updateTracking,
    produceBatch,
  };
};
