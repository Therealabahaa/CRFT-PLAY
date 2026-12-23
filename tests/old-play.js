'use strict';
// The first start on a PC that had crft Play 1: everything comes over from cyber.db, once, and that file is not touched.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawn } = require('node:child_process'), { once } = require('node:events'), { setTimeout: delay } = require('node:timers/promises'), { DatabaseSync } = require('node:sqlite'), test = require('node:test');

const T = Date.now() - 3 * 86400000, H = 3600000;
const pass = p => { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(p, salt, 64).toString('hex'); }; // as crft Play 1 kept them
function oldFile(dir) {
  const db = new DatabaseSync(path.join(dir, 'cyber.db'));
  db.exec('PRAGMA foreign_keys = OFF;' + fs.readFileSync(path.join(__dirname, 'fixtures/old-play-schema.sql'), 'utf8'));
  const add = (t, ...rows) => { for (const r of rows) { const k = Object.keys(r); db.prepare(`INSERT INTO ${t}(${k}) VALUES (${k.map(() => '?')})`).run(...Object.values(r)); } };
  add('users', { id: 1, username: 'admin', name: 'Bosy', password_hash: pass('owner-pass'), role: 'owner', created_at: T }, { id: 2, username: 'sara', name: 'Sara', password_hash: pass('sara-pass'), role: 'cashier', created_at: T }, { id: 3, username: 'omar', name: 'Omar', password_hash: pass('omar-pass'), role: 'manager', created_at: T });
  for (const [k, v] of Object.entries({ shop_name: 'Arena', language: 'en', currency: 'EGP', round_to: '5', min_minutes: '15', fee_card: '2', max_discount_pct: '20' })) add('settings', { key: k, value: v });
  add('consoles', { id: 1, name: 'Room 1', type: 'PS5', rate_single: 60 }, { id: 2, name: 'Room 2', type: 'billiards', rate_single: 80, status: 'maintenance' }, { id: 3, name: 'Room 1', type: 'PS4', rate_single: 30, deleted: 1 });
  add('packages', { id: 1, name: '3 hours', minutes: 180, price: 100 });
  add('customers', { id: 1, name: 'Karim', phone: '01001234567', created_at: T }, { id: 2, name: 'Karim', phone: '01001234568', created_at: T });
  add('stock_items', { id: 1, name: 'Cola', cost: 10, min_level: 5, created_at: T }, { id: 2, name: 'Tea leaves', unit: 'g', cost: 0.5, created_at: T });
  add('products', { id: 1, name: 'Cola', category: 'Drinks', sell_price: 20, kind: 'ready', stock_item_id: 1 }, { id: 2, name: 'Tea', category: 'Drinks', sell_price: 10, kind: 'made' }, { id: 3, name: 'Toast', category: '', sell_price: 25, kind: 'plain' });
  add('recipe_lines', { product_id: 2, stock_item_id: 2, qty: 3 });
  add('stock_moves', { stock_item_id: 1, kind: 'opening', qty: 24, unit_cost: 10, created_at: T }, { stock_item_id: 2, kind: 'opening', qty: 500, unit_cost: 0.5, created_at: T }, { stock_item_id: 1, kind: 'sale', qty: -2, unit_cost: 10, invoice_id: 1, created_at: T + H });
  add('shifts', { id: 1, user_id: 2, opened_at: T, opening_cash: 100, closed_at: T + 9 * H, closed_by: 2, expected_cash: 250, counted_cash: 245, difference: -5 }, { id: 2, user_id: 2, opened_at: T + 10 * H, opening_cash: 50 });
  add('sessions', { id: 1, console_id: 1, invoice_id: 1, customer_id: 1, customer_name: 'Karim', status: 'ended', started_at: T, ended_at: T + H, minutes: 60, time_amount: 60, opened_by: 2 }, { id: 2, console_id: 1, invoice_id: 4, status: 'active', started_at: Date.now() - H, opened_by: 2 });
  add('session_segments', { session_id: 1, console_id: 1, players: 2, rate: 60, start_at: T, end_at: T + H }, { session_id: 2, console_id: 1, players: 2, rate: 60, start_at: Date.now() - H });
  const inv = r => add('invoices', { kind: 'sale', user_id: 2, shift_id: 1, status: 'closed', created_at: T + H, closed_at: T + H, ...r });
  inv({ id: 1, kind: 'session', session_id: 1, customer_id: 1, time_amount: 60, items_amount: 40, total: 100, paid: 70 }); // 50 cash + 20 card, 30 on the tab
  inv({ id: 2, items_amount: 25, total: 25, paid: 25 }); inv({ id: 3, items_amount: 10, total: 10, paid: 10, status: 'void' }); inv({ id: 4, kind: 'session', session_id: 2, status: 'open', shift_id: null, closed_at: null, created_at: Date.now() - H });
  add('invoice_items', { invoice_id: 1, product_id: 1, name: 'Cola', qty: 2, price: 20, cost: 10, created_at: T }, { invoice_id: 2, product_id: 3, name: 'Toast', qty: 1, price: 25, created_at: T }, { invoice_id: 3, product_id: 2, name: 'Tea', qty: 1, price: 10, created_at: T }, { invoice_id: 4, product_id: 3, name: 'Toast', qty: 2, price: 25, created_at: T });
  const paid = r => add('payments', { kind: 'invoice', method: 'cash', shift_id: 1, user_id: 2, created_at: T + H, ...r });
  paid({ invoice_id: 1, amount: 50 }); paid({ invoice_id: 1, method: 'card', amount: 20, fee: 0.4 }); paid({ invoice_id: 2, method: 'online', amount: 25 });
  paid({ invoice_id: 3, amount: 10 }); paid({ invoice_id: 3, amount: -10, kind: 'refund' }); paid({ customer_id: 1, kind: 'debt', amount: 12, shift_id: 2, created_at: T + 11 * H });
  add('customer_ledger', { customer_id: 1, amount: 30, invoice_id: 1, created_at: T + H }, { customer_id: 1, amount: -12, created_at: T + 11 * H });
  add('expenses', { category: 'electricity', amount: 40, spent_at: T, from_drawer: 1, shift_id: 2, user_id: 2, created_at: T });
  add('cash_moves', { shift_id: 2, amount: -5, reason: 'to the owner', user_id: 2, created_at: T + 11 * H });
  add('reservations', { console_id: 1, customer_name: 'Hassan', phone: '010', start_at: Date.now() + 2 * H, end_at: Date.now() + 3 * H, created_at: T });
  db.close();
}
async function start(dir) {
  const port = 41000 + Math.floor(Math.random() * 8000), env = { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max', KUR_NO_TG_BOT: '1' }; delete env.KUR_PLAIN;
  let log = ''; const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [server.stdout, server.stderr]) s.on('data', x => { log += x; });
  for (let i = 0; !log.includes('is running') && i < 100 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  const as = token => async (method, url, body, status = 200) => { const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body && JSON.stringify(body) }), d = await r.json(); assert.equal(r.status, status, url + JSON.stringify(d)); return d; };
  return { log: () => log, login: async (user_id, pin, status) => { const r = await as('')('POST', '/api/login', { user_id, pin }, status); return as(r.token); }, stop: async () => { if (server.exitCode === null) { const gone = once(server, 'exit'); server.kill(); await gone; } } };
}

test('everything of crft Play 1 comes over once, and its file stays as it was', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'play-old-')); let app, db;
  t.after(async () => { try { db?.close(); } catch { /* closed */ } await app?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  oldFile(dir);
  const sum = () => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'cyber.db'))).digest('hex'), before = sum();
  app = await start(dir);
  const call = await app.login(1, 'owner-pass'); await app.login(2, 'sara-pass'); await app.login(3, 'omar-pass'); await app.login(1, '1234', 401);
  const me = await call('GET', '/api/me');
  assert.equal(me.settings.cafe_name, 'Arena'); assert.equal(me.settings.language, 'en'); assert.equal(me.settings.play_round_to, '5'); assert.equal(me.settings.max_discount, '20'); assert.equal(me.settings.old_play, undefined);
  const floor = await call('GET', '/api/rooms');
  assert.deepEqual(floor.rooms.map(r => [r.name, r.kind, r.rate, r.status]), [['Room 1', 'PS5', 60, 'active'], ['Room 2', 'billiards', 80, 'maintenance']]);
  assert.ok(floor.rooms[0].session, 'the clock is still running'); assert.equal(floor.rooms[0].total, 50, 'with its drinks'); assert.equal(floor.rooms[0].reservation.customer_name, 'Hassan'); assert.equal(floor.packages[0].price, 100);
  db = new DatabaseSync(path.join(dir, 'play.db'));
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  assert.deepEqual(db.prepare('SELECT method, SUM(amount) a FROM order_payments GROUP BY method ORDER BY method').all().map(x => [x.method, x.a]), [['card', 20], ['cash', 62], ['other', 25]], 'every pound that was taken, by how it was paid');
  assert.equal(one("SELECT SUM(total) n FROM orders WHERE payment_status = 'paid'").n, 107);
  assert.deepEqual(db.prepare('SELECT name, stock FROM ingredients ORDER BY id').all().map(x => [x.name, x.stock]), [['Cola', 22], ['Tea leaves', 500]]);
  assert.equal(one("SELECT order_id FROM inventory_log WHERE reason = 'sale'").order_id, one("SELECT order_id FROM order_items WHERE name = 'Cola'").order_id, 'the cost of what was sold stays with its bill');
  assert.equal(one('SELECT difference FROM shifts WHERE id = 1').difference, -5);
  const tabs = await call('GET', '/api/accounts'), karim = (tabs.accounts || tabs).find(a => a.name === 'Karim');
  assert.equal(karim.owed ?? karim.balance ?? karim.total, 18, 'what Karim still owes ' + JSON.stringify(karim));
  const shift = (await (await app.login(2, 'sara-pass'))('GET', '/api/shifts/current')).shift;
  assert.equal(shift.id, 2);
  assert.equal(one("SELECT opening_cash + (SELECT SUM(amount) FROM order_payments WHERE shift_id = 2 AND method = 'cash') + (SELECT SUM(amount) FROM shift_moves WHERE shift_id = 2) n FROM shifts WHERE id = 2").n, 17, '50 + 12 − 40 − 5');
  // it goes on working: this room is stopped, and its drinks and time are paid
  await call('POST', '/api/rooms/1/stop', {});
  const bill = await call('GET', '/api/tables/1');
  assert.equal(bill.orders.length, 2);
  const products = await call('GET', '/api/menu').catch(() => null); assert.ok(products);
  db.close(); await app.stop();
  assert.equal(sum(), before, 'cyber.db is untouched');
  app = await start(dir); assert.ok(!app.log().includes('crft Play 1:'), 'only once');
  db = new DatabaseSync(path.join(dir, 'play.db')); assert.equal(one('SELECT COUNT(*) c FROM cafe_tables').c, 3);
});

test('an old file that cannot be read leaves a clean new start', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'play-old-')); let app;
  t.after(async () => { await app?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(dir, 'cyber.db'), 'not a database');
  app = await start(dir); const call = await app.login(1, '1234');
  assert.deepEqual((await call('GET', '/api/rooms')).rooms, []);
  assert.equal((await call("GET", "/api/me")).settings.old_play_failed, "1"); // the owner is told, not left to think the data is gone
});
