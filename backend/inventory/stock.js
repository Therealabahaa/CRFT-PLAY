'use strict';

module.exports = function stock({
  db,
  tx,
  broadcast,
  waNotify,
  arQ,
  arMoney,
  waWhen,
  HttpError,
  messageText,
  str,
  activeIng,
  isTracked,
  num,
  q4,
  roundMoney,
  applyAverageCost,
  moveStock,
  moneyFrom,
  drawerOut,
  purchaseNames,
  currentShift,
  WASTE_CATS,
  getSettings,
  AR_WASTE,
  stockWarnings,
  ADJUST_CATS,
  isStocked,
  ing,
  fmtQ,
  stockAlert,
  driftRows,
  priceRises,
  itemsAffected,
  logError,
  supplierName,
}) {
  // Purchases / receiving. The PURCHASE unit (Bag, Carton, Box) is separate from the BASE unit used for stock (g, ml, pcs):
  // base_qty = purchase_qty × size, where size = how many base units one purchase unit contains.
  function receivePurchase({ body, user }) {
    const id = tx(() => recordPurchase(body, user));
    broadcast('menu');
    announceDelivery(id, body, user);
    return { id };
  }

  // the owners' message about a delivery that was just saved, and the one about a dearer price
  function announceDelivery(id, body, user) {
    const p = db.prepare('SELECT supplier, total_cost FROM purchases WHERE id = ?').get(id);
    const lines = db
      .prepare(
        'SELECT g.name, g.unit, i.base_qty, i.total_cost FROM purchase_items i JOIN ingredients g ON g.id = i.ingredient_id WHERE i.purchase_id = ?'
      )
      .all(id);
    const acct = body.on_account === true,
      from = acct ? null : moneyFrom(body.pay_method, body.paid_with);
    waNotify(
      'important',
      `📦 ${acct ? 'استلام بضاعة بالآجل (لم تُدفع بعد)' : 'شراء بضاعة'} — توريد #${id}${p.supplier ? ' من ' + p.supplier : ''}\n${lines.map((l) => `• ${l.name}: ${arQ(l.base_qty, l.unit)} — ${arMoney(l.total_cost)}`).join('\n')}\n${acct ? 'المستحق' : 'الإجمالي'}: ${arMoney(p.total_cost)}${from?.method === 'drawer' ? ' (اتدفع من درج الكاشير)' : from?.paid_with ? ` (${from.name})` : ''}\nبواسطة ${user.name} · ${waWhen()}`
    );
    try {
      priceAlert(id, p.supplier);
    } catch (e) {
      logError('price alert', e); // the delivery itself is saved
    }
  }

  // 📈 something in this delivery costs more than the time before: by how much, and what it does to the items sold
  function priceAlert(id, supplier) {
    const list = priceRises(id);
    if (!list.length) return;
    const per = (g) => (g.unit === 'g' || g.unit === 'ml' ? 1000 : 1),
      unit = (g) => ({ g: 'الكيلو', ml: 'اللتر', kg: 'الكيلو', L: 'اللتر' })[g.unit] || 'القطعة',
      items = itemsAffected(list),
      shown = items.slice(0, 8);
    waNotify(
      'price_up',
      `📈 سعر الشراء زاد — توريد #${id}${supplier ? ' من ' + supplier : ''}\n${list
        .map(
          (g) =>
            `• ${g.name}: سعر ${unit(g)} كان ${arMoney(g.was * per(g))} وبقى ${arMoney(g.price * per(g))} (زيادة ${Math.round(g.percent)}%)`
        )
        .join('\n')}${
        shown.length
          ? `\n\nالأصناف المتأثرة بالسعر الجديد:\n${shown
              .map(
                (i) =>
                  `• ${i.name}: التكلفة كانت ${arMoney(i.was)} وبقت ${arMoney(i.cost)} · السعر ${arMoney(i.price)} · المكسب ${arMoney(i.profit)}${i.profit < 0 ? ' 🔻' : ''}`
              )
              .join('\n')}${items.length > shown.length ? `\nو${items.length - shown.length} كمان` : ''}`
          : ''
      }`
    );
  }

  // One line of a delivery as it was typed. known = the items already on a delivery that is being corrected (one may have been deleted since)
  function purchaseLine(l, known) {
    const g = known?.has(Number(l.ingredient_id)) ? ing(l.ingredient_id) : activeIng(l.ingredient_id);
    if (
      l.expected_product != null &&
      (g.product_id !== +l.expected_product ||
        !db
          .prepare("SELECT 1 FROM items WHERE id=? AND active=1 AND inventory_mode='simple'")
          .get(g.product_id))
    )
      throw new HttpError(409, messageText('Stock changed. Count again.'));
    if ((l.expected_product != null || l.expiry) && !isTracked(g))
      throw new HttpError(400, messageText('Barcode items need tracked stock before sale.'));
    if (g.is_prepared)
      throw new HttpError(
        400,
        messageText`${g.name} is made in-house — record a batch instead of a purchase`
      );
    const pq = num(l.purchase_qty),
      size = num(l.size),
      cost = num(l.total_cost),
      baseQty = q4(pq * size);
    if (!(pq > 0) || !(size > 0) || !(baseQty > 0) || pq > 1e7 || size > 1e9 || cost > 1e9)
      throw new HttpError(400, messageText`Enter a sensible quantity, size and price for ${g.name}`);
    if (cost < 0) throw new HttpError(400, messageText`Cost for ${g.name} cannot be negative`);
    return { g, unit: str(l.purchase_unit, 20), pq, size, cost, baseQty };
  }

  // Records a delivery: purchase + stock movement(s) + weighted-average cost + an Expense. Must run inside a transaction.
  function recordPurchase(body, user) {
    const lines = (Array.isArray(body.lines) ? body.lines : []).filter((l) => l && typeof l === 'object');
    if (!lines.length) throw new HttpError(400, messageText('Add at least one item to receive'));
    const date = new Date().toLocaleDateString('sv'); // always today — a delivery is recorded when it's received, never backdated
    {
      // on account: the goods arrive now (stock and cost go in) but nothing is paid yet — it is owed to the supplier until it is paid from Inventory → Bills to pay
      const onAccount = body.on_account === true,
        supplier = supplierName(body.supplier); // one of the supplier accounts, or nobody
      if (onAccount && !supplier) throw new HttpError(400, messageText('Say which supplier you owe'));
      // the number of a delivery that was removed is not given to another one
      const next = db
        .prepare(
          'SELECT MAX(COALESCE((SELECT MAX(id) FROM purchases), 0), COALESCE((SELECT MAX(purchase_id) FROM delivery_changes), 0)) + 1 AS id'
        )
        .get().id;
      const pid = Number(
        db
          .prepare(
            'INSERT INTO purchases(id, supplier, date, note, user_id, paid, recorded_name) VALUES (?,?,?,?,?,?,?)'
          )
          .run(next, supplier, date, str(body.note, 300), user.id, onAccount ? 0 : 1, user.name)
          .lastInsertRowid
      );
      let total = 0;
      for (const l of lines) {
        const { g, unit, pq, size, cost, baseQty } = purchaseLine(l);
        db.prepare(
          'INSERT INTO purchase_items(purchase_id, ingredient_id, purchase_unit, purchase_qty, size, base_qty, total_cost) VALUES (?,?,?,?,?,?,?)'
        ).run(pid, g.id, unit, pq, size, baseQty, roundMoney(cost));
        const cost_was = applyAverageCost(g.id, baseQty, cost); // before the movement, so "stock on hand" is the quantity before this delivery
        moveStock({
          ingredient_id: g.id,
          change: baseQty,
          expiry: l.expiry || '',
          type: 'purchase',
          purchase_id: pid,
          user_id: user.id,
          unit_cost: cost / baseQty,
          cost_was,
          ref: `Purchase #${pid}${supplier ? ' · ' + str(supplier, 40) : ''}`,
          note: str(body.note, 200),
        });
        db.prepare('UPDATE ingredients SET purchase_unit = ?, purchase_size = ? WHERE id = ?').run(
          unit || g.purchase_unit,
          size,
          g.id
        );
        total += cost;
      }
      db.prepare('UPDATE purchases SET total_cost = ? WHERE id = ?').run(roundMoney(total), pid);
      if (total > 0 && !onAccount) {
        // the money paid for the delivery goes straight into Expenses (category Ingredients)
        const { method, paid_with } = moneyFrom(body.pay_method, body.paid_with);
        const eid = Number(
          db
            .prepare(
              'INSERT INTO expenses(date, category, amount, note, user_id, purchase_id, method, paid_with, recorded_name) VALUES (?,?,?,?,?,?,?,?,?)'
            )
            .run(
              date,
              'Ingredients',
              roundMoney(total),
              `Delivery #${pid}${supplier ? ' · ' + str(supplier, 40) : ''}`,
              user.id,
              pid,
              method,
              paid_with,
              user.name
            ).lastInsertRowid
        );
        if (method === 'drawer') drawerOut(eid, total, `Delivery #${pid} · ${purchaseNames(pid)}`, user);
      }
      return pid;
    }
  }

  function recordWaste({ body, user }) {
    const shift = currentShift();
    if (user.role !== 'admin' && !shift)
      throw new HttpError(400, messageText('Waste is recorded in the open shift — start a shift first'));
    const g = activeIng(body.ingredient_id);
    const qty = q4(num(body.qty));
    if (!(qty > 0)) throw new HttpError(400, messageText('Enter how much was wasted'));
    const cat = WASTE_CATS.includes(body.category) ? body.category : null;
    if (!cat) throw new HttpError(400, messageText('Choose a reason'));
    const note = str(body.note, 200);
    if (cat === 'other' && !note) throw new HttpError(400, messageText('Describe the reason'));
    tx(() =>
      moveStock({
        ingredient_id: g.id,
        change: -qty,
        type: 'waste',
        category: cat,
        note,
        ref: shift ? `Shift #${shift.id}` : 'Waste',
        shift_id: shift?.id ?? null,
        user_id: user.id,
      })
    );
    const lost = roundMoney(qty * (g.cost || 0));
    if (lost > 0 && lost >= Number(getSettings().waste_alert_min))
      waNotify(
        'important',
        `🗑 هدر كبير: ${arQ(qty, g.unit)} من ${g.name} (حوالي ${arMoney(lost)}) — ${AR_WASTE[cat] || cat}${note ? '، ' + note : ''}\nسجّله ${user.name} · ${waWhen()}`
      );
    broadcast('menu');
    return { ok: true, warnings: user.role === 'admin' ? stockWarnings([g.id]) : [] };
  }

  // Manual adjustment (a reason is always required)
  function adjustInventory({ body, user }) {
    const g = activeIng(body.ingredient_id);
    const change = q4(num(body.change));
    if (!change) throw new HttpError(400, messageText('Enter how much to add or remove'));
    const cat = ADJUST_CATS.includes(body.category) ? body.category : null;
    if (!cat) throw new HttpError(400, messageText('Choose a reason for the adjustment'));
    const note = str(body.note, 200);
    if (cat === 'other' && !note) throw new HttpError(400, messageText('Describe the reason'));
    tx(() =>
      moveStock({
        ingredient_id: g.id,
        change,
        type: 'adjustment',
        category: cat,
        note,
        ref: 'Manual adjustment',
        user_id: user.id,
      })
    );
    waNotify(
      'important',
      `${change > 0 ? '📥 إضافة مخزون' : '📤 خصم مخزون'} (تصحيح يدوي) — ${g.name}: ${change > 0 ? '+' : '−'}${arQ(Math.abs(change), g.unit)}\nالرصيد الآن: ${arQ(g.stock + change, g.unit)}${note ? '\n' + note : ''}\nبواسطة ${user.name} · ${waWhen()}`
    );
    broadcast('menu');
    return { ok: true };
  }

  // Physical stock count: counted − system quantity (read at the moment of confirming) becomes an adjustment movement per item.
  // profit: the difference is really gone (or really there), so it goes into the cost of goods. Such a movement has the category 'portion',
  // which is what the profit reports add up; without it the count corrects the stock and leaves the profit as it was.
  function countInventory({ body, user }) {
    const lines = (Array.isArray(body.lines) ? body.lines : []).filter(
      (l) => l && typeof l === 'object' && l.counted !== '' && l.counted !== null && l.counted !== undefined
    );
    if (!lines.length)
      throw new HttpError(400, messageText('Enter the counted quantity for at least one item'));
    const cat = ADJUST_CATS.includes(body.category) ? body.category : null;
    if (!cat) throw new HttpError(400, messageText('Choose a reason for the differences'));
    const note = str(body.note, 200);
    const profit = body.profit === true,
      shift_id = profit ? (currentShift()?.id ?? null) : null;
    const result = tx(() => {
      if (body.profit !== undefined)
        db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('count_profit',?)").run(
          profit ? '1' : '0'
        ); // the next count starts with the same answer
      const cid = Number(
        db
          .prepare('INSERT INTO stock_counts(category, note, user_id, profit, shift_id) VALUES (?,?,?,?,?)')
          .run(cat, note, user.id, profit ? 1 : 0, shift_id).lastInsertRowid
      );
      const out = [];
      for (const l of lines) {
        const g = activeIng(l.ingredient_id);
        if (!isStocked(g))
          throw new HttpError(
            400,
            messageText`${g.name} is not tracked, so it is not counted (Inventory → What to track)`
          );
        const counted = q4(num(l.counted, NaN));
        if (!(counted >= 0)) throw new HttpError(400, messageText`Enter a valid count for ${g.name}`);
        if (l.expected !== undefined && +l.expected !== g.stock)
          throw new HttpError(409, messageText('Stock changed. Count again.') + ' ' + g.name);
        const diff = q4(counted - g.stock);
        db.prepare(
          'INSERT INTO stock_count_items(count_id, ingredient_id, system_qty, counted_qty, difference, cost) VALUES (?,?,?,?,?,?)'
        ).run(cid, g.id, g.stock, counted, diff, g.cost);
        if (diff)
          moveStock({
            ingredient_id: g.id,
            change: diff,
            type: 'count',
            category: profit ? 'portion' : cat,
            note,
            ref: `Stock count #${cid}`,
            count_id: cid,
            shift_id,
            user_id: user.id,
          });
        // cost: what the difference is worth at the average cost now (minus = missing), as the movement above keeps it
        out.push({
          name: g.name,
          unit: g.unit,
          system: g.stock,
          counted,
          difference: diff,
          cost: roundMoney(diff * g.cost),
        });
      }
      return { id: cid, profit, lines: out };
    });
    const diffs = result.lines.filter((l) => l.difference);
    if (diffs.length)
      waNotify(
        'important',
        `🔢 جرد المخزون — ${diffs.length} فرق\n${diffs.map((l) => `• ${l.name}: ${l.difference > 0 ? '+' : '−'}${arQ(Math.abs(l.difference), l.unit)} (في النظام ${arQ(l.system, l.unit)}، المعدود ${arQ(l.counted, l.unit)})`).join('\n')}${profit ? '\nالفرق داخل في الربح: ' + arMoney(roundMoney(diffs.reduce((a, l) => a + l.cost, 0))) : ''}\nبواسطة ${user.name} · ${waWhen()}`
      );
    broadcast('menu');
    return result;
  }

  // "It was entered wrong": the manager types what the stock really is NOW, and the difference goes into the item's STARTING stock (the 'initial' /
  // 'opening' entry it was created with) — as if the right number had been typed from the start. Unlike a count or a fix it is not a loss or a gain:
  // it never shows under "± Corrections" or "Counts & fixes" and sends no "difference" alert. Every running balance after it is worked out again, and
  // the edit itself is kept (who, when, from what to what) in stock_edits and noted on the entry, so it stays traceable.
  function correctOpeningStock({ params, body, user }) {
    const g = ing(params.id);
    const target = q4(num(body.stock, NaN));
    if (!(target >= 0 && target <= 1e9))
      throw new HttpError(400, messageText('Enter the right amount (0 or more)'));
    const ledger = q4(
      db.prepare('SELECT COALESCE(SUM(change), 0) s FROM inventory_log WHERE ingredient_id = ?').get(g.id).s
    );
    const delta = q4(target - ledger); // from the history itself, so the result is exactly the number typed
    if (!delta && ledger === g.stock)
      throw new HttpError(400, messageText`${g.name} already shows ${fmtQ(target, g.unit)}`);
    const note = str(body.note, 200);
    tx(() => {
      const first = db
        .prepare(
          `SELECT id, change FROM inventory_log WHERE ingredient_id = ? AND reason IN ('initial', 'opening') ORDER BY created_at, id LIMIT 1`
        )
        .get(g.id);
      const stamp = `Starting stock corrected ${new Date().toLocaleDateString('sv')} by ${user.name}`;
      if (!delta) {
        /* the history already says this; only the stock number had drifted from it — fixed below */
      } else if (first)
        db.prepare(
          `UPDATE inventory_log SET change = ?, note = CASE WHEN note = '' THEN ? ELSE note || ' · ' || ? END WHERE id = ?`
        ).run(q4(first.change + delta), stamp, stamp, first.id);
      else {
        // created with no stock (it came in later, by deliveries): it gets a starting entry just before its first movement
        const earliest = db
          .prepare(
            'SELECT created_at FROM inventory_log WHERE ingredient_id = ? ORDER BY created_at, id LIMIT 1'
          )
          .get(g.id);
        db.prepare(
          `INSERT INTO inventory_log(ingredient_id, change, reason, note, user_id, unit_cost, created_at) VALUES (?,?, 'opening', ?, ?, ?, COALESCE(datetime(?, '-1 second'), datetime('now')))`
        ).run(g.id, delta, stamp, user.id, g.cost, earliest?.created_at ?? null);
      }
      let bal = 0; // every running balance of this item, worked out again from the corrected start
      for (const r of db
        .prepare('SELECT id, change FROM inventory_log WHERE ingredient_id = ? ORDER BY created_at, id')
        .all(g.id)) {
        bal = q4(bal + r.change);
        db.prepare('UPDATE inventory_log SET balance_after = ? WHERE id = ?').run(bal, r.id);
      }
      db.prepare('UPDATE ingredients SET stock = ? WHERE id = ?').run(bal, g.id);
      db.prepare(
        'INSERT INTO stock_edits(ingredient_id, old_stock, new_stock, user_id, note) VALUES (?,?,?,?,?)'
      ).run(g.id, g.stock, bal, user.id, note);
    });
    stockAlert(g.id);
    waNotify(
      'important',
      `✏️ تصحيح رقم مخزون — ${g.name}: من ${arQ(g.stock, g.unit)} إلى ${arQ(target, g.unit)} (كان مكتوبًا خطأ عند الإضافة — ليس عجزًا ولا زيادة)${note ? '\n' + note : ''}\nبواسطة ${user.name} · ${waWhen()}`
    );
    broadcast('menu');
    return { ok: true, stock: target };
  }

  function reconcileInventory() {
    const rows = driftRows();
    for (const r of rows) db.prepare('UPDATE ingredients SET stock = ? WHERE id = ?').run(r.ledger, r.id); // the ledger is the source of truth
    broadcast('menu');
    return { repaired: rows.length };
  }

  return {
    receivePurchase,
    recordWaste,
    adjustInventory,
    countInventory,
    correctOpeningStock,
    reconcileInventory,
    recordPurchase,
    announceDelivery,
    purchaseLine,
  };
};
