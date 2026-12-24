'use strict';

// What every payment leaves behind: one row per payment, its fee, and the totals counted at the end of a shift.
module.exports = function paymentRecords({ db, messageText, addCol, tx, DEFAULT_SETTINGS }) {
  // Fees are costs to the business. Keep the existing card columns and use the same
  // naming for each other provider so old sales and exports retain their original fees.
  const FEE_METHODS = ['card', 'instapay', 'vodafone', 'other'];
  // IDs stay stable when methods are removed and restored. Old receipts always resolve their names.
  db.exec(`CREATE TABLE IF NOT EXISTS payment_methods (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
)`);
  const {
    paymentMethods,
    paymentNames,
    validMethods,
    methodKey,
    reservedMethods,
    reservedId,
    findPaymentMethod,
    insertMethod,
    changePaymentMethod,
    hasPayments,
  } = require('../payments/methods')({ db, messageText });

  for (const m of FEE_METHODS) {
    addCol('orders', m + '_fee', 'REAL NOT NULL DEFAULT 0');
    addCol('orders', m + '_fee_rate', 'REAL');
  }
  // 💵 every payment taken, one row each: how much, how (cash / card / transfer…), in which shift and by whom. Most orders are paid in one go, and their row is
  // kept in step with the order by the database itself (order_payment_* below), so every way an order gets paid is covered. An order paid in PARTS
  // (pay_parts = 1: part cash part card, a bill split between people, an amount paid on a tab) has its rows written by payParts(). The drawer, the card
  // machine and "how it was paid" count these rows, in the shift that took each one; sales still count an order once, when it is fully paid. Rows of a
  // cancelled order (refunded / voided) are left out everywhere, as before.
  db.exec(`CREATE TABLE IF NOT EXISTS order_payments (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, method TEXT NOT NULL, amount REAL NOT NULL, tip REAL NOT NULL DEFAULT 0,
  tendered REAL NOT NULL DEFAULT 0, change_given REAL NOT NULL DEFAULT 0, shift_id INTEGER, cashier_id INTEGER, paid_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE INDEX IF NOT EXISTS order_payments_order ON order_payments(order_id); CREATE INDEX IF NOT EXISTS order_payments_shift ON order_payments(shift_id);`);
  addCol('orders', 'pay_parts', 'INTEGER NOT NULL DEFAULT 0');
  addCol('order_payments', 'fee_rate', 'REAL NOT NULL DEFAULT 0');
  // Read the previous rate before replacing a single payment on an edited order.
  const MIRROR_PAYMENT = `INSERT INTO order_payments(order_id, method, amount, tip, tendered, change_given, shift_id, cashier_id, paid_at, fee_rate)
      SELECT NEW.id, NEW.payment_method, NEW.paid_total, NEW.tip, NEW.tendered, NEW.change_given, NEW.shift_id, NEW.cashier_id, COALESCE(NEW.paid_at, datetime('now')),
        COALESCE((SELECT fee_rate FROM order_payments WHERE order_id = NEW.id AND method = NEW.payment_method LIMIT 1),
          (SELECT CAST(value AS REAL) FROM settings WHERE key = NEW.payment_method || '_fee'), 0)
      WHERE NEW.payment_status IN ('paid', 'refunded', 'voided') AND NEW.payment_method IS NOT NULL;
    DELETE FROM order_payments WHERE order_id = NEW.id AND (NEW.payment_status NOT IN ('paid', 'refunded', 'voided')
      OR NEW.payment_method IS NULL OR id != (SELECT MAX(id) FROM order_payments WHERE order_id = NEW.id));`;
  db.exec(`DROP TRIGGER IF EXISTS order_payment_insert; DROP TRIGGER IF EXISTS order_payment_update;
  CREATE TRIGGER order_payment_insert AFTER INSERT ON orders WHEN NEW.pay_parts = 0 BEGIN ${MIRROR_PAYMENT} END;
  CREATE TRIGGER order_payment_update AFTER UPDATE OF payment_status, payment_method, paid_total, tip, tendered, change_given, shift_id, cashier_id, paid_at ON orders WHEN NEW.pay_parts = 0 BEGIN ${MIRROR_PAYMENT} END;`);
  if (!db.prepare('SELECT 1 FROM order_payments LIMIT 1').get())
    db.exec(`INSERT INTO order_payments(order_id, method, amount, tip, tendered, change_given, shift_id, cashier_id, paid_at)
  SELECT id, payment_method, paid_total, tip, tendered, change_given, shift_id, cashier_id, COALESCE(paid_at, created_at) FROM orders
  WHERE payment_status IN ('paid', 'refunded', 'voided') AND payment_method IS NOT NULL AND pay_parts = 0`); // once: the orders paid before this existed
  // Run after payment history has been imported. New tills start with cash alone.
  // A legacy combined label cannot tell us which provider received each past payment.
  db.exec(
    'CREATE INDEX IF NOT EXISTS payment_method_used ON order_payments(method) WHERE amount > 0 OR tip > 0'
  );
  // End-of-shift amounts belong to the whole shift. Never invent a tender for a particular receipt.
  db.exec(`CREATE TABLE IF NOT EXISTS shift_tenders (
  shift_id INTEGER NOT NULL REFERENCES shifts(id), method TEXT NOT NULL, amount REAL NOT NULL,
  fee_rate REAL NOT NULL, fee REAL NOT NULL, PRIMARY KEY(shift_id, method)
)`);
  addCol('shifts', 'payment_difference', 'REAL');
  db.exec(`CREATE TABLE IF NOT EXISTS shift_tender_refunds (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id), method TEXT NOT NULL, amount REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'payment_methods_v2'").get())
    tx(() => {
      const legacy = db.prepare("SELECT value FROM settings WHERE key = 'transfer_label'").get()?.value;
      const names =
        legacy && legacy !== DEFAULT_SETTINGS.transfer_label
          ? legacy
              .split('/')
              .map((n) => n.trim())
              .filter(Boolean)
          : [];
      const combined = names.length > 1 || (names.length === 1 && !!reservedId(names[0]));
      const keep = db.prepare('INSERT OR IGNORE INTO payment_methods(id, name, active) VALUES (?, ?, ?)');
      for (const id of ['card', 'instapay', 'vodafone']) {
        if (hasPayments(id) || names.some((name) => reservedId(name) === id))
          keep.run(id, reservedMethods[id][0], 1);
      }
      if (names.length || hasPayments('other'))
        keep.run('other', combined ? legacy : names[0] || 'Bank transfer', combined ? 0 : 1);
      if (combined)
        for (const name of names) if (methodKey(name) && !findPaymentMethod(name)) insertMethod(name);
      // Discard only unused preset rows from the earlier editor, retaining owner-added methods.
      for (const m of paymentMethods()) {
        if (!FEE_METHODS.includes(m.id) || hasPayments(m.id)) continue;
        if (m.id === 'other' ? names.length : names.some((n) => reservedId(n) === m.id)) continue;
        if (!db.prepare('SELECT 1 FROM settings WHERE key = ?').get(m.id + '_fee'))
          db.prepare('DELETE FROM payment_methods WHERE id = ?').run(m.id);
      }
      db.exec("INSERT INTO settings(key, value) VALUES ('payment_methods_v2', '1')");
    });
  // Single payments keep the rate captured when paid, including when the amount is corrected.
  // Split payments can span rate changes, so sum the rates captured on individual parts.
  const feeAssignments = FEE_METHODS.map((m) => {
    const rate = `COALESCE(NEW.${m}_fee_rate, (SELECT CAST(value AS REAL) FROM settings WHERE key = '${m}_fee'), 0)`;
    return `${m}_fee_rate = CASE WHEN NEW.payment_method = '${m}' AND NEW.payment_status = 'paid' AND NEW.pay_parts = 0
      THEN ${rate} ELSE NEW.${m}_fee_rate END,
    ${m}_fee = CASE WHEN NEW.payment_status != 'paid' THEN 0
      WHEN NEW.pay_parts = 1 THEN COALESCE((SELECT ROUND(SUM(ROUND((amount + tip) * fee_rate / 100.0, 3)), 3)
        FROM order_payments WHERE order_id = NEW.id AND method = '${m}'), 0)
      WHEN NEW.payment_method = '${m}' THEN ROUND((NEW.paid_total + NEW.tip) * ${rate} / 100.0, 3)
      ELSE 0 END`;
  }).join(',\n    ');
  for (const ev of ['INSERT', 'UPDATE OF payment_method, payment_status, paid_total, tip'])
    db.exec(`DROP TRIGGER IF EXISTS card_fee_${ev.split(' ')[0].toLowerCase()};
  CREATE TRIGGER card_fee_${ev.split(' ')[0].toLowerCase()} AFTER ${ev} ON orders BEGIN
    UPDATE orders SET ${feeAssignments} WHERE id = NEW.id;
  END;`);

  return {
    FEE_METHODS,
    paymentMethods,
    paymentNames,
    validMethods,
    findPaymentMethod,
    changePaymentMethod,
    hasPayments,
  };
};
