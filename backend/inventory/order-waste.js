'use strict';

module.exports = function orderWaste({
  db,
  tx,
  q4,
  moveStock,
  currentShift,
  orderFull,
  HttpError,
  messageText,
  REMAKE_REASONS,
  str,
  itemSizes,
  sizeUses,
  cafe,
  realUses,
  AR_REMAKE,
  stockWarnings,
  getSettings,
  queueChangeSlips,
  broadcast,
  waNotify,
  waWhen,
}) {
  function ingredientUse(orderId) {
    // what the order's lines take from stock now, per ingredient, with what it cost when it was sold
    return new Map(
      db
        .prepare(
          `SELECT ingredient_id, -SUM(change) used, COALESCE(SUM(CASE WHEN reason = 'sale' THEN change * unit_cost END) / NULLIF(SUM(CASE WHEN reason = 'sale' THEN change END), 0), 0) cost
    FROM inventory_log WHERE order_id = ? AND reason IN ('sale', 'sale_reversal') GROUP BY ingredient_id`
        )
        .all(orderId)
        .map((r) => [r.ingredient_id, r])
    );
  }
  function wasteTakenOff(orderId, before, userId) {
    // after an edit of a made order: what it no longer uses was made anyway — waste, not stock
    const after = ingredientUse(orderId),
      no = String(db.prepare('SELECT number FROM orders WHERE id = ?').get(orderId).number).padStart(3, '0');
    for (const [gid, b] of before) {
      const d = q4(b.used - (after.get(gid)?.used || 0));
      if (d > 0.0001)
        moveStock({
          ingredient_id: gid,
          change: -d,
          type: 'waste',
          category: 'return',
          note: `Taken off order #${no} after it was made`,
          order_id: orderId,
          shift_id: currentShift()?.id ?? null,
          user_id: userId,
          unit_cost: b.cost,
          ref: `Changed order #${no}`,
        });
    }
  }

  // Remake: a drink (or several) of an existing order is made again. The customer pays nothing more; the ingredients used again are recorded as waste
  // linked to that order number and shift, and a barista ticket marked REMAKE is printed. The original sale and its money are not touched.
  function remakeOrder({ params, body, user }) {
    const id = Number(params.id);
    const out = tx(() => {
      const o = orderFull(id);
      if (!o) throw new HttpError(404, messageText('Order not found'));
      if (o.status === 'cancelled')
        throw new HttpError(400, messageText('This order was refunded — it cannot be remade'));
      if (o.source === 'staff_drink')
        throw new HttpError(409, messageText('This order can no longer be edited'));
      const key = Object.keys(REMAKE_REASONS).includes(body.reason) ? body.reason : null;
      if (!key) throw new HttpError(400, messageText('Choose why it is being remade'));
      const note = str(body.note, 200);
      if (key === 'other' && !note) throw new HttpError(400, messageText('Describe the reason'));
      const lines = (Array.isArray(body.lines) ? body.lines : []).filter((l) => l && Number(l.qty) > 0);
      if (!lines.length) throw new HttpError(400, messageText('Choose what is being remade'));
      const shift = currentShift(),
        recipe = db.prepare('SELECT ingredient_id, qty FROM recipes WHERE item_id = ?'),
        touched = new Set(),
        items = [];
      for (const l of lines) {
        const oi = o.items.find((i) => i.id === Number(l.order_item_id));
        if (!oi) throw new HttpError(400, messageText('That item is not on this order'));
        const qty = Math.min(oi.qty, Math.max(1, parseInt(l.qty) || 1));
        const it = db.prepare('SELECT inventory_mode, sizes FROM items WHERE id = ?').get(oi.item_id);
        const size = oi.size
          ? itemSizes(it).find((z) => z.name === oi.size) || { factor: oi.size_factor || 1 }
          : null; // the same size as was sold
        const uses =
          it && it.inventory_mode !== 'none'
            ? sizeUses(recipe.all(oi.item_id), size).map((u) =>
                oi.grams ? { ...u, qty: (u.qty * oi.grams) / 1000 } : u
              )
            : []; // ⚖️ a weight: the recipe is for 1 kg
        for (const op of oi.options)
          if (
            op.ingredient_id &&
            op.qty > 0 &&
            db.prepare('SELECT 1 FROM ingredients WHERE id = ?').get(op.ingredient_id)
          )
            uses.push({ ingredient_id: op.ingredient_id, qty: op.qty, option: op.name });
        const packaging = cafe.packageLine(o, { id: oi.item_id }, oi, new Set()).uses.filter((r) => !r.once);
        for (const r of [...realUses(uses), ...packaging]) {
          moveStock({
            ingredient_id: r.ingredient_id,
            change: -r.qty * qty,
            type: 'waste',
            category: 'remake',
            note: [REMAKE_REASONS[key], note].filter(Boolean).join(' — '),
            ref: `Remake of Order #${String(o.number).padStart(3, '0')} · ${oi.name}${r.option ? ' + ' + r.option : ''}${qty > 1 ? ' ×' + qty : ''}`,
            order_id: id,
            shift_id: shift?.id ?? null,
            user_id: user.id,
          });
          touched.add(r.ingredient_id);
        }
        db.prepare(
          'INSERT INTO remakes(order_id, item_name, qty, reason, note, user_id) VALUES (?,?,?,?,?,?)'
        ).run(id, oi.name, qty, REMAKE_REASONS[key], note, user.id);
        items.push({
          name: oi.name,
          to_go: oi.to_go,
          qty,
          options: oi.options,
          note: oi.note,
          station: oi.station,
          unit_price: 0,
        });
      }
      const result = {
        id,
        number: o.number,
        type: o.type,
        captain_name: o.captain_name,
        channel: o.channel,
        channel_ref: o.channel_ref,
        platform_name: o.platform_name,
        items,
        reason: REMAKE_REASONS[key] + (note ? ' — ' + note : ''),
        reason_ar: AR_REMAKE[key] + (note ? ' — ' + note : ''),
        staff_name: user.name,
        warnings: user.role === 'admin' ? stockWarnings([...touched]) : [],
      };
      const settings = getSettings();
      result.print_jobs = [];
      queueChangeSlips(
        {
          ...result,
          table_id: o.table_id,
          table_name: o.table_name,
          remake: settings.language === 'ar' ? result.reason_ar : result.reason,
          created_at: new Date().toISOString().slice(0, 19),
        },
        'both',
        settings,
        result.print_jobs
      );
      return result;
    });
    broadcast('menu');
    broadcast('orders');
    waNotify(
      'important',
      `🔁 إعادة تحضير — طلب #${out.number}\n${out.items.map((i) => `• ${i.qty}× ${i.name}`).join('\n')}\nالسبب: ${out.reason_ar}\nبواسطة ${user.name} · ${waWhen()}`
    );
    return out;
  }

  return { ingredientUse, wasteTakenOff, remakeOrder };
};
