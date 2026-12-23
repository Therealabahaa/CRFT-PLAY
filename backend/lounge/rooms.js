'use strict';

const { HttpError, num, str } = require('../validation');
const Pricing = require('../../public/lounge/pricing.js');

/* 🎮 Rooms with a clock. A room is a table (cafe_tables) with a kind (PS5, billiards…) and a price per hour, so drinks, bills, moving,
   splitting, tabs, shifts and refunds are the till's own. Only the time is kept here: a session (who, since when, which package) made of the
   periods it was played (play_segments: pauses are the gaps between them, and a room changed half-way keeps its own price).
   Stopping the clock puts the playtime on the room's bill as one more unpaid order; from then on it is money like any other order. */
const KINDS = ['PS5', 'PS4', 'xbox', 'pc', 'vr', 'billiards', 'pingpong', 'foosball', 'airhockey', 'other'];
const TIME_SETTINGS = { play_round_to: 1000, play_min_minutes: 600, play_grace_minutes: 60 };

module.exports = function rooms({
  db, tx, route, addCol, broadcast, getSettings, roundMoney, OPEN_TABLE, OWED, inDays,
  recalc, nextOrderNumber, enforceDiscountCap, needAbility, can, requireOwnShift, customerForSale, orderFull,
  removeTable, sameTableName, waNotify, arMoney, waWhen, planAllows,
}) {
  addCol('cafe_tables', 'kind', "TEXT NOT NULL DEFAULT ''"); // '' = a plain table: drinks only, no clock
  addCol('cafe_tables', 'rate', 'REAL NOT NULL DEFAULT 0'); // price per hour
  addCol('cafe_tables', 'status', "TEXT NOT NULL DEFAULT 'active'"); // active | maintenance
  addCol('cafe_tables', 'notes', "TEXT NOT NULL DEFAULT ''");
  addCol('cafe_tables', 'sort', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS play_packages (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT '', minutes INTEGER NOT NULL,
      price REAL NOT NULL, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS play_sessions (id INTEGER PRIMARY KEY, table_id INTEGER NOT NULL REFERENCES cafe_tables(id), order_id INTEGER, customer_id INTEGER,
      customer_name TEXT NOT NULL DEFAULT '', package_id INTEGER, package_name TEXT NOT NULL DEFAULT '', package_minutes INTEGER, package_price REAL,
      planned_minutes INTEGER, players INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', started_at INTEGER NOT NULL, ended_at INTEGER,
      minutes REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0, opened_by INTEGER, closed_by INTEGER, note TEXT NOT NULL DEFAULT '', cancelled TEXT NOT NULL DEFAULT '');
    CREATE UNIQUE INDEX IF NOT EXISTS play_one_live ON play_sessions(table_id) WHERE status != 'ended';
    CREATE INDEX IF NOT EXISTS play_ended ON play_sessions(ended_at); CREATE INDEX IF NOT EXISTS play_order ON play_sessions(order_id) WHERE order_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS play_segments (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES play_sessions(id) ON DELETE CASCADE,
      table_id INTEGER NOT NULL, rate REAL NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER);
    CREATE INDEX IF NOT EXISTS play_seg_session ON play_segments(session_id);`);

  const say = (en, ar) => (getSettings().language === 'ar' ? ar : en);
  const refuse = (status, en, ar, extra) => { throw new HttpError(status, say(en, ar), extra); };
  const pricing = () => { const s = getSettings(); return { round_to: num(s.play_round_to), min_minutes: num(s.play_min_minutes), grace_minutes: num(s.play_grace_minutes) }; };
  const segments = id => db.prepare('SELECT id, table_id, rate, start_at, end_at FROM play_segments WHERE session_id = ? ORDER BY id').all(id);
  const withSegments = s => s && { ...s, segments: segments(s.id) };
  const liveOn = tableId => withSegments(db.prepare("SELECT * FROM play_sessions WHERE table_id = ? AND status != 'ended'").get(tableId));
  function mustBeLive(tableId) {
    return liveOn(tableId) || refuse(409, 'No clock is running in this room', 'مفيش وقت شغال في الأوضة دي');
  }
  function roomRow(id) {
    return db.prepare('SELECT * FROM cafe_tables WHERE id = ? AND active = 1').get(Number(id)) || refuse(404, 'Room not found', 'الأوضة مش موجودة');
  }
  function freeRoom(id) {
    const r = roomRow(id);
    if (!r.kind) refuse(400, 'This is a plain table: it has no clock', 'دي ترابيزة عادية من غير وقت');
    if (r.status !== 'active') refuse(400, 'This room is under maintenance', 'الأوضة دي في الصيانة');
    if (liveOn(r.id)) refuse(409, 'This room is already playing', 'الأوضة دي شغالة بالفعل');
    return r;
  }
  const openSegment = (sid, r, at) => db.prepare('INSERT INTO play_segments(session_id, table_id, rate, start_at) VALUES (?,?,?,?)').run(sid, r.id, r.rate, at);
  const closeSegment = (sid, at) => db.prepare('UPDATE play_segments SET end_at = MAX(start_at, ?) WHERE session_id = ? AND end_at IS NULL').run(at, sid);
  const priced = (s, at = Date.now()) => { const p = Pricing.compute(s, pricing(), at); return { ...s, minutes: p.minutes, amount: roundMoney(p.amount), overtime: p.overtime }; };
  const changed = () => { broadcast('tables'); broadcast('orders'); };
  const hm = m => { const n = Math.round(m); return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0'); };
  const clock = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  // the room as the bill window sees it (GET /api/tables/:id carries it, so the till's own window can show the clock)
  function roomOf(tableId) {
    const r = db.prepare('SELECT id, name, kind, rate, status, notes FROM cafe_tables WHERE id = ?').get(tableId);
    if (!r?.kind) return null;
    const live = liveOn(tableId);
    // a clock stopped by mistake can go on: while nothing of its playtime is paid and it is still this room's bill
    const last = live ? null : db.prepare(`SELECT s.id, s.ended_at, s.minutes, s.amount FROM play_sessions s JOIN orders o ON o.id = s.order_id
      WHERE s.table_id = ? AND s.ended_at > ? AND o.table_id = s.table_id AND ${OPEN_TABLE} AND NOT EXISTS (SELECT 1 FROM order_payments p WHERE p.order_id = o.id)
      ORDER BY s.ended_at DESC LIMIT 1`).get(tableId, Date.now() - 30 * 60000) || null;
    return { ...r, session: live ? priced(live) : null, last, now: Date.now(), pricing: pricing() };
  }

  function floor() {
    const now = Date.now(), live = new Map();
    for (const s of db.prepare("SELECT * FROM play_sessions WHERE status != 'ended'").all()) live.set(s.table_id, withSegments(s));
    const next = new Map();
    for (const b of db.prepare("SELECT id, table_id, customer_name, phone, start_at, end_at FROM reservations WHERE status = 'booked' AND end_at > ? AND start_at < ? ORDER BY start_at DESC").all(now, now + 3 * 3600000)) next.set(b.table_id, b);
    const list = db.prepare(`SELECT t.id, t.name, t.seats, t.kind, t.rate, t.status, t.notes, t.sort, COUNT(o.id) open_orders, COALESCE(SUM(${OWED}), 0) total, MIN(o.created_at) since,
        COALESCE(SUM(o.guests), 0) guests, COALESCE(SUM(o.prep = 'held'), 0) held
      FROM cafe_tables t LEFT JOIN orders o ON o.table_id = t.id AND ${OPEN_TABLE} WHERE t.active = 1 GROUP BY t.id ORDER BY t.kind = '', t.sort, t.id`).all();
    return {
      now, pricing: pricing(), packages: packages(), kinds: KINDS,
      requests: planAllows('pro') ? db.prepare("SELECT COUNT(*) n FROM booking_requests WHERE status = 'pending' AND start_at >= ?").get(now).n : 0,
      rooms: list.map(t => ({ ...t, total: roundMoney(t.total), session: live.get(t.id) || null, reservation: next.get(t.id) || null })),
    };
  }

  // ---- the clock ----
  function start({ params, body, user }) {
    requireOwnShift(user, 'take orders');
    const id = tx(() => {
      const r = freeRoom(params.id), now = Date.now();
      let pkg = null;
      if (body.package_id) {
        pkg = db.prepare('SELECT * FROM play_packages WHERE id = ? AND active = 1').get(Number(body.package_id)) || refuse(404, 'Package not found', 'الباقة مش موجودة');
        if (pkg.kind && pkg.kind !== r.kind) refuse(400, 'This package is for another kind of room', 'الباقة دي لنوع تاني من الأوض');
      }
      // the last group's playtime is still to be paid: never mix two groups on one bill without being told
      if (body.same_bill !== true && db.prepare(`SELECT 1 FROM orders o JOIN play_sessions s ON s.order_id = o.id WHERE o.table_id = ? AND ${OPEN_TABLE} LIMIT 1`).get(r.id))
        refuse(409, 'The last group’s time in this room is not paid yet. Take the payment first, or start on the same bill.', 'وقت المجموعة اللي فاتت في الأوضة دي لسه مدفعش. حصّل الحساب الأول، أو ابدأ على نفس الفاتورة.', { unpaid: true });
      const customer = planAllows('pro') ? customerForSale.byPhone(body.customer_name, body.customer_phone) : null;
      const planned = pkg ? pkg.minutes : Math.min(1440, Math.max(0, parseInt(body.planned_minutes) || 0)) || null;
      const sid = Number(db.prepare(`INSERT INTO play_sessions(table_id, customer_id, customer_name, package_id, package_name, package_minutes, package_price, planned_minutes, players, started_at, opened_by, note)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(r.id, customer ?? null, str(body.customer_name, 60), pkg?.id ?? null, pkg?.name ?? '', pkg?.minutes ?? null, pkg?.price ?? null,
        planned, Math.min(99, Math.max(0, parseInt(body.players) || 0)), now, user.id, str(body.note, 200)).lastInsertRowid);
      openSegment(sid, r, now);
      if (body.reservation_id && !db.prepare("UPDATE reservations SET status = 'arrived', session_id = ? WHERE id = ? AND table_id = ? AND status = 'booked'").run(sid, Number(body.reservation_id), r.id).changes)
        refuse(409, 'This reservation has changed. Refresh and try again.', 'الحجز ده اتغير. حدّث وجرّب تاني.');
      return r.id;
    });
    changed();
    return roomOf(id);
  }
  function pause({ params }) {
    tx(() => { const s = mustBeLive(params.id); if (s.status !== 'active') refuse(409, 'The clock is already paused', 'الوقت متوقف بالفعل'); closeSegment(s.id, Date.now()); db.prepare("UPDATE play_sessions SET status = 'paused' WHERE id = ?").run(s.id); });
    changed(); return roomOf(Number(params.id));
  }
  function resume({ params }) {
    tx(() => { const s = mustBeLive(params.id); if (s.status !== 'paused') refuse(409, 'The clock is already running', 'الوقت شغال بالفعل'); openSegment(s.id, roomRow(params.id), Date.now()); db.prepare("UPDATE play_sessions SET status = 'active' WHERE id = ?").run(s.id); });
    changed(); return roomOf(Number(params.id));
  }
  // more (or less) time agreed, players, the customer's name, a note
  function change({ params, body }) {
    tx(() => {
      const s = mustBeLive(params.id);
      const planned = body.planned_minutes === undefined ? s.planned_minutes : Math.min(1440, Math.max(0, parseInt(body.planned_minutes) || 0)) || null;
      db.prepare('UPDATE play_sessions SET planned_minutes = ?, players = ?, customer_name = ?, note = ? WHERE id = ?').run(planned,
        body.players === undefined ? s.players : Math.min(99, Math.max(0, parseInt(body.players) || 0)), body.customer_name === undefined ? s.customer_name : str(body.customer_name, 60), body.note === undefined ? s.note : str(body.note, 200), s.id);
    });
    changed(); return roomOf(Number(params.id));
  }
  // moved to another room: the time so far keeps its price, the rest is at the new room's; the drinks go with them
  function move({ params, body }) {
    const from = Number(params.id), to = Number(body.to);
    tx(() => {
      const s = mustBeLive(from);
      if (from === to) refuse(400, 'Choose a different room', 'اختار أوضة تانية');
      const r = freeRoom(to), now = Date.now();
      if (db.prepare(`SELECT 1 FROM orders o WHERE o.table_id = ? AND ${OPEN_TABLE} LIMIT 1`).get(to)) refuse(409, 'That room still has an unpaid bill', 'الأوضة دي لسه عليها فاتورة مدفعتش');
      if (s.status === 'active') { closeSegment(s.id, now); openSegment(s.id, r, now); }
      db.prepare('UPDATE play_sessions SET table_id = ? WHERE id = ?').run(to, s.id);
      db.prepare(`UPDATE orders SET table_id = ? WHERE table_id = ? AND payment_status = 'unpaid' AND status != 'cancelled' AND account_id IS NULL`).run(to, from);
    });
    changed(); return roomOf(to);
  }

  // stop the clock; the playtime becomes an unpaid order on the room's bill
  function endClock(s, room, user, { at, expected, discount } = {}) {
    let now = Date.now();
    const lastStart = Math.max(...s.segments.map(g => g.start_at));
    if (at && at <= now && now - at < 15 * 60000 && at >= lastStart) now = at; // the moment the cashier was shown the price
    closeSegment(s.id, now);
    const done = priced(withSegments(s), now);
    if (expected !== undefined && expected !== null && Math.abs(num(expected) - done.amount) > 0.009)
      refuse(409, 'The price changed while the window was open. Look at it again.', 'السعر اتغير والشباك مفتوح. راجعه تاني.', { changed: true });
    let orderId = null;
    if (done.amount > 0) {
      const pct = Math.round(num(discount) * 100) / 100;
      if (!(pct >= 0 && pct <= 100)) refuse(400, 'The discount must be from 0 to 100%', 'الخصم لازم يكون من ٠ إلى ١٠٠٪');
      if (pct > 0) needAbility(user, 'give_discounts');
      const what = s.package_id ? s.package_name : say('Playtime', 'وقت اللعب');
      const parts = done.segments.map(g => `${clock(g.start_at)}–${clock(g.end_at || now)}`), rates = [...new Set(done.segments.map(g => g.rate))];
      const note = [parts.length > 4 ? `${parts[0].split('–')[0]}–${parts.at(-1).split('–')[1]}` : parts.join(' · '),
        s.package_id ? (done.overtime >= 1 ? say(`+${hm(done.overtime)} extra`, `+${hm(done.overtime)} زيادة`) : '') : say(`${rates.join(' / ')} per hour`, `${rates.join(' / ')} في الساعة`)].filter(Boolean).join(' · ');
      orderId = Number(db.prepare(`INSERT INTO orders(number, token, type, table_id, customer_id, guest_name, source, discount_type, discount_value, note, user_id, prep)
        VALUES (?,?,'dine_in',?,?,?,'pos','percent',?,'',?,'done')`).run(nextOrderNumber(), require('node:crypto').randomBytes(8).toString('hex'), room.id, s.customer_id, s.customer_name, pct, user.id).lastInsertRowid);
      db.prepare('INSERT INTO order_items(order_id, item_id, name, unit_price, qty, options, note) VALUES (?, NULL, ?, ?, 1, ?, ?)').run(orderId, `${what} — ${room.name} (${hm(done.minutes)})`, done.amount, '[]', note);
      recalc(orderId);
      if (pct > 0) enforceDiscountCap(orderId, can(user, 'discounts') ? 'admin' : 'cashier');
    }
    db.prepare("UPDATE play_sessions SET status = 'ended', ended_at = ?, minutes = ?, amount = ?, order_id = ?, closed_by = ? WHERE id = ?").run(now, done.minutes, done.amount, orderId, user.id, s.id);
    return orderId;
  }
  function stop({ params, body, user }) {
    requireOwnShift(user, 'take orders');
    const orderId = tx(() => endClock(mustBeLive(params.id), roomRow(params.id), user, { at: num(body.at), expected: body.expected, discount: body.discount }));
    changed();
    return { order: orderId ? orderFull(orderId) : null };
  }
  // one bill per group: this room stops, and everything on it (time and drinks) goes on another room's or table's bill
  function join({ params, body, user }) {
    requireOwnShift(user, 'take orders');
    const from = Number(params.id), to = Number(body.to);
    tx(() => {
      if (from === to) refuse(400, 'Choose a different room', 'اختار أوضة تانية');
      roomRow(to);
      endClock(mustBeLive(from), roomRow(from), user);
      db.prepare(`UPDATE orders SET table_id = ? WHERE table_id = ? AND payment_status = 'unpaid' AND status != 'cancelled' AND account_id IS NULL`).run(to, from);
    });
    changed(); return { to };
  }
  // stopped by mistake: the clock goes on from now, and the playtime comes off the bill (nothing of it was paid)
  function reopen({ params, user }) {
    requireOwnShift(user, 'take orders');
    tx(() => {
      const r = freeRoom(params.id), last = roomOf(r.id)?.last;
      if (!last) refuse(409, 'This clock can no longer be continued', 'الوقت ده مينفعش يكمل');
      const orderId = db.prepare('SELECT order_id FROM play_sessions WHERE id = ?').get(last.id).order_id;
      db.prepare("UPDATE play_sessions SET status = 'active', ended_at = NULL, minutes = 0, amount = 0, order_id = NULL, closed_by = NULL WHERE id = ?").run(last.id);
      db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
      openSegment(last.id, r, Date.now());
    });
    changed(); return roomOf(Number(params.id));
  }
  // started by mistake: nothing charged. After the first minutes only someone who may refund can do it, and the owner is told.
  function cancel({ params, body, user }) {
    needAbility(user, 'cancel_orders');
    const out = tx(() => {
      const s = priced(mustBeLive(params.id)), r = roomRow(params.id);
      if (s.minutes > 5 && !can(user, 'refunds')) refuse(403, 'After 5 minutes only someone allowed to refund can cancel the time', 'بعد ٥ دقايق إلغاء الوقت لازم حد مسموح له بالمرتجع');
      const reason = str(body.reason, 200);
      if (!reason) refuse(400, 'Write why the time is cancelled', 'اكتب سبب إلغاء الوقت');
      closeSegment(s.id, Date.now());
      db.prepare("UPDATE play_sessions SET status = 'ended', ended_at = ?, minutes = ?, amount = 0, closed_by = ?, cancelled = ? WHERE id = ?").run(Date.now(), s.minutes, user.id, reason, s.id);
      return { s, r, reason };
    });
    waNotify('important', `❌ إلغاء وقت من غير حساب — ${out.r.name}\nلعب ${hm(out.s.minutes)} (${arMoney(out.s.amount)})\nالسبب: ${out.reason}\nبواسطة ${user.name} — ${waWhen()}`);
    changed(); return { ok: true };
  }

  // ---- setting rooms and packages up ----
  function roomFields(b, was = {}) {
    const name = b.name === undefined ? was.name : str(b.name, 40);
    if (!name) refuse(400, 'Give the room a name', 'اكتب اسم الأوضة');
    const kind = b.kind === undefined ? was.kind || '' : String(b.kind || '');
    if (kind && !KINDS.includes(kind)) refuse(400, 'Choose what kind of room it is', 'اختار نوع الأوضة');
    const rate = b.rate === undefined ? was.rate || 0 : Number(b.rate);
    if (kind && !(rate > 0 && rate <= 1e6)) refuse(400, 'Enter the price per hour', 'اكتب سعر الساعة');
    const status = b.status === undefined ? was.status || 'active' : b.status === 'maintenance' ? 'maintenance' : 'active';
    return [name, kind, kind ? roundMoney(rate) : 0, status, b.notes === undefined ? was.notes || '' : str(b.notes, 120), Math.min(99, Math.max(1, parseInt(b.seats ?? was.seats) || 2))];
  }
  function saveRoom({ params, body }) {
    const id = Number(params?.id) || 0, was = id ? roomRow(id) : {}, f = roomFields(body, was);
    sameTableName(f[0], id);
    if (id && liveOn(id) && (!f[1] || f[3] !== 'active')) refuse(409, 'Stop the clock in this room first', 'اقفل الوقت في الأوضة دي الأول');
    const saved = id ? (db.prepare('UPDATE cafe_tables SET name=?, kind=?, rate=?, status=?, notes=?, seats=? WHERE id=?').run(...f, id), id)
      : Number(db.prepare('INSERT INTO cafe_tables(name, kind, rate, status, notes, seats, sort) VALUES (?,?,?,?,?,?, (SELECT COALESCE(MAX(sort),0)+1 FROM cafe_tables))').run(...f).lastInsertRowid);
    broadcast('tables'); return { id: saved };
  }
  function deleteRoom({ params }) {
    const id = Number(params.id);
    if (liveOn(id)) refuse(409, 'Stop the clock in this room first', 'اقفل الوقت في الأوضة دي الأول');
    if (db.prepare("SELECT 1 FROM reservations WHERE table_id = ? AND status = 'booked' AND end_at > ?").get(id, Date.now())) refuse(409, 'This room has reservations. Cancel or move them first.', 'الأوضة دي عليها حجوزات. الغيها أو انقلها الأول.');
    if (db.prepare('SELECT 1 FROM play_sessions WHERE table_id = ? UNION SELECT 1 FROM reservations WHERE table_id = ? UNION SELECT 1 FROM booking_requests WHERE table_id = ?').get(id, id, id)) {
      if (db.prepare(`SELECT 1 FROM orders o WHERE o.table_id = ? AND ${OPEN_TABLE}`).get(id)) refuse(400, 'This room has an open bill. Take the payment first.', 'الأوضة دي عليها فاتورة مفتوحة. حصّلها الأول.');
      db.prepare('UPDATE cafe_tables SET active = 0 WHERE id = ?').run(id); // its name stays on what was played
      broadcast('tables'); return { ok: true };
    }
    return removeTable({ params });
  }
  const packages = (all = false) => db.prepare(`SELECT * FROM play_packages ${all ? '' : 'WHERE active = 1'} ORDER BY active DESC, minutes, id`).all();
  function savePackage({ params, body }) {
    const name = str(body.name, 40), minutes = parseInt(body.minutes) || 0, price = Number(body.price), kind = String(body.kind || '');
    if (!name) refuse(400, 'Give the package a name', 'اكتب اسم الباقة');
    if (!(minutes > 0 && minutes <= 1440)) refuse(400, 'Enter how long the package is, in minutes', 'اكتب مدة الباقة بالدقايق');
    if (!(price >= 0 && price <= 1e6) || body.price === '' || body.price == null) refuse(400, 'Enter the package price', 'اكتب سعر الباقة');
    if (kind && !KINDS.includes(kind)) refuse(400, 'Choose what kind of room it is for', 'اختار نوع الأوضة');
    const f = [name, kind, minutes, roundMoney(price), body.active === false || body.active === 0 ? 0 : 1], id = Number(params?.id) || 0;
    if (id) { if (!db.prepare('UPDATE play_packages SET name=?, kind=?, minutes=?, price=?, active=? WHERE id=?').run(...f, id).changes) refuse(404, 'Package not found', 'الباقة مش موجودة'); }
    else db.prepare('INSERT INTO play_packages(name, kind, minutes, price, active) VALUES (?,?,?,?,?)').run(...f);
    broadcast('tables'); return { ok: true };
  }
  function deletePackage({ params }) { db.prepare('DELETE FROM play_packages WHERE id = ?').run(Number(params.id)); broadcast('tables'); return { ok: true }; } // a session keeps its package's name, minutes and price

  // ---- reports: how the rooms were used. Money = the playtime orders that were paid, after their discount.
  function usage(from, to) {
    const rows = db.prepare(`SELECT s.id, s.table_id, t.name, t.kind, s.started_at, s.ended_at, s.minutes, s.package_name, s.cancelled, o.payment_status,
        CASE WHEN o.payment_status = 'paid' THEN o.total ELSE 0 END paid, CASE WHEN o.payment_status = 'unpaid' AND o.status != 'cancelled' THEN o.total ELSE 0 END owed
      FROM play_sessions s JOIN cafe_tables t ON t.id = s.table_id LEFT JOIN orders o ON o.id = s.order_id
      WHERE s.status = 'ended' AND ${inDays("datetime(s.ended_at / 1000, 'unixepoch')")}`).all(from, to);
    const group = key => {
      const m = new Map();
      for (const r of rows) {
        if (r.cancelled) continue;
        const k = key(r), g = m.get(k) || { key: k, name: r.name, kind: r.kind, sessions: 0, minutes: 0, revenue: 0 };
        g.sessions++; g.minutes += r.minutes; g.revenue = roundMoney(g.revenue + r.paid); m.set(k, g);
      }
      return [...m.values()].map(g => ({ ...g, minutes: Math.round(g.minutes), per_hour: g.minutes >= 1 ? roundMoney(g.revenue / (g.minutes / 60)) : 0 })).sort((a, b) => b.revenue - a.revenue || b.minutes - a.minutes);
    };
    const played = rows.filter(r => !r.cancelled), hours = Array(24).fill(0);
    for (const r of played) for (const g of segments(r.id)) for (let t = g.start_at; t < (g.end_at || t); ) { // minutes played in each hour of the day
      const d = new Date(t), next = Math.min(g.end_at, new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime());
      if (!(next > t)) break;
      hours[d.getHours()] += (next - t) / 60000; t = next;
    }
    const sum = k => played.reduce((a, r) => a + r[k], 0);
    return { totals: { sessions: played.length, minutes: Math.round(sum('minutes')), revenue: roundMoney(sum('paid')), owed: roundMoney(sum('owed')), cancelled: rows.length - played.length,
      average: played.length ? Math.round(sum('minutes') / played.length) : 0 }, rooms: group(r => r.table_id), kinds: group(r => r.kind), packages: group(r => r.package_name).filter(g => g.key), hours: hours.map(Math.round) };
  }
  // what is being played now, for the dashboard, the bot and the end of a shift
  function playing() {
    const list = floor().rooms.filter(r => r.kind);
    return { rooms: list.length, free: list.filter(r => !r.session && r.status === 'active').length, live: list.filter(r => r.session).map(r => { const s = priced(r.session); return { id: r.id, name: r.name, kind: r.kind, status: s.status, minutes: Math.round(s.minutes), amount: s.amount, owed: r.total,
      left: s.planned_minutes ? Math.round(s.planned_minutes - s.minutes) : null }; }) };
  }

  function saveSettings(body, put) {
    for (const [k, max] of Object.entries(TIME_SETTINGS)) {
      if (body[k] === undefined) continue;
      const n = Number(body[k]);
      if (!(n >= 0 && n <= max)) refuse(400, 'Check the time and rounding numbers', 'راجع أرقام الوقت والتقريب');
      put(k, String(n));
    }
    for (const k of ['play_sound', 'online_booking']) if (body[k] !== undefined) put(k, body[k] === '1' || body[k] === true ? '1' : '0');
  }

  const TILL = ['cashier', 'waiter'];
  route('GET', '/api/rooms', TILL, floor);
  route('POST', '/api/rooms', [], saveRoom);
  route('PUT', '/api/rooms/:id', [], saveRoom);
  route('DELETE', '/api/rooms/:id', [], deleteRoom);
  route('POST', '/api/rooms/:id/start', TILL, start);
  route('POST', '/api/rooms/:id/pause', TILL, pause);
  route('POST', '/api/rooms/:id/resume', TILL, resume);
  route('POST', '/api/rooms/:id/change', TILL, change);
  route('POST', '/api/rooms/:id/move', ['cashier'], ctx => { needAbility(ctx.user, 'move_tables'); return move(ctx); });
  route('POST', '/api/rooms/:id/join', ['cashier'], ctx => { needAbility(ctx.user, 'move_tables'); return join(ctx); });
  route('POST', '/api/rooms/:id/stop', ['cashier'], stop);
  route('POST', '/api/rooms/:id/reopen', ['cashier'], reopen);
  route('POST', '/api/rooms/:id/cancel', ['cashier'], cancel);
  route('GET', '/api/play-packages', [], () => packages(true));
  route('POST', '/api/play-packages', [], savePackage);
  route('PUT', '/api/play-packages/:id', [], savePackage);
  route('DELETE', '/api/play-packages/:id', [], deletePackage);
  route('GET', '/api/reports/rooms', [], ({ query }) => {
    const ok = d => /^\d{4}-\d\d-\d\d$/.test(d || ''), today = new Date().toLocaleDateString('sv');
    return usage(ok(query.from) ? query.from : today, ok(query.to) ? query.to : today);
  });
  const isPlaytime = orderId => !!db.prepare('SELECT 1 FROM play_sessions WHERE order_id = ?').get(Number(orderId));
  return { KINDS, roomOf, floor, playing, usage, packages, saveSettings, isPlaytime, say };
};
