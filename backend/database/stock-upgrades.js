'use strict';

// Upgrades of old stock data. Each runs once, when crft Play starts.
module.exports = function upgradeStock({ db, tx, q4 }) {
  // One-time upgrade of stock data created before the ledger existed: normalise movement types, create an
  // "opening balance" movement for any stock that had no recorded history, and back-fill the running balance.
  function migrateInventory() {
    if (db.prepare(`SELECT 1 FROM settings WHERE key = 'inv_v2'`).get()) return;
    tx(() => {
      db.exec(`UPDATE inventory_log SET reason = 'purchase' WHERE reason = 'restock';
      UPDATE inventory_log SET reason = 'adjustment' WHERE reason = 'correction';
      UPDATE inventory_log SET reason = 'sale' WHERE reason = 'sale-voided';
      UPDATE inventory_log SET reason = 'sale_reversal' WHERE reason = 'cancel';
      UPDATE items SET inventory_mode = 'recipe' WHERE id IN (SELECT DISTINCT item_id FROM recipes);`);
      for (const g of db.prepare('SELECT id, stock FROM ingredients').all()) {
        const l = db
          .prepare(
            'SELECT COALESCE(SUM(change), 0) s, MIN(created_at) first FROM inventory_log WHERE ingredient_id = ?'
          )
          .get(g.id);
        const diff = q4(g.stock - l.s);
        if (Math.abs(diff) > 0.0001)
          db.prepare(
            `INSERT INTO inventory_log(ingredient_id, change, reason, note, created_at) VALUES (?,?,?,?, COALESCE(datetime(?, '-1 second'), datetime('now')))`
          ).run(g.id, diff, 'opening', 'Opening balance (brought into the stock ledger)', l.first);
        let bal = 0;
        for (const r of db
          .prepare('SELECT id, change FROM inventory_log WHERE ingredient_id = ? ORDER BY created_at, id')
          .all(g.id)) {
          bal = q4(bal + r.change);
          db.prepare('UPDATE inventory_log SET balance_after = ? WHERE id = ?').run(bal, r.id);
        }
      }
      db.prepare(`INSERT INTO settings(key, value) VALUES ('inv_v2', '1')`).run();
    });
  }
  migrateInventory();
  function migrateSaleLines() {
    if (db.prepare(`SELECT 1 FROM settings WHERE key = 'sale_lines_v1'`).get()) return;
    tx(() => {
      const lines = db.prepare('SELECT id, name FROM order_items WHERE order_id = ?'),
        set = db.prepare('UPDATE inventory_log SET order_item_id = ? WHERE id = ?');
      // only the sale rows after the order's last reversal belong to the lines it has now: an edit puts back everything and sells the new lines again
      const rows = db
        .prepare(
          `SELECT l.id, l.order_id, l.ref FROM inventory_log l WHERE l.reason = 'sale' AND l.order_id IS NOT NULL AND l.order_item_id IS NULL
      AND l.id > COALESCE((SELECT MAX(r.id) FROM inventory_log r WHERE r.order_id = l.order_id AND r.reason = 'sale_reversal'), 0)`
        )
        .all();
      const cache = new Map();
      for (const r of rows) {
        if (!cache.has(r.order_id))
          cache.set(
            r.order_id,
            lines.all(r.order_id).sort((a, b) => b.name.length - a.name.length)
          ); // longest name first: "Iced Latte" before "Latte"
        const rest = String(r.ref || '').replace(/^Order #\d+ · /, '');
        const oi = cache
          .get(r.order_id)
          .find((x) => rest === x.name || rest.startsWith(x.name + ' + ') || rest.startsWith(x.name + ' ×'));
        if (oi) set.run(oi.id, r.id);
      }
      db.prepare(`INSERT INTO settings(key, value) VALUES ('sale_lines_v1', '1')`).run();
    });
  }
  migrateSaleLines();
  db.exec('CREATE INDEX IF NOT EXISTS idx_log_order_item ON inventory_log(order_item_id)');
};
