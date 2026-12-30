'use strict';

// Keep import selection and opening ahead of the pre-migration snapshot and schema changes.
module.exports = function openDatabase({ DATA_DIR, logError, fs, path, crypto, DatabaseSync }) {
  const DB_FILE = path.join(DATA_DIR, 'play.db');
  const BACKUP_DIR = path.join(DATA_DIR, 'backups');
  // "Open a data file…" (Settings → Data & backup): the chosen file was checked and copied in as import-pending.db, and crft Play restarted.
  // It becomes play.db here, before the database is opened. The data it replaces was saved first as backups\before-import-*.db.
  const IMPORT_PENDING = path.join(DATA_DIR, 'import-pending.db'),
    IMPORT_STAGED = path.join(DATA_DIR, 'import-staged.db'),
    IMPORT_CHECK = path.join(DATA_DIR, 'import-check.db');
  if (fs.existsSync(IMPORT_PENDING)) {
    try {
      for (const s of ['-wal', '-shm']) fs.rmSync(DB_FILE + s, { force: true }); // they belong to the data being replaced (already saved in the before-import backup)
      fs.renameSync(IMPORT_PENDING, DB_FILE);
      logError(
        'Opened the data file chosen in Settings → Data & backup (the previous data is in backups\\before-import-*.db)'
      );
    } catch (e) {
      logError('could not switch to the chosen data file', e);
    }
  }
  for (const f of [
    IMPORT_STAGED,
    IMPORT_CHECK,
    IMPORT_CHECK + '-wal',
    IMPORT_CHECK + '-shm',
    path.join(DATA_DIR, 'cloud-snapshot.db'),
  ]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      /* leftovers are harmless */
    }
  }
  const hadData = fs.existsSync(DB_FILE) && fs.statSync(DB_FILE).size > 8192;
  const db = new DatabaseSync(DB_FILE);

  function initialize() {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

    // A consistent snapshot of the whole database (safe while the app is running). Existing file is replaced.
    function snapshot(name) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const file = path.join(BACKUP_DIR, name);
      // Publish only a complete snapshot. A failed write must leave the previous backup intact.
      const tmp = file + '.' + crypto.randomUUID() + '.tmp';
      try {
        db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
        if (name.startsWith('before-update-')) {
          const copy = new DatabaseSync(tmp, { readOnly: true });
          try {
            if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
              throw new Error('Backup integrity check failed');
            for (const table of ['orders', 'items', 'users', 'shifts']) {
              const count = (conn) => conn.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n;
              if (count(copy) !== count(db)) throw new Error('Backup count mismatch for ' + table);
            }
          } finally {
            copy.close();
          }
        }
        fs.renameSync(tmp, file);
      } finally {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* renamed or unavailable */
        }
      }
      return file;
    }
    // The daily backups are crft-play-<date>.db; copies made before the rename are kur-<date>.db. Both count as the same 30 days, oldest date first.
    const isDailyBackup = (f) => /^(crft-play-|kur-)\d{4}-\d\d-\d\d\.db$/.test(f);
    const byBackupDay = (a, b) =>
      a.replace(/^(crft-play-|kur-)/, '').localeCompare(b.replace(/^(crft-play-|kur-)/, '')) ||
      a.localeCompare(b);
    function pruneBackups() {
      try {
        for (const [daily, keep] of [
          [true, 30],
          [false, 5],
        ]) {
          const files = fs
            .readdirSync(BACKUP_DIR)
            .filter((f) => (daily ? isDailyBackup(f) : f.startsWith('startup-') && f.endsWith('.db')))
            .sort(daily ? byBackupDay : undefined);
          for (const f of files.slice(0, Math.max(0, files.length - keep)))
            fs.unlinkSync(path.join(BACKUP_DIR, f));
        }
      } catch (e) {
        logError('prune backups failed', e);
      }
    }
    // Before anything is upgraded or migrated, keep a safety copy of the data exactly as the last session left it.
    // Check the schema even when the latest transactions are still in the WAL.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='orders'").get()) {
      const upgrade =
        db
          .prepare(
            "SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN ('payment_methods','play_sessions')"
          )
          .get().n !== 2;
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        snapshot((upgrade ? 'before-update-' : 'startup-') + stamp + '.db');
        pruneBackups();
      } catch (e) {
        logError('startup snapshot failed', e);
        if (upgrade) {
          db.close();
          throw new Error(
            'Could not verify the pre-update backup. Check disk space and folder permissions before retrying. ' +
              e.message
          );
        }
      }
    }
    let dbIntegrity = 'ok';
    try {
      dbIntegrity = String(Object.values(db.prepare('PRAGMA quick_check').get())[0]);
    } catch (e) {
      dbIntegrity = String(e.message);
    }
    if (dbIntegrity !== 'ok') logError('DATABASE INTEGRITY PROBLEM:', dbIntegrity);

    db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'cashier',
  pin_hash TEXT NOT NULL, salt TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, category_id INTEGER REFERENCES categories(id), name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', price REAL NOT NULL DEFAULT 0, options TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS item_photos (
  item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  hash TEXT NOT NULL, data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS item_photo_hash ON item_photos(hash);
CREATE TABLE IF NOT EXISTS ingredients (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'pcs',
  stock REAL NOT NULL DEFAULT 0, min_stock REAL NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS recipes (
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  qty REAL NOT NULL, PRIMARY KEY (item_id, ingredient_id)
);
CREATE TABLE IF NOT EXISTS inventory_log (
  id INTEGER PRIMARY KEY, ingredient_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  change REAL NOT NULL, reason TEXT NOT NULL, order_id INTEGER, user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
  points INTEGER NOT NULL DEFAULT 0, visits INTEGER NOT NULL DEFAULT 0, total_spent REAL NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS cafe_tables (id INTEGER PRIMARY KEY, name TEXT NOT NULL, seats INTEGER NOT NULL DEFAULT 2);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY, number INTEGER NOT NULL, token TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'takeaway', table_id INTEGER, customer_id INTEGER, guest_name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'pos', status TEXT NOT NULL DEFAULT 'new',
  payment_status TEXT NOT NULL DEFAULT 'unpaid', payment_method TEXT,
  subtotal REAL NOT NULL DEFAULT 0, discount_type TEXT NOT NULL DEFAULT 'amount', discount_value REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0, tax REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  loyalty_discount REAL NOT NULL DEFAULT 0, points_used INTEGER NOT NULL DEFAULT 0, points_earned INTEGER NOT NULL DEFAULT 0,
  paid_total REAL NOT NULL DEFAULT 0, tip REAL NOT NULL DEFAULT 0, tendered REAL NOT NULL DEFAULT 0, change_given REAL NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '', user_id INTEGER, cashier_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), paid_at TEXT, ready_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_paid ON orders(paid_at);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_id INTEGER, name TEXT NOT NULL, unit_price REAL NOT NULL, qty INTEGER NOT NULL,
  options TEXT NOT NULL DEFAULT '[]', note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, category TEXT NOT NULL, amount REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '', user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

    // shifts: a cashier opens a shift with a starting cash float, sales are tied to it, and it's closed with a cash count
    db.exec(`
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  opened_at TEXT NOT NULL DEFAULT (datetime('now')), opening_cash REAL NOT NULL DEFAULT 0,
  closed_at TEXT, expected_cash REAL, counted_cash REAL, difference REAL, note TEXT NOT NULL DEFAULT '', closed_by INTEGER
);
CREATE TABLE IF NOT EXISTS shift_moves (
  id INTEGER PRIMARY KEY, shift_id INTEGER NOT NULL REFERENCES shifts(id) ON DELETE CASCADE,
  amount REAL NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
    db.exec(
      `CREATE TABLE IF NOT EXISTS login_log (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), user_id INTEGER, user_name TEXT, action TEXT NOT NULL, success INTEGER NOT NULL DEFAULT 1, reason TEXT NOT NULL DEFAULT '', shift_id INTEGER)`
    ); // every sign-in, failed attempt and sign-out (same idea as the Iki till)
    // 🔗 the tablets and other computers allowed to open crft Play over the network (the lounge PC itself never needs linking). Only a hash of each device's key is kept.
    db.exec(
      `CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, linked_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT)`
    );
    function addCol(table, col, def) {
      if (
        !db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .some((c) => c.name === col)
      )
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    }
    addCol('devices', 'job', `TEXT NOT NULL DEFAULT ''`); // what it is for: '' = cashier, 'waiter', 'kitchen' (backend/runtime/devices.js)
    addCol('orders', 'shift_id', 'INTEGER');
    addCol('orders', 'service_rate', 'REAL NOT NULL DEFAULT 0'); // the service charge % on this order, fixed when it was made
    addCol('orders', 'service', 'REAL NOT NULL DEFAULT 0'); // the service charge amount
    addCol('orders', 'split_from', 'INTEGER'); // ✂ the order this one was split from (same day, same round)

    // inventory v2: purchase units, prepared batches, purchases, stock counts, and a richer stock ledger (inventory_log)
    addCol('ingredients', 'purchase_unit', `TEXT NOT NULL DEFAULT 'Pack'`); // what you buy (Bag, Carton, Box…)
    addCol('ingredients', 'purchase_size', 'REAL NOT NULL DEFAULT 1'); // how many BASE units in one purchase unit (1 Bag = 1000 g)
    addCol('ingredients', 'active', 'INTEGER NOT NULL DEFAULT 1');
    addCol('ingredients', 'is_prepared', 'INTEGER NOT NULL DEFAULT 0'); // made in-house from other ingredients (sub-recipe)
    addCol('ingredients', 'batch_yield', 'REAL NOT NULL DEFAULT 0'); // base units produced by one batch
    // card / Instapay money never goes in the drawer, but it is counted at the end of the shift too (the Instapay balance is checked against the sales)
    addCol('shifts', 'counted_online', 'REAL');
    addCol('shifts', 'expected_online', 'REAL');
    // card (the card machine) and online payments (Instapay, wallets…) are counted separately at the end of a shift; counted_online stays their sum
    addCol('shifts', 'transfer_counts', 'TEXT');
    for (const c of [
      'expected_card',
      'counted_card',
      'card_difference',
      'expected_other',
      'counted_other',
      'other_difference',
    ])
      addCol('shifts', c, 'REAL');
    addCol('shifts', 'online_difference', 'REAL');
    addCol('ingredients', 'alert_state', `TEXT NOT NULL DEFAULT ''`); // '', 'low' or 'out': the last stock alert sent to the owners, so each drop is announced once
    db.exec(
      `CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), kind TEXT, recipient TEXT, text TEXT, ok INTEGER NOT NULL DEFAULT 0, error TEXT)`
    );
    db.exec(
      `CREATE TABLE IF NOT EXISTS remakes (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, item_name TEXT, qty INTEGER NOT NULL, reason TEXT, note TEXT, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`
    );
    addCol('ingredients', 'product_id', 'INTEGER'); // set = this is a READY-MADE product's own stock (e.g. a can of Pepsi), not an ingredient
    addCol('items', 'inventory_mode', `TEXT NOT NULL DEFAULT 'none'`); // 'recipe' | 'simple' | 'none'
    addCol('inventory_log', 'category', `TEXT NOT NULL DEFAULT ''`); // waste/adjustment reason code
    addCol('inventory_log', 'note', `TEXT NOT NULL DEFAULT ''`);
    addCol('inventory_log', 'ref', `TEXT NOT NULL DEFAULT ''`); // human reference: "Order #012 · Latte", "Purchase #3"
    addCol('inventory_log', 'unit_cost', 'REAL NOT NULL DEFAULT 0');
    addCol('inventory_log', 'balance_after', 'REAL');
    addCol('inventory_log', 'cost_was', 'REAL'); // a delivery: what the item cost on average before it (empty = from before this was kept)
    addCol('inventory_log', 'purchase_id', 'INTEGER');
    addCol('inventory_log', 'order_item_id', 'INTEGER'); // the order line a sale movement was for: what each product really used, frozen at the sale
    addCol('inventory_log', 'count_id', 'INTEGER');
    addCol('orders', 'client_ref', 'TEXT'); // one-time key sent by the till, so a double-click can never create two orders
    db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_ref ON orders(client_ref) WHERE client_ref IS NOT NULL'
    );
    addCol('users', 'must_change_pin', 'INTEGER NOT NULL DEFAULT 0');
    // staff / manager tabs: someone takes a drink now (stock comes off at once) and pays later, one or several at a time
    db.exec(
      `CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')))`
    );
    addCol('orders', 'account_id', 'INTEGER'); // set = the order is on someone's tab (unpaid until settled)
    addCol('accounts', 'user_id', 'INTEGER'); // the staff member this tab belongs to (so its drinks can come off their pay)
    addCol('orders', 'payroll_item_id', 'INTEGER'); // set = this tab order was paid out of a salary (the payroll line it was deducted on)
    db.exec(
      `UPDATE accounts SET user_id = (SELECT u.id FROM users u WHERE lower(u.name) = lower(accounts.name) ORDER BY u.active DESC, u.id LIMIT 1) WHERE user_id IS NULL`
    );
    addCol('inventory_log', 'shift_id', 'INTEGER'); // the cashier shift a waste entry was recorded in
    db.exec(`
CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY, supplier TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  total_cost REAL NOT NULL DEFAULT 0, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS purchase_items (
  id INTEGER PRIMARY KEY, purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id), purchase_unit TEXT NOT NULL DEFAULT '',
  purchase_qty REAL NOT NULL, size REAL NOT NULL, base_qty REAL NOT NULL, total_cost REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS stock_counts (
  id INTEGER PRIMARY KEY, category TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS stock_count_items (
  id INTEGER PRIMARY KEY, count_id INTEGER NOT NULL REFERENCES stock_counts(id) ON DELETE CASCADE,
  ingredient_id INTEGER NOT NULL REFERENCES ingredients(id), system_qty REAL NOT NULL, counted_qty REAL NOT NULL, difference REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS batch_components (
  prepared_id INTEGER NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  component_id INTEGER NOT NULL REFERENCES ingredients(id), qty REAL NOT NULL, PRIMARY KEY (prepared_id, component_id)
);
CREATE INDEX IF NOT EXISTS idx_invlog_ing ON inventory_log(ingredient_id, created_at);
CREATE INDEX IF NOT EXISTS idx_invlog_order ON inventory_log(order_id);
`);
    addCol('stock_counts', 'profit', 'INTEGER NOT NULL DEFAULT 0'); // 1 = the differences it found went into the profit (part of the cost of goods)
    addCol('stock_counts', 'shift_id', 'INTEGER'); // …of the shift that was open
    addCol('stock_count_items', 'cost', 'REAL'); // the average cost when it was counted (empty = from before this was kept)
    db.exec(
      `CREATE TABLE IF NOT EXISTS ing_categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE)`
    ); // the lounge's own groups for stock items (Cold drinks, Snacks, Hot drinks…)
    addCol('ingredients', 'category_id', 'INTEGER');
    // 🍽 recipes made easier: track only the important items, trim loss, made-on-demand items
    addCol('ingredients', 'key_item', 'INTEGER NOT NULL DEFAULT 0'); // ⭐ still tracked and counted when the owner tracks only the important items
    addCol('ingredients', 'yield_pct', 'REAL NOT NULL DEFAULT 100'); // what is left to use after trimming / peeling / cooking (1 kg of meat → 80% usable)
    addCol('ingredients', 'on_demand', 'INTEGER NOT NULL DEFAULT 0'); // a made-in-house item made as it is sold: its own ingredients come off stock at the sale
    addCol('inventory_log', 'untracked', 'INTEGER NOT NULL DEFAULT 0'); // recorded for its cost only: the item's stock is not tracked, so its stock number did not change
    addCol('shift_moves', 'user_id', 'INTEGER'); // who put the cash in / took it out
    addCol('purchases', 'paid', 'INTEGER NOT NULL DEFAULT 1'); // 0 = received on account, still owed to the supplier
    addCol('purchases', 'paid_at', 'TEXT');
    // products that were set up as a 'single item' before: the one inventory item they use becomes that product's own ready-made stock.
    // Runs on every start. The ingredients used by exactly one recipe are found in one pass over recipes (PERF-003): looking
    // them up per ingredient scanned all recipes for each one, about 104 s of every restart with 50,000 products.
    db.exec(`UPDATE ingredients SET product_id = s.item_id
  FROM (SELECT ingredient_id, MIN(item_id) AS item_id FROM recipes GROUP BY ingredient_id HAVING COUNT(*) = 1) AS s
  JOIN items i ON i.id = s.item_id
  WHERE ingredients.id = s.ingredient_id AND ingredients.product_id IS NULL AND ingredients.is_prepared = 0
  AND i.inventory_mode = 'simple'`);
    // every delivery is also an expense (money out). expenses.purchase_id links the two so a delivery is never counted twice.
    addCol('expenses', 'purchase_id', 'INTEGER');
    addCol('expenses', 'method', "TEXT NOT NULL DEFAULT 'cash'"); // where the money came out of: 'cash' (the drawer / safe) or 'bank' (transfer, card, wallet) — needed to know how much cash and how much bank money is left
    addCol('expenses', 'paid_with', 'TEXT'); // which of the lounge's payment methods a 'bank' payment was made with (Settings → payment methods); empty = not said
    addCol('expenses', 'pay_ref', 'TEXT'); // the same on every bill that one payment to a supplier covered, so the payment is undone as one
    db.exec(`INSERT INTO expenses(date, category, amount, note, user_id, purchase_id)
  SELECT p.date, 'Ingredients', p.total_cost, 'Delivery #' || p.id || CASE WHEN p.supplier != '' THEN ' · ' || p.supplier ELSE '' END, p.user_id, p.id
  FROM purchases p WHERE p.total_cost > 0 AND p.paid = 1 AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.purchase_id = p.id)`);
    // Lookups the till and the reports make all the time. Without these, every one reads the whole table — fine on day one, slow after a year of sales
    // (and the till waits while it happens). Built once; existing data is indexed on the first start.
    db.exec(`CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
  CREATE INDEX IF NOT EXISTS idx_orders_shift ON orders(shift_id);
  CREATE INDEX IF NOT EXISTS idx_orders_account ON orders(account_id) WHERE account_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_invlog_reason ON inventory_log(reason, created_at);
  CREATE INDEX IF NOT EXISTS idx_invlog_shift ON inventory_log(shift_id) WHERE shift_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
  CREATE INDEX IF NOT EXISTS idx_expenses_purchase ON expenses(purchase_id) WHERE purchase_id IS NOT NULL;`);

    return { snapshot, isDailyBackup, byBackupDay, pruneBackups, dbIntegrity, addCol };
  }
  return { db, DB_FILE, BACKUP_DIR, IMPORT_PENDING, IMPORT_STAGED, IMPORT_CHECK, hadData, initialize };
};
