'use strict';
// crft Play — management system server (zero dependencies, Node 22.5+ with built-in SQLite)
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.KUR_DATA || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });

// Errors go to a log file (visible nowhere else in the installed app) and never take the whole app down.
const LOG_DIR = path.join(DATA_DIR, 'logs');
function logError(...a) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    const f = path.join(LOG_DIR, 'play.log');
    if (fs.existsSync(f) && fs.statSync(f).size > 2e6) fs.renameSync(f, f + '.old');
    fs.appendFileSync(f, `[${new Date().toISOString()}] ${a.map(x => (x && x.stack) || String(x)).join(' ')}\n`);
  } catch { /* logging must never throw */ }
  console.error(...a);
}
process.on('uncaughtException', e => logError('uncaughtException', e));
process.on('unhandledRejection', e => logError('unhandledRejection', e));

const { db, DB_FILE, BACKUP_DIR, IMPORT_PENDING, IMPORT_STAGED, IMPORT_CHECK, hadData, initialize } = require('./backend/database/startup')({
  DATA_DIR, logError, fs, path, crypto, DatabaseSync,
});
let phone = null; // the phone pages (phone.js), set up further down
let lounge = null, bookings = null; // 🎮 rooms with a clock, 📅 reservations (backend/lounge), set up with the order modules
let onlineMenu = null; // the online menu on crft.live (online-menu.js), set up after phone
const { snapshot, isDailyBackup, byBackupDay, pruneBackups, dbIntegrity, addCol } = initialize();
// ---------- helpers ----------
const { messageText, displaySettings, weightLabel, fmtQ, arQ, AR_UNIT } = require('./backend/presentation')({
  db, getSettings, q4,
});
const { HttpError, num, str, isDate } = require('./backend/validation');
const currencyRules = require('./public/currency.js');
let cafeCurrency = db.prepare("SELECT value FROM settings WHERE key = 'currency'").get()?.value || 'EGP';
if (!currencyRules.codes.includes(cafeCurrency)) cafeCurrency = 'EGP';
const currencyDigits = () => currencyRules.digits(cafeCurrency);
const roundMoney = n => currencyRules.round(n, cafeCurrency);
const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
// AUD-001: audit rows that must outlive the transaction they were recorded in (a refused approval rolls it back) are
// written once it has ended. Outside a transaction they are written at once.
const afterTransaction = [];
const deferAudit = fn => { if (db.isTransaction) afterTransaction.push(fn); else fn(); };
const tx = fn => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } finally { for (const f of afterTransaction.splice(0)) f(); } };
// "this column falls on these LOCAL calendar days" (from, to: 'YYYY-MM-DD'). Written as a plain range on the stored UTC time so SQLite can use the
// column's index — `date(col, 'localtime') BETWEEN ? AND ?` gives the same rows but has to read every row ever written. Same two parameters, same order.
// The day's first moment is worked out in JS, not with SQLite's datetime(?, 'utc'): when the clocks jump forward at midnight (Egypt: 00:00 → 01:00
// on the last Friday of April) SQLite puts the missing midnight an hour early, which would count the last hour of the day before as the new day.
const dayStartUtc = d => { const [y, m, dd] = String(d).split('-').map(Number); return new Date(y, m - 1, dd).toISOString().slice(0, 19).replace('T', ' '); };
db.function('kur_day_start', { deterministic: true }, d => dayStartUtc(d));
db.function('kur_day_end', { deterministic: true }, d => { const [y, m, dd] = String(d).split('-').map(Number); return dayStartUtc(new Date(y, m - 1, dd + 1).toLocaleDateString('sv')); });
const inDays = col => `(${col} >= kur_day_start(?) AND ${col} < kur_day_end(?))`;
const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');

const DEFAULT_SETTINGS = {
  packaging_on:'0', own_delivery_on:'0', captains_on:'0', captain_required:'0', captain_remember:'1', offers_on:'0', variance_on:'0',
  monthly_expenses_on:'0', spread_expenses_on:'0',
  cafe_name: 'My café', language: 'en', currency: 'EGP', transfer_label: 'Bank transfer / wallet', waste_alert_min: '100', tax_rate: '0', address: '', phone: '',
  receipt_logo: '',    // the café's own logo for the slips, set in Settings → Business: a black-and-white PNG data: URL made by the page, or '' for none
  receipt_footer: 'Thank you for visiting!', loyalty_earn: '1', loyalty_value: '0.05', qr_ordering: '0',
  block_when_out: '0', // '1' = refuse a sale if an ingredient is short; '0' = allow it, record negative stock and alert management
  auto_print: '1',     // print a customer receipt + a barista ticket automatically after every sale (desktop app)
  staff_drinks_on: '1',
  remote_access: '0',  // '1' = other computers may open crft Play too (an owner from home through Tailscale, or on the café Wi-Fi) — takes effect when crft Play restarts
  open_drawer_on_cash: '1', // open the cash drawer by itself when a payment is taken in cash (desktop app)
  printer: '',         // '' = Windows default printer, '__ask' = show the print window each time, otherwise a printer name
  ticket_printer: '',  // where barista tickets print: '' = the same printer as the receipts, otherwise a printer name (e.g. a second printer at the bar)
  paper: '80',         // roll width in mm: '80' or '58'
  print_mode: 'direct', // 'direct' = crft Play draws the slip itself and sends it straight to the receipt printer (works whatever Windows driver is installed); 'driver' = through the Windows printer driver
  max_discount_egp: '', // the biggest discount in EGP a cashier may give on one order ('' = no EGP limit, only the % limit applies)
  max_discount: '20',  // the biggest discount (in %) a cashier may give; managers have no limit
  talabat_commission: '0', // % Talabat keeps from each Talabat order
  talabat_discount: '0', // % off every new Talabat order while Talabat runs a special offer ('0' = no offer)
  talabat_offer_items: '', // which items the offer is on: '' = all items at talabat_discount %, else JSON {"item id": % or null} (null = talabat_discount %)
  talabat_offer_on: '1', // the offer switch: '0' = Talabat orders at full price, the % above kept for next time ('1' by default, so a % set before this switch keeps applying)
  staff_discount: '0', // % off the menu price when a cashier's / barista's tab drink is taken off their pay
  tables_on: '0',      // '1' = 🍽 table service: an order can be sent to a table and paid when the table asks for the bill (Settings → Sales)
  tabs_on: '1',        // '0' = no tabs: every sale is paid at once (Settings → Sales). Tabs still owing stay on the Tabs screen until they are settled
  waiters_on: '0',     // '1' = waiters take the table orders on tablets: staff with the Waiter role may sign in (only with table service on) and can only send orders to a table
  business_type: 'cafe',
  play_round_to: '1', play_min_minutes: '0', play_grace_minutes: '0', // 🎮 the playtime: rounded up to this much money, the least time charged, the first free minutes (backend/lounge/rooms.js)
  play_sound: '1',     // a sound at the till when a room's time is up
  online_booking: '1', // customers may ask for a room on crft.live/m/<name> (with the online menu on)
  work_display: 'hours',
  barcode_sales: '0',
  stations: '',        // 🍽 kitchen & bar printers: JSON [{id:'s1', name:'Kitchen', printer:'…'}]. Each menu category prints at one ('' = the main ticket printer)
  stock_tracking: 'all', // 📦 how much stock is tracked: 'all' | 'key' (only the ⭐ items) | 'off' (recipes only work out the cost) — Inventory → What to track
  instapay_fee: '0', vodafone_fee: '0', other_fee: '0',
  card_fee: '0',      // 💳 % the bank keeps from every card payment (the card machine fee) — taken off the profit in Reports
  shift_payments: '0',
  counter_type: 'ask',
  service_charge: '0', // % service charge added to every dine-in order (0 = none). Kept on each order when it is made, so a later change never rewrites a bill
  weight_sales: '0',   // '1' = ⚖️ items can be sold by weight (price per kg, the cashier types the grams)
  tax_inclusive: '0',  // '1' = menu prices already include the tax (VAT): the tax is taken out of the price, not added on top
  zatca_on: '0',       // '1' = 🧾 e-invoice (ZATCA phase 1): receipts are simplified tax invoices with the seller's VAT number and the ZATCA QR code
  vat_number: '',      // the 15-digit VAT registration number (starts and ends with 3)
  seller_name: '',     // the registered business name printed on the invoice and in its QR ('' = the café name)
  cr_number: '',       // commercial registration number (optional, printed on the invoice)
  shift_naming: 'cashier', // 'cashier' = a shift is named after who started it; 'period' = by the named shifts below (several people work one shift)
  shift_list: '',          // ⏱ the named shifts, JSON [{ name, from, to }] — as many as the place works ('' = ☀️ Morning 06:00–16:00 and 🌙 Night 16:00–06:00)
  number_reset: 'day',     // order numbers start again from 1: 'day' = every night at midnight; 'shifts' = once all the day's shifts are over (a night shift past midnight keeps counting)
  number_reset_shifts: '2' // with shifts named after the cashier, 'shifts' = after this many shifts
};
const MARKET_SERVICE = ['tables_on', 'waiters_on', 'service_charge']; // a supermarket with a café corner keeps its own table service choices (saved as market_*)
const BUSINESS_TYPES = ['lounge', 'cafe', 'restaurant', 'supermarket', 'bakery']; // crft Play is a lounge; the others are crft Café's own kinds of place, kept because the shared code reads them
const VAT_NO = /^3\d{13}3$/; // a Saudi VAT registration number: 15 digits, the first and last are 3
const operationalSettings = require('./backend/operations/settings')({ db, getSettings, messageText });
const { shiftList, newShiftLabel, shiftLabelText, shiftLabelAr, cleanStations } = operationalSettings;
/* 🔢 Order numbers. By default they start again from 1 every night at midnight. With "once all the shifts are over" (Settings → Sales → Shifts) a
   shift that starts a new round of numbers is marked (shifts.numbers_restart): with named shifts, the first shift in the list (☀️ Morning) — or
   any shift, if no round started for 30 hours (a day the first shift didn't open); with shifts named after the cashier, every N shifts.
   An order takes the next number of the round it was made in. */
function restartsNumbers(label, exceptId = 0) {
  const s = getSettings();
  if (s.number_reset !== 'shifts') return 0;
  const last = db.prepare(`SELECT id, opened_at, (opened_at < datetime('now', '-30 hours')) AS old FROM shifts WHERE numbers_restart = 1 AND id != ? ORDER BY id DESC LIMIT 1`).get(exceptId);
  if (!last || last.old) return 1;
  if (s.shift_naming === 'period') return label && label === shiftList()[0].name ? 1 : 0;
  return db.prepare('SELECT COUNT(*) n FROM shifts WHERE id >= ? AND id != ?').get(last.id, exceptId).n >= Math.max(1, parseInt(s.number_reset_shifts) || 2) ? 1 : 0;
}
// the next number: of the round now, or (o = an order being split) of the round that order is in. A round that starts with a shift is the orders
// made after the last order before that shift opened (shifts.orders_before) — by order, not by the clock, so two shifts in one second can't mix.
function nextOrderNumber(o = null) {
  if (getSettings().number_reset === 'shifts') {
    const r = db.prepare('SELECT orders_before FROM shifts WHERE numbers_restart = 1 AND orders_before IS NOT NULL AND orders_before < ? ORDER BY orders_before DESC, id DESC LIMIT 1').get(o ? o.id : Number.MAX_SAFE_INTEGER);
    if (r) {
      const to = db.prepare('SELECT MIN(orders_before) n FROM shifts WHERE numbers_restart = 1 AND orders_before > ?').get(r.orders_before).n ?? Number.MAX_SAFE_INTEGER;
      return db.prepare('SELECT COALESCE(MAX(number), 0) + 1 n FROM orders WHERE number > 0 AND id > ? AND id <= ?').get(r.orders_before, to).n;
    }
  }
  const day = db.prepare("SELECT date(COALESCE(?, datetime('now')), 'localtime') d").get(o ? o.created_at : null).d;
  return db.prepare(`SELECT COALESCE(MAX(number), 0) + 1 n FROM orders WHERE number > 0 AND ${inDays('created_at')}`).get(day, day).n;
}
const ORDERS_BEFORE = '(SELECT COALESCE(MAX(id), 0) FROM orders)';
// 🇸🇦 ZATCA (Saudi e-invoicing, phase 1): the QR on a simplified tax invoice is base64 of 5 TLV fields — seller name, VAT number, time of the invoice,
// total with VAT, VAT. Each field: tag (1 byte), length (1 byte), the UTF-8 value.
function zatcaTlv(fields) {
  return Buffer.concat(fields.map((v, i) => { const b = Buffer.from(String(v), 'utf8').subarray(0, 255); return Buffer.concat([Buffer.from([i + 1, b.length]), b]); })).toString('base64');
}
let zatcaQrCache = null;
const zatcaOn = () => { const s = getSettings(); return s.zatca_on === '1' && VAT_NO.test(s.vat_number || ''); };
const isTaxInvoice = o => zatcaOn() && o.payment_status === 'paid' && o.payment_method !== 'payroll'; // a sale already issued as a tax invoice: it never changes
const isoTime = t => new Date(String(t).replace(' ', 'T') + 'Z').toISOString().replace(/\.\d{3}Z$/, 'Z');
function zatcaQr(when, total, vat) { // the 5-field QR (seller, VAT number, time, total, VAT), for an invoice or a credit note
  const s = getSettings(), digits = currencyRules.digits(cafeCurrency), seller = s.seller_name || s.cafe_name;
  const text = zatcaTlv([seller, s.vat_number, when, total.toFixed(digits), vat.toFixed(digits)]);
  zatcaQrCache = zatcaQrCache || new Map();
  let qr = zatcaQrCache.get(text);
  if (!qr) { qr = require('./qr.js').qrDataUri(text); zatcaQrCache.set(text, qr); if (zatcaQrCache.size > 300) zatcaQrCache.delete(zatcaQrCache.keys().next().value); }
  return { seller_name: seller, vat_number: s.vat_number, cr_number: s.cr_number || '', address: s.address || '', qr, tlv: text };
}
function zatcaInvoice(o) {
  if (!isTaxInvoice(o)) return null;
  const when = isoTime(o.paid_at || o.created_at), total = roundMoney(o.paid_total || o.total), vat = roundMoney(o.tax);
  return { invoice_no: 'INV-' + String(o.id).padStart(6, '0'), issued_at: when, total, vat, net: roundMoney(total - vat), ...zatcaQr(when, total, vat) };
}
/* 🧾 Credit notes (e-invoice phase 1): an issued tax invoice is never changed or deleted. A ↩ Return or a ❌ Cancel of a paid one issues a
   SIMPLIFIED CREDIT NOTE (إشعار دائن) instead — its own number (CN-000001), the invoice it reverses, the amounts, the VAT and its own QR — printed
   for the customer. Correcting a sale = return it (credit note) and ring up the right one as a new sale. */
db.exec(`CREATE TABLE IF NOT EXISTS credit_notes (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id), invoice_no TEXT NOT NULL,
  total REAL NOT NULL, vat REAL NOT NULL, reason TEXT NOT NULL DEFAULT '', user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
function issueCreditNote(o, reason, userId) {
  return Number(db.prepare('INSERT INTO credit_notes(order_id, invoice_no, total, vat, reason, user_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(o.id, 'INV-' + String(o.id).padStart(6, '0'), roundMoney(o.paid_total || o.total), roundMoney(o.tax), String(reason || ''), userId ?? null).lastInsertRowid);
}
function creditNoteOf(o) {
  const c = db.prepare('SELECT * FROM credit_notes WHERE order_id = ?').get(o.id);
  if (!c || !zatcaOn()) return null;
  const when = isoTime(c.created_at);
  return { no: 'CN-' + String(c.id).padStart(6, '0'), invoice_no: c.invoice_no, issued_at: when, invoice_at: isoTime(o.paid_at || o.created_at), total: c.total, vat: c.vat,
    net: roundMoney(c.total - c.vat), reason: c.reason, ...zatcaQr(when, c.total, c.vat) };
}
db.exec(`CREATE TABLE IF NOT EXISTS talabat_payouts (id INTEGER PRIMARY KEY, date TEXT NOT NULL, for_month TEXT, amount REAL NOT NULL, note TEXT NOT NULL DEFAULT '', user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
addCol('talabat_payouts', 'method', "TEXT NOT NULL DEFAULT 'online'"); // how Talabat paid: 'online' (bank transfer / wallet) or 'cash'
// Keep the original channel/payment codes readable by earlier clients. New orders carry a
// platform ID plus its name and rate at sale, so later edits cannot rewrite old receipts.
db.exec(`CREATE TABLE IF NOT EXISTS delivery_platforms (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL COLLATE NOCASE UNIQUE, active INTEGER NOT NULL DEFAULT 1,
  commission REAL NOT NULL DEFAULT 0, discount REAL NOT NULL DEFAULT 0, offer_on INTEGER NOT NULL DEFAULT 0, offer_items TEXT);
  CREATE TABLE IF NOT EXISTS delivery_prices (
    item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    platform_id INTEGER NOT NULL REFERENCES delivery_platforms(id), price REAL NOT NULL,
    PRIMARY KEY (item_id, platform_id));`);
addCol('orders', 'platform_id', 'INTEGER');
addCol('orders', 'platform_name', 'TEXT');
addCol('orders', 'commission_rate', 'REAL');
addCol('delivery_platforms', 'payout_schedule', "TEXT NOT NULL DEFAULT 'monthly'");
addCol('orders', 'payout_schedule', "TEXT NOT NULL DEFAULT 'monthly'");
addCol('talabat_payouts', 'payout_schedule', "TEXT NOT NULL DEFAULT 'monthly'");
// sizes: [{ name: 'Small', price: 60, factor: 1 }, { name: 'Large', price: 80, factor: 1.5 }] — each size has its own in-store price, and its
// factor scales the item's recipe (a Large uses 1.5× of every ingredient). Empty = the item has no sizes. items.price is kept = the first size's price.
addCol('items', 'sizes', "TEXT NOT NULL DEFAULT '[]'");
addCol('order_items', 'size', "TEXT NOT NULL DEFAULT ''");             // the size sold ('' = no size); the line's name also carries it: "Latte (Large)"
addCol('order_items', 'size_factor', 'REAL NOT NULL DEFAULT 1');       // the recipe factor of that size at the time of sale (a remake uses the same amounts)
// ⚖️ selling by weight (coffee beans, nuts… — Settings → Sales → Selling by weight): the item's price is for 1 kg and its recipe is what 1 kg uses.
// The cashier types the grams; the line is priced and takes stock for that weight, and its name carries it: "Brazil beans (300 g)".
addCol('items', 'by_weight', 'INTEGER NOT NULL DEFAULT 0');
addCol('order_items', 'grams', 'INTEGER NOT NULL DEFAULT 0');          // the weight sold (0 = not sold by weight); qty is still how many of that weight
// 🧾 tax: each order keeps the % and whether the prices already included it, so a later change in Settings never rewrites a bill
addCol('orders', 'tax_rate', 'REAL');
addCol('orders', 'tax_incl', 'INTEGER NOT NULL DEFAULT 0');
// Fees are costs to the business. Keep the existing card columns and use the same
// naming for each other provider so old sales and exports retain their original fees.
const FEE_METHODS = ['card', 'instapay', 'vodafone', 'other'];
// IDs stay stable when methods are removed and restored. Old receipts always resolve their names.
db.exec(`CREATE TABLE IF NOT EXISTS payment_methods (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
)`);
const {
  paymentMethods, paymentNames, validMethods, methodKey, reservedMethods, reservedId, findPaymentMethod,
  insertMethod, changePaymentMethod, hasPayments,
} = require('./backend/payments/methods')({ db, messageText });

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
if (!db.prepare('SELECT 1 FROM order_payments LIMIT 1').get()) db.exec(`INSERT INTO order_payments(order_id, method, amount, tip, tendered, change_given, shift_id, cashier_id, paid_at)
  SELECT id, payment_method, paid_total, tip, tendered, change_given, shift_id, cashier_id, COALESCE(paid_at, created_at) FROM orders
  WHERE payment_status IN ('paid', 'refunded', 'voided') AND payment_method IS NOT NULL AND pay_parts = 0`); // once: the orders paid before this existed
// Run after payment history has been imported. New tills start with cash alone.
// A legacy combined label cannot tell us which provider received each past payment.
db.exec("CREATE INDEX IF NOT EXISTS payment_method_used ON order_payments(method) WHERE amount > 0 OR tip > 0");
// End-of-shift amounts belong to the whole shift. Never invent a tender for a particular receipt.
db.exec(`CREATE TABLE IF NOT EXISTS shift_tenders (
  shift_id INTEGER NOT NULL REFERENCES shifts(id), method TEXT NOT NULL, amount REAL NOT NULL,
  fee_rate REAL NOT NULL, fee REAL NOT NULL, PRIMARY KEY(shift_id, method)
)`);
addCol('shifts','payment_difference','REAL');
db.exec(`CREATE TABLE IF NOT EXISTS shift_tender_refunds (
  order_id INTEGER PRIMARY KEY REFERENCES orders(id), method TEXT NOT NULL, amount REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'payment_methods_v2'").get()) tx(() => {
  const legacy = db.prepare("SELECT value FROM settings WHERE key = 'transfer_label'").get()?.value;
  const names = legacy && legacy !== DEFAULT_SETTINGS.transfer_label ? legacy.split('/').map(n => n.trim()).filter(Boolean) : [];
  const combined = names.length > 1 || (names.length === 1 && !!reservedId(names[0]));
  const keep = db.prepare('INSERT OR IGNORE INTO payment_methods(id, name, active) VALUES (?, ?, ?)');
  for (const id of ['card', 'instapay', 'vodafone']) {
    if (hasPayments(id) || names.some(name => reservedId(name) === id)) keep.run(id, reservedMethods[id][0], 1);
  }
  if (names.length || hasPayments('other')) keep.run('other', combined ? legacy : names[0] || 'Bank transfer', combined ? 0 : 1);
  if (combined) for (const name of names) if (methodKey(name) && !findPaymentMethod(name)) insertMethod(name);
  // Discard only unused preset rows from the earlier editor, retaining owner-added methods.
  for (const m of paymentMethods()) {
    if (!FEE_METHODS.includes(m.id) || hasPayments(m.id)) continue;
    if (m.id === 'other' ? names.length : names.some(n => reservedId(n) === m.id)) continue;
    if (!db.prepare('SELECT 1 FROM settings WHERE key = ?').get(m.id + '_fee'))
      db.prepare('DELETE FROM payment_methods WHERE id = ?').run(m.id);
  }
  db.exec("INSERT INTO settings(key, value) VALUES ('payment_methods_v2', '1')");
});
// Single payments keep the rate captured when paid, including when the amount is corrected.
// Split payments can span rate changes, so sum the rates captured on individual parts.
const feeAssignments = FEE_METHODS.map(m => {
  const rate = `COALESCE(NEW.${m}_fee_rate, (SELECT CAST(value AS REAL) FROM settings WHERE key = '${m}_fee'), 0)`;
  return `${m}_fee_rate = CASE WHEN NEW.payment_method = '${m}' AND NEW.payment_status = 'paid' AND NEW.pay_parts = 0
      THEN ${rate} ELSE NEW.${m}_fee_rate END,
    ${m}_fee = CASE WHEN NEW.payment_status != 'paid' THEN 0
      WHEN NEW.pay_parts = 1 THEN COALESCE((SELECT ROUND(SUM(ROUND((amount + tip) * fee_rate / 100.0, 3)), 3)
        FROM order_payments WHERE order_id = NEW.id AND method = '${m}'), 0)
      WHEN NEW.payment_method = '${m}' THEN ROUND((NEW.paid_total + NEW.tip) * ${rate} / 100.0, 3)
      ELSE 0 END`;
}).join(',\n    ');
for (const ev of ['INSERT', 'UPDATE OF payment_method, payment_status, paid_total, tip']) db.exec(`DROP TRIGGER IF EXISTS card_fee_${ev.split(' ')[0].toLowerCase()};
  CREATE TRIGGER card_fee_${ev.split(' ')[0].toLowerCase()} AFTER ${ev} ON orders BEGIN
    UPDATE orders SET ${feeAssignments} WHERE id = NEW.id;
  END;`);
// ⏱ shifts named by the time of day (Settings → Sales → Shifts): 'morning' | 'night'; '' = named after the cashier who started it
addCol('shifts', 'label', "TEXT NOT NULL DEFAULT ''");
addCol('shifts', 'numbers_restart', 'INTEGER NOT NULL DEFAULT 0'); // 🔢 1 = order numbers start again from 1 with this shift (Settings → Sales → Shifts: once all the shifts are over)
addCol('shifts', 'orders_before', 'INTEGER'); // the last order id when this shift opened: where its round of numbers starts
addCol('shifts', 'moved_tables', "TEXT NOT NULL DEFAULT ''"); // 🍽 JSON [{ name, orders, total }]: unpaid tables handed on to the next shift when this one ended
addCol('talabat_payouts', 'period_start', 'TEXT');
addCol('talabat_payouts', 'platform_id', 'INTEGER NOT NULL DEFAULT 1');
addCol('talabat_payouts', 'client_ref', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS payout_client_ref ON talabat_payouts(client_ref) WHERE client_ref IS NOT NULL');
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'delivery_platforms_v1'").get()) tx(() => {
  cafeCurrency = 'EGP';
  db.prepare("UPDATE settings SET value = 'EGP' WHERE key = 'currency'").run();
  const legacy = Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key LIKE 'talabat_%'").all().map(r => [r.key, r.value]));
  const used = Object.keys(legacy).length || db.prepare(`SELECT 1 FROM orders WHERE channel = 'talabat'
    UNION ALL SELECT 1 FROM talabat_payouts UNION ALL SELECT 1 FROM items WHERE talabat_price IS NOT NULL LIMIT 1`).get();
  if (used || hadData) db.prepare(`INSERT INTO delivery_platforms(id,name,active,commission,discount,offer_on,offer_items)
    VALUES (1,'Talabat',?,?,?,?,?)`).run(1, Number(legacy.talabat_commission) || 0, Number(legacy.talabat_discount) || 0,
    legacy.talabat_offer_on === '0' ? 0 : 1, legacy.talabat_offer_items || null);
  // Reserve ID 1 for old clients even if a new café starts with a different provider.
  if (!db.prepare("SELECT 1 FROM sqlite_sequence WHERE name='delivery_platforms'").get())
    db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES ('delivery_platforms',1)").run();
  db.prepare("INSERT INTO settings(key,value) VALUES ('delivery_platforms_v1','1')").run();
  db.exec(`UPDATE orders SET platform_id = 1, platform_name = 'Talabat',
    commission_rate = CASE WHEN paid_total > 0 THEN commission * 100 / paid_total END WHERE channel = 'talabat';
    INSERT INTO delivery_prices SELECT id, 1, talabat_price FROM items WHERE talabat_price IS NOT NULL;`);
});
function deliveryPlatforms() { return db.prepare('SELECT * FROM delivery_platforms ORDER BY active DESC, name').all(); }
function getPlatform(id) {
  const p = db.prepare('SELECT * FROM delivery_platforms WHERE id = ?').get(Number(id));
  if (!p) throw new HttpError(400, messageText('Choose a delivery platform'));
  return p;
}
/* ---------- 📦 bundles: Starter / Pro / Max ----------
   The crft account's bundle travels inside its signed token (license.js), so editing a file can't change it. An activation
   key sold before bundles, a token from before them, or a copy run from source gets everything (max). Nothing is ever
   deleted: what a bundle doesn't include is only locked — shown with 🔒 in the app — and opens again after an upgrade.
   Pro adds: stock & recipes, reports, expenses, Talabat, attendance & payroll, customers. Max adds: the online menu,
   opening crft Play from home, QR order tracking & phone orders, and the Telegram bot. (crft.live checks its own parts too.) */
/* Each bundle also comes for one kind of place — ☕ Café, 🍽 Restaurant or ☕🍽 Both — priced differently on crft.live. Tables, waiters and dine-in service charges are in every
   kind. The restaurant extras are only in Restaurant and Both: kitchen & bar printers (stations), ⏸ held courses,
   👥 guests and the "kitchen" wording. A Café plan may only be a café; a Restaurant plan only a restaurant; Both may be any of the three. */
const PLAN_RANK = { starter: 1, pro: 2, max: 3 };
const PLAN_TYPE_NAME = { cafe: 'Café', restaurant: 'Restaurant', both: 'Café & Restaurant' };
const SHOP_TYPES_FOR = { cafe: ['cafe', 'lounge', 'supermarket', 'bakery'], restaurant: ['restaurant'], both: BUSINESS_TYPES };
let planSeen = { at: 0, plan: 'max', type: 'both' };
function readPlan() {
  if (Date.now() - planSeen.at < 30000) return planSeen; // read again every 30 s: an upgrade shows within a minute of renewing
  let plan = 'max', type = 'both', activatedMax = false;
  try {
    const lic = require('./license.js');
    const saved = fs.readFileSync(path.join(process.env.LOCALAPPDATA || os.homedir(), 'PlayStation Cyber', 'license.key'), 'utf8');
    const st = lic.status(lic.machineId(), saved);
    activatedMax = st.ok && st.plan === 'max' && saved.includes('.');
    if (st.ok && PLAN_RANK[st.plan]) plan = st.plan;
    if (st.ok) type = SHOP_TYPES_FOR[st.type] ? st.type : 'cafe';
  } catch { /* no licence file (a copy run from source): everything */ }
  // tests (KUR_PLAN, KUR_PLAN_TYPE) can only LOWER the bundle — setting them on a PC never unlocks anything
  if (!process.env.KUR_PLAIN) type = 'cafe'; // crft Play has one kind of place; the restaurant extras stay off
  if (PLAN_RANK[process.env.KUR_PLAN] && PLAN_RANK[process.env.KUR_PLAN] < PLAN_RANK[plan]) plan = process.env.KUR_PLAN;
  const t = process.env.KUR_PLAN_TYPE; if (SHOP_TYPES_FOR[t] && (type === 'both' || type === t)) type = t;
  planSeen = { at: Date.now(), plan, type, activatedMax };
  return planSeen;
}
function currentPlan() { return readPlan().plan; }
function currentPlanType() { return readPlan().type; }
const restaurantPlan = () => currentPlanType() !== 'cafe'; // the restaurant extras are in Restaurant and Both
function requireRestaurantPlan(what) {
  if (!restaurantPlan()) throw new HttpError(403, messageText`${what} is in the Restaurant and Café & Restaurant plans of crft Play. Ask crft to upgrade.`);
}
function planAllows(need) { return PLAN_RANK[currentPlan()] >= PLAN_RANK[need]; }
const PLAN_NAME = { pro: 'Pro', max: 'Max' };
// the API routes each bundle adds (the screens that use only these are locked the same way in public/app.js)
const PLAN_ROUTES = [
  ['pro', /^\/api\/(reservations|booking-requests|inventory|ingredients|ing-categories|purchases|waste-items|payables|recipe-book|reports|expenses|money|talabat|attendance|clock|payroll|customers)(\/|$)|^\/api\/items\/\d+\/(recipe|ready)$/],
  ['max', /^\/api\/(online-menu|telegram|whatsapp|track-info|phone-orders)(\/|$)/],
];
const planLocked = pathname => PLAN_ROUTES.find(([need, re]) => re.test(pathname) && !planAllows(need))?.[0] || null;
// what Max adds that is switched on in Settings: read as off below Max (kept as set, so an upgrade brings it straight back)
const MAX_SETTINGS = ['qr_tracking', 'phone_orders', 'online_menu'];

function hasFinancialRecords() {
  return !!db.prepare(`SELECT EXISTS(SELECT 1 FROM items) OR EXISTS(SELECT 1 FROM orders)
    OR EXISTS(SELECT 1 FROM expenses) OR EXISTS(SELECT 1 FROM purchases) OR EXISTS(SELECT 1 FROM ingredients WHERE cost != 0)
    OR EXISTS(SELECT 1 FROM shifts WHERE opening_cash != 0 OR counted_cash IS NOT NULL OR counted_online IS NOT NULL)
    OR EXISTS(SELECT 1 FROM shift_moves) OR EXISTS(SELECT 1 FROM talabat_payouts) OR EXISTS(SELECT 1 FROM money_checks)
    OR EXISTS(SELECT 1 FROM payroll_items) OR EXISTS(SELECT 1 FROM payroll_runs)
    OR EXISTS(SELECT 1 FROM payroll_profiles WHERE rate != 0 OR allowance != 0 OR insurance != 0) AS locked`).get().locked;
}
// Slips go to the café PC's receipt printer when the till is used from ANOTHER device: Remote System Control (it reaches this PC as 127.0.0.1
// with its marker) or a tablet / phone / laptop on the café Wi-Fi (or Tailscale). The crft Play window on this PC prints by itself, as always.
const viaCafePrinter = req => !isLoopback(req.socket.remoteAddress) || req.headers['x-crft-remote-link'] === '1';
function clientSettings(req) {
  const settings = getSettings();
  cafe.client(settings);
  settings.has_shift_payments = !!db.prepare("SELECT 1 FROM order_payments WHERE method='shift' AND (amount>0 OR tip>0) LIMIT 1").get();
  for (const m of settings.payment_methods) m.used = hasPayments(m.id);
  delete settings.remote_link; // Older databases may still contain the former desktop switch.
  settings.remote_printer = viaCafePrinter(req);
  settings.shifts = shiftList(); // ⏱ the named shifts, ready to use
  settings.currency_locked = hasFinancialRecords();
  settings.tabs_owing = !!db.prepare(`SELECT 1 FROM orders o WHERE ${OPEN_TAB} LIMIT 1`).get(); // switched off, the Tabs screen stays until everyone has paid
  settings.choose_currency = !settings.currency_locked && !db.prepare("SELECT 1 FROM settings WHERE key = 'currency'").get();
  return settings;
}
function getSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) if (r.key !== 'tab_prices' && r.key !== 'wa_config' && r.key !== 'old_play' && !r.key.startsWith('money_') && !r.key.startsWith('backup_') && !r.key.startsWith('manager_')) s[r.key] = r.value; // wa_config holds the Telegram bot token, money_* the owner's balances, backup_* where the backups are copied: never sent to cashiers
  delete s.kitchen_cancel_on; // Ignore the retired preference in older databases.
  s.currency = cafeCurrency;
  s.payment_methods = paymentMethods();
  const other = s.payment_methods.find(m => m.id === 'other');
  if (other && !other.active && findPaymentMethod(other.name) !== 'other') other.legacy = true;
  s.delivery_platforms = deliveryPlatforms();
  const legacy = s.delivery_platforms.find(p => p.id === 1);
  if (legacy) Object.assign(s, { talabat_commission: String(legacy.commission), talabat_discount: String(legacy.discount),
    talabat_offer_on: String(legacy.offer_on), talabat_offer_items: legacy.offer_items || '' });
  if (!planAllows('max')) for (const k of MAX_SETTINGS) s[k] = '0'; // not in this bundle: read as off everywhere (phone page, online menu, home link)
  const kinds = SHOP_TYPES_FOR[currentPlanType()];
  if (!kinds.includes(s.business_type)) s.business_type = kinds[0]; // a Restaurant plan is a restaurant; a Café plan a café (what was saved is kept for an upgrade)
  if (!restaurantPlan()) s.stations = ''; // the restaurant extras read as off on a Café plan (kept as set)
  // Mask food-service preferences without overwriting them when the owner switches back.
  if (s.business_type === 'supermarket') Object.assign(s, {
    barcode_sales: '1', tables_on: s.market_tables_on ?? '0', stations: '', counter_type: 'takeaway',
    waiters_on: s.market_tables_on === '1' ? s.market_waiters_on ?? '0' : '0', service_charge: s.market_tables_on === '1' ? s.market_service_charge ?? '0' : '0'
  });
  if (s.business_type === 'bakery') {
    s.barcode_sales = s.bakery_barcode_sales ?? '1';
    s.weight_sales = s.bakery_weight_sales ?? '1';
  }
  if (!planAllows('pro')) {
    s.variance_on = s.packaging_on = '0';
    delete s.ask_customer_info;
  }
  if (s.business_type === 'supermarket') s.own_delivery_on = s.packaging_on = s.offers_on = s.captains_on = s.variance_on = '0';
  s.plan_type = currentPlanType();
  return s;
}

// ---------- first-run seed ----------
function seed() {
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c === 0) {
    const salt = crypto.randomBytes(8).toString('hex');
    db.prepare('INSERT INTO users(name, role, pin_hash, salt, must_change_pin) VALUES (?,?,?,?,0)').run('Owner', 'owner', hashPin('1234', salt), salt);
    // a new lounge: rooms and tables on, Arabic, no cashier questions. KUR_PLAIN = the shared café tests, which start from the till's own defaults.
    if (!process.env.KUR_PLAIN) for (const [k, v] of Object.entries({ business_type: 'lounge', cafe_name: 'My lounge', language: 'ar', tables_on: '1', tabs_on: '1', counter_type: 'takeaway', staff_drinks_on: '1' }))
      db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?,?)').run(k, v);
  }
  // a new install starts EMPTY (only the Manager account): no sample menu, stock or sales — the café adds its own
}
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
      const l = db.prepare('SELECT COALESCE(SUM(change), 0) s, MIN(created_at) first FROM inventory_log WHERE ingredient_id = ?').get(g.id);
      const diff = q4(g.stock - l.s);
      if (Math.abs(diff) > 0.0001)
        db.prepare(`INSERT INTO inventory_log(ingredient_id, change, reason, note, created_at) VALUES (?,?,?,?, COALESCE(datetime(?, '-1 second'), datetime('now')))`)
          .run(g.id, diff, 'opening', 'Opening balance (brought into the stock ledger)', l.first);
      let bal = 0;
      for (const r of db.prepare('SELECT id, change FROM inventory_log WHERE ingredient_id = ? ORDER BY created_at, id').all(g.id)) {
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
    const lines = db.prepare('SELECT id, name FROM order_items WHERE order_id = ?'), set = db.prepare('UPDATE inventory_log SET order_item_id = ? WHERE id = ?');
    // only the sale rows after the order's last reversal belong to the lines it has now: an edit puts back everything and sells the new lines again
    const rows = db.prepare(`SELECT l.id, l.order_id, l.ref FROM inventory_log l WHERE l.reason = 'sale' AND l.order_id IS NOT NULL AND l.order_item_id IS NULL
      AND l.id > COALESCE((SELECT MAX(r.id) FROM inventory_log r WHERE r.order_id = l.order_id AND r.reason = 'sale_reversal'), 0)`).all();
    const cache = new Map();
    for (const r of rows) {
      if (!cache.has(r.order_id)) cache.set(r.order_id, lines.all(r.order_id).sort((a, b) => b.name.length - a.name.length)); // longest name first: "Iced Latte" before "Latte"
      const rest = String(r.ref || '').replace(/^Order #\d+ · /, '');
      const oi = cache.get(r.order_id).find(x => rest === x.name || rest.startsWith(x.name + ' + ') || rest.startsWith(x.name + ' ×'));
      if (oi) set.run(oi.id, r.id);
    }
    db.prepare(`INSERT INTO settings(key, value) VALUES ('sale_lines_v1', '1')`).run();
  });
}
migrateSaleLines();
db.exec('CREATE INDEX IF NOT EXISTS idx_log_order_item ON inventory_log(order_item_id)');
// nobody is forced to change their password any more (it used to be asked again at every start for anyone using 1234): clear any leftover flag
db.prepare('UPDATE users SET must_change_pin = 0 WHERE must_change_pin != 0').run();
seed();

// ---------- live updates (SSE) ----------
const sseClients = new Set();
function broadcast(type, data = {}) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of sseClients) c.write(msg);
}
setInterval(() => { for (const c of sseClients) c.write(': ping\n\n'); }, 25000).unref();

// ---------- stock ledger ----------
// EVERY change to stock goes through moveStock(): it appends an immutable ledger row (inventory_log) and updates the cached
// running stock (ingredients.stock) in the same transaction. Rows are never edited or deleted; mistakes are fixed with new movements.
// Movement types: initial, opening, purchase, sale, sale_reversal, waste, adjustment, count, production, production_use
function q4(n) { return Math.round((Number(n) + Number.EPSILON) * 10000) / 10000; }
// 📦 What is tracked (Inventory → What to track): everything (as always), only the ⭐ important items, or nothing (the recipes only work out what
// each dish costs). An item that is not tracked still gets its ledger rows — so food cost, profit and waste cost stay right — but its stock number
// never moves (the row is marked untracked), it is not counted and sends no low-stock alerts. A made-on-demand item never holds stock itself.
const stockMode = () => { const v = db.prepare("SELECT value FROM settings WHERE key = 'stock_tracking'").get()?.value; return ['all', 'key', 'off'].includes(v) ? v : 'all'; };
// The ingredient picker excludes ready-made products. Keep their barcode balances
// moving on both sales and deliveries, even when recipe tracking is limited.
const isTracked = g => {
  const m = stockMode();
  return m === 'all' || (m === 'key' && !!g?.key_item) ||
    (!!g?.product_id && !!db.prepare("SELECT 1 FROM items WHERE id=? AND barcode<>''").get(g.product_id));
};
const isStocked = g => isTracked(g) && !(g?.is_prepared && g?.on_demand);
db.function('kur_stocked', { deterministic: false }, (key, prep, od, product_id) => isStocked({ product_id, key_item: key, is_prepared: prep, on_demand: od }) ? 1 : 0);
const STOCKED_SQL = (a = 'g') => `kur_stocked(${a}.key_item, ${a}.is_prepared, ${a}.on_demand, ${a}.product_id)`;
// Dated deliveries are a subset of tracked stock. Undated units are consumed last.
db.exec(`CREATE TABLE IF NOT EXISTS stock_lots (
 id INTEGER PRIMARY KEY, ingredient_id INTEGER NOT NULL REFERENCES ingredients(id),
 expires TEXT NOT NULL, received REAL NOT NULL, remaining REAL NOT NULL, purchase_id INTEGER);
 CREATE INDEX IF NOT EXISTS idx_market_product ON ingredients(product_id);
 CREATE INDEX IF NOT EXISTS lot_stock ON stock_lots(ingredient_id,expires) WHERE remaining>0;
 CREATE TABLE IF NOT EXISTS lot_sales (
 order_id INTEGER NOT NULL, lot_id INTEGER NOT NULL REFERENCES stock_lots(id), qty REAL NOT NULL, PRIMARY KEY(order_id,lot_id));`);
const { realUses, useCost, moveStock, applyAverageCost, stockWarnings, addItems, restoreStock, returnLine, wasteReturned, checkExpiry } = require('./backend/inventory/ledger')({
  db, q4, HttpError, messageText, isTracked, stockAlert, isStocked, roundMoney,
  resolveItemLines: (order, lines, id) => resolveItemLines(order, lines, id),
});
const cafePricing = require('./public/cafe-pricing');
const marketSaving = require('./public/market-prices.js');
addCol('items','market_rule',"TEXT NOT NULL DEFAULT ''");
addCol('orders','market_saving','REAL NOT NULL DEFAULT 0');
function recalc(id) {
  db.prepare('UPDATE orders SET staff_sale = EXISTS(SELECT 1 FROM order_items WHERE order_id = orders.id AND staff = 1) WHERE id = ?').run(id);
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  const sub = roundMoney(db.prepare('SELECT COALESCE(SUM(unit_price * qty), 0) s FROM order_items WHERE order_id = ?').get(id).s);
  let saving = 0;
  if (o.channel !== 'talabat' && getSettings().business_type === 'supermarket') {
    const day = new Date().toLocaleDateString('sv');
    const groups = db.prepare(`SELECT i.id, i.market_rule, i.price, SUM(l.qty) qty FROM order_items l JOIN items i ON i.id=l.item_id
      WHERE l.order_id=? AND i.market_rule<>'' AND i.by_weight=0 AND l.size='' AND l.staff=0 GROUP BY i.id`).all(id); // no offer on top of a staff price
    db.prepare('UPDATE order_items SET market_share=NULL WHERE order_id=? AND market_share IS NOT NULL').run(id);
    for(const g of groups) g.saving = marketSaving(JSON.parse(g.market_rule),g.qty,g.price,day);
    saving = roundMoney(groups.reduce((n,g)=>n+g.saving,0));
    if(saving) reporting.snapshotMarket(id,groups,saving);
  }
  db.prepare('UPDATE orders SET market_saving=? WHERE id=?').run(saving,id);
  const net = Math.max(0,sub-saving);
  let disc = saving + (o.discount_type === 'percent' ? net * Math.min(o.discount_value, 100) / 100 : Math.min(o.discount_value, net));
  const offer = o.discount_type === 'percent' ? offerMap(o.offer_items, o.discount_value) : null; // a Talabat offer on some items, each at its own %
  if (offer) disc = db.prepare('SELECT unit_price, qty, item_id FROM order_items WHERE order_id = ?').all(id).reduce((a, l) => a + l.unit_price * l.qty * (offer.get(l.item_id) || 0) / 100, 0);
  const promo = o.promo_rules ? cafe.promotion(o,roundMoney(disc)) : 0;
  if (promo) disc = promo;
  disc = roundMoney(Math.max(0, disc));
  const packedLines = o.packed && o.service_rate ? db.prepare('SELECT qty,unit_price,offer_saving FROM order_items WHERE order_id=? AND to_go=1').all(id) : [];
  const service = roundMoney(cafePricing.serviceBase(sub,disc,packedLines,promo) * (o.service_rate || 0) / 100); // 🍽 the order's service charge, on what is left after the discount
  // the tax the order was made with (an order from before this was kept takes today's setting); prices that already include it have it taken out
  const rate = o.tax_rate ?? num(getSettings().tax_rate), incl = o.tax_rate == null ? getSettings().tax_inclusive === '1' : !!o.tax_incl, base = sub - disc + service + o.delivery_fee;
  const tax = roundMoney(incl ? base * rate / (100 + rate) : base * rate / 100);
  db.prepare('UPDATE orders SET subtotal = ?, discount = ?, service = ?, tax = ?, total = ?, tax_rate = ?, tax_incl = ? WHERE id = ?')
    .run(sub, disc, service, tax, roundMoney(incl ? base : base + tax), rate, incl ? 1 : 0, id);
}

function enforceDiscountCap(id, role) { // cashiers have a limit on discounts; anything bigger needs the manager (checked when an order is made AND when it is edited)
  if (role === 'admin') return;
  const row = db.prepare('SELECT subtotal-market_saving-promo_saving subtotal, discount-market_saving-promo_saving discount, channel FROM orders WHERE id = ?').get(id), cap = Math.min(100, Math.max(0, num(getSettings().max_discount, 20)));
  if (row.channel === 'talabat') return; // a Talabat order only ever carries Talabat's own offer (set in Settings), never a cashier's discount
  if (row.discount > row.subtotal * cap / 100 + 0.5 / 10 ** currencyDigits()) throw new HttpError(400, messageText`A discount above ${cap}% needs the owner (or a manager allowed to give big discounts)`);
  const capEgp = getSettings().max_discount_egp === '' ? null : num(getSettings().max_discount_egp, NaN);
  if (capEgp !== null && Number.isFinite(capEgp) && row.discount > capEgp + 0.5 / 10 ** currencyDigits()) throw new HttpError(400, messageText`A discount above ${cafeCurrency} ${capEgp} needs the owner (or a manager allowed to give big discounts)`);
}
// a stored offer -> Map(item id -> % off), or null = no item list (the % is on every item). Takes {"id": % or null} (null = `def`) or an older plain list of ids (all at `def`).
function offerMap(v, def) {
  let a; try { a = typeof v === 'string' ? (v ? JSON.parse(v) : null) : v; } catch { return null; }
  if (!a || typeof a !== 'object') return null;
  const pct = x => Math.min(100, Math.max(0, num(x == null || x === '' ? def : x)));
  const m = new Map(Array.isArray(a) ? a.map(id => [Number(id), pct(null)]) : Object.entries(a).map(([id, p]) => [Number(id), pct(p)]));
  return m.size ? m : null;
}
function orderServiceRate(type, channel) {
  return channel === 'store' && type === 'dine_in' ? Math.min(30, Math.max(0, num(getSettings().service_charge))) : 0;
}
// ---------- routing ----------
const routes = [];
// auth: 'public' | true (any signed-in user) | [roles]  (admin is always allowed)
function route(method, pattern, auth, handler) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:([a-z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, auth, handler });
}
const ALL = true;

// --- public (customer-facing + login) ---
route('GET', '/api/public/info', 'public', () => {
  const s = getSettings();
  return { name: s.cafe_name, currency: s.currency };
});
const { buildMenuQuery, createCatalog } = require('./backend/menu/catalog');
const menuQuery = buildMenuQuery(STOCKED_SQL);

// --- auth ---
const { listStaff, listEmployees, createEmployee, updateEmployee } = require('./backend/operations/employees')({
  db, tx, broadcast, getSettings, messageText, hashPin, savePay, syncStaffTabs,
  // These shared authentication helpers are initialized later, before requests are served.
  customRole: id => customRole(id), validPin: pin => validPin(pin),
});
route('GET', '/api/staff', 'public', listStaff);
const failures = new Map();
const pinMatches = (u, pin) => crypto.timingSafeEqual(Buffer.from(hashPin(str(pin, 40), u.salt)), Buffer.from(u.pin_hash));
function recordPasswordFailure(uid, previous) {
  const now = Date.now();
  failures.set(uid, { count: (previous && now < previous.until ? previous.count : 0) + 1, until: now + 60000 });
}
const logLogin = (uid, name, action, success, reason = '', shiftId = null) => { try { db.prepare('INSERT INTO login_log(user_id, user_name, action, success, reason, shift_id) VALUES (?,?,?,?,?,?)').run(uid ?? null, name || '', action, success ? 1 : 0, reason, shiftId); db.prepare('DELETE FROM login_log WHERE id <= (SELECT MAX(id) FROM login_log) - 2000').run(); } catch (e) { logError('login log', e); } };
route('POST', '/api/login', 'public', ({ body }) => {
  const uid = Number(body.user_id);
  const f = failures.get(uid);
  const who = db.prepare('SELECT name FROM users WHERE id = ?').get(uid)?.name || `#${uid}`;
  if (f && f.count >= 5 && Date.now() < f.until) { logLogin(uid, who, 'login', false, 'Too many wrong attempts'); throw new HttpError(429, messageText('Too many wrong attempts. Wait a minute.')); }
  const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(uid);
  const ok = u && pinMatches(u, body.pin);
  if (!ok) {
    recordPasswordFailure(uid, f);
    logLogin(uid, who, 'login', false, 'Wrong password');
    throw new HttpError(401, messageText('Wrong password'));
  }
  failures.delete(uid);
  if (u.role === 'staff') throw new HttpError(403, messageText('Employees don’t sign in to the till — tap your name on ⏰ Clock in / out in the side menu (once someone is signed in)'));
  if (u.role === 'waiter' && !waitersOn()) { logLogin(uid, who, 'login', false, 'Waiter tablets are switched off'); throw new HttpError(403, messageText('Waiters can’t sign in: the owner has not switched on waiters with tablets (Settings → Sales → Service)')); }
  const arrival = (u.role === 'cashier' || u.role === 'waiter') ? clockIn(u.id) : null;
  if (arrival) broadcast('attendance'); // arriving at the till (or picking up a tablet) = arriving at work (signing out does not clock out)
  // A manager signs in to MANAGE, not to sell: no shift is opened or joined. A cashier starts a shift (always with 0 in the drawer) — or, when one is
  // already open (theirs or another cashier's), JOINS it: there is one till and one drawer, so they sell on that shift, each sale under their own name.
  let shift_started = false, joined = null;
  if (u.role === 'cashier') {
    const open = currentShift();
    if (open && open.user_id !== u.id) { const lab = db.prepare('SELECT label FROM shifts WHERE id = ?').get(open.id)?.label; joined = db.prepare('SELECT name FROM users WHERE id = ?').get(open.user_id)?.name || 'another cashier'; waNotify('important', lab ? `👥 ${u.name} دخل على ${shiftLabelAr(lab)} #${open.id} — ${waWhen()}` : `👥 ${u.name} دخل على وردية #${open.id} (وردية ${joined}) — ${waWhen()}`); }
    if (!open) { const label = newShiftLabel(), sid = Number(db.prepare(`INSERT INTO shifts(user_id, opening_cash, label, numbers_restart, orders_before) VALUES (?, 0, ?, ?, ${ORDERS_BEFORE})`).run(u.id, label, restartsNumbers(label)).lastInsertRowid); shift_started = true; waNotify('important', label ? `▶️ بدأت ${shiftLabelAr(label)} #${sid} — فتحها ${u.name}\nالبداية: ${waWhen()}` : `▶️ بدأت الوردية #${sid} — ${u.name}\nالبداية: ${waWhen()}`); }
  }
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions(token, user_id) VALUES (?,?)').run(token, u.id);
  logLogin(u.id, u.name, 'login', true, shift_started ? 'Started a new shift' : joined ? `Joined ${joined}'s shift` : '', u.role === 'cashier' ? currentShift()?.id ?? null : null);
  return { token, shift_started, late_minutes: arrival?.late_minutes || 0, user: asSessionUser({ id: u.id, name: u.name, role: u.role, must_change_pin: u.must_change_pin, custom_role_id: u.custom_role_id }) };
});
// everything the sign-in screen needs: who can sign in, and whose shift is open (so whoever is at the till knows what signing in will do)
route('GET', '/api/login-info', 'public', () => {
  const open = currentShift();
  return { language: getSettings().language, staff: db.prepare(`SELECT id, name, role FROM users WHERE active = 1 AND role != 'staff' ORDER BY name`).all().filter(u => u.role !== 'waiter' || waitersOn()), // employees only clock in / out; waiters only while tablets are switched on
    open_shift: open ? (r => r && { ...r, shift_name: shiftLabelText(r.label) })(db.prepare(`SELECT s.id, s.opened_at, s.label, u.name AS owner_name FROM shifts s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(open.id)) : null };
});
/* 🔗 Linking a device. A tablet (or a second computer) on the café Wi-Fi can't even see the sign-in screen until someone signed in on an
   allowed screen (the owner or a manager) makes a one-time code in Settings and it is typed on that tablet: the tablet then keeps its own
   secret key and sends it with every request. A code lasts 10 minutes, links one device, and is thrown away after 5 wrong tries. Unlinking a
   device in Settings locks it out at once, even if someone is signed in on it. */
const deviceHash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const fromNetwork = req => !isLoopback(req.socket.remoteAddress) || (process.env.KUR_TEST_REMOTE === '1' && req.headers['x-test-remote'] === '1'); // (tests can only make a request stricter, never looser)
function linkedDevice(req, query) {
  const key = String(req.headers['x-crft-device'] || query.device || '');
  if (!key || key.length > 100) return null;
  const d = db.prepare('SELECT id, name, last_seen FROM devices WHERE token_hash = ?').get(deviceHash(key));
  if (d && (!d.last_seen || Date.now() - new Date(d.last_seen.replace(' ', 'T') + 'Z') > 60000)) db.prepare(`UPDATE devices SET last_seen = datetime('now') WHERE id = ?`).run(d.id);
  return d || null;
}
const DEVICE_FREE = new Set(['/api/devices/link', '/api/public/info']); // all an unlinked device may ask
let linkCode = null; // { code, until, tries, by }
function canLinkHere(user, req) {
  return !!user?.owner && !fromNetwork(req) && !req.headers['x-crft-remote-link'];
}
function requireMainPC(user, req) {
  if (!canLinkHere(user, req)) throw new HttpError(403, messageText('Access denied'));
}
route('POST', '/api/devices/code', [], ({ user, req }) => {
  requireMainPC(user, req);
  linkCode = { code: String(crypto.randomInt(100000, 1000000)), until: Date.now() + 10 * 60000, tries: 0, by: user.name };
  return { code: linkCode.code, expires_in: 600 };
});
route('POST', '/api/devices/link', 'public', ({ body, req }) => {
  if (!fromNetwork(req)) throw new HttpError(400, messageText('This is the café computer — it doesn’t need linking'));
  const name = str(body.name, 40).trim(), code = String(body.code ?? '').replace(/\s/g, '');
  if (!name) throw new HttpError(400, messageText('Give this device a name, e.g. Tablet 1'));
  if (!linkCode || Date.now() > linkCode.until) { linkCode = null; throw new HttpError(400, messageText('No link code is waiting, or it has run out — make a new one on the café computer (Settings → Linked devices)')); }
  if (code !== linkCode.code) {
    if (++linkCode.tries >= 5) linkCode = null;
    throw new HttpError(400, linkCode ? messageText('Wrong link code') : messageText('Wrong link code 5 times — make a new one on the café computer'));
  }
  const key = crypto.randomBytes(32).toString('hex'), by = linkCode.by; linkCode = null;
  const id = Number(db.prepare('INSERT INTO devices(name, token_hash, linked_by) VALUES (?,?,?)').run(name, deviceHash(key), by).lastInsertRowid);
  waNotify('important', `🔗 تم ربط جهاز جديد: ${name} — ربطه ${by} — ${waWhen()}`);
  return { key, id, name };
});
route('GET', '/api/devices', [], ({ req, query, user }) => ({ can_link: canLinkHere(user, req), active: REMOTE, this_device: fromNetwork(req) ? linkedDevice(req, query)?.id ?? null : null,
  devices: db.prepare('SELECT id, name, linked_by, created_at, last_seen FROM devices ORDER BY id').all() }));
route('DELETE', '/api/devices/:id', [], ({ params, user, req }) => {
  requireMainPC(user, req);
  if (!db.prepare('DELETE FROM devices WHERE id = ?').run(Number(params.id)).changes) throw new HttpError(404, messageText('Not found'));
  return { ok: true };
});
route('POST', '/api/logout', ALL,({ token, user }) => { db.prepare('DELETE FROM sessions WHERE token = ?').run(token); logLogin(user?.id, user?.name, 'logout', true, '', user?.role === 'cashier' ? currentShift()?.id ?? null : null); return { ok: true }; });
route('GET', '/api/login-log', [], () => db.prepare('SELECT created_at, user_name, action, success, reason, shift_id FROM login_log ORDER BY id DESC LIMIT 150').all());
route('GET', '/api/me', ALL, ({ user, req }) => ({ user, settings: clientSettings(req), plan: currentPlan(), plan_type: currentPlanType(), alerts: can(user, 'settings') ? dataAlerts() : [] }));
// problems with the safety of the data, told to a manager as they sign in (otherwise they only show in Settings, where nobody looks every day)
function dataAlerts() {
  const out = [];
  try {
    if (dbIntegrity !== 'ok') out.push('The database check found a problem — open Settings → Data & backup and restore the latest backup.');
    const last = fs.readdirSync(BACKUP_DIR).filter(isDailyBackup).map(f => fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs).sort((a, b) => b - a)[0];
    if (!last || Date.now() - last > 3 * 3600e3) out.push('crft Play has not been able to back up your data for a while — open Settings → Data & backup and press “Back up now”.');
    const c = copyDir() && copyLast();
    if (c && !c.ok) out.push(`The backup could not be copied to your second place: ${c.error} — see Settings → Data & backup.`);
    // the phone menu and tracking used to run on the café Wi-Fi; they are on crft.live now, under the online menu's address
    const st = getSettings();
    if ((st.qr_menu === '1' || st.qr_tracking === '1') && !phone?.guestBase()) out.push('The phone menu, phone orders and order tracking now work through crft.live, on any mobile data — turn on Settings → Online menu and print its QR (the old café Wi-Fi QR no longer opens).');
  } catch (e) { logError('data alerts', e); }
  return out;
}
// Called only by the desktop process. No HTTP route can bind an account or reset an owner.
db.exec('CREATE TABLE IF NOT EXISTS owner_recovery (id INTEGER PRIMARY KEY CHECK (id = 1), account_id INTEGER NOT NULL)');
function bindRecoveryAccount(id) {
  if (Number.isSafeInteger(id) && id > 0) db.prepare('INSERT OR IGNORE INTO owner_recovery(id, account_id) VALUES (1, ?)').run(id);
}
function boundToAccount(id) {
  return Number.isSafeInteger(id) && id > 0 && db.prepare('SELECT account_id FROM owner_recovery WHERE id=1').get()?.account_id === id;
}
function resetVerifiedOwner(accountId, ownerId, password) {
  if (!boundToAccount(accountId) || !validPin(password)) return false;
  const owner = db.prepare("SELECT id, name FROM users WHERE id=? AND active=1 AND role='owner'").get(ownerId);
  if (!owner) return false;
  const salt = crypto.randomBytes(16).toString('hex'), hash = hashPin(password, salt);
  tx(() => {
    db.prepare('UPDATE users SET pin_hash=?, salt=?, must_change_pin=0 WHERE id=?').run(hash, salt, owner.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(owner.id);
  });
  failures.delete(owner.id);
  logLogin(owner.id, owner.name, 'recovery', true, 'Owner password reset through the linked crft account');
  return true;
}

// Every signed-in person can change their own password (4–40 characters, letters/numbers/anything). Other sessions of the user are signed out.
route('POST', '/api/me/pin', ALL, ({ body, user, token }) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  const okNow = crypto.timingSafeEqual(Buffer.from(hashPin(str(body.current_pin, 40), u.salt)), Buffer.from(u.pin_hash));
  if (!okNow) throw new HttpError(400, messageText('Your current password is not right'));
  if (!validPin(body.new_pin)) throw new HttpError(400, messageText('The new password must be 4–40 characters, with no space at the start or end'));
  if (String(body.new_pin) === String(body.current_pin)) throw new HttpError(400, messageText('Choose a different password from the current one'));
  const salt = crypto.randomBytes(8).toString('hex');
  db.prepare('UPDATE users SET pin_hash = ?, salt = ?, must_change_pin = 0 WHERE id = ?').run(hashPin(body.new_pin, salt), salt, user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(user.id, token);
  return { ok: true };
});

// --- settings ---
route('PUT', '/api/settings', [], ({ body, user, req }) => {
  if (body.remote_access !== undefined) requireMainPC(user, req);
  if (body.staff_discount !== undefined || body.tab_prices !== undefined) ownerOnly(user);
  const legacyPct = body.staff_discount === undefined ? null : num(body.staff_discount,NaN);
  if (legacyPct !== null && !(legacyPct>=0 && legacyPct<=100)) throw new HttpError(400,messageText('Choose a tab price and a discount from 0 to 100%.'));
  for (const k of Object.keys(body || {})) { const area = k === 'staff_discount' ? 'payroll' : k === 'talabat_commission' || k === 'talabat_discount' || k === 'talabat_offer_on' || k === 'talabat_offer_items' ? 'talabat' : 'settings'; if (!can(user, area)) throw new HttpError(403, messageText`The owner has not allowed managers to change this (${PERM_LABEL[area].split(' — ')[0]})`); }
  tx(() => {
    const put = db.prepare('INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    const before = getSettings(), market = (body.business_type ?? before.business_type) === 'supermarket';
    const up = { run: (k, v) => put.run(market && MARKET_SERVICE.includes(k) ? 'market_' + k : k, v) };
    cafe.settings(body, up, user);
    lounge.saveSettings(body, (k, v) => put.run(k, v));
    if (body.ask_receipt !== undefined) up.run('ask_receipt', body.ask_receipt === '1' ? '1' : '0');
    if (body.ask_customer_info !== undefined) {
      if (body.ask_customer_info === '1') {
        if (!planAllows('pro')) throw new HttpError(403, messageText('Customers require Pro or Max.'));
        db.exec(`CREATE INDEX IF NOT EXISTS idx_customer_phone ON customers(phone);
          CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id) WHERE customer_id IS NOT NULL;`);
      }
      up.run('ask_customer_info', body.ask_customer_info === '1' ? '1' : '0');
    }
    expenseBook.settings(body,up,before);
    if (body.payment_method !== undefined) changePaymentMethod(body.payment_method);
    const feeKeys = paymentMethods().map(m => m.id).map(id => id + '_fee');
    for (const k of ['language', 'currency', 'transfer_label', 'waste_alert_min', 'qr_tracking', 'phone_orders', 'block_when_out', 'auto_print', 'open_drawer_on_cash', 'remote_access', 'printer', 'ticket_printer', 'paper', 'print_mode', 'max_discount', 'max_discount_egp', 'talabat_commission', 'talabat_discount', 'talabat_offer_on', 'talabat_offer_items', 'receipt_footer', 'cafe_name', 'receipt_logo', 'receipt_bottom_image', 'receipt_bottom_qr', 'receipt_bottom_text', 'online_menu', 'online_slug', 'tables_on', 'waiters_on', 'tabs_on', 'staff_drinks_on', 'business_type', 'work_display', 'barcode_sales', 'scale_prefix', 'stations', 'shift_payments', 'counter_type', 'service_charge', 'weight_sales', 'tax_rate', 'tax_inclusive', 'zatca_on', 'vat_number', 'seller_name', 'cr_number', 'shift_naming', 'shift_list', 'number_reset', 'number_reset_shifts', ...feeKeys]) if (body[k] !== undefined) {
      if (k === 'language') { up.run(k, displaySettings.language(body[k])); continue; }
      if (k === 'currency') {
        const code = body.currency;
        if (!currencyRules.codes.includes(code)) throw new HttpError(400, messageText('Choose a listed currency'));
        if (code !== cafeCurrency && hasFinancialRecords()) throw new HttpError(409, messageText('This café already has prices or financial records in ') + cafeCurrency);
        up.run(k, code); continue;
      }
      if (k === 'waste_alert_min') {
        const amount = Number(body[k]);
        if (!Number.isFinite(amount) || amount < 0) throw new HttpError(400, messageText('Enter a waste alert amount of zero or more'));
        up.run(k, String(currencyRules.round(amount, body.currency || cafeCurrency))); continue;
      }
      if (k === 'transfer_label') { // older clients can still rename their transfer option
        const name = str(body[k], 40) || 'Bank transfer';
        if (hasPayments('other')) throw new HttpError(409, messageText('This payment method has recorded payments and cannot be removed'));
        up.run(k, name); db.prepare("INSERT INTO payment_methods(id, name) VALUES ('other', ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name").run(name); continue;
      }
      if (k === 'online_slug') { up.run(k, onlineMenu.cleanSlug(body[k])); continue; } // the name in crft.live/m/<name>
      if (k === 'cafe_name') { up.run(k, displaySettings.cafeName(body[k])); continue; }
      if (k === 'receipt_logo') { up.run(k, displaySettings.receiptLogo(body[k])); continue; }
      // the picture at the bottom of the receipt: an uploaded picture, or a QR code made from a link (one replaces the other)
      if (k === 'receipt_bottom_image') { up.run(k, displaySettings.receiptPicture(body[k])); up.run('receipt_bottom_qr', ''); continue; }
      if (k === 'receipt_bottom_qr') { const text = displaySettings.receiptQrText(body[k]); up.run(k, text); up.run('receipt_bottom_image', text ? qrDataUri(text) : ''); continue; }
      if (k === 'receipt_bottom_text') { up.run(k, displaySettings.receiptPictureText(body[k])); continue; }
      if (k === 'talabat_offer_items') { // '' / [] / {} = every item at the offer %; otherwise {"item id": its own % or null for the offer %}
        const raw = body[k], entries = Array.isArray(raw) ? raw.map(id => [id, null]) : raw && typeof raw === 'object' ? Object.entries(raw) : [];
        const out = {};
        for (const [id, p] of entries) {
          const n = Number(id); if (!Number.isInteger(n) || n <= 0 || !db.prepare('SELECT 1 FROM items WHERE id = ?').get(n)) continue;
          const v = p == null || p === '' ? null : Number(p);
          if (v !== null && !(v >= 0 && v <= 100)) throw new HttpError(400, messageText('Each item’s discount must be a % from 0 to 100'));
          out[n] = v === null ? null : Math.round(v * 100) / 100;
        }
        up.run(k, Object.keys(out).length ? JSON.stringify(out) : ''); continue;
      }
      if (k === 'work_display') operationalSettings.checkWorkDisplay(body[k]);
      if (k === 'business_type') {
        // Also accept a connected tablet's pre-upgrade settings form.
        if (body[k] === 'market') { body[k] = 'cafe'; body.barcode_sales = '1'; }
        if (body[k] === 'both') body[k] = 'restaurant';
        if (!BUSINESS_TYPES.includes(body[k])) throw new HttpError(400, messageText('Choose Café, Restaurant, Supermarket or Bakery'));
        if (body[k] === 'supermarket' && db.prepare(`SELECT 1 FROM orders o WHERE o.table_id IS NOT NULL AND ${OPEN_TABLE} LIMIT 1`).get())
          throw new HttpError(409, messageText('Close open table bills before switching to Supermarket.'));
        if (!SHOP_TYPES_FOR[currentPlanType()].includes(body[k])) throw new HttpError(403, messageText`This shop type is not in your plan (${messageText(PLAN_TYPE_NAME[currentPlanType()])}). Ask crft to change your plan.`);
        up.run(k, body[k]); continue;
      }
      if (k === 'stations' && (Array.isArray(body[k]) ? body[k].length : String(body[k] || '').trim())) requireRestaurantPlan(messageText('Kitchen & bar printers'));
      if (k === 'scale_prefix') operationalSettings.checkScalePrefix(body[k]);
      if (k === 'counter_type') { up.run(k, operationalSettings.counterType(body[k])); continue; }
      if (k === 'stations') { operationalSettings.saveStations(body[k], up); continue; }
      if (k === 'service_charge') { const n = Number(body[k]); if (!(n >= 0 && n <= 30)) throw new HttpError(400, messageText('The service charge must be a % from 0 to 30')); up.run(k, String(Math.round(n * 100) / 100)); continue; }
      if (feeKeys.includes(k)) { const n = Number(body[k]); if (!(n >= 0 && n <= 20)) throw new HttpError(400, messageText('Payment fees must be between 0% and 20%')); up.run(k, String(Math.round(n * 1000) / 1000)); continue; }
      if (k === 'tax_rate') { const n = Number(body[k]); if (!(n >= 0 && n <= 100)) throw new HttpError(400, messageText('The tax must be a % from 0 to 100')); up.run(k, String(Math.round(n * 100) / 100)); continue; }
      if (k === 'vat_number') { const v = String(body[k] ?? '').replace(/\s/g, ''); if (v && !VAT_NO.test(v)) throw new HttpError(400, messageText('The VAT number has 15 digits and starts and ends with 3')); up.run(k, v); continue; }
      if (k === 'seller_name') { up.run(k, String(body[k] ?? '').trim().slice(0, 80)); continue; }
      if (k === 'cr_number') { up.run(k, String(body[k] ?? '').replace(/\D/g, '').slice(0, 15)); continue; }
      if (k === 'shift_naming') { up.run(k, operationalSettings.shiftNaming(body[k])); continue; }
      if (k === 'number_reset') { up.run(k, operationalSettings.numberReset(body[k])); continue; }
      if (k === 'number_reset_shifts') { up.run(k, operationalSettings.resetShifts(body[k])); continue; }
      if (k === 'shift_list') { up.run(k, operationalSettings.shiftDefinitions(body[k])); continue; }
      if (k === 'zatca_on' && (body[k] === '1' || body[k] === true)) { // a Saudi tax invoice needs the VAT number and a tax (15% VAT)
        const vat = body.vat_number !== undefined ? String(body.vat_number).replace(/\s/g, '') : getSettings().vat_number;
        if (!VAT_NO.test(vat || '')) throw new HttpError(400, messageText('Enter the VAT number first (15 digits, starts and ends with 3)'));
        if (!(num(body.tax_rate ?? getSettings().tax_rate) > 0)) throw new HttpError(400, messageText('Set the VAT % first (15% in Saudi Arabia)'));
      }
      if (k === 'receipt_footer') { up.run(k, displaySettings.receiptFooter(body[k])); continue; }
      const v = str(body[k], 200);
      if (k === 'max_discount_egp') { if (v === '') { up.run(k, ''); continue; } const n = Number(v); if (!(n >= 0 && n <= 1e6)) continue; up.run(k, String(currencyRules.round(n, body.currency || cafeCurrency))); continue; }
      if (k === 'paper' && !['58', '80'].includes(v)) continue;
      if (k === 'print_mode' && !['direct', 'driver'].includes(v)) continue;
      if (k === 'max_discount' || k === 'talabat_commission' || k === 'talabat_discount') { const n = Number(v); if (!(n >= 0 && n <= 100)) continue; up.run(k, String(Math.round(n * 100) / 100)); continue; }
      const bakeryOption = (k === 'barcode_sales' || k === 'weight_sales') && getSettings().business_type === 'bakery';
      up.run(bakeryOption ? 'bakery_' + k : k, ['barcode_sales', 'shift_payments', 'qr_tracking', 'phone_orders', 'block_when_out', 'auto_print', 'open_drawer_on_cash', 'remote_access', 'talabat_offer_on', 'online_menu', 'tables_on', 'waiters_on', 'tabs_on', 'staff_drinks_on', 'weight_sales', 'tax_inclusive', 'zatca_on'].includes(k) ? (v === '1' ? '1' : '0') : v);
    }
    // an open bill must never be left on a Tables screen that is gone
    if ((market || before.business_type === 'supermarket') && before.tables_on === '1' && getSettings().tables_on !== '1'
      && db.prepare(`SELECT 1 FROM orders o WHERE o.table_id IS NOT NULL AND ${OPEN_TABLE} LIMIT 1`).get())
      throw new HttpError(409, messageText('Close open table bills before switching table service off.'));
    if (Object.keys(body).some(k => k.startsWith('talabat_'))) {
      db.prepare("INSERT OR IGNORE INTO delivery_platforms(id,name) VALUES (1,'Talabat')").run();
      const columns = { talabat_commission: 'commission', talabat_discount: 'discount', talabat_offer_on: 'offer_on', talabat_offer_items: 'offer_items' };
      for (const [key, column] of Object.entries(columns)) if (body[key] !== undefined) {
        db.prepare(`UPDATE delivery_platforms SET active = 1, ${column} = COALESCE((SELECT value FROM settings WHERE key=?), ${column}) WHERE id=1`).run(key);
      }
    }
  });
  if (body.currency !== undefined) cafeCurrency = body.currency;
  if (['language', 'currency', 'online_menu', 'online_slug', 'cafe_name', 'receipt_logo'].some(k => body[k] !== undefined)) onlineMenu.sync(true); // published (or taken down) at once
  broadcast('settings');
  // a new staff discount also applies to the drinks already taken off this month's pay (not only to the next ones)
  if (body.stations !== undefined || body.staff_drinks_on !== undefined) broadcast('menu');
  if (legacyPct !== null) saveTabRules({...tabRules(),employee:{mode:legacyPct?'discount':'full',pct:legacyPct}});
  return clientSettings(req);
});

// --- users ---
route('GET', '/api/users', [], listEmployees);
/* ---------- roles: owner, manager, cashier ----------
   Owner: everything, always. Manager ('admin' in the database and the code): only what the owner allows (Settings → 👑 Owner). Cashier: the till.
   To the rest of the code an owner IS a manager — role 'admin' with owner = true — so every "managers only" check lets them through, and the
   owner's switches below then narrow down what a plain manager may do. (The old Barista role was folded into Cashier.) */
const PERMS = [
  ['menu', 'Menu — add and edit items, prices, recipes and add-ons'],
  ['inventory', 'Inventory — stock items, deliveries, counts, corrections, suppliers’ bills'],
  ['reports', 'Reports — sales, profit and money, and the sales of other days'],
  ['expenses', 'Expenses — see, add and delete'],
  ['talabat', 'Delivery platforms — settings, payouts and commission'],
  ['payroll', 'Payroll — salaries, bonuses, deductions, paying staff, the staff discount'],
  ['staff', 'Staff — add and edit cashiers and managers, reset passwords'],
  ['shifts', 'Past shifts and the sign-in log'],
  ['attendance', 'Attendance — who came and left, hours worked, fixing forgotten times'],
  ['tabs', 'Tabs — create and edit tabs'],
  ['refunds', 'Refund paid orders'],
  ['discounts', 'Give discounts above the cashier limit'],
  ['settings', 'Settings — printer, receipt, Telegram, backups, tables'],
];
const PERM_LABEL = Object.fromEntries(PERMS);
// 👑 "Who can do what" (Settings → Owner): the everyday abilities of the till, each switchable per role. The defaults are how crft always
// worked, so a café that never opens the table sees no change. undefined = the ability does not apply to that role (the route decides).
const ABILITIES = [
  ['sales', 'See the Sales list (today’s orders and their totals)', { admin: true, cashier: true, waiter: false }],
  ['edit_orders', 'Change an order after it is made', { admin: true, cashier: true, waiter: true }],
  ['cancel_orders', 'Cancel or return orders', { admin: true, cashier: true }],
  ['give_discounts', 'Give discounts (up to the cashier limit)', { admin: true, cashier: true }],
  ['staff_sale', 'Staff sale — sell at staff prices and record free drinks', { admin: true, cashier: true }],
  ['move_tables', 'Move an order to another table', { admin: true, cashier: true, waiter: false }],
  ['remakes', 'Remakes and recording waste', { admin: true, cashier: true }],
  ['expected_cash', 'See the shift’s money — sales and the cash expected (off = they count the drawer blind)', { admin: true, cashier: false }], // cashiers: off unless the owner ticks it
  ['drawer_moves', 'Cash in / out of the drawer', { admin: true, cashier: true }],
  ['open_drawer', 'Open the cash drawer without a sale', { admin: true, cashier: true }],
];
const ABILITY_LABEL = Object.fromEntries(ABILITIES.map(([k, l]) => [k, l]));
// every manager area can be given to a cashier or a waiter too (off unless the owner ticks it) — the owner decides everything
const permRow = key => { try { return JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || '{}') || {}; } catch { return {}; } };
function managerPerms() { // what managers may do: everything the owner has not switched off
  const p = permRow('manager_perms');
  return { ...Object.fromEntries(PERMS.map(([k]) => [k, p[k] !== false])), ...Object.fromEntries(ABILITIES.map(([k]) => [k, p[k] !== false])) };
}
function rolePerms(role) { // the ticks of one role; a key that is missing does not apply to that role (a waiter's tablet has no drawer)
  if (role === 'admin') return managerPerms();
  if (role !== 'cashier' && role !== 'waiter') return {};
  const p = permRow('manager_perms_' + role), out = {};
  for (const [k] of PERMS) out[k] = p[k] === true;
  for (const [k, , d] of ABILITIES) if (d[role] !== undefined) out[k] = typeof p[k] === 'boolean' ? p[k] : d[role];
  return out;
}
/* 👑 Roles the owner makes (Settings → Owner → Roles): a name of the owner's choosing, what it works like (manager, cashier or waiter — which
   screens it has: managing, the till, or a waiter's tablet), and its own ticks. Someone given one has users.role = that base and
   users.custom_role_id = the role; their ticks come from the role instead of the base's. Deleting a role puts its people back on the base. */
db.exec(`CREATE TABLE IF NOT EXISTS custom_roles (id INTEGER PRIMARY KEY, name TEXT NOT NULL, base TEXT NOT NULL, perms TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
addCol('users', 'custom_role_id', 'INTEGER');
const ROLE_BASES = ['admin', 'cashier', 'waiter'];
const customRole = id => id ? db.prepare('SELECT * FROM custom_roles WHERE id = ?').get(id) || null : null;
function customPerms(cr) { // the base's ticks as they are now, changed where the owner ticked this role differently
  const base = rolePerms(cr.base); let p = {};
  try { p = JSON.parse(cr.perms || '{}') || {}; } catch { /* none */ }
  return Object.fromEntries(Object.keys(base).map(k => [k, typeof p[k] === 'boolean' ? p[k] : base[k]]));
}
const permsOf = user => { const cr = customRole(user?.custom_role_id); return cr ? customPerms(cr) : rolePerms(user?.role); };
const can = (user, area) => !!user && (!!user.owner || (['admin', 'cashier', 'waiter'].includes(user.role) && !!permsOf(user)[area]));
const able = (user, k) => !!user && (!!user.owner || permsOf(user)[k] !== false); // an everyday ability: on unless the owner took it away
function needAbility(user, k) { if (!able(user, k)) throw new HttpError(403, messageText`The owner has not allowed this for your role (${messageText(ABILITY_LABEL[k].split(' (')[0])})`); }
// which request needs which ability (checked for everyone but the owner, after the role check)
const ABILITY_OF = [['GET', /^\/api\/orders(\/summary)?$/, 'sales'], ['PATCH', /^\/api\/orders\/\d+$/, 'edit_orders'], ['*', /^\/api\/orders\/\d+\/items$/, 'edit_orders'], ['POST', /^\/api\/orders\/\d+\/cancel$/, 'cancel_orders'],
  ['POST', /^\/api\/tables\/\d+\/move$/, 'move_tables'], ['POST', /^\/api\/orders\/\d+\/remake$/, 'remakes'], ['POST', /^\/api\/inventory\/waste$/, 'remakes'],
  ['*', /^\/api\/shifts\/\d+\/movement(\/\d+)?$/, 'drawer_moves'],
  ['POST', /^\/api\/drawer\/open$/, 'open_drawer']];
function checkAbility(user, method, pathname) {
  if (user.owner) return;
  const hit = ABILITY_OF.find(([m, re]) => (m === '*' || m === method) && re.test(pathname));
  if (hit) needAbility(user, hit[2]);
}
// a discount typed on a normal order needs 🏷 give_discounts (a delivery platform's own discount is not the cashier's)
function checkDiscount(user, body, channel, was) { // was: the order as it is (editing keeps a discount someone allowed gave earlier)
  if (channel === 'talabat' || body?.channel === 'talabat' || body?.platform_id || !body || body.discount_value === undefined || !(num(body.discount_value) > 0)) return;
  if (was && num(was.discount_value) === num(body.discount_value) && (was.discount_type === 'percent') === (body.discount_type === 'percent')) return;
  needAbility(user, 'give_discounts');
}
// off = a blind count: the cashier counts the drawer without being told what it should hold, and sees no money totals of the shift
const BLIND_KEYS = ['payment_difference','tenders','transfer_counts', 'expected_now', 'expected_online_now', 'expected_card_now', 'expected_other_now', 'expected_cash', 'difference', 'expected_online', 'online_difference',
  'expected_card', 'card_difference', 'expected_other', 'other_difference'];
function blindShift(s, user) {
  if (!s || able(user, 'expected_cash')) return s;
  const out = { ...s, blind: true };
  for (const k of BLIND_KEYS) delete out[k];
  out.totals = { orders: s.totals.orders, refunds: s.totals.refunds, moves: s.totals.moves };
  out.taken_by = (s.taken_by || []).map(({ sales, ...r }) => r);
  return out;
}
const ownerOnly = user => { if (!user?.owner) throw new HttpError(403, messageText('Only the owner can do this')); };
// Legacy percent settings supply the initial tab prices.
const managerDiscount = () => Math.min(100, Math.max(0, num(db.prepare(`SELECT value FROM settings WHERE key = 'manager_discount'`).get()?.value, 0)));
// the manager-only requests of each area (the rest of the API is for everyone signed in). Lists other screens read (stock items for the recipe
// editor, staff for payroll…) stay readable; only changing them needs the switch. Reports, money, expenses, payroll, Talabat and shifts are private.
const AREA_OF = [[/^\/api\/(items|categories)(\/|$)/, 'menu'], [/^\/api\/(ingredients|ing-categories|inventory|purchases|payables)(\/|$)/, 'inventory'],
  [/^\/api\/(reports|money)(\/|$)/, 'reports'], [/^\/api\/expenses(\/|$)/, 'expenses'], [/^\/api\/talabat(\/|$)/, 'talabat'], [/^\/api\/payroll(\/|$)/, 'payroll'],
  [/^\/api\/(users|roles)(\/|$)/, 'staff'], [/^\/api\/(shifts|login-log)(\/|$)/, 'shifts'], [/^\/api\/attendance(\/|$)/, 'attendance'], [/^\/api\/accounts(\/|$)/, 'tabs'], [/^\/api\/(backup|whatsapp|telegram|remote-info|devices|track-info|tables|rooms|play-packages|customers|service-options)(\/|$)/, 'settings']];
const READ_OK = new Set(['menu', 'inventory', 'staff', 'tabs', 'settings']);
const areaOf = pathname => AREA_OF.find(([re]) => re.test(pathname))?.[1];
function checkArea(user, method, pathname) {
  if (user.role !== 'admin' || user.owner) return;
  const area = areaOf(pathname);
  if (area && !(method === 'GET' && READ_OK.has(area)) && !permsOf(user)[area]) throw new HttpError(403, messageText`The owner has not allowed your role to do this (${PERM_LABEL[area].split(' — ')[0]})`);
}
// a manager-only request a cashier or waiter may still make: the owner gave their role that area (Inventory, Expenses, Reports…)
const cashierMay = (user, pathname) => (user.role === 'cashier' || user.role === 'waiter') && (pathname === '/api/settings'
  ? ['settings', 'payroll', 'talabat'].some(k => permsOf(user)[k]) // saving settings checks each one against its own area (the staff discount = payroll…)
  : !!areaOf(pathname) && !!permsOf(user)[areaOf(pathname)]);
const permList = () => {
  const custom = db.prepare('SELECT * FROM custom_roles ORDER BY id').all();
  return {
    perms: managerPerms(), // the managers' ticks, as before
    roles: { admin: managerPerms(), cashier: rolePerms('cashier'), waiter: rolePerms('waiter'), ...Object.fromEntries(custom.map(c => ['c' + c.id, customPerms(c)])) },
    custom: custom.map(c => ({ id: c.id, key: 'c' + c.id, name: c.name, base: c.base, people: db.prepare('SELECT COUNT(*) n FROM users WHERE custom_role_id = ? AND active = 1').get(c.id).n })),
    list: PERMS.map(([key, label]) => ({ key, label })),
    abilities: ABILITIES.map(([key, label, d]) => ({ key, label, roles: Object.keys(d) })),
    manager_discount: managerDiscount(), tab_prices:tabRules(),
  };
};
// 👑 the owner's own roles: add (a name and what it works like), rename, delete (its people go back to what it worked like)
function roleName(body, exceptId = 0) {
  const name = str(body.name, 30);
  if (!name) throw new HttpError(400, messageText('Give the role a name'));
  if (db.prepare('SELECT 1 FROM custom_roles WHERE lower(name) = lower(?) AND id != ?').get(name, exceptId)) throw new HttpError(400, messageText`There is already a role called ${name}`);
  return name;
}
route('GET', '/api/roles', [], () => db.prepare('SELECT id, name, base FROM custom_roles ORDER BY id').all().map(c => ({ ...c, key: 'c' + c.id }))); // for the Staff screen
route('POST', '/api/roles', [], ({ user, body }) => {
  ownerOnly(user);
  if (!ROLE_BASES.includes(body.base)) throw new HttpError(400, messageText('Choose what the role works like'));
  const id = Number(db.prepare('INSERT INTO custom_roles(name, base) VALUES (?,?)').run(roleName(body), body.base).lastInsertRowid);
  broadcast('settings'); return { id, ...permList() };
});
route('PUT', '/api/roles/:id', [], ({ user, params, body }) => {
  ownerOnly(user);
  const cr = customRole(Number(params.id)); if (!cr) throw new HttpError(404, messageText('Not found'));
  db.prepare('UPDATE custom_roles SET name = ? WHERE id = ?').run(roleName(body, cr.id), cr.id);
  broadcast('settings'); return permList();
});
route('DELETE', '/api/roles/:id', [], ({ user, params }) => {
  ownerOnly(user);
  const cr = customRole(Number(params.id)); if (!cr) throw new HttpError(404, messageText('Not found'));
  tx(() => { db.prepare('UPDATE users SET custom_role_id = NULL WHERE custom_role_id = ?').run(cr.id); db.prepare('DELETE FROM custom_roles WHERE id = ?').run(cr.id); });
  broadcast('settings'); return permList();
});
route('GET', '/api/permissions', [], ({ user }) => { ownerOnly(user); return permList(); });
route('PUT', '/api/permissions', [], ({ user, body }) => {
  ownerOnly(user);
  const up = db.prepare('INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const bool = (v, d) => typeof v === 'boolean' ? v : d;
  const roles = body.roles && typeof body.roles === 'object' ? { ...body.roles } : {};
  if (body.perms && typeof body.perms === 'object') roles.admin = { ...(roles.admin || {}), ...body.perms };
  if (roles.admin && typeof roles.admin === 'object') {
    const cur = managerPerms();
    up.run('manager_perms', JSON.stringify(Object.fromEntries([...PERMS.map(([k]) => k), ...ABILITIES.map(([k]) => k)].map(k => [k, bool(roles.admin[k], cur[k])]))));
  }
  for (const role of ['cashier', 'waiter']) if (roles[role] && typeof roles[role] === 'object') {
    const cur = rolePerms(role);
    up.run('manager_perms_' + role, JSON.stringify(Object.fromEntries(Object.keys(cur).map(k => [k, bool(roles[role][k], cur[k])]))));
  }
  for (const cr of db.prepare('SELECT * FROM custom_roles').all()) { // the owner's own roles: every tick kept as chosen
    const want = roles['c' + cr.id]; if (!want || typeof want !== 'object') continue;
    const cur = customPerms(cr);
    db.prepare('UPDATE custom_roles SET perms = ? WHERE id = ?').run(JSON.stringify(Object.fromEntries(Object.keys(cur).map(k => [k, bool(want[k], cur[k])]))), cr.id);
  }
  if (body.manager_discount !== undefined) { const d = num(body.manager_discount, NaN); if (!(d >= 0 && d <= 100)) throw new HttpError(400, messageText('The manager discount is a % from 0 to 100')); saveTabRules({...tabRules(),manager:{mode:d?'discount':'full',pct:d}}); }
  broadcast('settings');
  return permList();
});
// the old Barista role is now Cashier; and a café without an owner (data from before owners existed) gets one: its first manager account
db.exec(`UPDATE users SET role = 'cashier' WHERE role = 'barista'`);
if (!db.prepare(`SELECT 1 FROM users WHERE role = 'owner' AND active = 1`).get()) {
  const first = db.prepare(`SELECT id, name FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1`).get();
  if (first) { db.prepare(`UPDATE users SET role = 'owner' WHERE id = ?`).run(first.id); console.log(`  ${first.name} is now the owner (roles: owner, manager, cashier)`); }
}
// the base pay entered on the staff form goes straight into the person's payroll settings (allowance / insurance are kept)
function savePay(uid, body) {
  if (body.rate === undefined || body.rate === null || String(body.rate).trim() === '') return;
  const rate = roundMoney(num(body.rate, NaN));
  if (!(rate >= 0 && rate <= 1e7)) throw new HttpError(400, messageText('Base salary must be a number from 0 up'));
  db.prepare(`INSERT INTO payroll_profiles(user_id, pay_type, rate) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET pay_type = excluded.pay_type, rate = excluded.rate`)
    .run(uid, body.pay_type === 'hourly' ? 'hourly' : 'monthly', rate);
}
const validPin = p => typeof p === 'string' && p.length >= 4 && p.length <= 40 && p === p.trim(); // a password: 4–40 characters, anything, no space at either end
route('POST', '/api/users', [], createEmployee);
// every active staff member automatically has a tab (new staff, renamed or re-enabled staff, and at every start)
function syncStaffTabs() {
  let added = 0;
  try {
    for (const u of db.prepare('SELECT id, name FROM users WHERE active = 1').all()) {
      const a = db.prepare('SELECT id, user_id FROM accounts WHERE user_id = ? OR lower(name) = lower(?) ORDER BY user_id = ? DESC').get(u.id, u.name, u.id);
      if (!a) { db.prepare('INSERT INTO accounts(name, user_id) VALUES (?,?)').run(u.name, u.id); added++; }
      else if (a.user_id === null) db.prepare('UPDATE accounts SET user_id = ? WHERE id = ?').run(u.id, a.id);
    }
  } catch (e) { logError('syncStaffTabs', e); }
  return added;
}
route('PUT', '/api/users/:id', [], updateEmployee);

// --- menu ---
const {
  itemBarcode, itemBarcodes, itemDisplayName, price_, talabatPrice_, staffPrice_,
  parseOptions, parseSizes, itemSizes, saveItemPhoto, itemPhoto,
} = require('./backend/menu/products')({ db, getSettings, messageText, roundMoney, q4 });

const { menuData, platformPrices, addCategory, editCategory, deleteCategory, duplicateItem } = createCatalog({
  db, tx, broadcast, getSettings, messageText, menuQuery, useCost, cleanStations, itemSizes,
});

route('GET', '/api/menu', ALL, ({ query, user }) =>
  menuData(query.all === '1' && user.role === 'admin', query.all === '1' && can(user, 'menu'), cafe));

// how much of one recipe line a size uses (size null = the item has no sizes: the recipe as written)
const sizeQty = (r, size) => q4(size?.recipe?.[r.ingredient_id] != null ? size.recipe[r.ingredient_id] : r.qty * (size?.factor || 1));
const {
  recipeBook, recipeSheet, listIngredients, ingredientCategories, ingredientLedger,
  ing, activeIng, usedInRecipes,
} = require('./backend/menu/recipe-queries')({
  db, messageText, platformPrices, itemSizes, sizeQty, planAllows, roundMoney, q4, isTracked, isStocked, useCost,
});

route('GET', '/api/recipe-book', ['cashier'], recipeBook);
route('POST', '/api/categories', [], addCategory);
route('PUT', '/api/categories/:id', [], editCategory);
route('DELETE', '/api/categories/:id', [], deleteCategory);
function savePlatformPrices(id, body) {
  const prices = { ...body.delivery_prices };
  if (body.talabat_price !== undefined && prices[1] === undefined) prices[1] = body.talabat_price;
  for (const [key, value] of Object.entries(prices)) {
    if (Number(key) === 1 && body.talabat_price != null) db.prepare("INSERT OR IGNORE INTO delivery_platforms(id,name) VALUES (1,'Talabat')").run();
    if (Number(key) === 1 && value == null && !db.prepare('SELECT 1 FROM delivery_platforms WHERE id=1').get()) continue;
    const p = getPlatform(key);
    if (value == null || value === '') db.prepare('DELETE FROM delivery_prices WHERE item_id = ? AND platform_id = ?').run(id, p.id);
    else {
      if (!Number.isFinite(Number(value))) throw new HttpError(400, messageText('Enter a valid platform price'));
      db.prepare('INSERT INTO delivery_prices VALUES (?,?,?) ON CONFLICT(item_id, platform_id) DO UPDATE SET price = excluded.price').run(id, p.id, price_(value));
    }
    if (p.id === 1) db.prepare('UPDATE items SET talabat_price = ? WHERE id = ?').run(talabatPrice_(value, null), id);
  }
}
const sizeUses = (rows, size) => rows.map(r => ({ ...r, qty: sizeQty(r, size) })).filter(r => r.qty > 0);
route('PUT', '/api/items/:id/recipe', [], ctx => setProductRecipe(ctx));
route('PUT', '/api/items/:id/ready', [], ctx => setReadyStock(ctx));
// 🛒 an item's barcode (a supermarket's packets, scanned at the till): letters, digits and dashes; several items may share a code
addCol('items', 'barcode', "TEXT NOT NULL DEFAULT ''");
addCol('items', 'more_barcodes', "TEXT NOT NULL DEFAULT '[]'"); // the same product under other barcodes (a new packet design, another supplier): one price, one stock
// Preserve scanning for hybrid shops and older shops that already assigned codes.
tx(() => {
  db.exec(`INSERT OR IGNORE INTO settings(key,value) SELECT 'barcode_sales',
    CASE WHEN EXISTS(SELECT 1 FROM settings WHERE key='business_type' AND value='market')
      OR EXISTS(SELECT 1 FROM items WHERE barcode<>'') THEN '1' ELSE '0' END
    WHERE NOT EXISTS(SELECT 1 FROM settings WHERE key='barcode_sales');
    UPDATE settings SET value=CASE value WHEN 'market' THEN 'cafe' ELSE 'restaurant' END
      WHERE key='business_type' AND value IN ('market','both');`);
});
addCol('items', 'staff_price', 'REAL'); // what the staff pay for it; NULL = the same as customers. An item sold in sizes has none.
addCol('orders', 'staff_sale', 'INTEGER NOT NULL DEFAULT 0'); // 1 = something on it was sold at a staff price (kept by recalc)
addCol('order_items', 'staff', 'INTEGER NOT NULL DEFAULT 0'); // 1 = added to the sale while Staff sale was on: this line is at the staff price
addCol('order_items', 'list_price', 'REAL'); // a staff-price line: what a customer would have paid for it that day
const staffLines = id => db.prepare('SELECT name, qty, unit_price, list_price FROM order_items WHERE order_id = ? AND staff = 1 ORDER BY id').all(id);
// ✈️ the owners hear about every item taken at the staff price. had = the order's staff lines before a change: only what was added is told
function staffAlert(id, user, had = []) {
  const before = new Map(), added = [];
  for (const l of had) before.set(l.name, (before.get(l.name) || 0) + l.qty);
  for (const l of staffLines(id)) {
    const old = Math.min(l.qty, before.get(l.name) || 0);
    before.set(l.name, (before.get(l.name) || 0) - old);
    if (l.qty > old) added.push({ ...l, qty: l.qty - old });
  }
  if (!added.length) return;
  const sum = k => roundMoney(added.reduce((a, l) => a + l.qty * (l[k] ?? l.unit_price), 0)), paid = sum('unit_price'), list = sum('list_price');
  waNotify('important', `👤 بيع بسعر الموظفين — طلب #${db.prepare('SELECT number FROM orders WHERE id = ?').get(id).number}\n${added.map(l => `• ${l.qty}× ${l.name} — ${arMoney(roundMoney(l.qty * l.unit_price))}`).join('\n')}\nالإجمالي ${arMoney(paid)}${list > paid ? ` (سعر الزبون ${arMoney(list)})` : ''}\nسجّله ${user.name} · ${waWhen()}`);
}
const requireTabs = () => { if (getSettings().tabs_on !== '1') throw new HttpError(400, messageText('Tabs are switched off (Settings → Sales)')); };
const STAFF_TAB = 'A tab has its own staff discount — take the staff-price items off to put this on a tab';
const hasStaffLines = items => Array.isArray(items) && items.some(l => l?.staff);
db.exec(`CREATE TABLE IF NOT EXISTS market_events(
 id INTEGER PRIMARY KEY, at TEXT DEFAULT (datetime('now')), user_id INTEGER, action TEXT, detail TEXT);
 CREATE INDEX IF NOT EXISTS idx_market_events_time ON market_events(at);`);
function marketEvent(user, action, detail) {
  db.prepare('INSERT INTO market_events(user_id,action,detail) VALUES (?,?,?)').run(user.id,action,str(detail,300));
}
route('POST','/api/market-event',['cashier'],({user,body})=>{
  if (!['remove','clear','hold','resume'].includes(body.action)) throw new HttpError(400,'Invalid action');
  marketEvent(user,body.action,body.detail); return {ok:true};
});
route('PUT','/api/items/:id/market-rule',[],({params,body,user})=>{
  const it=db.prepare('SELECT * FROM items WHERE id=?').get(Number(params.id));
  if (!it || it.by_weight || itemSizes(it).length) throw new HttpError(400,messageText('Choose a single-unit product.'));
  const r={min:+body.min||0, wholesale:+body.wholesale||0,kind:str(body.kind),group:+body.group||0,value:+body.value||0,from:str(body.from),until:str(body.until)};
  const count=n=>Number.isInteger(n)&&n>=1&&n<=99;
  if (r.from) checkExpiry(r.from);
  if (r.until) checkExpiry(r.until);
  if ((r.min && (!count(r.min)||!(r.wholesale>0 && r.wholesale<=it.price))) ||
    !['','free','bundle','percent'].includes(r.kind) || (r.from && r.until && r.from>r.until) ||
    (['free','bundle'].includes(r.kind) && !count(r.group)) ||
    (r.kind==='bundle' && !(r.value>0 && r.value<=it.price*r.group)) ||
    (r.kind==='percent' && !(r.value>0 && r.value<=100))) throw new HttpError(400,messageText('Check the prices, quantities and dates.'));
  tx(()=>{
    db.prepare('UPDATE items SET market_rule=? WHERE id=?').run(r.min||r.kind?JSON.stringify(r):'',it.id);
    marketEvent(user,'pricing',it.name+' · '+JSON.stringify(r));
  });
  broadcast('menu');return {ok:true};
});
const {
  expiringLots, trackingOverview, purchaseHistory, wasteItems, countHistory,
  movementHistory, stockTrace, driftRows, stockDifferences, inventoryDashboard,
} = require('./backend/operations/inventory-queries')({
  db, roundMoney, stockMode, isStocked, q4, inDays,
  range: query => range(query), // report helpers are initialized later
});
route('GET', '/api/inventory/expiry', [], expiringLots);
route('GET', '/api/reports/market', [], ctx => marketReport(ctx));
route('GET', '/api/items/:id/photo', [], itemPhoto);
route('POST', '/api/items', [], ({ body, user }) => {
  const id = tx(()=>createProduct(body,user));
  broadcast('menu'); return {id};
});
function createProduct(body,user) {
  const { barcode, more } = itemBarcodes(body.barcode, body.more_barcodes ?? []);
  const name = itemDisplayName(body.name, barcode);
  const packet = barcode && getSettings().barcode_sales === '1';
  if (packet) {
    const valid = v => ['string', 'number'].includes(typeof v) && String(v).trim() !== '' && Number.isFinite(+v) && +v >= 0 && +v <= 1e9;
    if (!valid(body.unit_cost)) throw new HttpError(400, messageText('Enter the unit cost. Use 0 for free stock.'));
    if (!valid(body.opening_qty) || (!body.by_weight && !Number.isInteger(+body.opening_qty))) throw new HttpError(400, messageText('Enter the opening stock quantity.'));
  }
  {
    const byWeight = body.by_weight ? 1 : 0, sizes = byWeight ? [] : parseSizes(body.sizes, [], !!packet); // with sizes, the item's price is its first size's price; ⚖️ a weight item has no sizes (its price is per kg)
    const id = Number(db.prepare('INSERT INTO items(category_id, name, description, price, options, active, talabat_price, sizes, by_weight) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(body.category_id ? Number(body.category_id) : null, name, str(body.description, 300), sizes.length ? sizes[0].price : price_(body.price), JSON.stringify(parseOptions(body.options)), body.active === false ? 0 : 1, talabatPrice_(body.talabat_price, null), JSON.stringify(sizes), byWeight).lastInsertRowid);
    saveItemPhoto(id, body.photo);
    if (planAllows('pro')) savePlatformPrices(id, body);
    if (body.staff_price !== undefined && !sizes.length) db.prepare('UPDATE items SET staff_price = ? WHERE id = ?').run(staffPrice_(body.staff_price), id);
    if (barcode) db.prepare('UPDATE items SET barcode = ?, more_barcodes = ? WHERE id = ?').run(barcode, more, id);
    if (packet) {
      const bought = +body.opening_qty, cost = +body.unit_cost;
      const gid = saveReadyStock(id, { bought, cost, expiry:body.expiry, total_paid: bought ? bought * cost : undefined }, user, true);
      if (bought && !isTracked(db.prepare('SELECT key_item, product_id FROM ingredients WHERE id=?').get(gid)))
        throw new HttpError(400, messageText('Enable stock tracking for barcode items before adding stock.'));
    } else if (planAllows('pro')) saveRecipe(id, body.recipe); // recipes (stock) are in Pro
    return id;
  }
}
// ⬆ Menu → Import from Excel: dishes, prices and recipes from one sheet (an .xlsx or .csv), so a 80-dish restaurant is set up in minutes instead of
// days. One row per ingredient line; the dish name (with its category and price) on its first row, blank on the rows under it. Missing categories and
// ingredients are made; a dish that exists gets the new price / category and its recipe replaced. First a dry run (what would change, row by row
// problems), then the same file again with apply: true. Nothing is saved if any row has a problem. Headers in English or Arabic, any column order.
const sheetRead = require('./sheet-read.js');
const IMPORT_COLS = { // a header is matched after lower-casing and squashing spaces; the first rule that fits wins
  cost: h => /ingredient (price|cost)|price of 1|cost of 1|سعر الخام|تكلفة الخام|سعر المكو/.test(h),
  ingredient: h => /^(ingredient|ingredients|stock item|الخامة|الخامات|المكون|المكوّن|المكونات)$/.test(h) || /^ingredient\b/.test(h),
  dish: h => /^(dish|item|product|menu item|item name|name|الصنف|الطبق|المنتج|اسم الصنف|الوجبة)$/.test(h),
  category: h => /^(category|section|القسم|الفئة|التصنيف)$/.test(h),
  price: h => /^(price|menu price|selling price|السعر|سعر البيع)$/.test(h),
  qty: h => /^(amount|quantity|qty|الكمية|المقدار)$/.test(h),
  unit: h => /^(unit|الوحدة)$/.test(h),
};
const IMPORT_UNITS = [[/^(g|gr|gm|gram|grams|جم|جرام|غ|غرام)$/, 'g', 1], [/^(kg|kilo|kilos|kilogram|kilograms|كيلو|كجم|كغ|كيلوجرام)$/, 'g', 1000],
  [/^(ml|millilitre|milliliter|مل|ملي)$/, 'ml', 1], [/^(l|lt|ltr|litre|liter|litres|liters|لتر)$/, 'ml', 1000], [/^(pcs|pc|piece|pieces|unit|units|each|قطعة|قطع|حبة|حبات|عدد)$/, 'pcs', 1]];
const sheetNum = v => { const t = String(v ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[٬,](?=\d{3}\b)/g, '').replace('٫', '.').replace(/[^\d.\-]/g, ''); return t === '' ? null : Number(t); };
function importMenuSheet(rows, apply) {
  const norm = h => String(h || '').toLowerCase().replace(/\s+/g, ' ').trim();
  let head = -1, col = {};
  for (let r = 0; r < Math.min(rows.length, 10) && head < 0; r++) {
    const c = {};
    (rows[r] || []).forEach((h, i) => { const k = Object.keys(IMPORT_COLS).find(k => c[k] === undefined && IMPORT_COLS[k](norm(h))); if (k) c[k] = i; });
    if (c.dish !== undefined && (c.price !== undefined || c.ingredient !== undefined)) { head = r; col = c; }
  }
  if (head < 0) throw new HttpError(400, messageText('The first row must name the columns: Dish, Category, Price, Ingredient, Amount, Unit — download the recipe sheet to see how'));
  const cell = (row, k) => col[k] === undefined ? '' : String(row[col[k]] ?? '').trim();
  const withRecipes = planAllows('pro'), errors = [], warnings = [], dishes = new Map();
  let cur = null, skipped = 0;
  for (let r = head + 1; r < rows.length; r++) {
    const row = rows[r] || [], n = r + 1; // n = the row number Excel shows
    if (!row.some(c => String(c).trim())) continue;
    const dish = cell(row, 'dish').slice(0, 80);
    if (dish) {
      const k = dish.toLowerCase();
      cur = dishes.get(k) || { name: dish, row: n, category: '', price: null, lines: [] };
      dishes.set(k, cur);
      if (cell(row, 'category')) cur.category = cell(row, 'category').slice(0, 60);
      if (cell(row, 'price')) { const p = sheetNum(cell(row, 'price')); if (!(p >= 0 && p <= 1e6)) errors.push({ row: n, msg: messageText`The price of ${dish} is not a number` }); else cur.price = roundMoney(p); }
    }
    const ingName = cell(row, 'ingredient').slice(0, 60);
    if (!ingName) continue;
    if (!withRecipes) { skipped++; continue; }
    if (!cur) { errors.push({ row: n, msg: messageText`${ingName} has no dish — put the dish name on this row or on a row above it` }); continue; }
    const qty = sheetNum(cell(row, 'qty'));
    if (!(qty > 0)) { errors.push({ row: n, msg: messageText`Say how much ${ingName} goes into ${cur.name}` }); continue; }
    const u = norm(cell(row, 'unit')).replace(/\.$/, ''), unit = u ? IMPORT_UNITS.find(([re]) => re.test(u)) : null;
    if (u && !unit) { errors.push({ row: n, msg: messageText`Unknown unit “${cell(row, 'unit')}” for ${ingName} — use g, kg, ml, L or pcs` }); continue; }
    const price = cell(row, 'cost') ? sheetNum(cell(row, 'cost')) : null;
    if (price !== null && !(price >= 0 && price <= 1e7)) { errors.push({ row: n, msg: messageText`The price of ${ingName} is not a number` }); continue; }
    cur.lines.push({ name: ingName, qty, kind: unit?.[1] || null, factor: unit?.[2] || 1, price, row: n });
  }
  if (skipped) warnings.push(messageText('Recipes are in the Pro bundle — only the dishes, categories and prices were read'));
  // ingredients: the ones in Inventory (by name), else new ones made from the sheet (their unit from the first row that says it)
  const known = new Map(db.prepare('SELECT * FROM ingredients').all().map(g => [g.name.toLowerCase(), g])), fresh = new Map(), costFix = new Map();
  for (const d of dishes.values()) for (const l of d.lines) {
    const k = l.name.toLowerCase(), g = known.get(k);
    if (g) {
      if (g.product_id) { errors.push({ row: l.row, msg: messageText`${g.name} is a ready-made product on the menu, not an ingredient` }); continue; }
      if (!g.active) { errors.push({ row: l.row, msg: messageText`${g.name} is switched off in Inventory — switch it on first` }); continue; }
      if (l.kind && l.kind !== g.unit) { errors.push({ row: l.row, msg: messageText`${g.name} is measured in ${g.unit} in Inventory, not ${l.kind}` }); continue; }
      if (l.price > 0 && !(g.cost > 0)) costFix.set(g.id, l.price / (g.unit === 'pcs' ? 1 : 1000)); // a price only fills in a missing one; a known (averaged) price is kept
      l.ingredient_id = g.id; l.base = q4(l.qty * l.factor);
      continue;
    }
    const f = fresh.get(k);
    if (!f && !l.kind) { errors.push({ row: l.row, msg: messageText`${l.name} is new — say its unit (g, kg, ml, L or pcs)` }); continue; }
    if (f && l.kind && l.kind !== f.unit) { errors.push({ row: l.row, msg: messageText`${l.name} is in ${f.unit} on row ${f.row} and in ${l.kind} here — use one kind of unit` }); continue; }
    if (!f) fresh.set(k, { name: l.name, unit: l.kind, cost: 0, row: l.row });
    const nf = fresh.get(k);
    if (l.price > 0 && !nf.cost) nf.cost = l.price / (nf.unit === 'pcs' ? 1 : 1000);
    l.fresh = k; l.base = q4(l.qty * l.factor);
  }
  const items = new Map(db.prepare('SELECT id, name, price, sizes, inventory_mode FROM items').all().map(i => [i.name.toLowerCase(), i]));
  const plan = { dishes_new: [], dishes_updated: [], ingredients_new: [...fresh.values()].map(f => f.name), recipes: 0 };
  for (const d of dishes.values()) {
    const it = items.get(d.name.toLowerCase());
    if (!it && d.price === null) errors.push({ row: d.row, msg: messageText`${d.name} is new — give it a price` });
    d.recipe = d.lines.length > 0;
    if (it && d.recipe && itemSizes(it).length) { warnings.push(messageText`${d.name} is sold in sizes — its recipe was not changed (set each size’s amounts in Menu)`); d.recipe = false; }
    else if (it && d.recipe && it.inventory_mode === 'simple') { warnings.push(messageText`${d.name} is bought ready to sell — its recipe was not changed`); d.recipe = false; }
    if (d.recipe && !d.lines.some(l => l.ingredient_id || l.fresh)) d.recipe = false;
    (it ? plan.dishes_updated : plan.dishes_new).push(d.name);
    if (d.recipe) plan.recipes++;
  }
  if (!dishes.size) errors.push({ row: head + 2, msg: messageText('No dishes found under the column names') });
  const result = { ...plan, errors: errors.sort((a, b) => a.row - b.row).slice(0, 60), error_count: errors.length, warnings: [...new Set(warnings)].slice(0, 30), applied: false };
  if (!apply || errors.length) return result;
  tx(() => {
    const cats = new Map(db.prepare('SELECT id, name FROM categories').all().map(c => [c.name.toLowerCase(), c.id]));
    let sort = db.prepare('SELECT COALESCE(MAX(sort), 0) m FROM categories').get().m;
    const catId = name => { if (!name) return undefined; const k = name.toLowerCase(); if (!cats.has(k)) cats.set(k, Number(db.prepare('INSERT INTO categories(name, sort) VALUES (?,?)').run(name, ++sort).lastInsertRowid)); return cats.get(k); };
    for (const f of fresh.values()) f.id = Number(db.prepare(`INSERT INTO ingredients(name, unit, stock, min_stock, cost, purchase_unit, purchase_size) VALUES (?,?,0,0,?,?,?)`)
      .run(f.name, f.unit, Math.round(f.cost * 1e6) / 1e6, { g: 'Bag', ml: 'Carton', pcs: 'Piece' }[f.unit], f.unit === 'pcs' ? 1 : 1000).lastInsertRowid);
    for (const [id, cost] of costFix) db.prepare('UPDATE ingredients SET cost = ? WHERE id = ?').run(Math.round(cost * 1e6) / 1e6, id);
    for (const d of dishes.values()) {
      let it = items.get(d.name.toLowerCase());
      const cid = catId(d.category);
      if (!it) it = { id: Number(db.prepare('INSERT INTO items(category_id, name, price) VALUES (?,?,?)').run(cid ?? null, d.name, d.price).lastInsertRowid) };
      else {
        if (d.price !== null && !itemSizes(it).length) db.prepare('UPDATE items SET price = ? WHERE id = ?').run(d.price, it.id); // an item in sizes keeps its size prices
        if (cid !== undefined) db.prepare('UPDATE items SET category_id = ? WHERE id = ?').run(cid, it.id);
      }
      if (!d.recipe) continue;
      const lines = new Map(); // the same ingredient twice in one dish: the amounts add up
      for (const l of d.lines) { const gid = l.ingredient_id || fresh.get(l.fresh)?.id; if (gid) lines.set(gid, q4((lines.get(gid) || 0) + l.base)); }
      db.prepare('DELETE FROM recipes WHERE item_id = ?').run(it.id);
      for (const [gid, q] of lines) db.prepare('INSERT INTO recipes(item_id, ingredient_id, qty) VALUES (?,?,?)').run(it.id, gid, q);
      db.prepare(`UPDATE items SET inventory_mode = 'recipe' WHERE id = ?`).run(it.id);
    }
  });
  broadcast('menu');
  return { ...result, applied: true };
}
route('POST', '/api/items/import', [], ({ body, user }) => {
  let buf;
  try { buf = Buffer.from(String(body.file || ''), 'base64'); } catch { buf = null; }
  if (!buf || !buf.length) throw new HttpError(400, messageText('Choose an Excel file (.xlsx) or a .csv'));
  let rows;
  try { rows = sheetRead.readSheet(buf); } catch { throw new HttpError(400, messageText('That file could not be read — save it from Excel as .xlsx (or .csv) and try again')); }
  if (body.products) {
    if (getSettings().barcode_sales!=='1' || rows.length<2 || rows.length>5001 || rows[0].slice(0,5).map(x=>String(x).trim().toLowerCase()).join(',')!=='barcode,name,price,cost,stock')
      throw new HttpError(400,messageText('Use the product template with up to 5000 rows.'));
    const known = new Set(db.prepare("SELECT barcode||'|'||name k FROM items WHERE barcode<>'' UNION SELECT j.value||'|'||i.name FROM items i, json_each(i.more_barcodes) j").all().map(x=>x.k.toLowerCase()));
    const products=rows.slice(1).map((r,n)=>{
      const [barcode,name,price,unit_cost,opening_qty,expiry]=r.map(v=>str(v));
      const key=(barcode+'|'+(name||barcode)).toLowerCase();
      if (!barcode || !itemBarcode(barcode) || known.has(key) || [price,unit_cost,opening_qty].some(v=>!v||!(+v>=0 && +v<=1e9)) || !Number.isInteger(+opening_qty))
        throw new HttpError(400,messageText('Invalid or duplicate product row')+' '+(n+2));
      known.add(key);if(expiry) checkExpiry(expiry);
      return {barcode,name,price,unit_cost,opening_qty,expiry};
    });
    if (body.apply===true) {
      tx(()=>{for(const p of products) createProduct(p,user);});
      broadcast('menu');
    }
    return {count:products.length,preview:products.slice(0,10)};
  }
  return importMenuSheet(rows.slice(0, 5000), body.apply === true);
});
route('GET', '/api/items/recipe-sheet', [], recipeSheet);
route('POST', '/api/items/:id/duplicate', [], duplicateItem);
route('PUT', '/api/items/:id', [], ({ params, body, user }) => {
  const id = Number(params.id);
  const it = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!it) throw new HttpError(404, messageText('Not found'));
  const { barcode, more } = itemBarcodes(body.barcode ?? it.barcode, body.more_barcodes ?? JSON.parse(it.more_barcodes));
  const name = itemDisplayName(body.name ?? it.name, barcode, id);
  tx(() => {
    saveItemPhoto(id, body.photo);
    db.prepare('UPDATE items SET barcode = ?, more_barcodes = ? WHERE id = ?').run(barcode, more, id);

    const byWeight = body.by_weight === undefined ? it.by_weight : (body.by_weight ? 1 : 0);
    let sizes = byWeight ? [] : body.sizes === undefined ? itemSizes(it) : parseSizes(body.sizes, itemSizes(it), !!barcode && it.inventory_mode === 'simple'); // undefined = keep the sizes as they are; ⚖️ none by weight
    // only a new price sent (the Telegram bot's price change): every size moves by the same amount, so the steps between sizes stay
    if (body.sizes === undefined && sizes.length && body.price !== undefined) { const step = price_(body.price) - sizes[0].price; sizes = sizes.map(z => ({ ...z, price: Math.max(0, roundMoney(z.price + step)) })); }
    if (it.market_rule && (sizes.length || byWeight)) db.prepare("UPDATE items SET market_rule='' WHERE id=?").run(id);
    const nextPrice=sizes.length?sizes[0].price:price_(body.price??it.price);
    if ((nextPrice!==it.price || JSON.stringify(sizes)!==it.sizes) && getSettings().business_type==='supermarket')
      marketEvent(user,'price',it.name+' · '+it.price+' → '+nextPrice+' '+sizes.map(s=>s.name+' '+s.price).join(', '));
    db.prepare('UPDATE items SET category_id = ?, name = ?, description = ?, price = ?, options = ?, active = ?, talabat_price = ?, sizes = ? WHERE id = ?').run(
      body.category_id === undefined ? it.category_id : (body.category_id ? Number(body.category_id) : null),
      name, str(body.description ?? it.description, 300), sizes.length ? sizes[0].price : price_(body.price ?? it.price),
      body.options === undefined ? it.options : JSON.stringify(parseOptions(body.options)),
      body.active === undefined ? it.active : (body.active ? 1 : 0), talabatPrice_(body.talabat_price, it.talabat_price), JSON.stringify(sizes), id);
    const staff = sizes.length ? null : body.staff_price === undefined ? it.staff_price : staffPrice_(body.staff_price);
    if (staff !== it.staff_price) {
      db.prepare('UPDATE items SET staff_price = ? WHERE id = ?').run(staff, id);
      if (getSettings().business_type==='supermarket') marketEvent(user,'price',it.name+' · Staff · '+(it.staff_price??'—')+' → '+(staff??'—'));
    }
    if (byWeight !== it.by_weight) {
      db.prepare('UPDATE items SET by_weight = ? WHERE id = ?').run(byWeight, id);
      // a ready-made item switched to (or from) selling by weight: its own stock counts grams, and 1 kg sold takes 1000 g (else one piece per sale)
      const g = it.inventory_mode === 'simple' && db.prepare('SELECT id FROM ingredients WHERE product_id = ?').get(id);
      if (g) {
        db.prepare('UPDATE recipes SET qty = ? WHERE item_id = ? AND ingredient_id = ?').run(byWeight ? 1000 : 1, id, g.id);
        if (!db.prepare('SELECT 1 FROM inventory_log WHERE ingredient_id = ?').get(g.id)) db.prepare('UPDATE ingredients SET unit = ?, purchase_unit = ?, purchase_size = ? WHERE id = ?').run(byWeight ? 'g' : 'pcs', byWeight ? 'kg' : 'Piece', byWeight ? 1000 : 1, g.id);
      }
    }
    if (planAllows('pro')) savePlatformPrices(id, body);
    if (body.recipe !== undefined && planAllows('pro')) saveRecipe(id, body.recipe); // recipes (stock) are in Pro: a Starter edit keeps the recipe as it was
    db.prepare('UPDATE ingredients SET name = ? WHERE product_id = ?').run(name, id);
  });
  broadcast('menu'); return { ok: true };
});
route('DELETE', '/api/items/:id', [], ({ params }) => {
  db.prepare('UPDATE ingredients SET product_id = NULL, active = 0 WHERE product_id = ?').run(Number(params.id)); // its stock history stays, the item is just retired
  db.prepare('DELETE FROM items WHERE id = ?').run(Number(params.id)); broadcast('menu'); return { ok: true };
});

// --- inventory ---
const WASTE_CATS = ['spillage', 'expired', 'damaged', 'preparation', 'other'];
const REMAKE_REASONS = { wrong_order: 'Wrong order', spilled: 'Spilled / dropped', unhappy: 'Customer not happy', other: 'Other' };
const ADJUST_CATS = ['counting', 'measurement', 'unknown', 'other'];
route('GET', '/api/ingredients', [], listIngredients);
route('GET', '/api/ing-categories', ['cashier'], ingredientCategories);
route('POST', '/api/ing-categories', [], ctx => createIngredientCategory(ctx));
route('PUT', '/api/ing-categories/:id', [], ctx => editIngredientCategory(ctx));
route('DELETE', '/api/ing-categories/:id', [], ctx => deleteIngredientCategory(ctx));
route('POST', '/api/ingredients', [], ctx => createIngredient(ctx));
route('PUT', '/api/ingredients/:id', [], ctx => editIngredient(ctx));
route('DELETE', '/api/ingredients/:id', [], ctx => deleteIngredient(ctx));

route('PUT', '/api/ingredients/:id/batch', [], ctx => configureBatch(ctx));
// 📦 What to track (Inventory → Stock): everything, only the ⭐ important items, or nothing (the recipes only work out the cost). The list is sorted by
// what each item cost in sales over the last 30 days, so the few that matter most are at the top (the screen offers to tick the top 20).
route('GET', '/api/inventory/tracking', [], trackingOverview);
route('PUT', '/api/inventory/tracking', [], ctx => updateTracking(ctx));
route('POST', '/api/ingredients/:id/produce', [], ctx => produceBatch(ctx));

route('POST', '/api/purchases', [], ctx => receivePurchase(ctx));
// Where the money for a delivery or an expense came from: 'cash' (the safe / the owner's pocket), 'bank' (transfer, card, wallet) or 'drawer' — cash
// taken out of the till's drawer during the open shift ("paid from the counter"). A 'drawer' payment is also a Cash OUT on that shift, linked to the
// expense, so the shift's expected cash goes down by it and the cashier is not short when the drawer is counted. (Your money counts it once: as
// cash leaving the drawer, not again as a cash expense.)
addCol('shift_moves', 'expense_id', 'INTEGER');
// Older versions identified refund movements by their automatic description. Never classify new withdrawals by user-entered text.
if (!db.prepare("SELECT 1 FROM pragma_table_info('shift_moves') WHERE name='is_refund'").get()) tx(() => {
  addCol('shift_moves', 'is_refund', 'INTEGER NOT NULL DEFAULT 0');
  db.exec("UPDATE shift_moves SET is_refund=1 WHERE amount<0 AND expense_id IS NULL AND reason GLOB 'Refund of order #[0-9]*'");
});
route('POST', '/api/purchases/:id/from-drawer', [], ctx => movePurchaseToDrawer(ctx));
// what is owed to suppliers (deliveries received on account and not paid yet), grouped by supplier
route('GET', '/api/payables', [], () => supplierBalances());
route('POST', '/api/payables/pay', [], ctx => paySuppliers(ctx));
route('GET', '/api/purchases', [], purchaseHistory);

// Waste — cashiers record it from their Shift screen. It creates a negative movement with reason, time, who recorded it, and the SHIFT it
// happened in (a cashier must have an open shift; a manager's entry is attached to their shift only if they happen to have one).
// Cashiers only get a name + unit list (no quantities, no costs) and never see stock warnings.
route('GET', '/api/waste-items', ['cashier'], wasteItems);
route('POST', '/api/inventory/waste', ['cashier'], ctx => recordWaste(ctx));
route('POST', '/api/inventory/adjust', [], ctx => adjustInventory(ctx));
route('POST', '/api/inventory/count', [], ctx => countInventory(ctx));
db.exec(`CREATE TABLE IF NOT EXISTS stock_edits (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), ingredient_id INTEGER NOT NULL, old_stock REAL NOT NULL, new_stock REAL NOT NULL, user_id INTEGER, note TEXT NOT NULL DEFAULT '')`);
route('POST', '/api/ingredients/:id/fix-start', [], ctx => correctOpeningStock(ctx));
route('GET', '/api/inventory/counts', [], countHistory);

route('GET', '/api/inventory/movements', [], movementHistory);
route('GET', '/api/ingredients/:id/ledger', [], ingredientLedger);
route('GET', '/api/inventory/trace', [], stockTrace);
route('GET', '/api/inventory/reconcile', [], stockDifferences);
route('POST', '/api/inventory/reconcile', [], ctx => reconcileInventory(ctx));

route('GET', '/api/inventory/dashboard', [], inventoryDashboard);

// --- 🍽 tables ---
// Table service (Settings → Sales → Tables): each round a table orders is its own order (its own number and barista ticket), sent unpaid with
// table_id set. The table's bill is every unpaid order on it; paying the table pays them all (or the ones ticked) in one go, into the paying
// cashier's shift. A table that has had orders is never deleted (its name stays on old sales), only taken off the list.
addCol('cafe_tables', 'active', 'INTEGER NOT NULL DEFAULT 1');
db.exec(`CREATE INDEX IF NOT EXISTS idx_orders_table_open ON orders(table_id) WHERE table_id IS NOT NULL AND payment_status = 'unpaid'`);
const OPEN_TABLE = `o.payment_status = 'unpaid' AND o.status != 'cancelled' AND o.account_id IS NULL`;
const OWED = `(o.total - COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id = o.id), 0))`; // an open order: what is left to pay after the parts paid // an order put on a tab (🧾 Pay later) has left the table's bill
// Delivery, tracking and report services are initialized later and use the same order reader.
const { orderFull, orderSummary, listOrders, kitchenOrders, getOrder, setOrderStatus } = require('./backend/orders/queries')({
  db, roundMoney, zatcaInvoice, logError, creditNoteOf, can, able, inDays, currentShift, selectedMethod, messageText, HttpError, broadcast,
  staffTaken: (where, args) => staffTaken(where, args),
  cafe: { details: id => cafe.details(id) },
  phone: { trackUrl: order => phone?.trackUrl(order), trackQr: url => phone.trackQr(url) },
});
const { waitersOn, listTables, tableDetails } = require('./backend/table-queries')({
  db, getSettings, messageText, roundMoney, OPEN_TABLE, OWED, orderFull,
  billRev: id => billRev(id), // table bills are wired after the order modules, before requests are served
});

const { createTable, createTables, updateTable, removeTable, sameTableName } = require('./backend/operations/tables')({
  db, tx, broadcast, messageText, OPEN_TABLE,
});

route('GET', '/api/tables', ALL, listTables);
route('GET', '/api/tables/:id', ['cashier', 'waiter'], ctx => ({ ...tableDetails(ctx), room: lounge.roomOf(Number(ctx.params.id)) }));
route('POST', '/api/tables', [], createTable);
route('POST', '/api/tables/bulk', [], createTables);
route('PUT', '/api/tables/:id', [], updateTable);
route('DELETE', '/api/tables/:id', [], removeTable);
route('POST', '/api/tables/:id/move', ['cashier', 'waiter'], ctx => moveTableOrders(ctx));
route('POST', '/api/orders/:id/fire', ['cashier', 'waiter'], ctx => sendCourse(ctx));
route('POST', '/api/orders/:id/split', ['cashier'], ctx => splitOrder(ctx));
// the table pays: its open orders (all, or the ones ticked) in one payment. Each order is paid like any other, so shifts, reports and stock follow by themselves.
route('POST', '/api/tables/:id/pay', ['cashier'], ctx => payTable(ctx));
// --- customers ---
const customerForSale = require('./backend/customers')({ db, route, messageText, getSettings, can });

// --- orders ---
function selectedMethod(query) {
  if (!query.method) return '';
  if (!['shift','cash','talabat_cash','talabat_online','talabat','payroll',...FEE_METHODS,...paymentMethods().map(m=>m.id)].includes(query.method))
    throw new HttpError(400, messageText('Choose a payment method'));
  return query.method;
}
route('GET', '/api/orders/summary', ['cashier', 'waiter'], orderSummary);
route('GET', '/api/orders', ['cashier', 'waiter'], listOrders);
route('GET', '/api/kitchen', ALL, kitchenOrders);
route('GET', '/api/orders/:id', ['cashier'], getOrder);
const {startRemotePrinting, queueOrderSlips, queueNewOrder, queueChangeSlips, printEditedOrder, kitchenNotice} =
  require('./order-printing')({
    db, addCol, route, tx, orderFull, getSettings, viaCafePrinter, broadcast, HttpError, messageText, logError,
    printSlip: (document, options) => global.kurPrintOrderSlip(document, options),
  });

module.exports = { bindRecoveryAccount, boundToAccount, resetVerifiedOwner, startRemotePrinting };

route('POST', '/api/orders', ['cashier', 'waiter'], ctx => placeOrder(ctx));
/* ☕ Made orders are locked. The barista taps ☕ Start on the 🔔 Orders board (orders.prep leaves 'waiting'); from then on the drinks exist, so:
   adding to the order is still fine, but taking anything off it (or cancelling it) needs the owner or a manager allowed to refund — their own
   password when a cashier asks — and what was taken off is waste (it was made), not stock coming back. A waiter edits only their own orders, and only
   while they are still waiting. A café that doesn't use the board never starts an order, so nothing changes for it. */
const orderStarted = o => !!o && !!o.prep && o.prep !== 'waiting' && o.prep !== 'held'; // ⏸ a held course has not gone to the kitchen yet
const PLAYTIME = ['The playtime on a bill can’t be changed here. Give a discount, or continue the clock from the room.', 'وقت اللعب اللي في الفاتورة مبيتعدلش من هنا. اعمل خصم، أو كمّل الوقت من الأوضة.'];
const notPlaytime = id => { if (lounge.isPlaytime(id)) throw new HttpError(400, lounge.say(...PLAYTIME)); };
function editableOrder(id) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!o) throw new HttpError(404, messageText('Order not found'));
  if (o.payment_status !== 'unpaid' || o.status === 'cancelled') throw new HttpError(400, messageText('This order can no longer be edited'));
  return o;
}
route('POST', '/api/orders/:id/items', ['cashier'], ctx => { notPlaytime(ctx.params.id); return appendItems(ctx); });
route('PATCH', '/api/orders/:id', ['cashier'], ctx => updateOrder(ctx));
addCol('orders', 'edit_log', "TEXT NOT NULL DEFAULT ''");
route('PUT', '/api/orders/:id/items', ['cashier', 'waiter'], ctx => { notPlaytime(ctx.params.id); return replaceItems(ctx); });
route('POST', '/api/orders/:id/status', ['cashier'], setOrderStatus);
// paying an order made earlier (an online order, paid when it is handed over): its barista ticket printed when it was made, so only the receipt now
route('POST', '/api/orders/:id/pay', ['cashier'], ctx => collectOrder(ctx));
const { collectOrder, payOrder, paidSoFar, owedOn, notBelowPaid, payParts, finishParts } = require('./backend/payments/collection')({
  db, tx, messageText, getSettings, roundMoney, getPlatform, validMethods, requireOwnShift, editableOrder, orderFull,
  queueOrderSlips, broadcast,
});
// Return (refund) at the till: someone allowed to refund does it straight away; a cashier asks the owner or an allowed manager standing there to type
// their password ("approver"). Who approved it and why is kept on the order and sent to the owners.
addCol('orders', 'refund_note', "TEXT NOT NULL DEFAULT ''");
addCol('orders', 'refunded_by', "TEXT NOT NULL DEFAULT ''");
route('GET', '/api/approvers', ['cashier'], () => approvers());
route('POST', '/api/orders/:id/cancel', ['cashier'], ctx => cancelOrder(ctx));

route('POST', '/api/orders/:id/remake', ['cashier'], ctx => remakeOrder(ctx));
// --- cash drawer: opening it WITHOUT a sale is allowed (change for a customer, a note to break…) but always recorded: who, when, in which shift ---
db.exec(`CREATE TABLE IF NOT EXISTS drawer_opens (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), user_id INTEGER, shift_id INTEGER)`);
route('POST', '/api/drawer/open', ['cashier'], ctx => openDrawer(ctx));
// --- shifts ---
// There is one till, so only ONE shift can be open at a time (by anyone). Sales, waste and tab payments go into it.
function currentShift() { return db.prepare('SELECT id, user_id FROM shifts WHERE closed_at IS NULL ORDER BY id LIMIT 1').get(); }
// There is one till and one drawer, so there is one open shift, and EVERY cashier (and manager) signed in sells on it — a second cashier joins the
// shift that is open instead of waiting for it to end. Each sale is recorded under the person who made it (the shift report lists who worked it).
function requireOwnShift(user, what) {
  const s = currentShift();
  if (!s) throw new HttpError(400, messageText`Start a shift first (Shift page) — you can't ${what} without an open shift`);
  return s;
}
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS one_open_shift ON shifts((1)) WHERE closed_at IS NULL'); } catch { /* old data already has two open shifts: the check in /open still applies */ }
route('GET', '/api/shifts/current', ['cashier'], ctx => viewCurrentShift(ctx));
route('POST', '/api/shifts/open', ['cashier'], ctx => openShift(ctx));
route('POST', '/api/shifts/:id/movement', ['cashier'], ctx => addMovement(ctx));
route('PUT', '/api/shifts/:id/movement/:mid', ['cashier'], ctx => editMovement(ctx));
route('DELETE', '/api/shifts/:id/movement/:mid', ['cashier'], ctx => deleteMovement(ctx));
route('POST', '/api/shifts/:id/close', ['cashier'], ctx => closeShift(ctx));
// Shift history is manager-only. A cashier only ever sees their own CURRENT shift (/current) and the report returned when they close it.
route('GET', '/api/shifts', [], ctx => historicalShifts(ctx));
route('GET', '/api/shifts/last', [], () => lastClosedShift());
// ⏱ the open shift's name was guessed from the time it started: the cashier or a manager can switch it (☀️ Morning ↔ 🌙 Night)
route('PUT', '/api/shifts/:id/label', ['cashier'], ctx => renameShift(ctx));
route('GET', '/api/shifts/:id', [], ({ params, user }) => ownShift(Number(params.id), user));

// --- staff / manager tabs ("pay later") ---
// A tab order is a normal order whose stock is taken immediately, but it stays UNPAID until it is settled. Sales and cost only appear in reports
// when it is paid, and every unpaid tab is visible as money still to collect.
const accountRow = id => { const a = db.prepare('SELECT * FROM accounts WHERE id = ?').get(Number(id)); if (!a) throw new HttpError(404, messageText('Tab not found')); return a; };
const OPEN_TAB = `o.account_id IS NOT NULL AND o.payment_status = 'unpaid' AND o.status != 'cancelled'`;
const {
  accountBalances, accountHistory, expenseHistory, supplierBalances, platformHistory,
  talabatAccount, moneyOffset, moneyFlows, moneyPosition,
} = require('./backend/reports/balances')({
  db, roundMoney, inDays, OWED, OPEN_TAB, accountRow, getPlatform, periodStart,
});
route('GET', '/api/accounts', ['cashier'], accountBalances);
route('GET', '/api/accounts/:id', ['cashier'], accountHistory);
route('POST', '/api/accounts', [], ({ body }) => {
  const name = str(body.name, 60);
  if (!name) throw new HttpError(400, messageText('Enter a name'));
  if (db.prepare('SELECT 1 FROM accounts WHERE lower(name) = lower(?)').get(name)) throw new HttpError(400, messageText('There is already a tab with this name'));
  return { id: Number(db.prepare('INSERT INTO accounts(name) VALUES (?)').run(name).lastInsertRowid) };
});
route('PUT', '/api/accounts/:id', [], ({ params, body }) => {
  const a = accountRow(params.id), name = str(body.name ?? a.name, 60), active = body.active === undefined ? a.active : (body.active ? 1 : 0);
  if (!name) throw new HttpError(400, messageText('Enter a name'));
  if (db.prepare('SELECT 1 FROM accounts WHERE lower(name) = lower(?) AND id != ?').get(name, a.id)) throw new HttpError(400, messageText('There is already a tab with this name'));
  if (!active && db.prepare(`SELECT 1 FROM orders o WHERE ${OPEN_TAB} AND o.account_id = ?`).get(a.id)) throw new HttpError(400, messageText('This tab still owes money — settle it first'));
  db.prepare('UPDATE accounts SET name = ?, active = ? WHERE id = ?').run(name, active, a.id); return { ok: true };
});
route('POST', '/api/accounts/from-staff', [], () => { // one tab for every active staff member who doesn't have one yet
  return { added: syncStaffTabs() };
});
// pay one or several open orders of a tab in a single payment (cash goes into the drawer of the cashier's current shift)
route('POST', '/api/accounts/:id/settle', ['cashier'], ctx => settleTab(ctx));

// --- expenses ---
const expenseBook = require('./expenses')({db,route,tx,addCol,getSettings,HttpError,str,roundMoney,currencyDigits,inDays,currentShift,broadcast,planAllows});
route('GET', '/api/expenses', [], expenseHistory);
route('POST', '/api/expenses', [], ctx => recordExpense(ctx));
route('DELETE', '/api/expenses/:id', [], ctx => removeExpense(ctx));

// Delivery platforms collect card payments and deduct their commission on all orders.
function savePlatform(id, body) {
  if (id !== null && (!Number.isInteger(id) || id <= 0)) throw new HttpError(400, messageText('Choose a delivery platform'));
  const name = str(body.name, 50);
  if (!name) throw new HttpError(400, messageText('Enter the platform name'));
  if (db.prepare('SELECT 1 FROM delivery_platforms WHERE name = ? AND id != ?').get(name, id || 0)) throw new HttpError(409, messageText('A platform with that name already exists'));
  const percent = v => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 100) throw new HttpError(400, messageText('Enter a percentage from 0 to 100'));
    return round2(n);
  };
  const offers = {};
  for (const [item, value] of Object.entries(body.offer_items || {})) {
    if (!db.prepare('SELECT 1 FROM items WHERE id = ?').get(Number(item))) continue;
    offers[item] = value == null || value === '' ? null : percent(value);
  }
  const schedule = body.payout_schedule ?? (id ? getPlatform(id).payout_schedule : 'monthly');
  if (!['daily', 'weekly', 'monthly'].includes(schedule)) throw new HttpError(400, messageText('Choose a valid payout schedule'));
  const fields = [name, body.active === false ? 0 : 1, percent(body.commission ?? 0), percent(body.discount ?? 0),
    body.offer_on ? 1 : 0, Object.keys(offers).length ? JSON.stringify(offers) : null, schedule];
  if (!id && name.toLowerCase() === 'talabat' && !db.prepare('SELECT 1 FROM delivery_platforms WHERE id=1').get()) {
    id = 1;
    db.prepare('INSERT INTO delivery_platforms(id,name,active,commission,discount,offer_on,offer_items,payout_schedule) VALUES (1,?,?,?,?,?,?,?)').run(...fields);
  } else if (id) {
    getPlatform(id);
    db.prepare('UPDATE delivery_platforms SET name=?, active=?, commission=?, discount=?, offer_on=?, offer_items=?, payout_schedule=? WHERE id=?').run(...fields, id);
  } else id = Number(db.prepare('INSERT INTO delivery_platforms(name,active,commission,discount,offer_on,offer_items,payout_schedule) VALUES (?,?,?,?,?,?,?)').run(...fields).lastInsertRowid);
  broadcast('settings'); return getPlatform(id);
}
route('POST', '/api/talabat/platforms', [], ({ body }) => savePlatform(null, body));
route('PUT', '/api/talabat/platforms/:id', [], ({ params, body }) => savePlatform(Number(params.id), body));

// Weeks run Monday through Sunday in the café's local calendar. Store the rule on each
// order and payout so a new provider contract never moves earlier sales between periods.
const payoutSchedules = ['daily', 'weekly', 'monthly'];
function periodStart(day, schedule) {
  if (!isDate(day)) throw new HttpError(400, messageText('Choose a valid payout period'));
  const d = new Date(day + 'T12:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== day) throw new HttpError(400, messageText('Choose a valid payout period'));
  if (schedule === 'monthly') return day.slice(0, 7) + '-01';
  if (schedule === 'weekly') d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
  return d.toISOString().slice(0, 10);
}
route('GET', '/api/talabat', [], platformHistory);
route('POST', '/api/talabat/payouts', [], ctx => recordPayout(ctx));
route('DELETE', '/api/talabat/payouts/:id', [], ctx => removePayout(ctx));

// --- Your money: how much CASH and how much BANK / online money there is, worked out from everything recorded in crft Play ---
// Cash   = cash sales (+ Talabat cash) + cash put in the drawer − cash taken out − expenses paid in cash + Talabat payments received in cash ± counted shortages/overs.
// Bank   = card + online sales + Talabat payments received by transfer − expenses paid by bank.
// crft Play can't know what you had before you started using it, so the owner can "correct" either figure with what they really counted; the difference is kept as a fixed adjustment.
db.exec(`CREATE TABLE IF NOT EXISTS money_checks (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), kind TEXT NOT NULL, counted REAL NOT NULL, computed REAL NOT NULL, user_id INTEGER)`);
route('GET', '/api/money', [], () => moneyPosition());
route('POST', '/api/money/check', [], ctx => reconcileBalances(ctx));

// --- reports ---
const { range, addDays, dayDiff, staffTaken, activityFor } = require('./backend/reports/activity')({
  db, inDays, currencyDigits, roundMoney,
});

route('GET', '/api/reports/overview', [], ({ query, user }) => reportOverview(...range(query),user));
route('GET', '/api/reports/payments', [], ctx => paymentSummary(ctx));
route('GET', '/api/reports/lines', [], ctx => salesLines(ctx));
route('GET', '/api/reports/export', [], ctx => salesExport(ctx));
route('GET', '/api/reports/details', [], ctx => reportDetails(ctx));
// A4 pages built by the screens (the sales report, payslips, the payroll sheet) as a PDF: downloaded by a browser (the owner's web address — window.print
// there sent it to the receipt printer), and the sales report is also sent to the owners' Telegram. The page may only use its own inline styles and
// data: images — nothing from the disk or the internet ends up in the file.
function a4Page(body) {
  const html = String(body.html || ''), name = (String(body.name || 'report').replace(/[^\w-]+/g, '_').slice(0, 60) || 'report') + '.pdf';
  if (!html.includes('<head>') || html.length > 900000) throw new HttpError(400, messageText('That page cannot be made into a PDF'));
  return { name, html: html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`) };
}
route('POST', '/api/pdf', [], async ({ body }) => {
  if (!global.kurPdf) throw new HttpError(400, messageText('Only the crft Play app on the café computer can make PDFs'));
  const page = a4Page(body);
  return { raw: { type: 'application/pdf', data: await global.kurPdf(page.html), filename: page.name } };
});
route('POST', '/api/reports/telegram', [], async ({ body }) => {
  const cfg = waConfig();
  if (!waReady(cfg)) throw new HttpError(400, messageText('Telegram is not set up — add the bot in Settings → Telegram'));
  if (!global.kurPdf) throw new HttpError(400, messageText('Only the crft Play app on the café computer can make PDFs'));
  await tgSendDoc(cfg, { ...a4Page(body), caption: str(body.caption, 900) });
  return { ok: true };
});
// What one person sold in the chosen dates (the same person as the Cashiers table: who took the payment): each item with how many and how much,
// and their orders one by one. id = 0 → orders with no cashier recorded.
route('GET', '/api/reports/person', [], ctx => cashierSales(ctx));

// ---------- HTTP server ----------
const { send, handleApi, serveStatic } = require('./backend/runtime/http')({
  routes, userFromToken, fromNetwork, DEVICE_FREE, linkedDevice, HttpError, messageText, sseClients,
  planLocked, PLAN_NAME, checkArea, checkAbility, cashierMay, getSettings, path, PUBLIC_DIR, fs,
});
function userFromToken(token) {
  if (!token) return null;
  const u = db.prepare(`SELECT u.id, u.name, u.role, u.must_change_pin, u.custom_role_id FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND u.active = 1 AND s.created_at > datetime('now', '-14 days')`).get(token);
  return u ? asSessionUser(u) : null;
}
// owner → role 'admin' + owner: true (passes every manager check); manager → role 'admin' + perms (what the owner allows, for the screens)
function asSessionUser(u) {
  if (u.role === 'owner') return { ...u, role: 'admin', owner: true, title: 'owner' };
  const cr = customRole(u.custom_role_id); // 👑 a role the owner made: its name and its own ticks
  if (u.role === 'admin') return { ...u, owner: false, perms: permsOf(u), title: cr ? cr.name : 'manager' };
  return { ...u, owner: false, perms: permsOf(u), title: cr ? cr.name : u.role === 'staff' ? 'employee' : u.role }; // 'waiter' keeps its own role: it passes no ['cashier'] check, only the few routes that name it
}

// Only pages that reached crft Play as "localhost" / 127.0.0.1 are answered. A web page open in a browser on this PC could otherwise point its own
// domain name at 127.0.0.1 ("DNS rebinding") and talk to crft Play — read the staff list, try passwords.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
// Remote access (Settings → "Let other computers open crft Play", or KUR_LAN=1) — e.g. an owner opening crft Play from home through Tailscale. crft Play then also
// listens on the network, but only answers addresses that can't come straight from the internet: this PC, the café Wi-Fi (private ranges) and
// Tailscale (100.64.0.0/10 and fd7a:115c:a1e0::/48 — the private link between the café PC and the owner's laptop). The address typed must be a
// plain IP, this PC's name or a Tailscale name (*.ts.net), so a web page's own domain name can never be pointed at crft Play. Read when crft Play starts.
const REMOTE = process.env.KUR_LAN === '1' || db.prepare(`SELECT value FROM settings WHERE key = 'remote_access'`).get()?.value === '1';
const isLoopback = ip => /^(::1|127\.|::ffff:127\.)/.test(String(ip || ''));
function privateIp(ip) {
  ip = String(ip || '').replace(/^::ffff:/, '');
  if (ip === '::1' || /^127\./.test(ip)) return true;
  const p = ip.split('.').map(Number);
  if (p.length === 4 && p.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || (p[0] === 169 && p[1] === 254);
  return /^(f[cd]|fe80)/i.test(ip); // IPv6: private (Tailscale's fd7a:…) and link-local
}
const REMOTE_HOST = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\]|[a-z0-9-]+|[a-z0-9.-]+\.ts\.net)(:\d+)?$/i;
function allowedRequest(req) {
  const host = req.headers.host || '', from = req.socket.remoteAddress;
  if (isLoopback(from)) return LOCAL_HOST.test(host) || (REMOTE && REMOTE_HOST.test(host));
  return REMOTE && privateIp(from) && REMOTE_HOST.test(host);
}
const server = http.createServer(async (req, res) => {
  try {
    if (!allowedRequest(req)) return send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain' });
    const url = new URL(req.url, 'http://localhost');
    // a customer's phone page from crft.live/m/<café>/… : remote-link.js marks it (x-crft-guest) and sends nothing else this way
    if (url.pathname === '/guest' || url.pathname.startsWith('/guest/')) {
      if (!req.headers['x-crft-guest'] || !isLoopback(req.socket.remoteAddress) || !phone) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
      return await phone.guestHandler(req, res, url.pathname.slice(6) || '/', url.searchParams);
    }
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (res.headersSent) return res.end();
    const code = e instanceof HttpError ? e.code : 500;
    send(res, code, JSON.stringify({ ...(e instanceof HttpError && e.extra ? e.extra : {}), error: e instanceof HttpError ? e.message : 'Server error' }), { 'Content-Type': 'application/json' });
  }
});

const HOST = REMOTE ? '0.0.0.0' : '127.0.0.1'; // this computer only, unless remote access is switched on
server.on('error', e => logError('http server error', e));
server.listen(PORT, HOST, () => {
  console.log('\n  🎮  crft Play is running\n');
  console.log(`  On this computer:  http://localhost:${PORT}${REMOTE ? '   (remote access on: café Wi-Fi and Tailscale can open it too)' : ''}\n`);
});
// Settings → remote access: is it on, and which addresses can another computer type to reach this one (Tailscale's 100.x first)
route('GET', '/api/remote-info', [], ({ user, req }) => {
  if (!canLinkHere(user, req)) return { can_link: false };
  const addrs = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const a of list || []) {
    if (a.internal || a.family !== 'IPv4' || /^169\.254\./.test(a.address)) continue; // 169.254 = an adapter with no connection (e.g. Tailscale installed but signed out): nothing can reach it
    const ts = /tailscale/i.test(name) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address);
    addrs.push({ name, address: a.address, kind: ts ? 'tailscale' : 'wifi', url: `http://${a.address}:${PORT}`, qr: ts ? '' : qrDataUri(`http://${a.address}:${PORT}`) }); // the QR: a waiter's tablet scans it to open the till
  }
  addrs.sort((x, y) => (x.kind === 'tailscale' ? 0 : 1) - (y.kind === 'tailscale' ? 0 : 1));
  return { can_link: true, wanted: getSettings().remote_access === '1', active: REMOTE, port: PORT, pc_name: os.hostname(), addresses: addrs };
});

// 📱 the phone pages — QR order tracking, the Orders board, the phone menu and phone orders — live in phone.js
const reporting = require('./cafe-reports')({db, inDays, roundMoney, offerMap, q4, addCol});
const { resolveItemLines } = require('./backend/orders/item-lines')({
  db, messageText, itemSizes, sizeUses, realUses, getSettings, isStocked, q4, weightLabel,
  cafe: { packageLine: (...args) => cafe.packageLine(...args) },
});
require('./staff-drinks')({ db, addCol, route, tx, can, needAbility, HttpError, messageText, itemSizes,
  resolveItemLines, moveStock, requireOwnShift, addDays, broadcast, getSettings, nextOrderNumber, orderFull, queueOrderSlips,
  notify: (drink, left, number) => waNotify('important', `☕ مشروبات مجانية للموظفين #${String(number).padStart(3, '0')}\n${drink.employee} · ${drink.qty} × ${drink.drink}\nالمتبقي ${left} · التكلفة ${arMoney(drink.cost)}\nسجّلها ${drink.cashier} · وردية #${drink.shift_id} · ${waWhen()}`) });
const cafe = require('./cafe-service')({db, reporting, addCol, route, tx, can, getSettings, HttpError, messageText, str,
  roundMoney, q4, isStocked, currentShift, requireOwnShift, orderFull, payOrder, payParts, moveStock,
  inDays, broadcast, queueOrderSlips, OPEN_TABLE, planAllows});
// Construct report readers after their providers. Route callbacks above resolve them on request.
const { saleCosts, reportTotals, reportOverview, marketReport } = require('./backend/reports/profit')({
  db, roundMoney, currencyDigits, FEE_METHODS, inDays, OPEN_TAB, OWED, STOCKED_SQL, itemSizes,
  range, addDays, dayDiff, staffTaken, activityFor, moneyPosition, moneyFlows, expenseBook, reporting, cafe,
});
require('./backend/reports/dashboard')({
  db, route, ownerOnly, can, range, activityFor, reportTotals, reporting, addDays, dayDiff, getSettings,
  STOCKED_SQL, itemSizes, sizeUses, realUses, roundMoney, HttpError, messageText,
});
const { paymentSummary, salesLines, salesExport, cashierSales } = require('./backend/reports/sales')({
  db, inDays, range, reporting, reportOverview, roundMoney, selectedMethod, messageText, FEE_METHODS, paymentNames, getSettings,
});
phone = require('./phone.js')({ currencyDigits, db, route, getSettings, HttpError, str, roundMoney, addCol, broadcast, orderFull, currentShift, logError, menuQuery, cafe, booking: () => bookings.guestPages });

/* ---------- 🌐 the online menu: crft.live/m/<name> ----------
   The same menu as the 📋 phone menu (phone.publicMenu: what's on the menu, today's prices, sold out), but on the internet, so customers
   open it on mobile data — no café Wi-Fi, no fixed address, no port. online-menu.js sends it to crft.live when it changes (checked every
   2 minutes) and takes it down when switched off. Ordering from the phone stays on the café Wi-Fi (phone.js): orders must reach this PC. */
const { qrDataUri } = require('./qr.js');
onlineMenu = require('./online-menu.js')({
  app: 'play',
  machineId: () => require('./license.js').machineId(),
  key: () => fs.readFileSync(path.join(process.env.LOCALAPPDATA || os.homedir(), 'PlayStation Cyber', 'license.key'), 'utf8'), // where main.js saves it on activation
  config: () => ({ on: getSettings().online_menu === '1', slug: getSettings().online_slug }),
  photo: hash => {
    const data = phone.publicPhoto(hash);
    return data && Buffer.from(data).toString('base64');
  },
  menu: () => {
    const m = phone.publicMenu();
    return {
      name: m.cafe, currency: cafeCurrency, lang: getSettings().language, logo: getSettings().receipt_logo,
      sections: [...bookings.guestPages.sections(db), ...m.categories.map(c => ({ title: c.name, items: m.items.filter(i => i.category_id === c.id)
        .map(i => ({ name: i.name, description: i.description, photo: i.photo, price: i.price, soldOut: i.sold_out, options: [...(i.sizes || []).slice(1).map(z => ({ name: z.name, price: roundMoney(z.price - i.price) })), ...i.options.map(o => ({ name: o.name, price: o.price }))] })) }))],
    };
  },
  log: m => logError?.(m),
});
route('GET', '/api/online-menu', [], () => { const s = onlineMenu.status(); return { ...s, qr: s.url ? qrDataUri(s.url) : '' }; });
route('POST', '/api/online-menu/publish', [], async () => { await onlineMenu.sync(true); const s = onlineMenu.status(); return { ...s, qr: s.url ? qrDataUri(s.url) : '' }; });
route('GET', '/api/online-menu/check', [], ({ query }) => onlineMenu.available(query.slug));

/* ---------- 🔗 open from home with a link: remote.crft.live ----------
   The owner opens remote.crft.live in any browser, signs in with this café's crft account and then with his own crft Play
   account, and uses this till live. remote-link.js keeps one connection open from this PC to crft.live (it dials out:
   nothing here listens on the internet) and passes each request to this server as 127.0.0.1. The installed Max till connects automatically. */
function websiteOwnerEnabled() {
  if (!planAllows('max')) return false;
  if (process.env.KUR_REMOTE_LINK === '1') return true;
  return !!(process.versions.electron && require('electron').app?.isPackaged && readPlan().activatedMax);
}
const remoteLink = require('./remote-link.js')({
  port: () => PORT,
  token: () => fs.readFileSync(path.join(process.env.LOCALAPPDATA || os.homedir(), 'PlayStation Cyber', 'license.key'), 'utf8'), // the crft account's token, saved by main.js
  // the connection is up for "open from home", and for the customer pages (online menu with ordering / tracking); both are in Max
  enabled: () => planAllows('max') && (websiteOwnerEnabled() || !!phone?.trackOn() || !!phone?.phoneOrdersOn() || !!phone?.invoiceLinkOn()),
  owner: websiteOwnerEnabled,
  log: m => logError?.(m),
});
route('GET', '/api/remote-link', [], () => remoteLink.status());

// Attendance times are UTC. Schedule windows use café local time.
db.exec(`CREATE TABLE IF NOT EXISTS attendance (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, clock_in TEXT NOT NULL, clock_out TEXT, note TEXT NOT NULL DEFAULT '',
  edited_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_attendance_user ON attendance(user_id, clock_in);`);
const MAX_ATT_HOURS = 16; // a clock-out forgotten for days counts at most this much (and is flagged) until someone fixes it
const attMinutes = a => { const raw = Math.max(0, ((a.clock_out ? utcMs(a.clock_out) : Date.now()) - utcMs(a.clock_in)) / 60000); return { minutes: Math.round(Math.min(raw, MAX_ATT_HOURS * 60)), capped: raw > MAX_ATT_HOURS * 60 }; };
// One daily window per employee, in the café PC's local time. Save the rule
// with each arrival so changes to tomorrow's schedule never reprice yesterday.
db.exec(`CREATE TABLE IF NOT EXISTS clock_rules (
  user_id INTEGER PRIMARY KEY, opens TEXT NOT NULL, due TEXT NOT NULL, ends TEXT NOT NULL,
  mode TEXT NOT NULL, rate REAL NOT NULL, overtime REAL NOT NULL, edited_by INTEGER NOT NULL
)`);
addCol('attendance', 'clock_rule', 'TEXT');
addCol('attendance', 'workday', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS attendance_day ON attendance(user_id, workday, clock_in, id)');
const canSetClock = user => user.owner || (user.role === 'admin' && can(user, 'attendance') && can(user, 'payroll'));
const timeMinute = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const minutesAfter = (time, start) => (timeMinute(time) - timeMinute(start) + 1440) % 1440;
route('PUT', '/api/attendance/rules/:id', [], ({ params, body, user }) => {
  if (!canSetClock(user)) throw new HttpError(403, messageText('Managing clock-in rules requires attendance and payroll access'));
  const uid = Number(params.id);
  if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1').get(uid)) throw new HttpError(400, messageText('Choose who'));
  if (body.enabled === false) db.prepare('DELETE FROM clock_rules WHERE user_id = ?').run(uid);
  else {
    const { opens, due, ends, mode } = body, rate = Number(body.rate), overtime = Number(body.overtime);
    if (![opens, due, ends].every(v => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v))
      || minutesAfter(ends, opens) <= minutesAfter(due, opens))
      throw new HttpError(400, messageText('Shift end must follow the on-time deadline within the same shift'));
    if (!['fixed', 'minute'].includes(mode) || !Number.isFinite(rate) || rate < 0 || rate > 1e7)
      throw new HttpError(400, messageText('Enter a valid late deduction'));
    if (!(overtime > 0 && overtime <= 1e7 && roundMoney(overtime) > 0)) throw new HttpError(400, messageText('Enter the hourly overtime rate'));
    db.prepare('INSERT OR REPLACE INTO clock_rules(user_id, opens, due, ends, mode, rate, overtime, edited_by) VALUES (?,?,?,?,?,?,?,?)')
      .run(uid, opens, due, ends, mode, roundMoney(rate), roundMoney(overtime), user.id);
  }
  broadcast('attendance');
  return { ok: true };
});
function clockTiming(rule, ci, uid, savedDay, excludeId = 0) {
  const t = new Date(utcMs(ci)), today = t.toLocaleDateString('sv'), now = t.toTimeString().slice(0, 5);
  if (!rule) return { workday: today, late: 0, early: 0 };
  // The next shift end anchors the schedule, including an arrival before midnight for a morning finish.
  let endDay = now > rule.ends ? addDays(today, 1) : today;
  let workday = rule.ends < rule.opens ? addDays(endDay, -1) : endDay;
  // A return from a break closer to the previous end than the next start continues that shift.
  if (savedDay) workday = savedDay;
  else {
    const prior = addDays(workday, -1);
    const previousEnd = new Date(addDays(endDay, -1) + 'T' + rule.ends);
    if (t - previousEnd < new Date(workday + 'T' + rule.opens) - t &&
        db.prepare('SELECT 1 FROM attendance WHERE user_id=? AND workday=? AND id<>? AND clock_out<=? LIMIT 1').get(uid, prior, excludeId, ci)) workday = prior;
  }
  endDay = rule.ends < rule.opens ? addDays(workday, 1) : workday;
  const start = new Date(workday + 'T' + rule.opens);
  const due = new Date((rule.due < rule.opens ? addDays(workday, 1) : workday) + 'T' + rule.due);
  const end = new Date(endDay + 'T' + rule.ends);
  return { workday, end, early: Math.max(0, Math.ceil((start - t) / 60000)), late: Math.max(0, Math.floor((t - due) / 60000)) };
}
function attendanceDetails(a) {
  const { clock_rule, ...entry } = a;
  const rule = clock_rule && JSON.parse(clock_rule), worked = attMinutes(a);
  const timing = clockTiming(rule, a.clock_in, a.user_id, a.workday);
  const first = rule && db.prepare('SELECT id FROM attendance WHERE user_id = ? AND workday = ? ORDER BY clock_in, id LIMIT 1').get(a.user_id, a.workday);
  const late_minutes = first?.id === a.id ? timing.late : 0;
  const early_minutes = first?.id === a.id ? timing.early : 0;
  const late_deduction = late_minutes ? roundMoney(rule.rate * (rule.mode === 'minute' ? late_minutes : 1)) : 0;
  // Use only completed, worked minutes after shift end and respect the existing forgotten-clock-out cap.
  const start = utcMs(a.clock_in);
  const finish = a.clock_out && Math.min(utcMs(a.clock_out), start + MAX_ATT_HOURS * 3600000);
  const overtime_minutes = rule && finish ? Math.max(0, Math.floor((finish - Math.max(start, timing.end)) / 60000)) : 0;
  const overtime_pay = overtime_minutes ? roundMoney(overtime_minutes * rule.overtime / 60) : 0;
  return { ...entry, ...worked, early_minutes, late_minutes, late_deduction, overtime_minutes, overtime_pay,
    due: rule?.due, ends: rule?.ends, open: !a.clock_out };
}
// Clock and record management use the existing shared time and payroll calculations above.
const {
  clockIn, todayMinutes, fmtMin, clockScreen, recordClock, attendanceReport,
  addAttendance, editAttendance, endAttendance, deleteAttendance,
} = require('./backend/operations/attendance')({
  db, messageText, broadcast, can, canSetClock, utcMs: value => utcMs(value), clockTiming, attMinutes, attendanceDetails,
  failures, recordPasswordFailure, pinMatches, waNotify, waWhen: () => waWhen(),
});
route('GET', '/api/clock', ALL, clockScreen);
route('POST', '/api/clock', ALL, recordClock);
route('GET', '/api/attendance', [], attendanceReport);
route('POST', '/api/attendance', [], addAttendance);
route('PUT', '/api/attendance/:id', [], editAttendance);
route('POST', '/api/attendance/:id/out', [], endAttendance);
route('DELETE', '/api/attendance/:id', [], deleteAttendance);
/* ---------- payroll (manager only) ----------
   Hours come from the shifts each person worked in the month. The manager sets how each person is paid (monthly salary or hourly rate, a fixed monthly
   allowance and insurance/tax), then adds bonuses, overtime, advances, penalties… for that month. "Mark as paid" freezes the figures (a later rate change
   never rewrites a paid month) and records the net pay as a "Salaries" expense, so profit in Reports includes it. */
db.exec(`
CREATE TABLE IF NOT EXISTS payroll_profiles (user_id INTEGER PRIMARY KEY, pay_type TEXT NOT NULL DEFAULT 'monthly', rate REAL NOT NULL DEFAULT 0, allowance REAL NOT NULL DEFAULT 0, insurance REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS payroll_items (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, month TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', amount REAL NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), created_by INTEGER);
CREATE TABLE IF NOT EXISTS payroll_runs (user_id INTEGER NOT NULL, month TEXT NOT NULL, paid_at TEXT NOT NULL DEFAULT (datetime('now')), method TEXT NOT NULL DEFAULT 'cash', net REAL NOT NULL, snapshot TEXT NOT NULL, expense_id INTEGER, paid_by INTEGER, PRIMARY KEY (user_id, month));
`);
addCol('expenses', 'payroll_id', 'INTEGER');
addCol('payroll_items', 'on_date', 'TEXT'); // the day an advance (سلفة) was actually taken
const PAY_ADD = { bonus: 'Bonus', allowance: 'Allowance', overtime: 'Overtime', other_add: 'Other addition' };
const PAY_DED = { advance: 'Salary advance', penalty: 'Penalty', shortage: 'Cash shortage', absence: 'Absence / late', insurance: 'Insurance / tax', tab: 'Drinks on tab', other_ded: 'Other deduction' };
// Only the owner configures prices. Older installations keep their two saved discounts.
addCol('orders','tab_full','REAL');
route('PUT','/api/permissions/tab-prices',[],({user,body})=>{
  ownerOnly(user);
  saveTabRules(body);
  return tabRules();
});
const { staffTab, tabDrinks, tabGroup, tabRules, saveTabRules, autoTabDeduct, priceOpenTab, autoTabLine, repriceTabOrder, tabOwed } = require('./backend/payroll/staff-tabs')({
  db, tx, OPEN_TAB, OWED, roundMoney, num, getSettings, managerDiscount, HttpError, messageText, round2, broadcast,
  recalc, currencyDigits,
});
// drinks already on a cashier's / barista's tab (from before this rule, or a staff member whose role changed) are taken off their pay at start-up
try { tx(() => { for (const r of db.prepare(`SELECT o.id FROM orders o WHERE o.payroll_item_id IS NULL AND ${OPEN_TAB}`).all()) autoTabDeduct(r.id, null); }); }
catch (e) { logError('autoTabDeduct at start-up', e); }
const MAX_SHIFT_HOURS = 16; // a shift left open for days must not pay for days: it counts at most this many hours (and is flagged)
const utcMs = s => Date.parse(String(s).replace(' ', 'T') + 'Z');
route('GET', '/api/payroll', [], ctx => monthlyPayroll(ctx));
route('GET', '/api/payroll/detail', [], ctx => payrollDetail(ctx));
route('POST', '/api/payroll/tab', [], ctx => settleStaffTab(ctx));
route('GET', '/api/payroll/profile/:id', [], ctx => payrollProfile(ctx));
route('PUT', '/api/payroll/profile/:id', [], ctx => savePayrollProfile(ctx));
route('POST', '/api/payroll/items', [], ctx => addPayrollItem(ctx));
route('DELETE', '/api/payroll/items/:id', [], ctx => removePayrollItem(ctx));
route('POST', '/api/payroll/pay', [], ctx => payMonth(ctx));
route('POST', '/api/payroll/reopen', [], ctx => reopenPayroll(ctx));


// Historical detail reports also need the attendance helpers and payroll labels defined above.
const { openDrawer, showShiftProfit, shiftSummary, ownShift } = require('./backend/payments/drawer')({
  db, messageText, roundMoney, round2, q4, utcMs, can, able, currentShift, requireOwnShift, shiftLabelText, shiftLabelAr,
  saleCosts, reporting, cafe,
});
const { historicalShifts, lastClosedShift, reportDetails } = require('./backend/reports/history')({
  db, range, inDays, currencyDigits, shiftSummary, showShiftProfit, shiftLabelText,
  reportOverview, attMinutes, OPEN_TAB, OWED, roundMoney, PAY_ADD, PAY_DED,
});

const { copyDir, copyLast, makeBackup, setBackupFolder, copyNow, getBackupInfo, backupNow, stageImport, cancelImport, applyImport } = require('./backend/database/recovery')({
  db, fs, path, DatabaseSync, logError, DATA_DIR, DB_FILE, BACKUP_DIR,
  IMPORT_PENDING, IMPORT_STAGED, IMPORT_CHECK, snapshot, pruneBackups, byBackupDay, isDailyBackup,
  dbIntegrity, HttpError, messageText, str, waNotify,
});

/* ---------- Telegram alerts to the owners ----------
   Sent by the café's Telegram bot to the owner's chat or the owners' group (Settings → Telegram). The names below still say "wa" (from when
   these were WhatsApp alerts) — waNotify, waConfig, /api/whatsapp — but everything goes through Telegram now.
   Messages go out in the background; a failure is logged and never slows or breaks a sale. */
// The owners' messages are in Arabic (names of staff, items and suppliers stay as they were typed). Digits stay 0-9 so amounts read at a glance.
const waWhen = (d = new Date()) => d.toLocaleString('ar-u-nu-latn', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true });
const arabicCurrency = () => currencyRules.arabicLabel(cafeCurrency);
const arMoney = n => roundMoney(n).toFixed(currencyDigits()) + ' ' + arabicCurrency();
const AR_WASTE = { spillage: 'انسكاب', expired: 'منتهي الصلاحية', damaged: 'تالف', preparation: 'هدر تحضير', other: 'أخرى', return: 'مرتجع' };
const AR_REMAKE = { wrong_order: 'طلب خطأ', spilled: 'انسكب / وقع', unhappy: 'العميل غير راضٍ', other: 'أخرى' };
const AR_EXPENSE = { Ingredients: 'مكونات', Rent: 'إيجار', Salaries: 'مرتبات', Utilities: 'كهرباء ومياه', Equipment: 'معدات', Maintenance: 'صيانة', Marketing: 'تسويق', Other: 'أخرى' };
const AR_METHOD = { instapay: 'InstaPay', vodafone: 'Vodafone Cash', cash: 'كاش', card: 'بطاقة', get other() { return getSettings().transfer_label; }, transfer: 'تحويل', bank: 'بنك / أونلاين', mixed: 'دفع مقسّم' };
// Owner alerts and the owners' bot go through ONE Telegram bot (made with @BotFather) to one chat: the owner's own chat or the owners' group.
// shift_pdf: the full shift report follows as a PDF when a shift closes.
const WA_DEFAULT = { provider: 'telegram', telegram_token: '', telegram_chat: '', low_stock: true, important: true, commands: true, changes: true, shift_pdf: true };
const waReady = cfg => !!(cfg.telegram_token && cfg.telegram_chat) && planAllows('max'); // the Telegram bot and alerts are in Max
function waConfig() {
  let c = {}; try { c = JSON.parse(db.prepare(`SELECT value FROM settings WHERE key = 'wa_config'`).get()?.value || '{}'); } catch { /* use the defaults */ }
  return { ...WA_DEFAULT, telegram_token: c.telegram_token || '', telegram_chat: c.telegram_chat || '', low_stock: c.low_stock !== false, important: c.important !== false,
    commands: c.commands !== false, changes: c.changes !== false, shift_pdf: c.shift_pdf !== false, provider: 'telegram' };
}
// ✈️ the Telegram bot and the owners' alerts live in telegram.js (set up just below). These stand-ins are used all over crft Play; an alert
// raised in the moment before telegram.js is ready (while crft Play starts) is kept and sent as soon as it is.
let telegram = null; const telegramWaiting = [];
function tgCall(name, args) { if (telegram) return telegram[name](...args); telegramWaiting.push([name, args]); return name === 'tgSendDoc' ? Promise.resolve({ ok: false }) : undefined; }
function waNotify(...a) { return tgCall('waNotify', a); }
function stockAlert(...a) { return tgCall('stockAlert', a); }
function tgSendDoc(...a) { return tgCall('tgSendDoc', a); }
function pdfShift(...a) { if (!telegram) throw new Error('Telegram is still starting'); return telegram.pdfShift(...a); }
const { placeOrder } = require('./backend/orders/placement')({
  customerForSale,
  db, tx, messageText, getSettings, roundMoney, getPlatform, offerMap, nextOrderNumber, orderServiceRate,
  waitersOn, currentShift, requireOwnShift, requireTabs, planAllows, restaurantPlan, requireRestaurantPlan,
  hasStaffLines, STAFF_TAB, checkDiscount, needAbility, can, cafe, addItems, recalc, enforceDiscountCap,
  autoTabDeduct, stockWarnings, orderFull, payOrder, queueNewOrder, broadcast, staffAlert, waNotify, arMoney, waWhen,
});
const { moveTableOrders, sendCourse, splitOrder, fireHeld } = require('./backend/orders/table-service')({
  db, tx, messageText, orderFull, queueOrderSlips, broadcast, waitersOn, paidSoFar, nextOrderNumber,
  cafe, q4, moveStock, roundMoney, recalc,
});
const { billRev, payTable } = require('./backend/payments/table-bills')({
  db, tx, messageText, roundMoney, OPEN_TABLE, requireTabs, fireHeld, validMethods, payParts, payOrder, owedOn,
  orderFull, broadcast, autoTabDeduct, STAFF_TAB, waNotify, arMoney, waWhen,
});
const { approvers, checkApprover, returnSome } = require('./backend/payments/refunds')({
  db, messageText, roundMoney, managerPerms, failures, pinMatches, recordPasswordFailure, logLogin, deferAudit,
  isTaxInvoice, requireOwnShift, can, returnLine, recalc, getPlatform, reporting,
});
const { viewCurrentShift, openShift, addMovement, editMovement, deleteMovement, closeShift, renameShift } = require('./backend/payments/shifts')({
  db, tx, messageText, roundMoney, utcMs, getSettings, currentShift, blindShift, shiftSummary, showShiftProfit, ownShift,
  newShiftLabel, restartsNumbers, shiftList, shiftLabelAr, ORDERS_BEFORE, OPEN_TABLE, validMethods, paymentNames,
  expenseBook, cafe, broadcast, waNotify, waConfig, waReady, tgSendDoc, pdfShift, logError, arMoney, waWhen,
});
const { settleTab } = require('./backend/payments/tabs')({
  db, tx, messageText, roundMoney, accountRow, OPEN_TAB, validMethods, paymentNames, payParts, payOrder, owedOn,
  broadcast, waNotify, arMoney, waWhen, AR_METHOD,
});
const { ingredientUse, wasteTakenOff, remakeOrder } = require('./backend/inventory/order-waste')({
  db, tx, q4, moveStock, currentShift, orderFull, HttpError, messageText, REMAKE_REASONS, str, itemSizes,
  sizeUses, cafe, realUses, AR_REMAKE, stockWarnings, getSettings, queueChangeSlips, broadcast, waNotify, waWhen,
});
const { appendItems, updateOrder, replaceItems } = require('./backend/orders/editing')({
  db, tx, messageText, orderFull, broadcast, editableOrder, hasStaffLines, needAbility, STAFF_TAB, staffLines,
  addItems, recalc, priceOpenTab, printEditedOrder, staffAlert, checkDiscount, getSettings, orderServiceRate,
  enforceDiscountCap, can, notBelowPaid, cafe, waitersOn, orderStarted, checkApprover, ingredientUse,
  isTaxInvoice, requireOwnShift, autoTabLine, validMethods, restoreStock, wasteTakenOff, repriceTabOrder,
  roundMoney, getPlatform, paymentNames, reporting, marketEvent, stockWarnings, waNotify, arMoney, waWhen,
});
const { cancelOrder } = require('./backend/orders/cancellation')({
  db, tx, messageText, orderFull, broadcast, cafe, paidSoFar, currentShift, kitchenNotice, returnSome,
  queueChangeSlips, getSettings, marketEvent, waNotify, arMoney, waWhen, orderStarted, can, checkApprover,
  validMethods, roundMoney, returnLine, wasteReturned, restoreStock, isTaxInvoice, issueCreditNote, reporting,
});
// ---------- 🎮 the lounge: rooms with a clock, packages, reservations ----------
lounge = require('./backend/lounge/rooms')({
  db, tx, route, addCol, broadcast, getSettings, roundMoney, OPEN_TABLE, OWED, inDays,
  recalc, nextOrderNumber, enforceDiscountCap, needAbility, can, requireOwnShift, customerForSale, orderFull,
  removeTable, sameTableName, waNotify, arMoney, waWhen, planAllows,
});
bookings = require('./backend/lounge/bookings')({
  db, tx, route, broadcast, getSettings, planAllows, waNotify, waWhen, guestBase: () => phone.guestBase(), publicMenu: () => phone.publicMenu(),
});
const { createIngredientCategory, editIngredientCategory, deleteIngredientCategory, createIngredient, editIngredient, deleteIngredient, configureBatch, updateTracking, produceBatch } = require('./backend/inventory/ingredients')({
  db, str, HttpError, messageText, broadcast, tx, num, round2, moveStock, waNotify, arQ, waWhen, ing,
  usedInRecipes, q4, activeIng, stockMode, realUses, applyAverageCost, stockWarnings,
});
const { payMethod, drawerOut, purchaseNames, movePurchaseToDrawer, paySuppliers, recordExpense, removeExpense, recordPayout, removePayout, reconcileBalances } = require('./backend/finance/settlements')({
  db, tx, currentShift, HttpError, messageText, roundMoney, str, num, waNotify, arMoney, waWhen, broadcast,
  expenseBook, AR_EXPENSE, getPlatform, talabatAccount, isDate, payoutSchedules, periodStart, moneyFlows,
  moneyOffset, moneyPosition,
});
const { receivePurchase, recordWaste, adjustInventory, countInventory, correctOpeningStock, reconcileInventory, recordPurchase } = require('./backend/inventory/stock')({
  db, tx, broadcast, waNotify, arQ, arMoney, waWhen, HttpError, messageText, str, activeIng, isTracked, num, q4,
  roundMoney, applyAverageCost, moveStock, payMethod, drawerOut, purchaseNames, currentShift, WASTE_CATS,
  getSettings, AR_WASTE, stockWarnings, ADJUST_CATS, isStocked, ing, fmtQ, stockAlert, driftRows,
});
const { saveRecipe, setProductRecipe, setReadyStock, saveReadyStock } = require('./backend/inventory/product-stock')({
  db, tx, num, HttpError, messageText, itemSizes, q4, sizeQty, broadcast, recordPurchase, moveStock,
});
const { monthlyPayroll, payrollDetail, settleStaffTab, payrollProfile, savePayrollProfile, addPayrollItem, removePayrollItem, payMonth, reopenPayroll } = require('./backend/payroll/monthly')({
  db, tx, attendanceDetails, utcMs, MAX_SHIFT_HOURS, roundMoney, round2, cafe, PAY_ADD, PAY_DED, HttpError,
  messageText, tabOwed, staffTab, tabRules, tabGroup, tabDrinks, paidSoFar, arMoney, waNotify, waWhen, broadcast,
  num, str,
});
telegram = require('./telegram.js')({ playing: () => lounge.playing(), expenseBook, reporting, arabicCurrency, currencyDigits, db, route, routes, getSettings, HttpError, str, roundMoney, q4, logError, currentShift, ing, shiftSummary, reportTotals, todayMinutes, fmtMin, inDays, utcMs, REMAKE_REASONS, waConfig, waReady, arMoney, waWhen, arQ, AR_UNIT, AR_WASTE, AR_REMAKE, AR_EXPENSE, AR_METHOD });
for (const [name, args] of telegramWaiting.splice(0)) { try { telegram[name](...args); } catch (e) { logError('telegram (queued)', e); } }
route('PUT', '/api/backup/copy', [], setBackupFolder);
route('POST', '/api/backup/copy', [], copyNow);
route('GET', '/api/backup/info', [], getBackupInfo);
route('POST', '/api/backup', [], backupNow);
route('POST', '/api/data/import', [], stageImport);
route('DELETE', '/api/data/import', [], cancelImport);
route('POST', '/api/data/import/apply', [], applyImport);
global.kurBackupNow = () => { try { makeBackup(); } catch { /* already logged */ } }; // the desktop shell calls this when the app closes
// when the app is really quitting: fold the write-ahead log back into play.db and close it, so play.db on its own holds everything
// (someone copying just that one file to another PC gets the latest sales too)
global.kurCloseDb = () => {
  remoteLink.stopPolling();
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch (e) { logError('closing the database', e); }
};
const broughtOver = require('./backend/lounge/old-play')({ db, tx, DATA_DIR, logError, roundMoney, q4, KINDS: lounge.KINDS }); // the first start on a PC that had crft Play 1
if (broughtOver) console.log('crft Play 1:', JSON.stringify(broughtOver));
try { makeBackup(); } catch { /* already logged */ }
syncStaffTabs();
setInterval(() => { try { makeBackup(); } catch { /* already logged */ } }, 60 * 60 * 1000).unref();
// sign-in sessions older than 14 days are useless: clean them out
const cleanSessions = () => { try { db.prepare(`DELETE FROM sessions WHERE created_at < datetime('now', '-14 days')`).run(); } catch (e) { logError('session cleanup failed', e); } };
cleanSessions(); setInterval(cleanSessions, 24 * 3600 * 1000).unref();
