'use strict';

const { HttpError, num, str } = require('../validation');

module.exports = function itemLines({
  db,
  messageText,
  cafe,
  itemSizes,
  sizeUses,
  realUses,
  getSettings,
  isStocked,
  q4,
  weightLabel,
}) {
  // Resolve the same sizes, choices, recipes and stock limits for sales and staff drinks.
  function resolveItemLines(ord, lines, orderId) {
    lines = Array.isArray(lines) ? lines.filter((l) => l && typeof l === 'object') : [];
    if (!lines.length) throw new HttpError(400, messageText('Order has no items'));
    if (lines.length > 40) throw new HttpError(400, messageText('Too many lines'));
    const getItem = db.prepare('SELECT * FROM items WHERE id = ?');
    const recipe = db.prepare(
      'SELECT r.ingredient_id, r.qty, g.name, g.stock FROM recipes r JOIN ingredients g ON g.id = r.ingredient_id WHERE r.item_id = ?'
    );
    const packedOnce = new Set(
      ord.packed
        ? db
            .prepare(
              `SELECT DISTINCT ingredient_id FROM inventory_log WHERE order_id=? AND reason='sale' AND category='packing_once'
    AND id > (SELECT COALESCE(MAX(id),0) FROM inventory_log WHERE order_id=? AND order_item_id IS NULL AND reason='sale_reversal')`
            )
            .all(orderId, orderId)
            .map((r) => r.ingredient_id)
        : []
    );
    const resolved = [],
      need = new Map(),
      mandatory = new Set();
    for (const l of lines) {
      const it = getItem.get(Number(l.item_id));
      if (!it || !it.active)
        throw new HttpError(400, messageText('An item in your order is no longer available'));
      const qty = Math.max(1, Math.min(99, parseInt(l.qty) || 1));
      const opts = JSON.parse(it.options || '[]');
      const staff = l.staff && ord.channel !== 'talabat' && it.staff_price !== null ? 1 : 0; // 👤 added while Staff sale was on
      const pack = cafe.packageLine(ord, it, l, packedOnce);
      const chosen = [];
      let price =
        ord.channel === 'talabat'
          ? (db
              .prepare('SELECT price FROM delivery_prices WHERE item_id = ? AND platform_id = ?')
              .get(it.id, ord.platform_id)?.price ?? it.price)
          : staff
            ? it.staff_price
            : (pack.price ?? it.price);
      // a size: its price step over the item's price is added to the channel's price (a delivery price is for the first size), and its factor scales the recipe
      // ⚖️ sold by weight: the price (and recipe) is for 1 kg; the line is that many grams
      const grams = it.by_weight ? Math.round(num(l.grams)) : 0;
      if (it.by_weight && !(grams >= 1 && grams <= 100000))
        throw new HttpError(400, messageText`Enter the weight of ${it.name} in grams`);
      if (grams) price = (price * grams) / 1000;
      const sizes = it.by_weight ? [] : itemSizes(it),
        size = sizes.length ? sizes.find((z) => z.name === l.size) : null;
      if (sizes.length && !size)
        throw new HttpError(
          400,
          messageText`Choose a size for ${it.name}: ${sizes.map((z) => z.name).join(' / ')}`
        );
      const factor = size ? size.factor || 1 : 1; // kept on the line for older remakes; the amounts themselves come from sizeUses
      if (size) price = Math.max(0, price + size.price - it.price);
      const uses = it.inventory_mode === 'none' ? [] : sizeUses(recipe.all(it.id), size);
      const picks = opts.filter((o) => o.pick),
        wanted = Array.isArray(l.options) ? l.options : [];
      const chose = new Set(wanted.filter((n) => picks.some((p) => p.name === n))).size,
        mix = picks.some((p) => p.multi);
      if (picks.length && (mix ? chose < 1 : chose !== 1))
        throw new HttpError(
          400,
          messageText`Choose ${mix ? messageText('at least one') : messageText('one')} for ${it.name}: ${picks.map((p) => p.name).join(' / ')}`
        );
      for (const n of new Set(wanted)) {
        // each chosen add-on once, even if it was sent twice
        const o = opts.find((x) => x.name === n);
        if (!o) continue;
        chosen.push(
          o.ingredient_id
            ? { name: o.name, price: o.price, ingredient_id: o.ingredient_id, qty: o.qty }
            : { name: o.name, price: o.price }
        );
        price += o.price;
        if (o.ingredient_id && db.prepare('SELECT 1 FROM ingredients WHERE id = ?').get(o.ingredient_id))
          uses.push({ ingredient_id: o.ingredient_id, qty: o.qty, option: o.name }); // the add-on's own stock, even on an untracked item
      }
      const real = realUses(
        grams ? uses.map((u) => (u.option ? u : { ...u, qty: (u.qty * grams) / 1000 })) : uses
      ); // trim loss and made-on-demand items (a weight: the recipe is for 1 kg; an add-on's own stock is per line)
      if (it.barcode) {
        const base = real.filter((r) => !r.option && r.qty > 0);
        if (!base.length)
          throw new HttpError(400, messageText('Barcode items need tracked stock before sale.'));
        for (const r of base) mandatory.add(r.ingredient_id);
      }
      real.push(...pack.uses);
      for (const r of real)
        need.set(r.ingredient_id, (need.get(r.ingredient_id) || 0) + r.qty * (r.once ? 1 : qty));
      resolved.push({
        toGo: pack.toGo,
        it,
        qty,
        price,
        chosen,
        note: str(l.note),
        uses: real,
        size: size?.name || '',
        factor,
        grams,
        staff,
        list: staff ? price + (it.price - it.staff_price) * (grams ? grams / 1000 : 1) : null,
        name: grams ? `${it.name} (${weightLabel(grams)})` : size ? `${it.name} (${size.name})` : it.name,
      });
    }
    const blockAll = getSettings().block_when_out === '1';
    if (blockAll || mandatory.size) {
      for (const [id, amount] of need) {
        if (!blockAll && !mandatory.has(id)) continue;
        const g = db
          .prepare(
            'SELECT name, unit, stock, key_item, is_prepared, on_demand, product_id FROM ingredients WHERE id = ?'
          )
          .get(id);
        if (mandatory.has(id) && !isStocked(g))
          throw new HttpError(400, messageText('Barcode items need tracked stock before sale.'));
        if (blockAll && isStocked(g) && g.stock < amount)
          throw new HttpError(
            400,
            messageText`Not enough ${g.name} in stock (${q4(g.stock)} ${g.unit} left)`
          );
      }
    }
    return resolved;
  }

  return { resolveItemLines };
};
