'use strict';
// 📱 The phone pages of crft Play: QR order tracking, the 🔔 Orders board API, the 📋 phone menu and 🛒 phone orders.
// server.js calls this once at start-up, handing over the shared pieces it needs (the database, route(), settings…), and gets back the few
// things the rest of crft Play uses: the receipt QR, the customer pages (guestHandler) and the menu customers see.
//
// The customer pages live on crft.live: crft.live/m/<lounge> (the menu, and ordering), crft.live/m/<lounge>/t/<code> (an order's progress).
// crft.live passes each customer request down the live connection this PC keeps open to it (remote-link.js), marked as a guest's,
// and server.js hands it to guestHandler — nothing else on this PC can be reached that way. No internet = no phone menu, orders or tracking;
// the till itself never needs it.
const crypto = require('node:crypto');
const { qrDataUri } = require('./qr.js');

const placeWords = require('./public/i18n.js').words; // a lounge says "lounge", not "lounge"

module.exports = function phonePages({ currencyDigits, db, route, getSettings, HttpError, str, roundMoney, addCol, broadcast, orderFull, currentShift, logError, menuQuery, needBoard, boardOn, offers, booking }) {
/* ---------- 📱 QR order tracking ----------
   The customer's receipt carries a QR code. Scanned, it opens crft.live/m/<lounge>/t/<code> on their phone: received → being made → ready.
   The buffet moves each order along on the 🔔 Orders board (orders.prep: waiting → preparing → ready → done).
   The page shows one order's progress, found by its secret code (orders.token, 16 random characters). No sign-in, no prices, nothing else.
   It needs the online menu's address (crft.live/m/<lounge>): that is how crft.live knows which lounge the code belongs to.
   Staff tabs get no QR. Orders made before this existed are marked done (the board starts empty). */
if (!db.prepare('PRAGMA table_info(orders)').all().some(c => c.name === 'prep')) {
  db.exec(`ALTER TABLE orders ADD COLUMN prep TEXT NOT NULL DEFAULT 'waiting'`); // every new order starts "waiting" by itself
  db.exec(`UPDATE orders SET prep = 'done'`);
}
addCol('orders', 'prep_at', 'TEXT');       // when it was last moved on the board
addCol('orders', 'prep_ready_at', 'TEXT'); // when it was marked ready
addCol('orders', 'prep_started_at', 'TEXT'); // when the buffet started making it (the customer's page shows each step's time)
db.exec('CREATE INDEX IF NOT EXISTS idx_orders_token ON orders(token); CREATE INDEX IF NOT EXISTS idx_orders_prep ON orders(prep)');
const PREP_STEPS = ['waiting', 'preparing', 'ready', 'done'];
// (plain functions and `var`: orderFull uses these, and may run before this part of the file has been reached)
// the lounge's address on crft.live — the online menu's (Settings → Online menu); '' while it isn't online
function guestBase() { const s = getSettings(), slug = s.online_slug; return s.online_menu === '1' && /^[a-z0-9-]{3,40}$/.test(slug || '') ? `https://crft.live/m/${slug}` : ''; }
function trackOn() { return getSettings().qr_tracking === '1' && !!guestBase(); }
// 🧾 with the e-invoice on, the same page shows the customer their tax invoice (the receipt's second QR), tracking on or off
function invoiceLinkOn() { return getSettings().zatca_on === '1' && !!guestBase(); }
function trackUrl(o) { // o.zatca: set by orderFull when the order is a paid tax invoice
  if (!o || !o.token || o.account_id || !(trackOn() || (o.zatca && invoiceLinkOn()))) return '';
  return `${guestBase()}/t/${o.token}`;
}
var trackQrCache = null;
function trackQr(url) {
  trackQrCache = trackQrCache || new Map();
  let q = trackQrCache.get(url);
  if (!q) { q = qrDataUri(url); trackQrCache.set(url, q); if (trackQrCache.size > 300) trackQrCache.delete(trackQrCache.keys().next().value); }
  return q;
}

// the 🔔 Orders board: what is waiting, being made, and ready (ready ones drop off by themselves after an hour)
// the cashier, and in a lounge the attendant or whoever makes the drinks (👑 Who can do what → Orders board)
const BOARD = ['cashier', 'waiter'];
route('GET', '/api/prep', BOARD, ({ user }) => { needBoard(user); return db.prepare(`SELECT id FROM orders WHERE prep IN ('waiting', 'preparing', 'ready') AND status != 'cancelled'
    AND payment_status != 'refunded' AND created_at >= datetime('now', '-12 hours') AND NOT (prep = 'ready' AND prep_ready_at < datetime('now', '-60 minutes')) ORDER BY id`).all()
  .map(r => { const o = orderFull(r.id); delete o.track_qr; return o; }); });
route('POST', '/api/orders/:id/prep', BOARD, ({ params, body, user }) => {
  needBoard(user);
  const id = Number(params.id), step = String(body.prep || ''), o = db.prepare('SELECT status, payment_status, account_id, table_id, type FROM orders WHERE id = ?').get(id);
  if (!o) throw new HttpError(404, 'Order not found');
  if (!PREP_STEPS.includes(step)) throw new HttpError(400, 'Unknown step');
  if (o.status === 'cancelled' || o.payment_status === 'refunded') throw new HttpError(400, 'This order was cancelled or refunded');
  // 🍽 a table's round is served now and paid with the bill later (it stays on the table); a counter / online order is paid before it is handed over
  if (step === 'done' && o.payment_status === 'unpaid' && !o.account_id && !o.table_id) throw new HttpError(400, 'Take the payment first — this order isn’t paid yet');
  db.prepare(`UPDATE orders SET prep = ?, prep_at = datetime('now'), prep_ready_at = CASE WHEN ? = 'ready' THEN datetime('now') WHEN ? = 'done' THEN prep_ready_at ELSE NULL END,
    prep_started_at = CASE WHEN ? = 'preparing' THEN datetime('now') WHEN ? = 'waiting' THEN NULL ELSE prep_started_at END WHERE id = ?`).run(step, step, step, step, step, id);
  broadcast('prep'); return { ok: true };
});
// "Clear the board": every ready order handed over (which: 'ready'), or everything on it (which: 'all' — e.g. the board was not used for a while)
route('POST', '/api/prep/clear', ['cashier'], ({ body }) => {
  const r = db.prepare(`UPDATE orders SET prep = 'done', prep_at = datetime('now') WHERE prep IN (${body.which === 'all' ? `'waiting', 'preparing', 'ready'` : `'ready'`})
    AND NOT (payment_status = 'unpaid' AND COALESCE(account_id, 0) = 0 AND table_id IS NULL AND status != 'cancelled')`).run(); // an order still to be paid at the counter stays on the board (a table pays with its bill)
  broadcast('prep'); return { cleared: Number(r.changes) };
});
// Settings: the phone menu's address and QR (crft.live/m/<lounge>), and whether each part is on
route('GET', '/api/track-info', [], () => ({ on: trackOn(), menu_on: menuOn(), orders_on: phoneOrdersOn(), shift_open: !!currentShift(),
  ...(guestBase() ? { menu_url: guestBase(), menu_qr: trackQr(guestBase()) } : {}) }));

// one order as the customer sees it (null = no such code, older than a day, or not a customer's order)
// Tracking: the last 24 hours. The 🧾 invoice (e-invoice on): a year — the customer may need it for their expenses long after the visit.
// asked = the customer's own phone order: they may follow it even when receipts carry no tracking QR
function trackState(token, asked = false) {
  const inv = invoiceLinkOn();
  const o = db.prepare(`SELECT id, number, status, payment_status, prep, created_at, prep_started_at, prep_ready_at, prep_at, account_id, table_id,
    created_at >= datetime('now', '-24 hours') AS fresh FROM orders WHERE token = ? AND created_at >= datetime('now', ?)`).get(token, inv ? '-366 days' : '-24 hours');
  if (!o || o.account_id) return null;
  const tracking = (asked || trackOn()) && !!o.fresh, z = inv ? orderFull(o.id) : null, invoice = z?.zatca ? invoiceOf(z) : null;
  if (!tracking && !invoice) return null;
  const opts = j => { try { return JSON.parse(j || '[]').map(x => String(x.name || '')).filter(Boolean); } catch { return []; } };
  if (!tracking) return { number: o.number, step: 'invoice', invoice };
  return { number: o.number, room: roomName(o.table_id), step: o.status === 'cancelled' || o.payment_status === 'refunded' ? 'cancelled' : o.prep === 'waiting' && !boardOn() ? 'accepted' : o.prep, at: o.created_at,
    started_at: o.prep_started_at, ready_at: o.prep_ready_at, done_at: o.prep === 'done' ? o.prep_at : null,
    items: db.prepare('SELECT name, qty, options, note FROM order_items WHERE order_id = ? AND qty > 0 ORDER BY id').all(o.id).map(i => ({ name: i.name, qty: i.qty, options: opts(i.options), note: i.note || '' })),
    ...(invoice ? { invoice } : {}) };
}
// what the phone shows of a simplified tax invoice: the same as the printed one (seller, VAT number, lines, VAT, the tax QR)
function invoiceOf(o) {
  const z = o.zatca;
  return { kind: o.type === 'dine_in' ? 'dine_in' : 'takeaway', no: z.invoice_no, seller: z.seller_name, address: z.address, vat_number: z.vat_number, cr_number: z.cr_number, at: z.issued_at,
    lines: o.items.filter(i => i.qty > 0).map(i => ({ qty: i.qty, name: i.name, amount: roundMoney(i.unit_price * i.qty), options: (i.options || []).map(x => String(x.name || '')).filter(Boolean) })),
    discount: Number(o.discount) || 0, service: Number(o.service) || 0, service_rate: Number(o.service_rate) || 0,
    net: z.net, vat: z.vat, rate: Number(o.tax_rate) || 0, total: z.total, method: ['cash', 'card', 'instapay', 'vodafone', 'other', 'mixed'].includes(o.payment_method) ? o.payment_method : '', method_name: o.payment_method?.startsWith('pm_') ? getSettings().payment_methods.find(m => m.id === o.payment_method)?.name : undefined, table: o.table_name || '', qr: z.qr };
}
var trackHits = null; // a customer's phone (its internet address, from crft.live) → [minute, requests in it]
function trackRateOk(ip) {
  trackHits = trackHits || new Map();
  const min = Math.floor(Date.now() / 60000), h = trackHits.get(ip);
  if (!h || h[0] !== min) { trackHits.set(ip, [min, 1]); if (trackHits.size > 1000) trackHits.clear(); return true; }
  return ++h[1] <= 120;
}
/* ---------- 📋 phone menu + 🛒 phone orders (Settings → Online menu) ----------
   A QR on the tables / counter opens crft.live/m/<lounge> on the customer's phone: the menu read live from crft Play: a new price or an item marked sold out
   shows straight away. With phone orders on (and a shift open), the customer picks items, types their name and sends the order. It does NOT go
   to the buffet: it waits for the cashier (📱 button on every screen, with a sound). The cashier loads it into the POS and charges it as a normal
   sale when the customer pays at the counter — or rejects it. Only then is it a real order (ticket, stock, board); the customer's phone follows
   it on the tracking page. Abuse limits: 2 waiting orders per phone, 8 an hour, 30 waiting in all. While this PC is offline, crft.live shows the
   menu it was last sent (online-menu.js), without ordering. */
function menuOn() { return !!guestBase(); }
function phoneOrdersOn() { return menuOn() && getSettings().phone_orders === '1'; }
addCol('orders', 'online', 'INTEGER NOT NULL DEFAULT 0'); // 1 = came from the online menu (shown on its slips and the Orders board)
db.exec(`CREATE TABLE IF NOT EXISTS phone_orders (id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', tbl TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', items TEXT NOT NULL DEFAULT '[]', total REAL NOT NULL DEFAULT 0, ip TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
  order_id INTEGER, handled_by INTEGER, handled_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE INDEX IF NOT EXISTS idx_phone_status ON phone_orders(status, created_at);`);
addCol('phone_orders', 'type', "TEXT NOT NULL DEFAULT ''");
addCol('phone_orders', 'device', "TEXT NOT NULL DEFAULT ''"); // the phone's own random ID (see LIMITS)
addCol('phone_orders', 'phone', "TEXT NOT NULL DEFAULT ''");  // the customer's phone number (required to order), so the lounge can call them
addCol('orders', 'guest_phone', "TEXT NOT NULL DEFAULT ''");  // an online order's customer's number, copied from their phone order
addCol('phone_orders', 'table_id', 'INTEGER'); // 🎮 the room they are sitting in, chosen from the list: the order joins its bill
// the rooms a customer may order to (the ones with a clock: their code comes with it). A lounge only: elsewhere a table still comes from its own QR
function guestRooms() {
  const s = getSettings();
  return s.business_type === 'lounge' && s.tables_on === '1' ? db.prepare("SELECT id, name FROM cafe_tables WHERE active = 1 AND status = 'active' AND kind != '' ORDER BY sort, id").all() : [];
}
const roomName = id => (id && getSettings().business_type === 'lounge' && db.prepare('SELECT name FROM cafe_tables WHERE id = ?').get(id)?.name) || undefined;
function liveMenu() { // publicMenu + what only this PC can answer
  const rooms = guestRooms();
  return { ...publicMenu(), booking: booking().enabled(), ...(rooms.length ? { rooms } : {}) };
}
// the menu as customers see it: only items on the menu, no costs or stock numbers
const phonePricing=require('./public/catalog/offer-pricing');
function publicPhoto(hash) {
  if (!menuOn() || !/^[a-f0-9]{32}$/.test(hash)) return;
  return db.prepare(`SELECT p.data FROM item_photos p JOIN items i ON i.id = p.item_id
    WHERE i.active = 1 AND p.hash = ? LIMIT 1`).get(hash)?.data;
}
function publicMenu() {
  const s = getSettings();
  const items = db.prepare(menuQuery + ' WHERE i.active = 1 ORDER BY i.sort, i.name').all().map(i => ({ id: i.id, name: i.name, description: i.description || '', price: roundMoney(i.price),
    photo: i.photo || undefined,
    category_id: i.category_id || 0, sold_out: !!i.barcode_untracked || (!!i.out_of_stock && s.block_when_out === '1'), // the till would refuse it: show it as sold out
    options: JSON.parse(i.options || '[]').map(o => ({ name: String(o.name), price: roundMoney(o.price || 0), pick: !!o.pick, multi: !!o.multi })),
    sizes: sizesOf(i).map(z => ({ name: String(z.name), price: roundMoney(z.price) })) }));
  const promotions = offers.live(s);
  for (const i of items) {
    const labels=promotions.filter(r=>r.items.includes(i.id)).map(r=>r.name);
    if (labels.length) i.description=[i.description,...labels].filter(Boolean).join(' · ');
  }
  const cats = db.prepare('SELECT id, name FROM categories ORDER BY sort, id').all().filter(c => items.some(i => i.category_id === c.id));
  if (items.some(i => !i.category_id)) cats.push({ id: 0, name: guestText('أصناف تانية') });
  return { language: s.language, currency: s.currency, tables: s.tables_on === '1', service: Number(s.service_charge) || 0,
    taxExtra: s.tax_inclusive === '1' ? 0 : Number(s.tax_rate) || 0, cafe: s.cafe_name || 'crft', ordering: phoneOrdersOn(), open: !!currentShift(), categories: cats, items, ...(promotions.length?{promotions}:{}) };
}
const sizesOf = i => { try { const a = JSON.parse(i.sizes || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
// a phone order's lines, checked against the menu NOW (prices are never taken from the phone)
function phoneLines(raw,type,s) {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, guestText('طلبك فاضي'));
  if (raw.length > 20) throw new HttpError(400, guestText('أصناف كتير قوي في طلب واحد'));
  const out = []; let total = 0;
  for (const l of raw) {
    const it = db.prepare('SELECT * FROM items WHERE id = ? AND active = 1').get(Number(l?.item_id));
    if (!it) throw new HttpError(400, guestText('صنف في طلبك مبقاش متاح — حدّث الصفحة'));
    const qty = Math.max(1, Math.min(20, parseInt(l.qty) || 1)), opts = JSON.parse(it.options || '[]');
    const want = [...new Set((Array.isArray(l.options) ? l.options : []).map(String))].filter(n => opts.some(o => o.name === n));
    const picks = opts.filter(o => o.pick), mix = picks.some(o => o.multi), chose = want.filter(n => picks.some(o => o.name === n)).length;
    if (picks.length && (mix ? chose < 1 : chose !== 1)) throw new HttpError(400, `${guestText('اختار')} ${mix ? guestText('واحد أو أكتر') : guestText('واحد')} ${guestText('لـ')} ${it.name}`);
    const sizes = sizesOf(it), size = sizes.find(z => z.name === l.size); // an item with sizes needs one (the till asks for it again when loading the order)
    if (sizes.length && !size) throw new HttpError(400, `${guestText('اختار الحجم لـ')} ${it.name}`);
    const extras=opts.filter(o=>want.includes(o.name)).reduce((a,o)=>a+(o.price||0),0);
    const price=it.price;
    const unit=roundMoney(Math.max(0,price+(size?size.price-it.price:0))+extras);
    out.push({ item_id: it.id, name: size ? `${it.name} (${size.name})` : it.name, ...(size ? { size: size.name } : {}), qty, options: want, note: str(l.note, 100), unit, extras }); total += unit * qty;
  }
  const promo=phonePricing.evaluate(offers.live(s),out,type,roundMoney);
  return { lines: out.map(({extras,...line})=>line), total: roundMoney(total-promo.saving) };
}
/* How much one phone may order. On mobile data many phones can share one internet address (the carrier's), so each phone also has its own
   random ID (kept in its browser, sent with each order) and the limits per address are looser:
     per phone (ID):   1 order waiting for the cashier at a time, 4 an hour
     per address:      4 waiting at a time, 12 an hour
     the whole lounge:   20 waiting at a time, 60 an hour
   crft.live limits before this too (worker/index.js), so a flood never reaches this PC. */
const LIMITS = { devWaiting: 1, devHour: 4, ipWaiting: 4, ipHour: 12, allWaiting: 20, allHour: 60 };
var phoneHits = null; // key → times it sent an order in the last hour
function phoneHour(key, max, count = true) { // true = under the limit (and counted)
  phoneHits = phoneHits || new Map();
  const now = Date.now(), list = (phoneHits.get(key) || []).filter(t => now - t < 3600e3);
  if (list.length >= max) return false;
  if (!count) return true;
  list.push(now); phoneHits.set(key, list);
  if (phoneHits.size > 2000) phoneHits.delete(phoneHits.keys().next().value);
  return true;
}
// 🔑 an order for a room needs the code its group was given (backend/lounge/rooms.js): a photo of the room's QR is no use from home, or on another day.
// The same answer for a wrong code and an empty room, and few guesses: a phone that already gave the right code is not held up by someone else's
const codeKnown = new Set(); // 'device:session'
function roomCode(room, sent, device, ip) { // → null, or [http code, answer]
  const code = String(sent ?? '').replace(/[٠-٩۰-۹]/g, d => d.charCodeAt(0) & 15).replace(/[^0-9]/g, '');
  if (!code) return [400, { error: guestText('اكتب كود الأوضة — هتلاقيه عند الكاشير'), code: true }];
  const live = db.prepare("SELECT id, code FROM play_sessions WHERE table_id = ? AND status != 'ended'").get(room.id);
  const wrong = [['wd:' + device, 5], ['wi:' + ip, 15], ['wr:' + room.id, 40]];
  if (!codeKnown.has(device + ':' + live?.id) && !wrong.every(([key, max]) => phoneHour(key, max, false))) return [429, { error: guestText('محاولات كتير بكود غلط — اطلب من الكاشير') }];
  if (!live?.code || live.code !== code) {
    for (const [key, max] of wrong) phoneHour(key, max);
    return [400, { error: guestText('الكود مش صح — اسأل الكاشير على كود الأوضة'), code: true }];
  }
  codeKnown.add(device + ':' + live.id);
  if (codeKnown.size > 2000) codeKnown.delete(codeKnown.values().next().value);
  return null;
}
function phoneReadBody(req, max) {
  return new Promise((resolve, reject) => {
    let s = '', n = 0;
    req.on('data', d => { n += d.length; if (n > max) { reject(new HttpError(413, 'too big')); req.destroy(); } else s += d; });
    req.on('end', () => resolve(s)); req.on('error', reject);
  });
}
// POST /order from the menu page → [http code, answer]
async function phoneOrder(req) {
  // 📅 the booking page sends its request here too (kind: 'book')
  if (booking().enabled() && /^application\/json/i.test(req.headers['content-type'] || '')) {
    let sent; try { sent = JSON.parse(await phoneReadBody(req, 16384)); } catch { return [400, { error: 'bad request' }]; }
    if (sent?.kind === 'book') { try { return [200, booking().request(sent, guestIp(req))]; } catch (e) { if (!e.status) throw e; return [e.status, { error: e.message }]; } }
    req.sentBody = sent;
  }
  if (!phoneOrdersOn()) return [403, { error: guestText('الطلب من الموبايل مقفول دلوقتي — اطلب من الكاشير') }];
  if (!currentShift()) return [403, { error: guestText('المحل مش بياخد طلبات من الموبايل دلوقتي — اطلب من الكاشير') }];
  if (!/^application\/json/i.test(req.headers['content-type'] || '')) return [415, { error: 'bad request' }]; // a plain form from another site can't send this
  const ip = guestIp(req); // crft.live already checked the page sending it is its own (Origin)
  let b = req.sentBody; if (!b) try { b = JSON.parse(await phoneReadBody(req, 16384)); } catch { return [400, { error: 'bad request' }]; }
  const name = str(b?.name, 30);
  if (name.length < 2) return [400, { error: guestText('اكتب اسمك علشان الكاشير ينادي عليك') }];
  const phone = String(b?.phone || '').replace(/[^0-9+]/g, '').replace(/^00/, '+'); // the same rule as the page (which can't use backslashes: it is a template)
  if (!/^[+]?[0-9]{8,15}$/.test(phone)) return [400, { error: guestText('اكتب رقم موبايل صحيح') }];
  const device = /^[0-9a-f]{16,32}$/.test(String(b?.device || '')) ? String(b.device) : '';
  if (!device) return [400, { error: guestText('حدّث الصفحة وجرّب تاني') }]; // the page always sends one; a script that doesn't is not the menu page
  const waiting = `status = 'pending' AND created_at >= datetime('now', '-6 hours')`;
  if (db.prepare(`SELECT COUNT(*) c FROM phone_orders WHERE (device = ? OR phone = ?) AND ${waiting}`).get(device, phone).c >= LIMITS.devWaiting) return [429, { error: guestText('طلبك لسه مستني الكاشير — استنى لما يتقبل قبل ما تطلب تاني') }];
  if (db.prepare(`SELECT COUNT(*) c FROM phone_orders WHERE ip = ? AND ${waiting}`).get(ip).c >= LIMITS.ipWaiting) return [429, { error: guestText('في طلبات كتير مستنية من نفس الشبكة — اطلب من الكاشير') }];
  if (db.prepare(`SELECT COUNT(*) c FROM phone_orders WHERE ${waiting}`).get().c >= LIMITS.allWaiting) return [429, { error: guestText('في طلبات كتير دلوقتي — اطلب من الكاشير على طول') }];
  const s = getSettings(), rooms = guestRooms();
  // in a lounge they say which room they are in; '0' = not in a room: they collect it and pay at the counter
  const room = rooms.find(r => r.id === Number(b.room)) || null;
  if (rooms.length && !room && String(b.room ?? '') !== '0') return [400, { error: guestText('اختار الأوضة اللي انت فيها') }];
  const refused = room && roomCode(room, b.code, device, ip); if (refused) return refused;
  const table = room ? room.name : rooms.length ? '' : str(b.table, 10);
  const type = table || (s.tables_on !== '1' && b.type === 'dine_in') ? 'dine_in' : 'takeaway';
  let pl; try { pl = phoneLines(b.items,type,s); } catch (e) { return [400, { error: e.message }]; }
  if (pl.lines.reduce((a, l) => a + l.qty, 0) > 30) return [400, { error: guestText('أصناف كتير قوي في طلب واحد') }];
  if (!phoneHour('d:' + device, LIMITS.devHour) || !phoneHour('i:' + ip, LIMITS.ipHour) || !phoneHour('all', LIMITS.allHour)) return [429, { error: guestText('طلبات كتير من الموبايل ده — اطلب من الكاشير') }];
  const token = crypto.randomBytes(8).toString('hex');
  const service = type === 'dine_in' ? roundMoney(pl.total * Number(s.service_charge) / 100) : 0;
  const base = roundMoney(pl.total + service);
  const total = s.tax_inclusive === '1' ? base : roundMoney(base + roundMoney(base * Number(s.tax_rate) / 100));
  const id = Number(db.prepare('INSERT INTO phone_orders(token, name, tbl, note, items, total, ip, device, phone, type, table_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(token, name, table, str(b.note, 200), JSON.stringify(pl.lines), total, ip, device, phone, type, room?.id ?? null).lastInsertRowid);
  broadcast('phone', { id });
  return [200, { token }];
}
// what the customer's phone shows for their phone order: waiting for the cashier / rejected — or, once charged, the real order's progress
function phoneState(token) {
  const p = db.prepare(`SELECT * FROM phone_orders WHERE token = ? AND created_at >= datetime('now', '-24 hours')`).get(token);
  if (!p) return null;
  if (p.order_id) { const t = db.prepare('SELECT token FROM orders WHERE id = ?').get(p.order_id)?.token, st = t && trackState(t, true); if (st) return { ...st, phone: p.id, name: p.name }; }
  return { phone: p.id, name: p.name, table: p.tbl, room: p.table_id ? p.tbl : undefined, number: 0, step: p.status === 'rejected' ? 'rejected' : p.order_id ? 'done' : 'pending', at: p.created_at, total: p.total,
    items: JSON.parse(p.items || '[]').map(l => ({ name: l.name, qty: l.qty, options: l.options || [], note: l.note || '' })) };
}
// the cashier: phone orders waiting (📱 button), and rejecting one. Charging one goes through POST /api/orders with phone_order_id.
route('GET', '/api/phone-orders', ['cashier'], () => db.prepare(`SELECT id, name, phone, tbl, table_id, type, note, items, total, created_at,
    (SELECT t.kind != '' AND NOT EXISTS (SELECT 1 FROM play_sessions s WHERE s.table_id = t.id AND s.status != 'ended') FROM cafe_tables t WHERE t.id = phone_orders.table_id) AS clock_off FROM phone_orders
  WHERE status = 'pending' AND created_at >= datetime('now', '-6 hours') ORDER BY id`).all().map(p => ({ ...p, items: JSON.parse(p.items || '[]') })));
route('POST', '/api/phone-orders/:id/reject', ['cashier'], ({ params, user }) => {
  const r = db.prepare(`UPDATE phone_orders SET status = 'rejected', handled_by = ?, handled_at = datetime('now') WHERE id = ? AND status = 'pending'`).run(user.id, Number(params.id));
  if (!r.changes) throw new HttpError(400, 'This phone order was already handled');
  broadcast('phone'); return { ok: true };
});

// the customer's internet address, as crft.live saw it (remote-link.js puts it in x-crft-guest) — for the per-phone limits
function guestIp(req) { return String(req.headers['x-crft-guest'] || '').replace(/[^0-9a-fA-F:.]/g, '').slice(0, 45) || 'unknown'; }
// A customer's request from crft.live/m/<lounge>/… — p is the part after it ('/', '/menu.json', '/order', '/t/<code>', '/p/<code>', + '.json')
async function guestHandler(req, res, p, query) {
  const head = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' };
  const json = (code, o) => { res.writeHead(code, { ...head, 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const base = new URL(guestBase() || 'https://crft.live/m/x').pathname; // the pages' own links: /m/<lounge>/…
  const html = (code, page) => { // page(nonce) → the HTML; its scripts run only with this response's nonce
    const nonce = crypto.randomBytes(12).toString('base64');
    res.writeHead(code, { ...head, 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'` });
    res.end(req.method === 'HEAD' ? '' : page(nonce));
  };
  try {
    const isPhoto = p === '/' && query.has('photo');
    if (!trackRateOk((isPhoto ? 'photo:' : '') + guestIp(req))) { res.writeHead(429, { ...head, 'Retry-After': '60' }); return res.end(); }
    if (req.method === 'POST' && p === '/order') { const [code, out] = await phoneOrder(req); return json(code, out); }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, head); return res.end(); }
    if (isPhoto) {
      const photo = publicPhoto(query.get('photo'));
      if (!photo) return json(404, { error: 'Not found' });
      res.writeHead(200, { ...head, 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=86400, immutable' });
      return res.end(req.method === 'HEAD' ? undefined : photo);
    }
    const book = booking();
    if (p === '/' && book.enabled() && (query.has('book') || !phoneOrdersOn())) return html(200, book.bookingPage(base, db));
    if (p === '/' || p === '/menu') return menuOn() ? html(200, n => menuPage(n, str(query.get('t'), 40), base, String(query.get('c') || '').replace(/[^0-9]/g, '').slice(0, 4)).replace('</style></head><body><div class="wrap" id="w">', x => x + (book.enabled() ? `<p class="note"><a href="${base}/?book=1">📅 ${book.bookLabel()}</a></p>` : ''))) : json(404, { error: 'off' });
    if (p === '/menu.json') return menuOn() ? json(200, liveMenu()) : json(404, { error: 'off' });
    const booked = /^\/t\/([0-9a-f]{16})(\.json)?$/.exec(p), request = booked && book.track(booked[1]);
    if (request) return booked[2] ? json(200, request) : html(200, book.trackingPage(request));
    const m = /^\/(t|p)\/([0-9a-f]{16})(\.json)?$/.exec(p); // t = an order (receipt QR), p = a phone order
    const o = m ? (m[1] === 't' ? trackState(m[2]) : phoneState(m[2])) : null;
    if (m && m[3]) return json(o ? 200 : 404, o || { step: 'gone' });
    return html(o ? 200 : 404, n => trackPage(o, n, base));
  } catch (e) {
    if (!(e instanceof HttpError)) logError('phone pages', e);
    try { if (!res.headersSent) { res.writeHead(e instanceof HttpError ? e.code : 500, head); } res.end(); } catch { /* gone */ }
  }
}
// the customer's page: Arabic first, English underneath; it asks for news every few seconds, and buzzes + beeps when the order is ready
function guestPage(parts, ...values) {
  const { language, business_type } = getSettings(), en = language !== 'ar';
  return parts.reduce((out, part, i) => out + (i ? values[i - 1] : '') + placeWords(en ? part.replace(guestPattern, key => guestEnglish[key]) : part, language, business_type), '');
}
function guestText(arabic) { const s = getSettings(); return placeWords(s.language === 'ar' ? arabic : guestEnglish[arabic] ?? arabic, s.language, s.business_type); }
const guestEnglish = {
  "اختار الأوضة اللي انت فيها": "Choose the room you are in",
  "انت في أنهي أوضة؟": "Which room are you in?",
  "كود الأوضة": "Room code",
  "٤ أرقام من الكاشير": "4 numbers from the cashier",
  "اكتب كود الأوضة — هتلاقيه عند الكاشير": "Type the room code — the cashier has it",
  "الكود مش صح — اسأل الكاشير على كود الأوضة": "That code is not right — ask the cashier for the room code",
  "محاولات كتير بكود غلط — اطلب من الكاشير": "Too many wrong codes — order from the cashier",
  "اختار أوضتك…": "Choose your room…",
  "مش في أوضة — هستلم من الكاونتر": "Not in a room — I’ll collect at the counter",
  "اختار أوضتك الأول": "Choose your room first",
  "اختار طلبك وابعته من أوضتك — ويتضاف على حسابها": "Order from your room — it goes on the room’s bill.",
  "بعد ما تبعت، الكاشير هيقبل طلبك ويجيلك الأوضة — وبيتضاف على حساب": "Once you send it, the cashier accepts it and it is brought to you — it goes on the bill of",
  "الكاشير هيقبل طلبك ويجيلك الأوضة — وبيتضاف على حسابها": "The cashier will accept it and it is brought to your room — it goes on the room’s bill.",
  "خليك مكانك — طلبك جاي لك": "Stay where you are — it’s on its way to you.",
  "الأوضة:": "Room:",
  "اختار نوع الطلب": "Choose order type",
  "داخل المكان": "Dine in",
  "سفري": "Takeaway",
  "رسوم الخدمة": "Service charge",
  "الضريبة الإضافية": "Tax",
  "اكتب رقم موبايل صحيح": "Enter a valid phone number",
  "رقم موبايلك": "Your phone number",
  "علشان نكلمك لو احتجنا": "So we can call you if needed",
  "بعد ما تبعت، الكاشير هيقبل طلبك ونبدأ نحضّره — والدفع لما تستلم": "Once you send it, the cashier accepts it and we start making it — you pay when you collect it.",
  "اختار طلبك من هنا وابعته — والدفع لما تستلم": "Choose your items and send your order — you pay when you collect it.",
  "الكاشير هيقبل طلبك ونبدأ نحضّره — تدفع لما تستلم": "The cashier will accept it and we’ll start making it — you pay when you collect it.",
  "حدّث الصفحة وجرّب تاني": "Refresh the page and try again",
  "طلبك لسه مستني الكاشير — استنى لما يتقبل قبل ما تطلب تاني": "Your order is still waiting for the cashier — wait until it’s accepted before ordering again",
  "في طلبات كتير مستنية من نفس الشبكة — اطلب من الكاشير": "Too many orders are waiting from this network — please order at the counter",
  "أصناف تانية": "Other items",
  "طلبك فاضي": "Your order is empty",
  "أصناف كتير قوي في طلب واحد": "Too many items in one order",
  "صنف في طلبك مبقاش متاح — حدّث الصفحة": "An item is no longer available. Refresh the menu.",
  "اختار": "Choose",
  "واحد أو أكتر": "one or more",
  "واحد": "one",
  "لـ": "for",
  "الطلب من الموبايل مقفول دلوقتي — اطلب من الكاشير": "Mobile ordering is closed. Please order at the counter.",
  "المحل مش بياخد طلبات من الموبايل دلوقتي — اطلب من الكاشير": "The lounge is currently taking orders at the counter only.",
  "اكتب اسمك علشان الكاشير ينادي عليك": "Enter the name the cashier should call.",
  "عندك طلبات لسه مستنية الكاشير — اتفضل ادفع الأول": "You already have orders waiting at the counter. Please pay for those first.",
  "في طلبات كتير دلوقتي — اطلب من الكاشير على طول": "The lounge is busy. Please order at the counter.",
  "طلبات كتير من الموبايل ده — اطلب من الكاشير": "Please place your next order at the counter.",
  "طلبك": "Your order",
  "مش واصلين للمحل — اتأكد إنك متوصل بالواي فاي بتاعه": "Cannot reach the lounge. Please check your Wi-Fi connection.",
  "طلبك وصل للكاشير": "Order sent to the counter",
  "اتفضل على الكاشير ادفع، وقول اسمك": "Give the cashier your name and pay at the counter.",
  "الكاشير مقدرش ياخد الطلب ده": "Order not accepted",
  "ممكن صنف يكون خلص — كلّم الكاشير": "An item may have sold out. Please speak to the cashier.",
  "استلمنا طلبك": "Order received",
  "طلبك في الدور — هنبدأ فيه حالًا": "Your order is in the queue.",
  "طلبك اتقبل": "Your order is accepted",
  "هنجهّزه ونجيبه حالًا": "We’re getting it ready now.",
  "بنحضّر طلبك دلوقتي": "Preparing your order",
  "البوفيه شغال عليه": "The buffet is working on it.",
  "طلبك جاهز": "Your order is ready",
  "اتفضل على الكاونتر وقول رقم طلبك": "Collect it at the counter using your order number.",
  "بالهنا والشفا": "Enjoy!",
  "استلمت طلبك — نورتنا": "Thanks for visiting.",
  "الطلب ده اتلغى": "Order cancelled",
  "لو في حاجة مش مظبوطة كلّم الكاشير": "Please speak to the cashier if you need help.",
  "الموبايل وصل للمحل": "Connected to the lounge",
  "تتبع الطلبات شغال على الموبايل ده": "Order tracking is available on this phone.",
  "الكود ده مش شغال": "This code is unavailable",
  "ممكن يكون الطلب قديم — اسأل الكاشير": "The order may have expired. Ask the cashier.",
  "دلوقتي": "Just now",
  "من دقيقة": "One minute ago",
  "من دقيقتين": "Two minutes ago",
  "من": "",
  "دقايق": "minutes ago",
  "دقيقة": "minutes ago",
  "طلب رقم": "Order number",
  "طلب موبايل": "Mobile order",
  "الحساب": "Total",
  "باسم": "Name",
  "طلبته": "Ordered",
  "بيتحضّر": "Preparing",
  "جاهز للاستلام": "Ready for pickup",
  "،": ",",
  "التنبيه بالصوت شغال": "Sound alerts on",
  "نبّهني بصوت لما يجهز": "Notify me when ready",
  "سيب الصفحة دي مفتوحة — هنرنّ ونهزّ الموبايل أول ما طلبك يجهز": "Leave this page open for a sound or vibration when your order is ready.",
  "الصفحة بتتحدث لوحدها": "This page updates automatically.",
  "المنيو": "Menu",
  "طاولة": "Table",
  "الطلب من الموبايل مش متاح دلوقتي — تقدر تتفرج على المنيو واطلب من الكاشير": "Browse the menu and order at the counter.",
  "اختار طلبك من هنا وابعته — وبعدين ادفع على الكاشير": "Choose your items, send your order, then pay at the counter.",
  "تابع طلبك الأخير": "Track your last order",
  "المنيو فاضي دلوقتي": "The menu is empty",
  "خلص": "Sold out",
  "ضيف": "Add",
  "عرض الطلب": "View order",
  "قفل": "Close",
  "اختار واحد أو أكتر": "Choose one or more",
  "اختار واحد": "Choose one",
  "اختار الحجم لـ": "Choose a size for",
  "اختار الحجم": "Choose a size",
  "إضافات": "Add-ons",
  "ملاحظة": "Note",
  "مثلًا": "Example",
  "سكر خفيف": "Less sugar",
  "أقل": "Less",
  "أكتر": "More",
  "ضيف للطلب": "Add to order",
  "اختار الأول": "Choose an option first",
  "اتضاف": "Added",
  "الإجمالي": "Total",
  "اسمك": "Your name",
  "علشان الكاشير ينادي عليك": "Name for pickup",
  "ملاحظة للطلب": "Order note",
  "اختياري": "Optional",
  "ابعت الطلب": "Send order",
  "بعد ما تبعت، اتفضل على الكاشير وادفع — وهنبدأ نحضّر طلبك": "After sending your order, pay at the counter so we can start preparing it.",
  "بيتبعت": "Sending",
  "حصل خطأ": "Something went wrong",
  "مش واصلين للمحل — اتأكد إنك على الواي فاي بتاعه وجرّب تاني": "Cannot reach the lounge. Check the Wi-Fi and try again.",
  "جرّب تاني": "Try again",
  "شكرًا لزيارتك — دي نسخة من فاتورتك": "Thanks for visiting. Here is a copy of your invoice.",
  "فاتورتك": "Your invoice"
};
const guestPattern = new RegExp(Object.keys(guestEnglish).sort((a,b) => b.length-a.length).join('|'), 'g');
function trackPage(o, nonce, base = '') {
  const s = getSettings(), cafe = s.cafe_name || 'crft';
  const logo = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s.receipt_logo || '') && s.receipt_logo.length < 400000 ? s.receipt_logo : '';
  const data = JSON.stringify(o || { step: 'gone' }).replace(/</g, '\\u003c'), placeJs = JSON.stringify(cafe).replace(/</g, '\\u003c');
  // the invoice's labels: Arabic + English always, like the printed invoice (passed as a value, so the page's English switch leaves them whole)
  const invJs = JSON.stringify({ kind: ['نوع الطلب','Order type'], dine_in: ['أوضة','Room'], takeaway: ['بيع سريع','Quick sale'], title: ['فاتورة ضريبية مبسطة', 'Simplified Tax Invoice'], vat_no: ['الرقم الضريبي', 'VAT No.'], cr: ['السجل التجاري', 'CR No.'],
    no: ['رقم الفاتورة', 'Invoice No.'], date: ['التاريخ', 'Date'], order: ['رقم الطلب', 'Order'], table: ['الأوضة', 'Room'], discount: ['الخصم', 'Discount'],
    service: ['الخدمة', 'Service'], net: ['الإجمالي غير شامل الضريبة', 'Total excl. VAT'], vat: ['ضريبة القيمة المضافة', 'VAT'], total: ['الإجمالي شامل الضريبة', 'Total incl. VAT'],
    paid: ['طريقة الدفع', 'Paid by'], cash: ['نقدي', 'Cash'], card: ['بطاقة', 'Card'], instapay: ['إنستا باي', 'InstaPay'], vodafone: ['فودافون كاش', 'Vodafone Cash'], mixed: ['دفع مقسّم', 'Split payment'], other: ['تحويل', 'Transfer'], qr: ['رمز الفاتورة الضريبية', 'Tax invoice QR code'],
    print: ['حفظ أو طباعة الفاتورة', 'Save or print the invoice'], cur: [s.currency || '', ''], digits: [currencyDigits(), 0] }).replace(/</g, '\\u003c');
  return guestPage`<!doctype html><html lang="${getSettings().language}" dir="${getSettings().language === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><meta name="theme-color" content="#f5efe6"><title>${trackEsc(cafe)} — طلبك</title><style>
:root{--bg:#f5efe6;--card:#fffdf9;--ink:#2a211c;--mute:#85776b;--line:#eadfd2;--soft:#f3ebe0;--brand:#7a4a2e;--brand2:#b9805a;
--ok:#1d8a4e;--okbg:#e5f5ec;--okline:#9fd8b6;--bad:#b42318;--badbg:#fdecea;--shadow:0 1px 2px rgba(60,40,20,.06),0 8px 24px rgba(60,40,20,.07)}
@media (prefers-color-scheme:dark){:root{--bg:#161210;--card:#211b17;--ink:#f4ede6;--mute:#ad9f93;--line:#352c26;--soft:#2a231e;--brand:#e0a77f;--brand2:#b9805a;
--ok:#54c98a;--okbg:#14301f;--okline:#24583a;--bad:#f28b80;--badbg:#3a1714;--shadow:none}}
*{box-sizing:border-box;margin:0}html{-webkit-text-size-adjust:100%}
body{background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;padding:20px 16px calc(28px + env(safe-area-inset-bottom));min-height:100vh}
.wrap,#main{max-width:440px;margin:0 auto;display:flex;flex-direction:column;gap:14px}#main{width:100%}
.top{display:flex;flex-direction:column;align-items:center;gap:8px;padding:4px 0 2px}
.logo{width:64px;height:64px;border-radius:18px;background:#fff;display:grid;place-items:center;box-shadow:var(--shadow);overflow:hidden;border:1px solid var(--line)}
.logo img{max-width:52px;max-height:52px}.cafe{font-weight:800;font-size:18px;letter-spacing:.3px;color:var(--brand)}
.card{background:var(--card);border:1px solid var(--line);border-radius:22px;padding:22px 20px;box-shadow:var(--shadow)}
.hero{text-align:center;padding:26px 20px 22px;transition:background .4s,border-color .4s}
.ic{width:84px;height:84px;margin:0 auto 12px;border-radius:50%;display:grid;place-items:center;background:var(--soft);color:var(--brand);position:relative}
.ic svg{width:44px;height:44px}
.pill{display:inline-block;font-size:13px;font-weight:700;color:var(--mute);background:var(--soft);border-radius:999px;padding:3px 12px;margin-bottom:10px}
.pill b{color:var(--ink);font-variant-numeric:tabular-nums}
html[lang="en"] .en,html[lang="en"] .net small{display:none}h1{font-size:26px;line-height:1.3;font-weight:800}.en{color:var(--mute);font-size:14px;direction:ltr;margin-top:2px}
.total{margin-top:12px;font-size:16px}.total b{font-size:22px;color:var(--brand)}.sub{margin-top:10px;font-size:15px;color:var(--ink);opacity:.85}.ago{margin-top:6px;font-size:13px;color:var(--mute)}
.bignum{font-size:64px;font-weight:900;line-height:1;margin:14px 0 4px;color:var(--ok);font-variant-numeric:tabular-nums;letter-spacing:1px}
.ready .hero{background:var(--okbg);border-color:var(--okline)}.ready .ic{background:var(--ok);color:#fff}.ready h1{color:var(--ok)}
.ready .ic:after{content:"";position:absolute;inset:-8px;border-radius:50%;border:3px solid var(--ok);opacity:0;animation:ring 1.8s ease-out infinite}
.cancelled .ic,.gone .ic,.rejected .ic{background:var(--badbg);color:var(--bad)}.cancelled h1,.gone h1,.rejected h1{color:var(--bad)}
.test .ic,.done .ic{background:var(--okbg);color:var(--ok)}
.steam path{animation:steam 2.4s ease-in-out infinite;opacity:0}.steam path:nth-child(2){animation-delay:.6s}.steam path:nth-child(3){animation-delay:1.2s}
.tl{list-style:none;padding:0;display:flex;flex-direction:column}
.tl li{display:flex;gap:14px;align-items:flex-start;position:relative;padding-bottom:18px}.tl li:last-child{padding-bottom:0}
.tl li:not(:last-child):before{content:"";position:absolute;right:11px;top:26px;bottom:2px;width:2px;background:var(--line)}
.tl li.d:not(:last-child):before{background:var(--brand)}.ready .tl li.d:not(:last-child):before{background:var(--ok)}
.dot{width:24px;height:24px;border-radius:50%;border:2px solid var(--line);background:var(--card);flex:none;display:grid;place-items:center;margin-top:1px}
.d .dot{background:var(--brand);border-color:var(--brand)}.ready .d .dot{background:var(--ok);border-color:var(--ok)}
.d .dot svg{width:13px;height:13px;color:#fff}.c .dot{border-color:var(--brand);box-shadow:0 0 0 4px var(--soft)}.c .dot:after{content:"";width:8px;height:8px;border-radius:50%;background:var(--brand);animation:blink 1.4s infinite}
.tl b{display:block;font-size:15px}.tl small{color:var(--mute);font-size:13px}.tl .t{opacity:.5}
h2{font-size:14px;color:var(--mute);font-weight:700;margin-bottom:8px}
.items{list-style:none;padding:0}.items li{display:flex;gap:12px;padding:10px 0;border-top:1px dashed var(--line)}.items li:first-child{border-top:0;padding-top:2px}
.q{flex:none;min-width:34px;height:28px;border-radius:9px;background:var(--soft);color:var(--brand);font-weight:800;display:grid;place-items:center;font-size:14px;font-variant-numeric:tabular-nums}
.items small{display:block;color:var(--mute);font-size:13px}
.alert{display:flex;flex-direction:column;gap:8px;align-items:center;text-align:center}
.btn{font:inherit;font-weight:700;width:100%;padding:13px 16px;border-radius:14px;border:0;background:var(--brand);color:#fff;cursor:pointer}
.btn.on{background:var(--soft);color:var(--brand)}.hint{font-size:13px;color:var(--mute)}
.net{display:none;background:var(--badbg);color:var(--bad);border-radius:14px;padding:10px 14px;font-size:14px;text-align:center}.net.show{display:block}
.foot{text-align:center;color:var(--mute);font-size:12px;padding-top:4px}
.inv .it{text-align:center;margin-bottom:12px}.inv .it b{display:block;font-size:17px}.inv .it small,.inv small{color:var(--mute);font-size:12px}
.ir{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:6px 0;font-size:14px}.ir b{white-space:nowrap;font-variant-numeric:tabular-nums}
.ir.big{font-size:17px;border-top:1px solid var(--line);margin-top:4px;padding-top:10px}.ir.big b{color:var(--brand)}
.inv hr{border:0;border-top:1px dashed var(--line);margin:8px 0}.inv .ln small{display:block}
.iqr{display:flex;flex-direction:column;align-items:center;gap:6px;margin-top:14px}.iqr img{width:170px;height:170px;image-rendering:pixelated;background:#fff;padding:8px;border-radius:12px}
.pbtn{margin-top:14px}
@media print{body{background:#fff;color:#000;padding:0}#main>.card:not(.inv),.net,.foot,.pbtn{display:none!important}.card{box-shadow:none;border:0;padding:0}.ir.big b{color:#000}}
@keyframes ring{0%{transform:scale(.9);opacity:.7}100%{transform:scale(1.35);opacity:0}}
@keyframes steam{0%{opacity:0;transform:translateY(4px)}40%{opacity:.9}100%{opacity:0;transform:translateY(-6px)}}
@keyframes blink{50%{opacity:.25}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}.steam path{opacity:.8}}
</style></head><body><div class="wrap" id="w">
<div class="top">${logo ? `<div class="logo"><img src="${logo}" alt=""></div>` : ''}<div class="cafe">${trackEsc(cafe)}</div></div>
<div class="net" id="net">⚠️ مش واصلين للمحل — اتأكد إنك متوصل بالواي فاي بتاعه<br><small dir="ltr">Can’t reach the lounge — check you’re on its Wi-Fi.</small></div>
<div id="main"></div>
<div class="foot" id="foot"></div></div>
<script nonce="${nonce}">
var CAFE=${placeJs},INV=${invJs},o=${data},last=o.step,ctx=null,fails=0,flash=null,rings=0,ringT=null;
var T={
pending:['طلبك وصل للكاشير','Sent to the counter','الكاشير هيقبل طلبك ونبدأ نحضّره — تدفع لما تستلم'],
rejected:['الكاشير مقدرش ياخد الطلب ده','Order not accepted','ممكن صنف يكون خلص — كلّم الكاشير'],
accepted:['طلبك اتقبل','Order accepted','هنجهّزه ونجيبه حالًا'],
waiting:['استلمنا طلبك','Order received','طلبك في الدور — هنبدأ فيه حالًا'],
preparing:['بنحضّر طلبك دلوقتي','Being prepared','البوفيه شغال عليه'],
ready:['طلبك جاهز!','Ready for pickup','اتفضل على الكاونتر وقول رقم طلبك'],
done:['بالهنا والشفا','Enjoy!','استلمت طلبك — نورتنا'],
cancelled:['الطلب ده اتلغى','Order cancelled','لو في حاجة مش مظبوطة كلّم الكاشير'],
test:['الموبايل وصل للمحل','Connected','تتبع الطلبات شغال على الموبايل ده'],
gone:['الكود ده مش شغال','Code expired','ممكن يكون الطلب قديم — اسأل الكاشير'],
invoice:['فاتورتك','Your invoice','شكرًا لزيارتك — دي نسخة من فاتورتك']};
var I={
pending:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/></svg>',
waiting:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/></svg>',
preparing:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><g class="steam"><path d="M8 2.5c-.6.8-.6 1.7 0 2.5"/><path d="M11.5 2.5c-.6.8-.6 1.7 0 2.5"/><path d="M15 2.5c-.6.8-.6 1.7 0 2.5"/></g><path d="M4 8h13v5a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6z"/><path d="M17 9.5h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M5 22h12"/></svg>',
ready:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
done:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
bad:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M7 7l10 10M17 7L7 17"/></svg>',
test:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19.5" r=".8" fill="currentColor"/></svg>'};
var TICK='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function e(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function num(){return '#'+String(o.number).padStart(3,'0')}
function d(s){return s?new Date(String(s).replace(' ','T')+'Z'):null}
function hm(s){var x=d(s);return x?x.toLocaleTimeString(document.documentElement.lang,{hour:'numeric',minute:'2-digit'}):''}
function ago(s){var m=Math.max(0,Math.round((Date.now()-d(s))/60000));return m<1?'دلوقتي':m===1?'من دقيقة':m===2?'من دقيقتين':m<=10?'من '+m+' دقايق':'من '+m+' دقيقة'}
function draw(){
var s=o.step,t=T[s]||T.gone,live=s==='waiting'||s==='preparing'||s==='pending',track=s==='waiting'||s==='preparing'||s==='ready'||s==='done';
document.getElementById('w').className='wrap '+s;
if(!flash)document.title=(s==='ready'?'✅ ':'')+(o.number?num()+' · ':'')+t[0]+' — '+CAFE;
var h='<div class="card hero"><div class="ic">'+(I[s]||(s==='cancelled'||s==='gone'||s==='rejected'?I.bad:I.waiting))+'</div>';
if(o.number&&s!=='ready')h+='<div class="pill">طلب رقم <b>'+num()+'</b></div>';else if(o.phone&&!o.number)h+='<div class="pill">طلب موبايل <b>📱 '+o.phone+'</b></div>';
h+='<h1>'+t[0]+'</h1>';
if(s==='ready')h+='<div class="bignum">'+num()+'</div>';
h+='<div class="sub">'+(o.room&&s==='pending'?'الكاشير هيقبل طلبك ويجيلك الأوضة — وبيتضاف على حسابها':o.room&&s==='ready'?'خليك مكانك — طلبك جاي لك':t[2])+(s==='pending'&&o.name&&!o.room?': <b>'+e(o.name)+'</b>':'')+'</div>';
if(o.room)h+='<div class="ago">الأوضة: <b>'+e(o.room)+'</b></div>';
if(s==='pending'&&o.total)h+='<div class="total">الحساب <b>'+Number(o.total).toFixed(${currencyDigits()})+' ${getSettings().currency}</b></div>';
if(o.name&&o.number&&s!=='pending')h+='<div class="ago">باسم '+e(o.name)+'</div>';
if(live&&o.at)h+='<div class="ago">طلبته '+ago(o.at)+'</div>';
h+='</div>';
if(track){
var st=[['استلمنا طلبك',o.at],['بيتحضّر',o.started_at],['جاهز للاستلام',o.ready_at]];
h+='<div class="card"><ol class="tl">'+st.map(function(x,i){var cls=i===0||s==='ready'||s==='done'?'d':s==='preparing'&&i===1?'c':'';
return '<li class="'+cls+'"><span class="dot">'+(cls==='d'?TICK:'')+'</span><div><b class="'+(cls?'':'t')+'">'+x[0]+'</b>'+(x[1]&&cls?'<small>'+hm(x[1])+'</small>':'')+'</div></li>'}).join('')+'</ol></div>';}
if(o.items&&o.items.length&&!o.invoice)h+='<div class="card"><h2>طلبك</h2><ul class="items">'+o.items.map(function(i){
return '<li><span class="q">'+i.qty+'×</span><div><b>'+e(i.name)+'</b>'+(i.options&&i.options.length?'<small>+ '+e(i.options.join('، '))+'</small>':'')+(i.note?'<small>“'+e(i.note)+'”</small>':'')+'</div></li>'}).join('')+'</ul></div>';
if(live)h+='<div class="card alert"><button class="btn'+(ctx?' on':'')+'" id="snd">'+(ctx?'🔔 التنبيه بالصوت شغال':'🔔 نبّهني بصوت لما يجهز')+'</button><div class="hint">سيب الصفحة دي مفتوحة — هنرنّ ونهزّ الموبايل أول ما طلبك يجهز.<br><span dir="ltr">Keep this page open — your phone will ring and buzz when it’s ready.</span></div></div>';
h+=invoice();
document.getElementById('main').innerHTML=h;
var b=document.getElementById('snd');if(b)b.onclick=function(){if(!ctx){try{ctx=new(window.AudioContext||window.webkitAudioContext)();beep(1)}catch(x){}}draw()};
var pb=document.getElementById('prn');if(pb)pb.onclick=function(){window.print()};
document.getElementById('foot').textContent=live?'الصفحة بتتحدث لوحدها':CAFE;}
function L(k,mid){return INV[k][0]+(mid||'')+' <small dir="ltr" style="white-space:nowrap">'+INV[k][1]+'</small>'}
function m(x){return e(INV.cur[0])+' '+Number(x||0).toFixed(INV.digits[0])}
function ir(l,v,big){return '<div class="ir'+(big?' big':'')+'"><span>'+l+'</span><b dir="ltr">'+v+'</b></div>'}
function invoice(){var v=o.invoice;if(!v)return '';
var when=new Date(v.at).toLocaleString('en-GB',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
var h='<div class="card inv"><div class="it"><b>'+e(v.seller)+'</b>'+(v.address?'<small>'+e(v.address)+'</small>':'')+'<div style="margin-top:6px;font-weight:700">'+L('title')+'</div></div>';
h+=ir(L('vat_no'),e(v.vat_number))+(v.cr_number?ir(L('cr'),e(v.cr_number)):'')+ir(L('no'),e(v.no))+ir(L('date'),e(when))+(o.number?ir(L('order'),num()):'')+(v.kind?ir(L('kind'),L(v.kind)):'')+(v.table?ir(L('table'),e(v.table)):'');
h+='<hr>'+v.lines.map(function(i){return '<div class="ir ln"><span>'+i.qty+' × '+e(i.name)+(i.options.length?'<small>+ '+e(i.options.join('، '))+'</small>':'')+'</span><b dir="ltr">'+m(i.amount)+'</b></div>'}).join('')+'<hr>';
if(v.discount)h+=ir(L('discount'),'-'+m(v.discount));
if(v.service)h+=ir(L('service',' <bdi dir="ltr">'+v.service_rate+'%</bdi>'),m(v.service));
h+=ir(L('net'),m(v.net))+ir(L('vat',' <bdi dir="ltr">'+v.rate+'%</bdi>'),m(v.vat))+ir(L('total'),m(v.total),1);
if(v.method_name)h+=ir(L('paid'),e(v.method_name));else if(v.method)h+=ir(L('paid'),L(v.method));
h+='<div class="iqr"><img src="'+v.qr+'" alt=""><small>'+L('qr')+'</small></div>';
return h+'<button class="btn on pbtn" id="prn">'+INV.print[0]+'<small dir="ltr" style="display:block;font-weight:600">'+INV.print[1]+'</small></button></div>'}
function beep(k){if(!ctx)return;try{ctx.resume&&ctx.resume()}catch(x){}for(var i=0;i<k;i++){var g=ctx.createGain(),os=ctx.createOscillator(),t=ctx.currentTime+i*.32;
os.type='sine';os.frequency.setValueAtTime(i%2?1046:784,t);os.connect(g);g.connect(ctx.destination);g.gain.setValueAtTime(.001,t);g.gain.exponentialRampToValueAtTime(.35,t+.02);g.gain.exponentialRampToValueAtTime(.001,t+.26);os.start(t);os.stop(t+.3)}}
function ring(){try{navigator.vibrate&&navigator.vibrate([500,200,500,200,500])}catch(x){}beep(4);rings++;if(rings<5)ringT=setTimeout(ring,7000)}
function stopRing(){clearTimeout(ringT);rings=99}
function startFlash(){if(flash)return;var on=0;flash=setInterval(function(){on=!on;document.title=on?'✅ طلبك جاهز! '+num():num()+' — '+CAFE},1000)}
function stopFlash(){if(flash){clearInterval(flash);flash=null;draw()}}
function poll(){if(o.step==='invoice'||o.step==='done'||o.step==='cancelled'||o.step==='gone'||o.step==='test'||o.step==='rejected')return;
fetch(location.pathname+'.json',{cache:'no-store'}).then(function(r){return r.json()}).then(function(j){fails=0;document.getElementById('net').className='net';o=j;
if(o.step!==last){if(o.step==='ready'){ring();if(document.hidden)startFlash()}else stopRing();last=o.step}draw()}).catch(function(){fails++;if(fails>=2)document.getElementById('net').className='net show'})}
draw();setInterval(poll,4000);setInterval(function(){if(o.step==='waiting'||o.step==='preparing')draw()},30000);
document.addEventListener('visibilitychange',function(){if(!document.hidden){stopFlash();poll()}});
document.addEventListener('click',function(ev){if(o.step==='ready'&&!(ev.target&&ev.target.id==='snd'))stopRing()});
</script></body></html>`;
}
// the menu on the customer's phone (📋 phone menu): live prices from crft Play, and — with phone orders on — a cart that sends the order to the cashier
function menuPage(nonce, table, base = '', code = '') {
  const s = getSettings(), cafe = s.cafe_name || 'crft';
  const M = liveMenu(), room = M.rooms?.find(r => r.name === table) || M.rooms?.find(r => String(r.id) === table); // a link with ?t=<room> has it chosen already
  if (M.rooms) table = '';
  const logo = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s.receipt_logo || '') && s.receipt_logo.length < 400000 ? s.receipt_logo : '';
  const js = v => JSON.stringify(v).replace(/</g, '\\u003c');
  return guestPage`<!doctype html><html lang="${getSettings().language}" dir="${getSettings().language === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><meta name="theme-color" content="#f5efe6"><title>${trackEsc(cafe)} — المنيو</title><style>
:root{--bg:#f5efe6;--card:#fffdf9;--ink:#2a211c;--mute:#85776b;--line:#eadfd2;--soft:#f3ebe0;--brand:#7a4a2e;--on:#fff;--bad:#b42318;--badbg:#fdecea;--ok:#1d8a4e;
--shadow:0 1px 2px rgba(60,40,20,.06),0 8px 24px rgba(60,40,20,.08)}
@media (prefers-color-scheme:dark){:root{--bg:#161210;--card:#211b17;--ink:#f4ede6;--mute:#ad9f93;--line:#352c26;--soft:#2a231e;--brand:#e0a77f;--on:#1b1411;--bad:#f28b80;--badbg:#3a1714;--ok:#54c98a;--shadow:none}}
*{box-sizing:border-box;margin:0}html{-webkit-text-size-adjust:100%;scroll-behavior:smooth;scroll-padding-top:64px}
body{background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;padding-bottom:calc(96px + env(safe-area-inset-bottom))}
button{font:inherit;color:inherit;cursor:pointer}input,textarea{font:inherit;color:var(--ink)}
.wrap{max-width:560px;margin:0 auto;padding:0 16px}
header{padding:22px 0 8px;display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center}
.logo{width:68px;height:68px;border-radius:20px;background:#fff;display:grid;place-items:center;box-shadow:var(--shadow);border:1px solid var(--line);overflow:hidden}.logo img{max-width:56px;max-height:56px}
.cafe{font-size:22px;font-weight:800;color:var(--brand)}.tag{font-size:13px;color:var(--mute)}.tbl{display:inline-block;background:var(--soft);border-radius:999px;padding:2px 12px;font-size:13px;font-weight:700;color:var(--brand)}
.note{margin:10px 0 0;padding:10px 14px;border-radius:14px;background:var(--soft);font-size:14px;text-align:center}.note a{color:var(--brand);font-weight:700}
.cats{position:sticky;top:0;z-index:5;background:var(--bg);display:flex;gap:8px;overflow-x:auto;padding:12px 0 10px;scrollbar-width:none;-webkit-overflow-scrolling:touch}.cats::-webkit-scrollbar{display:none}
.cats a{flex:none;text-decoration:none;color:var(--ink);background:var(--card);border:1px solid var(--line);border-radius:999px;padding:7px 15px;font-size:14px;font-weight:600;white-space:nowrap}
.cats a.on{background:var(--brand);border-color:var(--brand);color:var(--on)}
section{margin-top:14px}h2{font-size:18px;font-weight:800;margin:6px 2px 10px}
.it{display:flex;gap:12px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:14px 14px 14px 12px;margin-bottom:10px;box-shadow:var(--shadow)}
.it .tx{flex:1;min-width:0;overflow-wrap:anywhere}.it b{display:block;font-size:16px}.it p{font-size:13px;color:var(--mute);margin-top:2px}
.it img{flex:none;width:clamp(60px,19vw,88px);aspect-ratio:1;object-fit:cover;border-radius:12px}
.pr{display:block;margin-top:6px;font-weight:800;color:var(--brand);font-variant-numeric:tabular-nums}
.it.off{opacity:.55}.it.off .pr{color:var(--bad);font-weight:700}
.add{flex:none;width:42px;height:42px;border-radius:14px;border:0;background:var(--brand);color:var(--on);font-size:24px;line-height:1;display:grid;place-items:center}
.cnt{flex:none;min-width:42px;height:42px;border-radius:14px;background:var(--soft);color:var(--brand);font-weight:800;display:grid;place-items:center}
.bar{position:fixed;inset:auto 0 0 0;padding:12px 16px calc(12px + env(safe-area-inset-bottom));background:linear-gradient(transparent,var(--bg) 30%);z-index:10;display:none}.bar.show{display:block}
.bar button{display:flex;justify-content:space-between;align-items:center;width:100%;max-width:528px;margin:0 auto;border:0;border-radius:18px;background:var(--brand);color:var(--on);padding:15px 18px;font-weight:800;font-size:16px;box-shadow:0 8px 24px rgba(60,40,20,.25)}
.bar .n{background:rgba(255,255,255,.22);border-radius:999px;padding:1px 10px;margin-inline-start:8px;font-size:14px}
.ov{position:fixed;inset:0;background:rgba(20,14,10,.45);z-index:20;display:none;align-items:flex-end;justify-content:center}.ov.show{display:flex}
.sheet{background:var(--card);width:100%;max-width:560px;max-height:88vh;overflow:auto;border-radius:24px 24px 0 0;padding:18px 18px calc(18px + env(safe-area-inset-bottom));animation:up .22s ease-out}
.sh-h{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:6px}.sh-h b{font-size:19px}
.x{border:0;background:var(--soft);width:36px;height:36px;border-radius:12px;font-size:16px;flex:none}
.sheet h3{font-size:14px;color:var(--mute);margin:16px 0 8px}.req{color:var(--bad)}.muted{color:var(--mute);font-size:14px}
.chips{display:flex;flex-wrap:wrap;gap:8px}.chip{border:1.5px solid var(--line);background:var(--card);border-radius:12px;padding:8px 13px;font-size:15px}
.chip small{color:var(--mute)}.chip.on{border-color:var(--brand);background:var(--soft);color:var(--brand);font-weight:700}
.in{width:100%;border:1.5px solid var(--line);border-radius:12px;padding:11px 13px;background:var(--card)}.in:focus{outline:2px solid var(--brand);outline-offset:1px;border-color:transparent}
.row{display:flex;gap:10px;align-items:center;margin-top:18px}
.qty{display:flex;align-items:center;gap:4px;background:var(--soft);border-radius:14px;padding:4px}.qty button{border:0;background:var(--card);width:38px;height:38px;border-radius:11px;font-size:20px;font-weight:700;color:var(--brand)}
.qty span{min-width:28px;text-align:center;font-weight:800;font-variant-numeric:tabular-nums}
.btn{flex:1;border:0;border-radius:14px;background:var(--brand);color:var(--on);padding:14px 16px;font-weight:800;font-size:16px}.btn:disabled{opacity:.45}
.lines{list-style:none;padding:0;margin-top:6px}.lines li{display:flex;gap:10px;align-items:center;padding:12px 0;border-bottom:1px dashed var(--line)}
.lines .tx{flex:1;min-width:0}.lines small{display:block;color:var(--mute);font-size:13px}.lines .qty button{width:32px;height:32px;font-size:17px}
.sum{display:flex;justify-content:space-between;font-size:18px;font-weight:800;margin-top:14px}.sum span:last-child{color:var(--brand)}
.err{display:none;margin-top:12px;background:var(--badbg);color:var(--bad);border-radius:12px;padding:10px 12px;font-size:14px}.err.show{display:block}
.pay{margin-top:10px;font-size:13px;color:var(--mute);text-align:center}
.toast{position:fixed;left:50%;top:calc(14px + env(safe-area-inset-top));transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:9px 16px;border-radius:999px;font-size:14px;z-index:30;opacity:0;transition:opacity .2s;pointer-events:none}.toast.show{opacity:1}
.empty{text-align:center;color:var(--mute);padding:40px 0}
@keyframes up{from{transform:translateY(40px);opacity:.4}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
</style></head><body>
<div class="wrap"><header>${logo ? `<div class="logo"><img src="${logo}" alt=""></div>` : ''}<div class="cafe">${trackEsc(cafe)}</div><div class="tag">المنيو</div><div id="hd"></div></header>
<div id="menu"><div class="empty">…</div></div></div>
<div class="bar" id="bar"><button id="barbtn"></button></div>
<div class="ov" id="ov"><div class="sheet" id="sheet" role="dialog" aria-modal="true"></div></div><div class="toast" id="toast"></div>
<script nonce="${nonce}">
var evaluatePromo=${phonePricing.evaluate.toString()};
var M=${js(M)},ROOM=${js(room ? String(room.id) : '')},TABLE=${js(table || '')},BASE=${js(base)},cart=[],cur=null,sending=false,sig=JSON.stringify(M);
var CODE=${js(room ? code : '')};
if(M.rooms)try{if(ROOM)sessionStorage.setItem('crftRoom',ROOM);else ROOM=sessionStorage.getItem('crftRoom')||'';if(CODE)sessionStorage.setItem('crftCode',CODE);else CODE=sessionStorage.getItem('crftCode')||''}catch(x){}
try{cart=JSON.parse(sessionStorage.getItem('crftCart')||'[]')||[]}catch(x){cart=[]}
function $(id){return document.getElementById(id)}
function e(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function money(n){return Number(n).toFixed(${currencyDigits()})+' ${getSettings().currency}'}
function can(){return M.ordering&&M.open}
function save(){try{sessionStorage.setItem('crftCart',JSON.stringify(cart))}catch(x){}}
function deviceId(){var d='';try{d=localStorage.getItem('crftDevice')||''}catch(x){}if(!/^[0-9a-f]{32}$/.test(d)){var a=new Uint8Array(16);crypto.getRandomValues(a);d=Array.prototype.map.call(a,function(n){return('0'+n.toString(16)).slice(-2)}).join('');try{localStorage.setItem('crftDevice',d)}catch(x){}}return d}
function roomIn(){var r=null;(M.rooms||[]).forEach(function(x){if(String(x.id)===ROOM)r=x});return r}
function find(id){for(var i=0;i<M.items.length;i++)if(M.items[i].id===id)return M.items[i];return null}
function szOf(it,n){var z=null;(it.sizes||[]).forEach(function(x){if(x.name===n)z=x});return z}
function lineName(it,n){return n?it.name+' ('+n+')':it.name}
function priceText(i){if(!i.sizes||!i.sizes.length)return money(i.price);var p=i.sizes.map(function(z){return z.price}),lo=Math.min.apply(null,p),hi=Math.max.apply(null,p);return lo===hi?money(lo):money(lo)+' – '+money(hi)}
function unitOf(it,opts,sz){var z=szOf(it,sz);return (z?z.price:it.price)+it.options.filter(function(o){return opts.indexOf(o.name)>=0}).reduce(function(a,o){return a+o.price},0)}
function reprice(){cart=cart.filter(function(l){var it=find(l.item_id);if(!it||it.sold_out)return false;if((it.sizes||[]).length?!szOf(it,l.size):l.size)return false;l.name=lineName(it,l.size);l.options=l.options.filter(function(n){return it.options.some(function(o){return o.name===n})});l.unit=unitOf(it,l.options,l.size);return true});save()}
function inCart(id){return cart.filter(function(l){return l.item_id===id}).reduce(function(a,l){return a+l.qty},0)}
function toast(t){var el=$('toast');el.textContent=t;el.className='toast show';clearTimeout(toast.t);toast.t=setTimeout(function(){el.className='toast'},1600)}
function head(){var h='';if(TABLE)h+='<div class="tbl">طاولة '+e(TABLE)+'</div>';if(roomIn()&&can())h+='<div class="tbl">🎮 '+e(roomIn().name)+'</div>';
if(M.ordering&&!M.open)h+='<div class="note">الطلب من الموبايل مش متاح دلوقتي — تقدر تتفرج على المنيو واطلب من الكاشير</div>';
else if(M.ordering)h+='<div class="note">'+(M.rooms?'اختار طلبك وابعته من أوضتك — ويتضاف على حسابها':'اختار طلبك من هنا وابعته — والدفع لما تستلم')+'</div>';
var last=null;try{last=JSON.parse(localStorage.getItem('crftLast')||'null')}catch(x){}
if(last&&Date.now()-last.at<3*3600e3)h+='<div class="note">📦 <a href="'+BASE+'/p/'+e(last.token)+'">تابع طلبك الأخير</a></div>';
$('hd').innerHTML=h}
function render(){head();
if(!M.items.length){$('menu').innerHTML='<div class="empty">المنيو فاضي دلوقتي</div>';return bar()}
var h='<nav class="cats" id="cats">'+M.categories.map(function(c,i){return '<a href="#c'+c.id+'" class="'+(i?'':'on')+'">'+e(c.name)+'</a>'}).join('')+'</nav>';
M.categories.forEach(function(c){var list=M.items.filter(function(i){return i.category_id===c.id});
h+='<section id="c'+c.id+'"><h2>'+e(c.name)+'</h2>'+list.map(function(i){var n=inCart(i.id);
var photo=i.photo?'<img loading="lazy" src="'+BASE+'?photo='+e(i.photo)+'" alt="">':'';
return '<div class="it'+(i.sold_out?' off':'')+'" data-id="'+i.id+'">'+photo+'<div class="tx"><b>'+e(i.name)+'</b>'+(i.description?'<p>'+e(i.description)+'</p>':'')+
'<span class="pr">'+(i.sold_out?'خلص':priceText(i))+'</span></div>'+(can()&&!i.sold_out?(n?'<span class="cnt">'+n+'×</span>':'')+'<button class="add" aria-label="ضيف '+e(i.name)+'">+</button>':'')+'</div>'}).join('')+'</section>'});
$('menu').innerHTML=h;bar();spy()}
$('menu').addEventListener('error',function(ev){if(ev.target.tagName==='IMG')ev.target.remove()},true);
function bar(){var n=cart.reduce(function(a,l){return a+l.qty},0),t=cart.reduce(function(a,l){return a+l.unit*l.qty},0);
$('bar').className='bar'+(n&&can()?' show':'');$('barbtn').innerHTML='<span>عرض الطلب<span class="n">'+n+'</span></span><span>'+money(t)+'</span>'}
function spy(){var links=[].slice.call(document.querySelectorAll('.cats a'));if(!links.length)return;
var y=window.scrollY+90,on=links[0];links.forEach(function(a){var s=$(a.getAttribute('href').slice(1));if(s&&s.offsetTop<=y)on=a});
links.forEach(function(a){a.className=a===on?'on':''})}
function open(h){$('sheet').innerHTML=h;$('ov').className='ov show';document.body.style.overflow='hidden'}
function close(){$('ov').className='ov';document.body.style.overflow='';cur=null}
function szChip(z,i){return '<button class="chip'+(i?'':' on')+'" type="button" data-n="'+e(z.name)+'">'+e(z.name)+' <small>'+money(z.price)+'</small></button>'}
function chip(o){return '<button class="chip" type="button" data-n="'+e(o.name)+'">'+e(o.name)+(o.price?' <small>+'+money(o.price)+'</small>':'')+'</button>'}
function openItem(it){var picks=it.options.filter(function(o){return o.pick}),ex=it.options.filter(function(o){return !o.pick}),mix=picks.some(function(o){return o.multi});
cur={it:it,qty:1,picks:picks,mix:mix};var sizes=it.sizes||[];
var h='<div class="sh-h"><b>'+e(it.name)+'</b><button class="x" data-close aria-label="قفل">✕</button></div>'+(it.description?'<p class="muted">'+e(it.description)+'</p>':'');
if(sizes.length)h+='<h3>اختار الحجم <span class="req">*</span></h3><div class="chips" data-g="s">'+sizes.map(szChip).join('')+'</div>';
if(picks.length)h+='<h3>'+(mix?'اختار واحد أو أكتر':'اختار واحد')+' <span class="req">*</span></h3><div class="chips" data-g="p">'+picks.map(chip).join('')+'</div>';
if(ex.length)h+='<h3>إضافات</h3><div class="chips" data-g="x">'+ex.map(chip).join('')+'</div>';
h+='<h3>ملاحظة</h3><input class="in" id="inote" maxlength="100" placeholder="مثلًا: سكر خفيف">';
h+='<div class="row"><div class="qty"><button type="button" data-q="-1" aria-label="أقل">−</button><span id="iq">1</span><button type="button" data-q="1" aria-label="أكتر">+</button></div><button class="btn" id="iadd" type="button"></button></div>';
open(h);upd()}
function curSize(){var c=$('sheet').querySelector('[data-g="s"] .chip.on');return c?c.getAttribute('data-n'):''}
function sel(){return [].slice.call($('sheet').querySelectorAll('.chips:not([data-g="s"]) .chip.on')).map(function(c){return c.getAttribute('data-n')})}
function upd(){if(!cur)return;var s=sel(),ok=!cur.picks.length||s.some(function(n){return cur.picks.some(function(p){return p.name===n})});
$('iq').textContent=cur.qty;var b=$('iadd');b.disabled=!ok;b.textContent=(ok?'ضيف للطلب — ':'اختار الأول — ')+money(unitOf(cur.it,s,curSize())*cur.qty)}
function addLine(it,opts,note,qty,sz){sz=sz||'';var key=[it.id,sz,opts.slice().sort().join(','),note].join('|'),l=null;
for(var i=0;i<cart.length;i++)if(cart[i].key===key)l=cart[i];
if(l)l.qty=Math.min(20,l.qty+qty);else cart.push({key:key,item_id:it.id,name:lineName(it,sz),size:sz,options:opts,note:note,qty:qty,unit:unitOf(it,opts,sz)});
save();render();toast('اتضاف ✓ '+lineName(it,sz))}
function kindNow(){return M.rooms?(roomIn()?'dine_in':ROOM==='0'?'takeaway':''):TABLE?'dine_in':M.tables?'takeaway':''}
var orderKind=kindNow();
function payText(){return M.rooms&&!orderKind?'':roomIn()?'بعد ما تبعت، الكاشير هيقبل طلبك ويجيلك الأوضة — وبيتضاف على حساب '+e(roomIn().name):'بعد ما تبعت، الكاشير هيقبل طلبك ونبدأ نحضّره — والدفع لما تستلم'+(TABLE?' · طاولة '+e(TABLE):'')}
function openCart(){if(!cart.length)return close();if(M.rooms)orderKind=kindNow();var t=cart.reduce(function(a,l){return a+l.unit*l.qty},0),name='',phone='';try{name=localStorage.getItem('crftName')||'';phone=localStorage.getItem('crftPhone')||''}catch(x){}
var h='<div class="sh-h"><b>طلبك</b><button class="x" data-close aria-label="قفل">✕</button></div><ul class="lines">'+cart.map(function(l,i){
return '<li><div class="tx"><b>'+e(l.name)+'</b>'+(l.options.length?'<small>+ '+e(l.options.join('، '))+'</small>':'')+(l.note?'<small>“'+e(l.note)+'”</small>':'')+'<small>'+money(l.unit*l.qty)+'</small></div>'+
'<div class="qty"><button type="button" data-l="'+i+'" data-d="-1" aria-label="أقل">−</button><span>'+l.qty+'</span><button type="button" data-l="'+i+'" data-d="1" aria-label="أكتر">+</button></div></li>'}).join('')+'</ul>'+
(M.rooms?'<h3>انت في أنهي أوضة؟ <span class="req">*</span></h3><select class="in" id="croom" aria-label="انت في أنهي أوضة؟"><option value="">اختار أوضتك…</option>'+M.rooms.map(function(r){return '<option value="'+r.id+'">'+e(r.name)+'</option>'}).join('')+'<option value="0">مش في أوضة — هستلم من الكاونتر</option></select><div id="ccodebox"><h3>كود الأوضة <span class="req">*</span></h3><input class="in" id="ccode" inputmode="numeric" maxlength="4" autocomplete="off" dir="ltr" placeholder="٤ أرقام من الكاشير" value="'+e(CODE)+'"></div>':TABLE?'<h3>داخل المكان</h3>':M.tables?'<h3>سفري</h3>':'<select class="in" id="ckind" aria-label="اختار نوع الطلب"><option value="">اختار نوع الطلب</option><option value="dine_in">داخل المكان</option><option value="takeaway">سفري</option></select>')+
'<div id="cfees"></div><div class="sum"><span>الإجمالي</span><span id="camount"></span></div>'+
'<h3>اسمك <span class="req">*</span></h3><input class="in" id="cname" maxlength="30" autocomplete="given-name" placeholder="علشان الكاشير ينادي عليك" value="'+e(name)+'">'+
'<h3>رقم موبايلك <span class="req">*</span></h3><input class="in" id="cphone" type="tel" inputmode="tel" maxlength="20" autocomplete="tel" dir="ltr" placeholder="علشان نكلمك لو احتجنا" value="'+e(phone)+'">'+
'<h3>ملاحظة للطلب</h3><input class="in" id="cnote" maxlength="200" placeholder="اختياري">'+
'<div class="err" id="cerr"></div><div class="row"><button class="btn" id="csend" type="button">ابعت الطلب — '+money(t)+'</button></div>'+
'<div class="pay" id="cpay">'+payText()+'</div>';
open(h);
function codeBox(){$('ccodebox').style.display=roomIn()?'':'none'}
function price(){
  var scale=Math.pow(10,${currencyDigits()});
  function rounded(n){return Math.round((n+Number.EPSILON)*scale)/scale}
  var units=cart.map(function(l){
    var it=find(l.item_id),z=szOf(it,l.size),base=z?z.price:it.price,extras=rounded(l.unit-base);
    return {item_id:l.item_id,unit:rounded(base+extras),qty:l.qty,extras:extras};
  });
  var deal=evaluatePromo(M.promotions||[],units,orderKind,rounded);
  var subtotal=rounded(units.reduce(function(a,l){return a+l.qty*l.unit},0)-deal.saving);
  var service=orderKind==='dine_in'?rounded(subtotal*M.service/100):0,base=rounded(subtotal+service),tax=rounded(base*M.taxExtra/100);
  $('cfees').innerHTML=(rounded(subtotal+deal.saving-t)?'<div class="sum"><span>سفري</span><span>'+money(rounded(subtotal+deal.saving-t))+'</span></div>':'')+
    (deal.saving?'<div class="sum"><span>'+e(Array.from(new Set(deal.lines.filter(function(d){return d.saving}).map(function(d){return d.name}))).join(' · '))+'</span><span>−'+money(deal.saving)+'</span></div>':'')+(service?'<div class="sum"><span>رسوم الخدمة ('+M.service+'%)</span><span>'+money(service)+'</span></div>':'')+(tax?'<div class="sum"><span>الضريبة الإضافية</span><span>'+money(tax)+'</span></div>':'');
  $('camount').textContent=money(rounded(base+tax));
  $('csend').disabled=!orderKind;
  $('csend').textContent=orderKind?'ابعت الطلب — '+money(rounded(base+tax)):M.rooms?'اختار أوضتك الأول':'اختار نوع الطلب';
}
if($('croom')){$('croom').value=orderKind?ROOM:'';$('croom').onchange=function(){ROOM=this.value;try{sessionStorage.setItem('crftRoom',ROOM)}catch(x){}orderKind=kindNow();codeBox();$('cpay').innerHTML=payText();head();price()};codeBox();$('ccode').oninput=function(){CODE=this.value.trim();try{sessionStorage.setItem('crftCode',CODE)}catch(x){}}}
if($('ckind')){$('ckind').value=orderKind;$('ckind').onchange=function(){orderKind=this.value;price()}}
price()}
function send(){if(sending||!orderKind)return;var name=($('cname').value||'').trim(),err=$('cerr');err.className='err';
if(roomIn()&&CODE.length<4){err.textContent='اكتب كود الأوضة — هتلاقيه عند الكاشير';err.className='err show';$('ccode').focus();return}
if(name.length<2){err.textContent='اكتب اسمك علشان الكاشير ينادي عليك';err.className='err show';$('cname').focus();return}
var phone=($('cphone').value||'').replace(/[^0-9+]/g,'').replace(/^00/,'+');
if(!/^[+]?[0-9]{8,15}$/.test(phone)){err.textContent='اكتب رقم موبايل صحيح';err.className='err show';$('cphone').focus();return}
try{localStorage.setItem('crftName',name);localStorage.setItem('crftPhone',phone)}catch(x){}
sending=true;$('csend').disabled=true;$('csend').textContent='بيتبعت…';
fetch(BASE+'/order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({device:deviceId(),name:name,phone:phone,note:$('cnote').value,table:TABLE,room:M.rooms?ROOM:undefined,code:roomIn()?CODE:undefined,type:orderKind,items:cart.map(function(l){return{item_id:l.item_id,qty:l.qty,size:l.size||'',options:l.options,note:l.note}})})})
.then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})}).then(function(x){
if(!x.ok){if(x.j.code&&$('ccode'))$('ccode').focus();throw new Error(x.j.error||'حصل خطأ')}cart=[];save();try{localStorage.setItem('crftLast',JSON.stringify({token:x.j.token,at:Date.now()}))}catch(y){}location.href=BASE+'/p/'+x.j.token})
.catch(function(ex){sending=false;err.textContent=ex.message&&ex.message!=='Failed to fetch'?ex.message:'مش واصلين للمحل — اتأكد إنك على الواي فاي بتاعه وجرّب تاني';err.className='err show';$('csend').disabled=false;$('csend').textContent='جرّب تاني'})}
document.addEventListener('click',function(ev){var t=ev.target;
if(t.closest('[data-close]')||t===$('ov'))return close();
if(t.closest('#barbtn'))return openCart();
var add=t.closest('.add');if(add){var it=find(Number(add.closest('.it').getAttribute('data-id')));if(!it||!can())return;if(it.options.length||(it.sizes||[]).length)openItem(it);else addLine(it,[],'',1);return}
var c=t.closest('.chip');if(c&&cur){var g=c.parentNode.getAttribute('data-g');if(g==='s'||(g==='p'&&!cur.mix))[].slice.call(c.parentNode.children).forEach(function(x){x.classList.toggle('on',x===c)});else c.classList.toggle('on');return upd()}
var q=t.closest('[data-q]');if(q&&cur){cur.qty=Math.max(1,Math.min(20,cur.qty+Number(q.getAttribute('data-q'))));return upd()}
if(t.closest('#iadd')&&cur){var it2=cur.it,s=sel(),sz=curSize(),note=($('inote').value||'').trim(),qty=cur.qty;close();return addLine(it2,s,note,qty,sz)}
var d=t.closest('[data-d]');if(d){var l=cart[Number(d.getAttribute('data-l'))];if(l){l.qty+=Number(d.getAttribute('data-d'));if(l.qty<1)cart.splice(cart.indexOf(l),1);save();render();openCart()}return}
if(t.closest('#csend'))return send()});
document.addEventListener('keydown',function(ev){if(ev.key==='Escape')close()});
window.addEventListener('scroll',function(){if(!spy.t)spy.t=setTimeout(function(){spy.t=0;spy()},80)},{passive:true});
function refresh(){if(sending||document.hidden)return;fetch(BASE+'/menu.json',{cache:'no-store'}).then(function(r){return r.json()}).then(function(j){if(j.language!==M.language||j.tables!==M.tables){location.reload();return}var s=JSON.stringify(j);if(s===sig)return;sig=s;M=j;reprice();if(!$('ov').classList.contains('show'))render();else{head();bar()}}).catch(function(){})}
reprice();render();setInterval(refresh,30000);document.addEventListener('visibilitychange',refresh);
</script></body></html>`;
}
function trackEsc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  return { trackUrl, trackQr, trackOn, invoiceLinkOn, menuOn, phoneOrdersOn, guestBase, guestHandler, publicMenu, publicPhoto };
};
