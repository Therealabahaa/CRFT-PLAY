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

const { db, DB_FILE, BACKUP_DIR, IMPORT_PENDING, IMPORT_STAGED, IMPORT_CHECK, initialize } = require('./backend/database/startup')({
  DATA_DIR, logError, fs, path, crypto, DatabaseSync,
});
// ☁️🖥 KUR_TWIN=1: this is the lounge's copy running on the crft server (twin.js) — no selling, no internet of its own, every change recorded
const TWIN = process.env.KUR_TWIN === '1';
const twinKit = require('./twin.js');
if (TWIN) { twinKit.noInternet(); process.env.KUR_NO_TG_BOT = process.env.KUR_NO_CLOUD = '1'; process.env.KUR_REMOTE_LINK = ''; }
if (TWIN && process.env.KUR_TWIN_PARENT === '1') { process.stdin.on('end', () => process.exit(0)); process.stdin.on('error', () => process.exit(0)); process.stdin.resume(); } // the crft host stopped
// ☁️ KUR_MAIN=1: this is the lounge's MAIN copy, running all the time on the crft server (backend/sync/main.js). Everything works in it, selling too.
// On the lounge's PC, once the owner moved the main copy there, this app is a till of it (backend/sync/till.js).
const MAIN = process.env.KUR_MAIN === '1';
let sync = null; // the main copy's side or the till's, set up once the routes are there
const away = () => MAIN ? false : !!sync?.active(); // the main copy does the work that calls out (Telegram, the online menu): never twice
if (MAIN) { const bye = () => { try { global.kurCloseDb?.(); } finally { process.exit(0); } }; process.stdin.on('end', bye); process.stdin.on('error', bye); process.stdin.resume(); process.on('SIGTERM', bye); } // the crft host stopped: the data is closed properly
let phone = null; // the phone pages (phone.js), set up further down
let lounge = null, bookings = null; // 🎮 rooms with a clock, 📅 reservations (backend/lounge), set up with the order modules
let onlineMenu = null; // the online menu on crft.live (online-menu.js), set up after phone
const { snapshot, isDailyBackup, byBackupDay, pruneBackups, dbIntegrity, addCol } = initialize();
// ---------- helpers ----------
const { messageText, displaySettings, fmtQ, arQ, AR_UNIT } = require('./backend/presentation')({
  db, q4,
});
const { HttpError, num, str, isDate } = require('./backend/validation');
const currencyRules = require('./public/currency.js');
let shopCurrency = db.prepare("SELECT value FROM settings WHERE key = 'currency'").get()?.value || 'EGP';
if (!currencyRules.codes.includes(shopCurrency)) shopCurrency = 'EGP';
const currencyDigits = () => currencyRules.digits(shopCurrency);
const roundMoney = n => currencyRules.round(n, shopCurrency);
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
  offers_on: '0',
  monthly_expenses_on:'0', spread_expenses_on:'0',
  count_profit: '0',   // what the last stock count answered: '1' = its differences go into the profit (Inventory → Count stock)
  cafe_name: 'My lounge', language: 'en', currency: 'EGP', transfer_label: 'Bank transfer / wallet', waste_alert_min: '100', tax_rate: '0', address: '', phone: '',
  receipt_logo: '',    // the lounge's own logo for the slips, set in Settings → Business: a black-and-white PNG data: URL made by the page, or '' for none
  receipt_footer: 'Thank you for visiting!', loyalty_earn: '1', loyalty_value: '0.05', qr_ordering: '0',
  block_when_out: '0', // '1' = refuse a sale if an ingredient is short; '0' = allow it, record negative stock and alert management
  auto_print: '1',     // print a customer receipt + a buffet ticket automatically after every sale (desktop app)
  staff_drinks_on: '1',
  remote_access: '0',  // '1' = other computers may open crft Play too (an owner from home through Tailscale, or on the lounge Wi-Fi) — takes effect when crft Play restarts
  cloud_on: '0',       // '1' = ☁️ the lounge's data is kept with its crft account on crft.live (cloud-vault.js) — owner only
  branch_name: '',     // 🏪 what the owner calls this branch among the account's branches ('' = the lounge name)
  open_drawer_on_cash: '1', // open the cash drawer by itself when a payment is taken in cash (desktop app)
  printer: '',         // '' = Windows default printer, '__ask' = show the print window each time, otherwise a printer name
  ticket_printer: '',  // where buffet tickets print: '' = the same printer as the receipts, otherwise a printer name (e.g. a second printer at the bar)
  paper: '80',         // roll width in mm: '80' or '58'
  print_mode: 'direct', // 'direct' = crft Play draws the slip itself and sends it straight to the receipt printer (works whatever Windows driver is installed); 'driver' = through the Windows printer driver
  max_discount_egp: '', // the biggest discount in EGP a cashier may give on one order ('' = no EGP limit, only the % limit applies)
  max_discount: '20',  // the biggest discount (in %) a cashier may give; managers have no limit
  staff_discount: '0', // % off the menu price when a staff member's tab drink is taken off their pay
  tables_on: '0',      // '1' = 🍽 table service: an order can be sent to a table and paid when the table asks for the bill (Settings → Sales)
  tabs_on: '1',        // '0' = no tabs: every sale is paid at once (Settings → Sales). Tabs still owing stay on the Tabs screen until they are settled
  waiters_on: '0',     // '1' = waiters take the table orders on tablets: staff with the Waiter role may sign in (only with table service on) and can only send orders to a table
  business_type: 'cafe', // always 'lounge' (seed); without it, the plain till the shared tests start from
  board_on: process.env.KUR_PLAIN ? '1' : '0', // '1' = 🔔 a separate buffet screen: whoever makes the drinks sees them there and marks them ready (Settings → Sales)
  play_round_to: '1', play_min_minutes: '0', play_grace_minutes: '0', // 🎮 the playtime: rounded up to this much money, the least time charged, the first free minutes (backend/lounge/rooms.js)
  play_sound: '1',     // a sound at the till when a room's time is up
  ps_control: '0',     // '1' = 🎮 the PlayStations go on and off with the rooms' clocks (backend/lounge/consoles.js); needs them online, so it is off until the owner asks for it
  ps_time_up_off: '1', // and go off by themselves when the agreed time is over
  online_booking: '1', // customers may ask for a room on crft.live/m/<name> (with the online menu on)
  work_display: 'hours',
  barcode_sales: '0',
  stock_tracking: 'all', // 📦 how much stock is tracked: 'all' | 'key' (only the ⭐ items) | 'off' (recipes only work out the cost) — Inventory → What to track
  instapay_fee: '0', vodafone_fee: '0', other_fee: '0',
  card_fee: '0',      // 💳 % the bank keeps from every card payment (the card machine fee) — taken off the profit in Reports
  shift_payments: '0',
  counter_type: 'ask',
  service_charge: '0', // % service charge added to every dine-in order (0 = none). Kept on each order when it is made, so a later change never rewrites a bill
  tax_inclusive: '0',  // '1' = menu prices already include the tax (VAT): the tax is taken out of the price, not added on top
  zatca_on: '0',       // '1' = 🧾 e-invoice (ZATCA phase 1): receipts are simplified tax invoices with the seller's VAT number and the ZATCA QR code
  vat_number: '',      // the 15-digit VAT registration number (starts and ends with 3)
  seller_name: '',     // the registered business name printed on the invoice and in its QR ('' = the lounge name)
  cr_number: '',       // commercial registration number (optional, printed on the invoice)
  shift_naming: 'cashier', // 'cashier' = a shift is named after who started it; 'period' = by the named shifts below (several people work one shift)
  shift_list: '',          // ⏱ the named shifts, JSON [{ name, from, to }] — as many as the place works ('' = ☀️ Morning 06:00–16:00 and 🌙 Night 16:00–06:00)
  number_reset: 'day',     // order numbers start again from 1: 'day' = every night at midnight; 'shifts' = once all the day's shifts are over (a night shift past midnight keeps counting)
  number_reset_shifts: '2' // with shifts named after the cashier, 'shifts' = after this many shifts
};
const VAT_NO = /^3\d{13}3$/; // a Saudi VAT registration number: 15 digits, the first and last are 3
const operationalSettings = require('./backend/operations/settings')({ db, getSettings, messageText });
const { shiftList, newShiftLabel, shiftLabelText, shiftLabelAr } = operationalSettings;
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
// Tax invoices and credit notes (Saudi e-invoicing): their numbers, amounts and QR codes.
const { isTaxInvoice, zatcaInvoice, issueCreditNote, creditNoteOf } = require('./backend/finance/tax-invoices')({
  getSettings, VAT_NO, shopCurrency: () => shopCurrency, roundMoney, db, offline: id => !!sync?.offlineOrder?.(id),
});
// sizes: [{ name: 'Small', price: 60, factor: 1 }, { name: 'Large', price: 80, factor: 1.5 }] — each size has its own in-store price, and its
// factor scales the item's recipe (a Large uses 1.5× of every ingredient). Empty = the item has no sizes. items.price is kept = the first size's price.
addCol('items', 'sizes', "TEXT NOT NULL DEFAULT '[]'");
addCol('order_items', 'size', "TEXT NOT NULL DEFAULT ''");             // the size sold ('' = no size); the line's name also carries it: "Latte (Large)"
addCol('order_items', 'size_factor', 'REAL NOT NULL DEFAULT 1');       // the recipe factor of that size at the time of sale (a remake uses the same amounts)
// 🧾 tax: each order keeps the % and whether the prices already included it, so a later change in Settings never rewrites a bill
addCol('orders', 'tax_rate', 'REAL');
addCol('orders', 'tax_incl', 'INTEGER NOT NULL DEFAULT 0');
addCol('orders', 'invoice_ref', "TEXT NOT NULL DEFAULT ''"); // the invoice number printed at the lounge with no internet, when the main copy gave the order its own number
db.exec("CREATE TABLE IF NOT EXISTS till_notes (id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')), en TEXT NOT NULL, ar TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0)"); // what the owner should look at after two copies of the lounge were joined (backend/sync)
db.exec('CREATE TABLE IF NOT EXISTS till_state (k TEXT PRIMARY KEY, v TEXT NOT NULL)'); // backend/sync: where this copy stands with the main one
// What every payment leaves behind: one row per payment, its fee, and the totals counted at the end of a shift.
const {
  FEE_METHODS, paymentMethods, paymentNames, validMethods, findPaymentMethod, changePaymentMethod, hasPayments,
} = require('./backend/payments/payment-records')({
  db, messageText, addCol, tx, DEFAULT_SETTINGS,
});
// ⏱ shifts named by the time of day (Settings → Sales → Shifts): 'morning' | 'night'; '' = named after the cashier who started it
addCol('shifts', 'label', "TEXT NOT NULL DEFAULT ''");
addCol('shifts', 'numbers_restart', 'INTEGER NOT NULL DEFAULT 0'); // 🔢 1 = order numbers start again from 1 with this shift (Settings → Sales → Shifts: once all the shifts are over)
addCol('shifts', 'orders_before', 'INTEGER'); // the last order id when this shift opened: where its round of numbers starts
addCol('shifts', 'moved_tables', "TEXT NOT NULL DEFAULT ''"); // 🍽 JSON [{ name, orders, total }]: unpaid tables handed on to the next shift when this one ended
// Which bundle this PC has, and what each bundle opens.
const thisMachine = () => (MAIN && process.env.KUR_MACHINE) || require('./license.js').machineId(); // the main copy carries on under the lounge PC's sign-in
const { readPlan, currentPlan, planAllows, PLAN_NAME, planLocked, MAX_SETTINGS, readPlanAgain } = require('./backend/runtime/plans')(thisMachine);

function hasFinancialRecords() {
  return !!db.prepare(`SELECT EXISTS(SELECT 1 FROM items) OR EXISTS(SELECT 1 FROM orders)
    OR EXISTS(SELECT 1 FROM expenses) OR EXISTS(SELECT 1 FROM purchases) OR EXISTS(SELECT 1 FROM ingredients WHERE cost != 0)
    OR EXISTS(SELECT 1 FROM shifts WHERE opening_cash != 0 OR counted_cash IS NOT NULL OR counted_online IS NOT NULL)
    OR EXISTS(SELECT 1 FROM shift_moves) OR EXISTS(SELECT 1 FROM money_checks)
    OR EXISTS(SELECT 1 FROM payroll_items) OR EXISTS(SELECT 1 FROM payroll_runs)
    OR EXISTS(SELECT 1 FROM payroll_profiles WHERE rate != 0 OR allowance != 0 OR insurance != 0) AS locked`).get().locked;
}
// Slips go to the lounge PC's receipt printer when the till is used from ANOTHER device: Remote System Control (it reaches this PC as 127.0.0.1
// with its marker) or a tablet / phone / laptop on the lounge Wi-Fi (or Tailscale). The crft Play window on this PC prints by itself, as always.
const viaTillPrinter = req => (!isLoopback(req.socket.remoteAddress) || req.headers['x-crft-remote-link'] === '1') && (!MAIN || sync.printerOn()); // the main copy: only while the lounge PC is on
function clientSettings(req) {
  const settings = getSettings();
  settings.has_shift_payments = !!db.prepare("SELECT 1 FROM order_payments WHERE method='shift' AND (amount>0 OR tip>0) LIMIT 1").get();
  for (const m of settings.payment_methods) m.used = hasPayments(m.id);
  delete settings.remote_link; // Older databases may still contain the former desktop switch.
  settings.remote_printer = viaTillPrinter(req);
  settings.shifts = shiftList(); // ⏱ the named shifts, ready to use
  settings.currency_locked = hasFinancialRecords();
  settings.tabs_owing = !!db.prepare(`SELECT 1 FROM orders o WHERE ${OPEN_TAB} LIMIT 1`).get(); // switched off, the Tabs screen stays until everyone has paid
  settings.choose_currency = !settings.currency_locked && !db.prepare("SELECT 1 FROM settings WHERE key = 'currency'").get();
  return settings;
}
function getSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) if (r.key !== 'tab_prices' && r.key !== 'wa_config' && r.key !== 'daily_summary_sent' && r.key !== 'old_play' && !r.key.startsWith('money_') && !r.key.startsWith('backup_') && !r.key.startsWith('manager_')) s[r.key] = r.value; // wa_config holds the Telegram bot token, money_* the owner's balances, backup_* where the backups are copied: never sent to cashiers
  delete s.kitchen_cancel_on; // Ignore the retired preference in older databases.
  s.currency = shopCurrency;
  s.payment_methods = paymentMethods();
  const other = s.payment_methods.find(m => m.id === 'other');
  if (other && !other.active && findPaymentMethod(other.name) !== 'other') other.legacy = true;
  if (!planAllows('max')) for (const k of MAX_SETTINGS) s[k] = '0'; // not in this bundle: read as off everywhere (phone page, online menu, home link)
  if (!planAllows('pro')) delete s.ask_customer_info;
  return s;
}

// ---------- first-run seed ----------
function seed() {
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c === 0) {
    const salt = crypto.randomBytes(8).toString('hex');
    db.prepare('INSERT INTO users(name, role, pin_hash, salt, must_change_pin) VALUES (?,?,?,?,0)').run('Owner', 'owner', hashPin('1234', salt), salt);
    // a new lounge: rooms and tables on, Arabic, no cashier questions. KUR_PLAIN = the shared lounge tests, which start from the till's own defaults.
    if (!process.env.KUR_PLAIN) for (const [k, v] of Object.entries({ business_type: 'lounge', cafe_name: 'My lounge', language: 'ar', tables_on: '1', tabs_on: '1', counter_type: 'takeaway', staff_drinks_on: '1' }))
      db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?,?)').run(k, v);
  }
  // a new install starts EMPTY (only the Manager account): no sample menu, stock or sales — the lounge adds its own
}
// Upgrades of old stock data. Each runs once, when crft Play starts.
require('./backend/database/stock-upgrades')({
  db, tx, q4,
});
// nobody is forced to change their password any more (it used to be asked again at every start for anyone using 1234): clear any leftover flag
db.prepare('UPDATE users SET must_change_pin = 0 WHERE must_change_pin != 0').run();
seed();

// ---------- live updates (SSE) ----------
const sseClients = new Set();
function broadcast(type, data = {}) {
  if (MAIN) sync?.said(type, data); // the tills tell their own screens
  tellScreens(type, data);
}
function tellScreens(type, data = {}) { // only the ones open here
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
// moving on both sales and purchases, even when recipe tracking is limited.
const isTracked = g => {
  const m = stockMode();
  return m === 'all' || (m === 'key' && !!g?.key_item) ||
    (!!g?.product_id && !!db.prepare("SELECT 1 FROM items WHERE id=? AND barcode<>''").get(g.product_id));
};
const isStocked = g => isTracked(g) && !(g?.is_prepared && g?.on_demand);
db.function('kur_stocked', { deterministic: false }, (key, prep, od, product_id) => isStocked({ product_id, key_item: key, is_prepared: prep, on_demand: od }) ? 1 : 0);
const STOCKED_SQL = (a = 'g') => `kur_stocked(${a}.key_item, ${a}.is_prepared, ${a}.on_demand, ${a}.product_id)`;
// Dated purchases are a subset of tracked stock. Undated units are consumed last.
db.exec(`CREATE TABLE IF NOT EXISTS stock_lots (
 id INTEGER PRIMARY KEY, ingredient_id INTEGER NOT NULL REFERENCES ingredients(id),
 expires TEXT NOT NULL, received REAL NOT NULL, remaining REAL NOT NULL, purchase_id INTEGER);
 CREATE INDEX IF NOT EXISTS idx_ingredient_product ON ingredients(product_id);
 CREATE INDEX IF NOT EXISTS lot_stock ON stock_lots(ingredient_id,expires) WHERE remaining>0;
 CREATE TABLE IF NOT EXISTS lot_sales (
 order_id INTEGER NOT NULL, lot_id INTEGER NOT NULL REFERENCES stock_lots(id), qty REAL NOT NULL, PRIMARY KEY(order_id,lot_id));`);
const { realUses, useCost, moveStock, applyAverageCost, stockWarnings, addItems, restoreStock, returnLine, wasteReturned, checkExpiry } = require('./backend/inventory/ledger')({
  db, q4, HttpError, messageText, isTracked, stockAlert, isStocked, roundMoney,
  resolveItemLines: (order, lines, id) => resolveItemLines(order, lines, id),
});
function recalc(id) {
  db.prepare('UPDATE orders SET staff_sale = EXISTS(SELECT 1 FROM order_items WHERE order_id = orders.id AND staff = 1) WHERE id = ?').run(id);
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  const sub = roundMoney(db.prepare('SELECT COALESCE(SUM(unit_price * qty), 0) s FROM order_items WHERE order_id = ?').get(id).s);
  const typed = o.discount_type === 'percent' ? sub * Math.min(o.discount_value, 100) / 100 : Math.min(o.discount_value, sub);
  const promo = offers.promotion(o, roundMoney(typed)); // 🏷 the menu's offers, when they take off more than a typed discount
  const disc = roundMoney(Math.max(0, promo || typed));
  const service = roundMoney((sub - disc) * (o.service_rate || 0) / 100); // 🍽 the order's service charge, on what is left after the discount
  // the tax the order was made with (an order from before this was kept takes today's setting); prices that already include it have it taken out
  const rate = o.tax_rate ?? num(getSettings().tax_rate), incl = o.tax_rate == null ? getSettings().tax_inclusive === '1' : !!o.tax_incl, base = sub - disc + service;
  const tax = roundMoney(incl ? base * rate / (100 + rate) : base * rate / 100);
  db.prepare('UPDATE orders SET subtotal = ?, discount = ?, service = ?, tax = ?, total = ?, tax_rate = ?, tax_incl = ? WHERE id = ?')
    .run(sub, disc, service, tax, roundMoney(incl ? base : base + tax), rate, incl ? 1 : 0, id);
}

function enforceDiscountCap(id, role) { // cashiers have a limit on discounts; anything bigger needs the manager (checked when an order is made AND when it is edited)
  if (role === 'admin') return;
  const row = db.prepare('SELECT subtotal-promo_saving subtotal, discount-promo_saving discount FROM orders WHERE id = ?').get(id), cap = Math.min(100, Math.max(0, num(getSettings().max_discount, 20)));
  if (row.discount > row.subtotal * cap / 100 + 0.5 / 10 ** currencyDigits()) throw new HttpError(400, messageText`A discount above ${cap}% needs the owner (or a manager allowed to give big discounts)`);
  const capEgp = getSettings().max_discount_egp === '' ? null : num(getSettings().max_discount_egp, NaN);
  if (capEgp !== null && Number.isFinite(capEgp) && row.discount > capEgp + 0.5 / 10 ** currencyDigits()) throw new HttpError(400, messageText`A discount above ${shopCurrency} ${capEgp} needs the owner (or a manager allowed to give big discounts)`);
}
function orderServiceRate(type) {
  return type === 'dine_in' ? Math.min(30, Math.max(0, num(getSettings().service_charge))) : 0;
}
// ---------- routing ----------
const routes = [];
// auth: 'public' | true (any signed-in user) | [roles]  (admin is always allowed)
function route(method, pattern, auth, handler) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:([a-z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, auth, handler });
}

// --- public (customer-facing + login) ---
route('GET', '/api/public/info', 'public', () => {
  const s = getSettings();
  return { name: s.cafe_name, currency: s.currency };
});
const { buildMenuQuery, createCatalog } = require('./backend/menu/catalog');
const menuQuery = buildMenuQuery(STOCKED_SQL);

// --- auth ---
const { listStaff, listEmployees, createEmployee, updateEmployee } = require('./backend/operations/employees')({
  db, tx, messageText, hashPin, savePay, syncStaffTabs,
  // These shared authentication helpers are initialized later, before requests are served.
  customRole: id => customRole(id), roleTitle: name => roleTitle(name), validPin: pin => validPin(pin),
});
route('GET', '/api/staff', 'public', listStaff);
const failures = new Map();
const pinMatches = (u, pin) => crypto.timingSafeEqual(Buffer.from(hashPin(str(pin, 40), u.salt)), Buffer.from(u.pin_hash));
function recordPasswordFailure(uid, previous) {
  const now = Date.now();
  failures.set(uid, { count: (previous && now < previous.until ? previous.count : 0) + 1, until: now + 60000 });
}
const logLogin = (uid, name, action, success, reason = '', shiftId = null) => { try { db.prepare('INSERT INTO login_log(user_id, user_name, action, success, reason, shift_id) VALUES (?,?,?,?,?,?)').run(uid ?? null, name || '', action, success ? 1 : 0, reason, shiftId); db.prepare('DELETE FROM login_log WHERE id <= (SELECT MAX(id) FROM login_log) - 2000').run(); } catch (e) { logError('login log', e); } };
route('POST', '/api/login', 'public', ({ body, job }) => {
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
  const waiting = u.role === 'waiter' || job === 'waiter'; // an attendant's device: a cashier who signs in there serves rooms too, and starts no shift
  if (waiting && !waitersOn()) { logLogin(uid, who, 'login', false, 'Attendant tablets are switched off'); throw new HttpError(403, messageText('Attendants can’t sign in: the owner has not switched on attendants with tablets (Settings → Sales → Service)')); }
  const arrival = (u.role === 'cashier' || u.role === 'waiter') ? clockIn(u.id) : null;
  if (arrival) broadcast('attendance'); // arriving at the till (or picking up a tablet) = arriving at work (signing out does not clock out)
  // A manager signs in to MANAGE, not to sell: no shift is opened or joined. A cashier starts a shift (always with 0 in the drawer) — or, when one is
  // already open (theirs or another cashier's), JOINS it: there is one till and one drawer, so they sell on that shift, each sale under their own name.
  let shift_started = false, joined = null;
  if (u.role === 'cashier' && !waiting) {
    const open = currentShift();
    if (open && open.user_id !== u.id) { const lab = db.prepare('SELECT label FROM shifts WHERE id = ?').get(open.id)?.label; joined = db.prepare('SELECT name FROM users WHERE id = ?').get(open.user_id)?.name || 'another cashier'; waNotify('important', lab ? `👥 ${u.name} دخل على ${shiftLabelAr(lab)} #${open.id} — ${waWhen()}` : `👥 ${u.name} دخل على وردية #${open.id} (وردية ${joined}) — ${waWhen()}`); }
    if (!open) { const label = newShiftLabel(), sid = Number(db.prepare(`INSERT INTO shifts(user_id, opening_cash, label, numbers_restart, orders_before) VALUES (?, 0, ?, ?, ${ORDERS_BEFORE})`).run(u.id, label, restartsNumbers(label)).lastInsertRowid); shift_started = true; waNotify('important', label ? `▶️ بدأت ${shiftLabelAr(label)} #${sid} — فتحها ${u.name}\nالبداية: ${waWhen()}` : `▶️ بدأت الوردية #${sid} — ${u.name}\nالبداية: ${waWhen()}`); }
  }
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions(token, user_id) VALUES (?,?)').run(token, u.id);
  logLogin(u.id, u.name, 'login', true, shift_started ? 'Started a new shift' : joined ? `Joined ${joined}'s shift` : '', u.role === 'cashier' && !waiting ? currentShift()?.id ?? null : null);
  return { token, shift_started, late_minutes: arrival?.late_minutes || 0, user: onDevice(job, asSessionUser({ id: u.id, name: u.name, role: u.role, must_change_pin: u.must_change_pin, custom_role_id: u.custom_role_id })) };
});
// everything the sign-in screen needs: who can sign in, and whose shift is open (so whoever is at the till knows what signing in will do)
route('GET', '/api/login-info', 'public', ({ job }) => {
  if (job === 'kitchen') return { language: getSettings().language, job }; // the buffet's screen: nobody signs in on it
  const open = currentShift();
  return { language: getSettings().language, job: job || '', ...(MAIN ? { crft: true } : {}), staff: db.prepare(`SELECT id, name, role FROM users WHERE active = 1 AND role != 'staff' ORDER BY name`).all().filter(u => u.role !== 'waiter' || waitersOn()), // employees only clock in / out; waiters only while tablets are switched on
    open_shift: open ? (r => r && { ...r, shift_name: shiftLabelText(r.label) })(db.prepare(`SELECT s.id, s.opened_at, s.label, u.name AS owner_name FROM shifts s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(open.id)) : null };
});
// 🔗 the linked devices, and what each one is for (cashier, attendant or buffet screen)
const devices = require('./backend/runtime/devices')({
  db, route, str, HttpError, messageText, main: MAIN, asSessionUser, broadcast,
  isLoopback: ip => isLoopback(ip), remote: () => REMOTE, waitersOn: () => waitersOn(), waNotify: (...a) => waNotify(...a), waWhen: () => waWhen(),
});
const { fromNetwork, linkedDevice, deviceOf, as: onDevice, canLinkHere, requireMainPC, free: DEVICE_FREE } = devices;
route('POST', '/api/logout', true,({ token, user }) => { db.prepare('DELETE FROM sessions WHERE token = ?').run(token); logLogin(user?.id, user?.name, 'logout', true, '', user?.role === 'cashier' ? currentShift()?.id ?? null : null); return { ok: true }; });
route('GET', '/api/login-log', [], () => db.prepare('SELECT created_at, user_name, action, success, reason, shift_id FROM login_log ORDER BY id DESC LIMIT 150').all());
route('GET', '/api/me', true, ({ user, req, query }) => ({ user, device: (d => d && { job: d.job })(deviceOf(req, query)), settings: clientSettings(req), plan: currentPlan(), alerts: can(user, 'settings') && !TWIN ? dataAlerts() : [], twin: TWIN, cloud_ask: !MAIN && !away() && cloudService.ask(user), till: sync ? sync.status() : { on: false }, till_notes: user.owner ? mainCopy.notes() : [] }));
// problems with the safety of the data, told to a manager as they sign in (otherwise they only show in Settings, where nobody looks every day)
function dataAlerts() {
  const out = [];
  try {
    if (dbIntegrity !== 'ok') out.push('The database check found a problem — open Settings → Data & backup and restore the latest backup.');
    const last = fs.readdirSync(BACKUP_DIR).filter(isDailyBackup).map(f => fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs).sort((a, b) => b - a)[0];
    if (!last || Date.now() - last > 3 * 3600e3) out.push('crft Play has not been able to back up your data for a while — open Settings → Data & backup and press “Back up now”.');
    const c = copyDir() && copyLast();
    if (c && !c.ok) out.push(`The backup could not be copied to your second place: ${c.error} — see Settings → Data & backup.`);
    // the phone menu and tracking used to run on the lounge Wi-Fi; they are on crft.live now, under the online menu's address
    const st = getSettings();
    if ((st.qr_menu === '1' || st.qr_tracking === '1') && !phone?.guestBase()) out.push('The phone menu, phone orders and order tracking now work through crft.live, on any mobile data — turn on Settings → Online menu and print its QR (the old lounge Wi-Fi QR no longer opens).');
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
  setOwnerPassword(owner, password, 'Owner password reset through the linked crft account');
  return true;
}
// an owner's password, asked by the crft server before it links a new device (5 wrong tries, then a minute's wait, as at sign-in)
function checkOwner(password) {
  const owners = db.prepare("SELECT * FROM users WHERE role='owner' AND active=1").all(), now = Date.now();
  if (owners.some(u => (f => f && f.count >= 5 && now < f.until)(failures.get(u.id)))) return { ok: false, wait: true };
  const who = owners.find(u => pinMatches(u, password));
  if (!who) { for (const u of owners) recordPasswordFailure(u.id, failures.get(u.id)); logLogin(null, '', 'login', false, 'Wrong password'); }
  return { ok: !!who };
}
function setOwnerPassword(owner, password, why) {
  const salt = crypto.randomBytes(16).toString('hex'), hash = hashPin(password, salt);
  tx(() => {
    db.prepare('UPDATE users SET pin_hash=?, salt=?, must_change_pin=0 WHERE id=?').run(hash, salt, owner.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(owner.id);
  });
  failures.delete(owner.id);
  logLogin(owner.id, owner.name, 'recovery', true, why);
}

// Every signed-in person can change their own password (4–40 characters, letters/numbers/anything). Other sessions of the user are signed out.
route('POST', '/api/me/pin', true, ({ body, user, token }) => {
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
// Saving the Settings screens.
require('./backend/operations/settings-update')({
  route, requireMainPC, ownerOnly: (...a) => ownerOnly(...a), messageText, can: (...a) => can(...a), PERM_LABEL: () => PERM_LABEL, tx, db,
  getSettings, lounge: () => lounge, planAllows, expenseBook: () => expenseBook, changePaymentMethod, paymentMethods, displaySettings,
  setShopCurrency: value => { shopCurrency = value; }, shopCurrency: () => shopCurrency, hasFinancialRecords, hasPayments,
  onlineMenu: () => onlineMenu, qrDataUri: (...a) => qrDataUri(...a), operationalSettings, VAT_NO, broadcast,
  buffetRole: (...a) => buffetRole(...a), saveTabRules: (...a) => saveTabRules(...a), tabRules: (...a) => tabRules(...a), clientSettings,
});

// --- users ---
route('GET', '/api/users', [], listEmployees);
// Who can do what: the owner, managers, cashiers, attendants and the roles the owner makes.
const {
  PERM_LABEL, managerPerms, buffetRole, boardOn, roleTitle, customRole, permsOf, can, able, needAbility, needBoard, checkAbility,
  checkDiscount, blindShift, ownerOnly, managerDiscount, checkArea, cashierMay,
} = require('./backend/operations/roles')({
  db, addCol, getSettings, messageText, tabRules: (...a) => tabRules(...a), route, broadcast, tx,
  saveTabRules: (...a) => saveTabRules(...a),
});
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
  itemBarcode, itemBarcodes, itemDisplayName, price_, staffPrice_,
  parseOptions, parseSizes, itemSizes, saveItemPhoto, itemPhoto,
} = require('./backend/menu/products')({ db, getSettings, messageText, roundMoney, q4 });

const { menuData, addCategory, editCategory, deleteCategory, duplicateItem } = createCatalog({
  db, tx, broadcast, getSettings, messageText, menuQuery, useCost, itemSizes,
});

route('GET', '/api/menu', true, ({ query, user }) =>
  ({ ...menuData(query.all === '1' && user.role === 'admin'), ...(getSettings().offers_on === '1' ? { offers: offers.live() } : {}) }));

// how much of one recipe line a size uses (size null = the item has no sizes: the recipe as written)
const sizeQty = (r, size) => q4(size?.recipe?.[r.ingredient_id] != null ? size.recipe[r.ingredient_id] : r.qty * (size?.factor || 1));
const {
  recipeBook, recipeSheet, listIngredients, ingredientCategories, ingredientLedger,
  ing, activeIng, usedInRecipes,
} = require('./backend/menu/recipe-queries')({
  db, messageText, itemSizes, sizeQty, planAllows, roundMoney, q4, isTracked, isStocked, useCost,
});

route('GET', '/api/recipe-book', ['cashier'], recipeBook);
route('POST', '/api/categories', [], addCategory);
route('PUT', '/api/categories/:id', [], editCategory);
route('DELETE', '/api/categories/:id', [], deleteCategory);
const sizeUses = (rows, size) => rows.map(r => ({ ...r, qty: sizeQty(r, size) })).filter(r => r.qty > 0);
route('PUT', '/api/items/:id/recipe', [], ctx => setProductRecipe(ctx));
route('PUT', '/api/items/:id/ready', [], ctx => setReadyStock(ctx));
// 🛒 an item's barcode (cans and snacks scanned at the till): letters, digits and dashes; several items may share a code
addCol('items', 'barcode', "TEXT NOT NULL DEFAULT ''");
addCol('items', 'more_barcodes', "TEXT NOT NULL DEFAULT '[]'"); // the same product under other barcodes (a new packet design, another supplier): one price, one stock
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
const {
  expiringLots, trackingOverview, purchaseHistory, wasteItems, countHistory,
  movementHistory, stockTrace, driftRows, stockDifferences, inventoryDashboard,
} = require('./backend/operations/inventory-queries')({
  db, roundMoney, stockMode, isStocked, q4, inDays,
  range: query => range(query), // report helpers are initialized later
});
route('GET', '/api/inventory/expiry', [], expiringLots);
const { previousPrice, rises: priceRises, affected: itemsAffected } = require('./backend/inventory/price-changes')({ db, roundMoney, useCost, itemSizes, sizeQty });
// the pages of the Inventory screen: the figures on top, what to buy, deliveries, prices, what the counts found and what was wasted
const inventoryPages = require('./backend/operations/inventory-pages')({ db, roundMoney, q4, inDays, isStocked, previousPrice });
route('GET', '/api/inventory/overview', [], inventoryPages.overview);
route('GET', '/api/inventory/to-buy', [], ctx => inventoryPages.toBuy(ctx));
route('GET', '/api/inventory/deliveries', [], ctx => inventoryPages.deliveries(ctx));
route('GET', '/api/inventory/prices', [], inventoryPages.prices);
route('GET', '/api/inventory/counted', [], ctx => inventoryPages.counted(ctx));
route('GET', '/api/inventory/wasted', [], ctx => inventoryPages.wasted(ctx));
route('GET', '/api/items/:id/photo', [], itemPhoto);
route('POST', '/api/items', [], ({ body, user }) => {
  const id = tx(()=>createProduct(body,user));
  broadcast('menu'); return {id};
});
// Adding, changing and deleting items on the menu.
const { createProduct } = require('./backend/menu/item-editor')({
  itemBarcodes, itemDisplayName, getSettings, messageText, parseSizes, db, price_, parseOptions, saveItemPhoto, staffPrice_,
  saveReadyStock: (...a) => saveReadyStock(...a), isTracked, planAllows, saveRecipe: (...a) => saveRecipe(...a), route, recipeSheet,
  duplicateItem, tx, itemSizes, roundMoney, broadcast,
});
// Menu from an Excel sheet: a check first, then the same file saved.
require('./backend/menu/sheet-import')({
  messageText, planAllows, roundMoney, db, q4, itemSizes, tx, broadcast, route, getSettings, itemBarcode, checkExpiry, createProduct,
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
// Where the money for a purchase or an expense came from: 'cash' (the safe / the owner's pocket), 'bank' (transfer, card, wallet) or 'drawer' — cash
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
// a delivery typed wrong, or that never came: corrected or taken out as if it had been right from the start (backend/inventory/delivery-fixes.js)
route('GET', '/api/purchases/:id', [], ctx => deliveryDetails(ctx));
route('PUT', '/api/purchases/:id', [], ctx => correctDelivery(ctx));
route('POST', '/api/purchases/:id/remove', [], ctx => removeDelivery(ctx));
// what is owed to suppliers (deliveries received on account and not paid yet), grouped by supplier, and the last payments to them
route('GET', '/api/payables', [], () => ({ ...supplierBalances(), payments: supplierPayments() }));
route('POST', '/api/payables/pay', [], ctx => paySuppliers(ctx));
route('POST', '/api/payables/undo', [], ctx => undoSupplierPayment(ctx));
// the suppliers' accounts: a delivery names one of them (backend/finance/suppliers.js)
route('GET', '/api/suppliers', [], () => suppliers.list());
route('GET', '/api/suppliers/:id', [], ctx => suppliers.account(ctx));
route('POST', '/api/suppliers', [], ctx => suppliers.create(ctx));
route('PUT', '/api/suppliers/:id', [], ctx => suppliers.edit(ctx));
route('DELETE', '/api/suppliers/:id', [], ctx => suppliers.remove(ctx));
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
// Table service (Settings → Sales → Tables): each round a table orders is its own order (its own number and buffet ticket), sent unpaid with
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
  phone: { trackUrl: order => phone?.trackUrl(order), trackQr: url => phone.trackQr(url) },
});
const { waitersOn, listTables, tableDetails } = require('./backend/table-queries')({
  db, getSettings, messageText, roundMoney, OPEN_TABLE, OWED, orderFull,
  billRev: id => billRev(id), // table bills are wired after the order modules, before requests are served
});

const { createTable, createTables, updateTable, removeTable, sameTableName } = require('./backend/operations/tables')({
  db, tx, broadcast, messageText, OPEN_TABLE,
});

route('GET', '/api/tables', true, listTables);
route('GET', '/api/tables/:id', ['cashier', 'waiter'], ctx => ({ ...tableDetails(ctx), room: lounge.roomOf(Number(ctx.params.id)) }));
route('POST', '/api/tables', [], createTable);
route('POST', '/api/tables/bulk', [], createTables);
route('PUT', '/api/tables/:id', [], updateTable);
route('DELETE', '/api/tables/:id', [], removeTable);
route('POST', '/api/tables/:id/move', ['cashier', 'waiter'], ctx => moveTableOrders(ctx));
route('POST', '/api/orders/:id/split', ['cashier'], ctx => splitOrder(ctx));
// the table pays: its open orders (all, or the ones ticked) in one payment. Each order is paid like any other, so shifts, reports and stock follow by themselves.
route('POST', '/api/tables/:id/pay', ['cashier'], ctx => payTable(ctx));
// --- customers ---
const customerForSale = require('./backend/customers')({ db, route, messageText, getSettings, can, able, planAllows });

// --- orders ---
function selectedMethod(query) {
  if (!query.method) return '';
  if (!['shift','cash','payroll',...FEE_METHODS,...paymentMethods().map(m=>m.id)].includes(query.method))
    throw new HttpError(400, messageText('Choose a payment method'));
  return query.method;
}
route('GET', '/api/orders/summary', ['cashier', 'waiter'], orderSummary);
route('GET', '/api/orders', ['cashier', 'waiter'], listOrders);
route('GET', '/api/kitchen', true, kitchenOrders);
route('GET', '/api/orders/:id', ['cashier'], getOrder);
const {startRemotePrinting, scheduleRemotePrint, queueOrderSlips, queueNewOrder, queueChangeSlips, printEditedOrder, kitchenNotice} =
  require('./order-printing')({
    db, addCol, route, tx, orderFull, getSettings, viaTillPrinter, broadcast, HttpError, messageText, logError, needBoard,
    printSlip: (document, options) => global.kurPrintOrderSlip(document, options),
  });

module.exports = { bindRecoveryAccount, boundToAccount, resetVerifiedOwner, startRemotePrinting };

route('POST', '/api/orders', ['cashier', 'waiter'], ctx => placeOrder(ctx));
/* ☕ Made orders are locked. The buffet taps ☕ Start on the 🔔 Orders board (orders.prep leaves 'waiting'); from then on the drinks exist, so:
   adding to the order is still fine, but taking anything off it (or cancelling it) needs the owner or a manager allowed to refund — their own
   password when a cashier asks — and what was taken off is waste (it was made), not stock coming back. A waiter edits only their own orders, and only
   while they are still waiting. A lounge that doesn't use the board never starts an order, so nothing changes for it. */
const orderStarted = o => !!o && !!o.prep && o.prep !== 'waiting';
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
// paying an order made earlier (an online order, paid when it is handed over): its buffet ticket printed when it was made, so only the receipt now
route('POST', '/api/orders/:id/pay', ['cashier'], ctx => collectOrder(ctx));
const { collectOrder, payOrder, paidSoFar, owedOn, notBelowPaid, payParts } = require('./backend/payments/collection')({
  db, tx, messageText, getSettings, roundMoney, validMethods, requireOwnShift, editableOrder, orderFull,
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
  accountBalances, accountHistory, expenseHistory, supplierBalances, supplierPayments, moneyOffset, moneyFlows, moneyPosition,
} = require('./backend/reports/balances')({
  db, roundMoney, inDays, OWED, OPEN_TAB, accountRow,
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

// --- Your money: how much CASH and how much BANK / online money there is, worked out from everything recorded in crft Play ---
// Cash   = cash sales + cash put in the drawer − cash taken out − expenses paid in cash ± counted shortages/overs.
// Bank   = card + online sales − expenses paid by bank.
// crft Play can't know what you had before you started using it, so the owner can "correct" either figure with what they really counted; the difference is kept as a fixed adjustment.
db.exec(`CREATE TABLE IF NOT EXISTS money_checks (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), kind TEXT NOT NULL, counted REAL NOT NULL, computed REAL NOT NULL, user_id INTEGER)`);
route('GET', '/api/money', [], () => moneyPosition());
route('POST', '/api/money/check', [], ctx => reconcileBalances(ctx));

// --- reports ---
const { range, addDays, dayDiff, staffTaken, activityFor } = require('./backend/reports/activity')({
  db, inDays, currencyDigits, roundMoney,
});

route('GET', '/api/reports/overview', [], ({ query }) => reportOverview(...range(query)));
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
  if (!global.kurPdf) throw new HttpError(400, messageText('Only the crft Play app on the lounge computer can make PDFs'));
  const page = a4Page(body);
  return { raw: { type: 'application/pdf', data: await global.kurPdf(page.html), filename: page.name } };
});
route('POST', '/api/reports/telegram', [], async ({ body }) => {
  const cfg = waConfig();
  if (!waReady(cfg)) throw new HttpError(400, messageText('Telegram is not set up — add the bot in Settings → Telegram'));
  if (!global.kurPdf) throw new HttpError(400, messageText('Only the crft Play app on the lounge computer can make PDFs'));
  await tgSendDoc(cfg, { ...a4Page(body), caption: str(body.caption, 900) });
  return { ok: true };
});
// What one person sold in the chosen dates (the same person as the Cashiers table: who took the payment): each item with how many and how much,
// and their orders one by one. id = 0 → orders with no cashier recorded.
route('GET', '/api/reports/person', [], ctx => cashierSales(ctx));

// ---------- HTTP server ----------
const { send, handleApi, serveStatic, execute, readBody } = require('./backend/runtime/http')({
  routes, userFromToken, fromNetwork, DEVICE_FREE, linkedDevice, deviceOf, onDevice, HttpError, messageText, sseClients,
  planLocked, PLAN_NAME, checkArea, checkAbility, cashierMay, getSettings, path, PUBLIC_DIR, fs,
  twin: TWIN ? twinKit.twin({ db, journalFile: process.env.KUR_TWIN_JOURNAL || path.join(DATA_DIR, 'twin-journal.db'), base: process.env.KUR_TWIN_BASE }) : { run: (...a) => sync.run(...a), blocked: () => false },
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
  if (u.role === 'admin') return { ...u, owner: false, perms: permsOf(u), title: cr ? roleTitle(cr.name) : 'manager' };
  return { ...u, owner: false, perms: permsOf(u), title: cr ? roleTitle(cr.name) : u.role === 'staff' ? 'employee' : u.role === 'waiter' ? 'attendant' : u.role }; // 'waiter' keeps its own role: it passes no ['cashier'] check, only the few routes that name it
}

// Only pages that reached crft Play as "localhost" / 127.0.0.1 are answered. A web page open in a browser on this PC could otherwise point its own
// domain name at 127.0.0.1 ("DNS rebinding") and talk to crft Play — read the staff list, try passwords.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
// Remote access (Settings → "Let other computers open crft Play", or KUR_LAN=1) — e.g. an owner opening crft Play from home through Tailscale. crft Play then also
// listens on the network, but only answers addresses that can't come straight from the internet: this PC, the lounge Wi-Fi (private ranges) and
// Tailscale (100.64.0.0/10 and fd7a:115c:a1e0::/48 — the private link between the lounge PC and the owner's laptop). The address typed must be a
// plain IP, this PC's name or a Tailscale name (*.ts.net), so a web page's own domain name can never be pointed at crft Play. Read when crft Play starts.
const REMOTE = !TWIN && !MAIN && (process.env.KUR_LAN === '1' || db.prepare(`SELECT value FROM settings WHERE key = 'remote_access'`).get()?.value === '1');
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
    // a customer's phone page from crft.live/m/<lounge>/… : remote-link.js marks it (x-crft-guest) and sends nothing else this way
    if (url.pathname === '/guest' || url.pathname.startsWith('/guest/')) {
      if (!req.headers['x-crft-guest'] || !isLoopback(req.socket.remoteAddress) || !phone) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
      return await phone.guestHandler(req, res, url.pathname.slice(6) || '/', url.searchParams);
    }
    if (MAIN && url.pathname.startsWith('/till/')) return await sync.handle(req, res, url, readBody);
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
  console.log(`  On this computer:  http://localhost:${PORT}${REMOTE ? '   (remote access on: lounge Wi-Fi and Tailscale can open it too)' : ''}\n`);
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
const reporting = require('./backend/reports/breakdown')({db, inDays, roundMoney, q4});
const { resolveItemLines } = require('./backend/orders/item-lines')({
  db, messageText, itemSizes, sizeUses, realUses, getSettings, isStocked, q4,
});
require('./staff-drinks')({ db, addCol, route, tx, can, needAbility, HttpError, messageText, itemSizes,
  resolveItemLines, moveStock, requireOwnShift, addDays, broadcast, getSettings, nextOrderNumber, orderFull, queueOrderSlips,
  notify: (drink, left, number) => waNotify('important', `☕ مشروبات مجانية للموظفين #${String(number).padStart(3, '0')}\n${drink.employee} · ${drink.qty} × ${drink.drink}\nالمتبقي ${left} · التكلفة ${arMoney(drink.cost)}\nسجّلها ${drink.cashier} · وردية #${drink.shift_id} · ${waWhen()}`) });
const offers = require('./backend/menu/offers')({ db, addCol, route, can, getSettings, HttpError, messageText, str, roundMoney, broadcast });
const playtime = require('./backend/reports/playtime')({ db, inDays, roundMoney }); // 🎮 the rooms in the reports
// Construct report readers after their providers. Route callbacks above resolve them on request.
const { saleCosts, reportTotals, reportOverview } = require('./backend/reports/profit')({
  db, roundMoney, currencyDigits, FEE_METHODS, inDays, OPEN_TAB, OWED,
  addDays, dayDiff, staffTaken, activityFor, moneyPosition, moneyFlows, expenseBook, reporting, playtime,
});
require('./backend/reports/dashboard')({
  db, route, ownerOnly, can, range, reportTotals, reporting, playtime, addDays, dayDiff, getSettings,
  STOCKED_SQL, itemSizes, sizeUses, realUses, roundMoney, HttpError, messageText,
});
const { paymentSummary, salesLines, salesExport, cashierSales } = require('./backend/reports/sales')({
  db, inDays, range, reporting, reportOverview, roundMoney, selectedMethod, messageText, FEE_METHODS, paymentNames, getSettings,
});
phone = require('./phone.js')({ currencyDigits, db, route, getSettings, HttpError, str, roundMoney, addCol, broadcast, orderFull, currentShift, logError, menuQuery, needBoard, boardOn, offers, booking: () => bookings.guestPages });

/* ---------- 🌐 the online menu: crft.live/m/<name> ----------
   The same menu as the 📋 phone menu (phone.publicMenu: what's on the menu, today's prices, sold out), but on the internet, so customers
   open it on mobile data — no lounge Wi-Fi, no fixed address, no port. online-menu.js sends it to crft.live when it changes (checked every
   2 minutes) and takes it down when switched off. Ordering from the phone stays on the lounge Wi-Fi (phone.js): orders must reach this PC. */
const { qrDataUri } = require('./qr.js');
onlineMenu = require('./online-menu.js')({
  app: 'play',
  machineId: thisMachine, paused: away,
  key: () => fs.readFileSync(path.join(process.env.LOCALAPPDATA || os.homedir(), 'PlayStation Cyber', 'license.key'), 'utf8'), // where main.js saves it on activation
  config: () => ({ on: getSettings().online_menu === '1', slug: getSettings().online_slug }),
  photo: hash => {
    const data = phone.publicPhoto(hash);
    return data && Buffer.from(data).toString('base64');
  },
  menu: () => {
    const m = phone.publicMenu();
    return {
      name: m.cafe, currency: shopCurrency, lang: getSettings().language, logo: getSettings().receipt_logo,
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
   The owner opens remote.crft.live in any browser, signs in with this lounge's crft account and then with his own crft Play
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
  enabled: () => !TWIN && !away() && planAllows('max') && (websiteOwnerEnabled() || !!phone?.trackOn() || !!phone?.phoneOrdersOn() || !!phone?.invoiceLinkOn()),
  owner: websiteOwnerEnabled,
  log: m => logError?.(m),
});
route('GET', '/api/remote-link', [], () => remoteLink.status());

// Attendance records and each person’s clock-in rules: late, early and overtime.
const { attMinutes, canSetClock, clockTiming, attendanceDetails } = require('./backend/operations/clock-rules')({
  db, utcMs: (...a) => utcMs(...a), addCol, can, route, messageText, roundMoney, broadcast, addDays,
});
// Clock and record management use the existing shared time and payroll calculations above.
const {
  clockIn, todayMinutes, clockScreen, recordClock, attendanceReport,
  addAttendance, editAttendance, endAttendance, deleteAttendance,
} = require('./backend/operations/attendance')({
  db, messageText, broadcast, can, canSetClock, utcMs: value => utcMs(value), clockTiming, attMinutes, attendanceDetails,
  failures, recordPasswordFailure, pinMatches, waNotify, waWhen: () => waWhen(),
});
route('GET', '/api/clock', true, clockScreen);
route('POST', '/api/clock', true, recordClock);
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
// drinks already on a staff member's tab (from before this rule, or a staff member whose role changed) are taken off their pay at start-up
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
  saleCosts, reporting,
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
   Sent by the lounge's Telegram bot to the owner's chat or the owners' group (Settings → Telegram). The names below still say "wa" (from when
   these were WhatsApp alerts) — waNotify, waConfig, /api/whatsapp — but everything goes through Telegram now.
   Messages go out in the background; a failure is logged and never slows or breaks a sale. */
// The owners' messages are in Arabic (names of staff, items and suppliers stay as they were typed). Digits stay 0-9 so amounts read at a glance.
const waWhen = (d = new Date()) => d.toLocaleString('ar-u-nu-latn', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true });
const arabicCurrency = () => currencyRules.arabicLabel(shopCurrency);
const arMoney = n => roundMoney(n).toFixed(currencyDigits()) + ' ' + arabicCurrency();
const AR_WASTE = { spillage: 'انسكاب', expired: 'منتهي الصلاحية', damaged: 'تالف', preparation: 'هدر تحضير', other: 'أخرى', return: 'مرتجع' };
const AR_REMAKE = { wrong_order: 'طلب خطأ', spilled: 'انسكب / وقع', unhappy: 'العميل غير راضٍ', other: 'أخرى' };
const AR_EXPENSE = { Ingredients: 'مكونات', Rent: 'إيجار', Salaries: 'مرتبات', Utilities: 'كهرباء ومياه', Equipment: 'معدات', Maintenance: 'صيانة', Marketing: 'تسويق', Other: 'أخرى' };
const AR_METHOD = { instapay: 'InstaPay', vodafone: 'Vodafone Cash', cash: 'كاش', card: 'بطاقة', get other() { return getSettings().transfer_label; }, transfer: 'تحويل', bank: 'بنك / أونلاين', mixed: 'دفع مقسّم' };
// Owner alerts and the owners' bot go through ONE Telegram bot (made with @BotFather) to one chat: the owner's own chat or the owners' group.
// shift_pdf: the full shift report follows as a PDF when a shift closes. price_up: something was bought at a higher price than the time before.
const WA_DEFAULT = { provider: 'telegram', telegram_token: '', telegram_chat: '', low_stock: true, important: true, discounts: true, daily: true, commands: true, changes: true, shift_pdf: true, price_up: true };
const waReady = cfg => !!(cfg.telegram_token && cfg.telegram_chat) && planAllows('max'); // the Telegram bot and alerts are in Max
function waConfig() {
  let c = {}; try { c = JSON.parse(db.prepare(`SELECT value FROM settings WHERE key = 'wa_config'`).get()?.value || '{}'); } catch { /* use the defaults */ }
  return { ...WA_DEFAULT, telegram_token: c.telegram_token || '', telegram_chat: c.telegram_chat || '', low_stock: c.low_stock !== false, important: c.important !== false, discounts: c.discounts !== false, daily: c.daily !== false,
    commands: c.commands !== false, changes: c.changes !== false, shift_pdf: c.shift_pdf !== false, price_up: c.price_up !== false, provider: 'telegram' };
}
// ✈️ the Telegram bot and the owners' alerts live in telegram.js (set up just below). These stand-ins are used all over crft Play; an alert
// raised in the moment before telegram.js is ready (while crft Play starts) is kept and sent as soon as it is.
let telegram = null; const telegramWaiting = [];
function tgCall(name, args) { if (telegram) return telegram[name](...args); telegramWaiting.push([name, args]); return name === 'tgSendDoc' ? Promise.resolve({ ok: false }) : undefined; }
function waNotify(...a) { return tgCall('waNotify', a); }
function stockAlert(...a) { return tgCall('stockAlert', a); }
function tgSendDoc(...a) { return tgCall('tgSendDoc', a); }
// 🏷 a discount given, and 🌙 the summary of each day
const ownerMessages = require('./backend/operations/owner-messages')({
  db, playtime, reportTotals, arMoney, waWhen, waNotify, logError,
  sendSure: (...a) => telegram.waSendSure(...a), wants: kind => { const cfg = waConfig(); return waReady(cfg) && cfg[kind]; },
  away: () => TWIN || away(), // the main copy sends it
});
const { discountGiven } = ownerMessages;
function pdfShift(...a) { if (!telegram) throw new Error('Telegram is still starting'); return telegram.pdfShift(...a); }
const { placeOrder } = require('./backend/orders/placement')({
  customerForSale,
  db, tx, messageText, getSettings, roundMoney, nextOrderNumber, orderServiceRate,
  waitersOn, currentShift, requireOwnShift, requireTabs,
  hasStaffLines, STAFF_TAB, checkDiscount, needAbility, can, offers, addItems, recalc, enforceDiscountCap,
  autoTabDeduct, stockWarnings, orderFull, payOrder, queueNewOrder, broadcast, staffAlert, waNotify, discountGiven, arMoney, waWhen,
});
const { moveTableOrders, splitOrder } = require('./backend/orders/table-service')({
  db, tx, messageText, orderFull, broadcast, paidSoFar, nextOrderNumber,
  q4, moveStock, roundMoney, recalc,
});
const { billRev, payTable } = require('./backend/payments/table-bills')({
  db, tx, messageText, roundMoney, OPEN_TABLE, requireTabs, validMethods, payParts, payOrder, owedOn,
  orderFull, broadcast, autoTabDeduct, STAFF_TAB, waNotify, arMoney, waWhen,
});
const { approvers, checkApprover, returnSome } = require('./backend/payments/refunds')({
  db, messageText, roundMoney, managerPerms, failures, pinMatches, recordPasswordFailure, logLogin, deferAudit,
  isTaxInvoice, requireOwnShift, can, returnLine, recalc, reporting,
});
const { viewCurrentShift, openShift, addMovement, editMovement, deleteMovement, closeShift, renameShift } = require('./backend/payments/shifts')({
  db, tx, messageText, roundMoney, utcMs, getSettings, currentShift, blindShift, shiftSummary, showShiftProfit, ownShift,
  newShiftLabel, restartsNumbers, shiftList, shiftLabelAr, ORDERS_BEFORE, OPEN_TABLE, validMethods, paymentNames,
  expenseBook, broadcast, waNotify, waConfig, waReady, tgSendDoc, pdfShift, logError, arMoney, waWhen,
});
const { settleTab } = require('./backend/payments/tabs')({
  db, tx, messageText, roundMoney, accountRow, OPEN_TAB, validMethods, paymentNames, payParts, payOrder, owedOn,
  broadcast, waNotify, arMoney, waWhen, AR_METHOD,
});
const { ingredientUse, wasteTakenOff, remakeOrder } = require('./backend/inventory/order-waste')({
  db, tx, q4, moveStock, currentShift, orderFull, HttpError, messageText, REMAKE_REASONS, str, itemSizes,
  sizeUses, realUses, AR_REMAKE, stockWarnings, getSettings, queueChangeSlips, broadcast, waNotify, waWhen,
});
const { appendItems, updateOrder, replaceItems } = require('./backend/orders/editing')({
  db, tx, messageText, orderFull, broadcast, editableOrder, hasStaffLines, needAbility, STAFF_TAB, staffLines,
  addItems, recalc, priceOpenTab, printEditedOrder, staffAlert, checkDiscount, getSettings, orderServiceRate,
  enforceDiscountCap, can, notBelowPaid, waitersOn, orderStarted, checkApprover, ingredientUse,
  isTaxInvoice, requireOwnShift, autoTabLine, validMethods, restoreStock, wasteTakenOff, repriceTabOrder,
  roundMoney, paymentNames, reporting, stockWarnings, waNotify, discountGiven, arMoney, waWhen,
});
const { cancelOrder } = require('./backend/orders/cancellation')({
  db, tx, messageText, orderFull, broadcast, paidSoFar, currentShift, kitchenNotice, returnSome,
  queueChangeSlips, getSettings, waNotify, arMoney, waWhen, orderStarted, can, checkApprover,
  validMethods, roundMoney, returnLine, wasteReturned, restoreStock, isTaxInvoice, issueCreditNote, reporting,
});
// ---------- 🎮 the lounge: rooms with a clock, packages, reservations ----------
const nowMs = () => Date.now() + (sync?.skew?.() || 0); // the rooms' clocks go by the main copy's time: a room started there and stopped here is charged right even when this PC's clock is wrong
lounge = require('./backend/lounge/rooms')({
  db, tx, route, addCol, broadcast, getSettings, roundMoney, OPEN_TABLE, OWED,
  recalc, nextOrderNumber, enforceDiscountCap, needAbility, can, requireOwnShift, customerForSale, orderFull,
  removeTable, sameTableName, waNotify, discountGiven, arMoney, waWhen, planAllows, qrDataUri, guestBase: () => phone.guestBase(), consoles: () => consoles,
  nowMs,
});
const consoles = require('./backend/lounge/consoles')({
  db, tx, route, broadcast, tellScreens, getSettings, lounge: () => lounge, logError, waNotify, waWhen, needAbility,
  here: !TWIN && !MAIN, copy: () => sync,
  ...(process.env.KUR_PS_TEST ? JSON.parse(process.env.KUR_PS_TEST) : {}), // the tests' own PlayStations, on this PC only
});
bookings = require('./backend/lounge/bookings')({
  db, tx, route, broadcast, getSettings, planAllows, waNotify, waWhen, nowMs, guestBase: () => phone.guestBase(), publicMenu: () => phone.publicMenu(),
});
const { createIngredientCategory, editIngredientCategory, deleteIngredientCategory, createIngredient, editIngredient, deleteIngredient, configureBatch, updateTracking, produceBatch } = require('./backend/inventory/ingredients')({
  db, str, HttpError, messageText, broadcast, tx, num, round2, roundMoney, moveStock, waNotify, arQ, waWhen, ing,
  usedInRecipes, q4, activeIng, stockMode, realUses, applyAverageCost, stockWarnings,
  recordPurchase: (...a) => recordPurchase(...a), announceDelivery: (...a) => announceDelivery(...a),
});
const { moneyFrom, drawerOut, purchaseNames, movePurchaseToDrawer, paySuppliers, undoSupplierPayment, recordExpense, removeExpense, reconcileBalances } = require('./backend/finance/settlements')({
  db, tx, currentShift, HttpError, messageText, roundMoney, str, num, waNotify, arMoney, waWhen, broadcast,
  expenseBook, AR_EXPENSE, moneyFlows,
  moneyOffset, moneyPosition, validMethods, paymentNames, AR_METHOD, twin: TWIN,
});
const suppliers = require('./backend/finance/suppliers')({ db, tx, str, HttpError, messageText, roundMoney, broadcast });
const { supplierName } = suppliers;
const { receivePurchase, recordWaste, adjustInventory, countInventory, correctOpeningStock, reconcileInventory, recordPurchase, announceDelivery, purchaseLine } = require('./backend/inventory/stock')({
  db, tx, broadcast, waNotify, arQ, arMoney, waWhen, HttpError, messageText, str, activeIng, isTracked, num, q4,
  roundMoney, applyAverageCost, moveStock, moneyFrom, drawerOut, purchaseNames, currentShift, WASTE_CATS,
  getSettings, AR_WASTE, stockWarnings, ADJUST_CATS, isStocked, ing, fmtQ, stockAlert, driftRows,
  priceRises, itemsAffected, logError, supplierName,
});
const keepCounted = require('./backend/finance/counted-money')({ db, roundMoney, moneyPosition });
const { deliveryDetails, removeDelivery, correctDelivery } = require('./backend/inventory/delivery-fixes')({
  db, tx, q4, str, HttpError, messageText, roundMoney, ing, isTracked, isStocked, stockAlert, previousPrice,
  purchaseLine, moneyFrom, drawerOut, currentShift, purchaseNames, moneyPosition, keepCounted, AR_METHOD, paymentNames, supplierName,
  waNotify, arMoney, arQ, waWhen, broadcast,
});
const { saveRecipe, setProductRecipe, setReadyStock, saveReadyStock } = require('./backend/inventory/product-stock')({
  db, tx, num, HttpError, messageText, itemSizes, q4, sizeQty, broadcast, recordPurchase, moveStock,
});
const { monthlyPayroll, payrollDetail, settleStaffTab, payrollProfile, savePayrollProfile, addPayrollItem, removePayrollItem, payMonth, reopenPayroll } = require('./backend/payroll/monthly')({
  db, tx, attendanceDetails, utcMs, MAX_SHIFT_HOURS, roundMoney, round2, PAY_ADD, PAY_DED, HttpError,
  messageText, tabOwed, staffTab, tabRules, tabGroup, tabDrinks, paidSoFar, arMoney, waNotify, waWhen, broadcast,
  num, str,
});
telegram = require('./telegram.js')({ away, playing: () => lounge.playing(), playtime, expenseBook, reporting, arabicCurrency, currencyDigits, db, route, routes, getSettings, HttpError, str, roundMoney, q4, logError, currentShift, ing, shiftSummary, reportTotals, todayMinutes, inDays, utcMs, REMAKE_REASONS, waConfig, waReady, arMoney, waWhen, arQ, AR_UNIT, AR_WASTE, AR_REMAKE, AR_EXPENSE, AR_METHOD });
for (const [name, args] of telegramWaiting.splice(0)) { try { telegram[name](...args); } catch (e) { logError('telegram (queued)', e); } }
ownerMessages.startClock();
/* ---------- ☁️ the lounge on its crft account: cloud copy, branches, and the owner's changes from away ---------- */
function rereadRows() { // rows changed underneath: what this process remembers of them is read again
  shopCurrency = db.prepare("SELECT value FROM settings WHERE key = 'currency'").get()?.value || shopCurrency; readPlanAgain();
  consoles.sync(); // a clock started or stopped somewhere else: its PlayStation follows now
}
if (TWIN) sync = null;
else if (MAIN) {
  sync = require('./backend/sync/main')({
    db, dataDir: DATA_DIR, app: twinKit.APP_VERSION, secret: process.env.KUR_MAIN_SECRET, execute, recalc, moveStock, nextNumber: nextOrderNumber, broadcast, logError,
    afterRows: () => { rereadRows(); for (const t of ['menu', 'orders', 'tables', 'settings', 'users', 'expenses', 'prep', 'phone']) broadcast(t); },
    noPc: require('./backend/cloud/no-pc')({ db, validPin, setOwnerPassword, checkOwner,
      linked: (name, device, replaced) => waNotify('important', `${replaced ? `🔁 جهاز جديد أخد مكان «${name}»` : `🔗 تم ربط جهاز جديد: ${name}`}${device ? ` (${device})` : ''} — ${waWhen()}`),
      replaced: id => devices.replaced('t' + id), saved: () => { rereadRows(); broadcast('settings'); }, upload: () => cloud.uploadNow() }),
    userOn: (job, id) => { const u = id ? db.prepare('SELECT id, name, role, must_change_pin, custom_role_id FROM users WHERE id = ? AND active = 1').get(Number(id)) : null; return onDevice(job, u ? asSessionUser(u) : null); }, // job: of the device at the lounge it was done on
    tell: (en, ar) => { db.prepare('INSERT INTO till_notes(en, ar) VALUES (?, ?)').run(en, ar); waNotify('important', '⚠️ ' + ar); },
    stopRoom: lounge.stopForJoin, consoles: list => consoles.told(list),
  });
  global.kurPdf = html => sync.pdf(html);
} else {
  sync = require('./backend/sync/till')({
    db, dataDir: DATA_DIR, app: twinKit.APP_VERSION, HttpError, messageText, broadcast, afterRows: rereadRows, viaTillPrinter, logError,
    printSoon: () => scheduleRemotePrint(), asked: what => consoles.asked(what),
    makePdf: html => { if (!global.kurPdf) throw new Error('Only the crft Play app makes PDFs'); return global.kurPdf(html); },
  });
  sync.start();
}
const applyOwnerChange = require('./backend/cloud/changes')({
  db, routes, twinKit, num, roundMoney, waNotify, arMoney, waWhen,
  afterChangeset: () => {
    rereadRows();
    for (const t of ['menu', 'orders', 'tables', 'settings', 'users', 'expenses']) broadcast(t);
  },
});
const cloud = require('./cloud-vault.js')({
  db, dataDir: DATA_DIR,
  token: () => fs.readFileSync(path.join(process.env.LOCALAPPDATA || os.homedir(), 'PlayStation Cyber', 'license.key'), 'utf8'),
  on: () => getSettings().cloud_on === '1' && !away(), // the main copy sends the lounge to crft.live itself
  // app and plan: the lounge's copy on the crft server runs the same version, with the same bundle. schema: the owner's page reads this layout; raise it when a table it reads changes shape
  meta: () => ({ cafe_name: getSettings().cafe_name, branch_name: getSettings().branch_name || getSettings().cafe_name, currency: shopCurrency, schema: 1, tz_offset: -new Date().getTimezoneOffset(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    app: twinKit.APP_VERSION, plan: currentPlan() }),
  branch: () => ({ name: getSettings().branch_name || getSettings().cafe_name, currency: shopCurrency }),
  numbers: require('./backend/cloud/numbers')({ db, inDays, roundMoney, addDays, today: () => new Date().toLocaleDateString('sv'), reporting, reportTotals, paymentNames, playtime, playing: () => lounge.playing(), OPEN_TABLE, OPEN_TAB, OWED }),
  apply: applyOwnerChange,
  signedOut: () => global.kurAccountCheck?.(), // main.js asks crft.live at once, instead of within the hour
  log: m => logError(m),
});
const cloudService = require('./backend/cloud/service')({ max: () => planAllows('max'), db, route, ownerOnly, HttpError, messageText, str, isDate, getSettings, cloud, twin: TWIN, broadcast, qrDataUri });
const mainCopy = require('./backend/cloud/main-copy')({ devices, max: () => planAllows('max'), db, dataDir: DATA_DIR, app: twinKit.APP_VERSION, main: MAIN, twin: TWIN, route, ownerOnly, onThisPc: canLinkHere, HttpError, messageText, str,
  getSettings, cloud, sync, broadcast, qrDataUri, logError });
if (!process.env.KUR_NO_CLOUD) cloud.start();
global.kurCloudFlush = () => cloud.flush();
if (!TWIN && !MAIN) global.kurLounge = cloudService.here; // the crft account in Settings (desktop/crft-account.js)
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
  remoteLink.stopPolling(); consoles.stop();
  sync?.stop?.();
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch (e) { logError('closing the database', e); }
};
const broughtOver = require('./backend/lounge/old-play')({ db, tx, DATA_DIR, logError, roundMoney, q4, KINDS: lounge.KINDS }); // the first start on a PC that had crft Play 1
if (broughtOver) { console.log('crft Play 1:', JSON.stringify(broughtOver)); suppliers.adopt(); } // the suppliers on its deliveries get an account too
try { makeBackup(); } catch { /* already logged */ }
syncStaffTabs();
setInterval(() => { try { makeBackup(); } catch { /* already logged */ } }, 60 * 60 * 1000).unref();
// sign-in sessions older than 14 days are useless: clean them out
const cleanSessions = () => { try { db.prepare(`DELETE FROM sessions WHERE created_at < datetime('now', '-14 days')`).run(); } catch (e) { logError('session cleanup failed', e); } };
cleanSessions(); setInterval(cleanSessions, 24 * 3600 * 1000).unref();
