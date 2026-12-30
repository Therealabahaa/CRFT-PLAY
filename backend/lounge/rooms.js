'use strict';

const { randomInt } = require('node:crypto');
const { HttpError, num, str } = require('../validation');
const Pricing = require('../../public/lounge/pricing.js');

/* 🎮 Rooms with a clock. A room is a table (cafe_tables) with a kind (PS5, billiards…) and a price per hour, so drinks, bills, moving,
   splitting, tabs, shifts and refunds are the till's own. Only the time is kept here: a session (who, since when, which package) made of the
   periods it was played (play_segments: pauses are the gaps between them, and a room changed half-way keeps its own price).
   Stopping the clock puts the playtime on the room's bill as one more unpaid order; from then on it is money like any other order. */
const KINDS = ['PS5', 'PS4', 'xbox', 'pc', 'vr', 'billiards', 'pingpong', 'foosball', 'airhockey', 'other'];
const TIME_SETTINGS = { play_round_to: 1000, play_min_minutes: 600, play_grace_minutes: 60 };

module.exports = function rooms({
  db, tx, route, addCol, broadcast, getSettings, roundMoney, OPEN_TABLE, OWED,
  recalc, nextOrderNumber, enforceDiscountCap, needAbility, can, requireOwnShift, customerForSale, orderFull,
  removeTable, sameTableName, waNotify, discountGiven, arMoney, waWhen, planAllows, guestBase, qrDataUri, consoles,
  nowMs = Date.now, // the time the clocks go by (server.js)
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
    CREATE INDEX IF NOT EXISTS play_seg_session ON play_segments(session_id);
    CREATE INDEX IF NOT EXISTS play_customer ON play_sessions(customer_id) WHERE customer_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_customer_phone ON customers(phone);
    CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id) WHERE customer_id IS NOT NULL;`);
  // 🔑 the group's own code, asked for with an order from a phone (phone.js): made when the time starts, no good once it stops, never used again within a day
  addCol('play_sessions', 'code', "TEXT NOT NULL DEFAULT ''");
  // 🏷 a discount agreed while they play waits here for the bill; discount_big = given by someone the cashier's limit does not apply to
  addCol('play_sessions', 'discount_type', "TEXT NOT NULL DEFAULT 'percent'");
  addCol('play_sessions', 'discount_value', 'REAL NOT NULL DEFAULT 0');
  addCol('play_sessions', 'discount_big', 'INTEGER NOT NULL DEFAULT 0');
  addCol('play_sessions', 'discount_by', 'INTEGER'); // who gave it: the owner is told when it lands on the bill
  addCol('play_sessions', 'start_was', 'INTEGER'); // 🕐 the start time before anyone corrected it; NULL = never corrected
  // 🎮 the agreed minutes at which the console went off by itself (consoles.js): the clock waits there, and a longer time or "Continue" goes on from it
  addCol('play_sessions', 'time_up', 'INTEGER');
  function newCode() {
    for (;;) {
      const code = String(randomInt(1000, 10000));
      if (!db.prepare("SELECT 1 FROM play_sessions WHERE code = ? AND (status != 'ended' OR ended_at > ?)").get(code, nowMs() - 86400000)) return code;
    }
  }
  for (const s of db.prepare("SELECT id FROM play_sessions WHERE status != 'ended' AND code = ''").all()) db.prepare('UPDATE play_sessions SET code = ? WHERE id = ?').run(newCode(), s.id); // rooms already playing when this version was installed
  const phonesOrder = () => getSettings().phone_orders === '1' && !!guestBase();
  const shown = s => s && (phonesOrder() ? s : { ...s, code: '' }); // on the screens only while customers can order from their phones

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
    if (!r.kind) refuse(400, 'This one has no clock: it is for drinks only', 'دي من غير وقت، للمشروبات بس');
    if (r.status !== 'active') refuse(400, 'This room is under maintenance', 'الأوضة دي في الصيانة');
    if (liveOn(r.id)) refuse(409, 'This room is already playing', 'الأوضة دي شغالة بالفعل');
    return r;
  }
  const openSegment = (sid, r, at) => db.prepare('INSERT INTO play_segments(session_id, table_id, rate, start_at) VALUES (?,?,?,?)').run(sid, r.id, r.rate, at);
  const closeSegment = (sid, at) => db.prepare('UPDATE play_segments SET end_at = MAX(start_at, ?) WHERE session_id = ? AND end_at IS NULL').run(at, sid);
  const priced = (s, at = nowMs()) => { const p = Pricing.compute(s, pricing(), at); return { ...s, minutes: p.minutes, amount: roundMoney(p.amount), net: roundMoney(Pricing.afterDiscount(s, p.amount)), overtime: p.overtime }; };
  // drinks a customer has just asked for from their phone go where the bill goes
  const phoneFollows = (from, to) => db.prepare("UPDATE phone_orders SET table_id = ?, tbl = (SELECT name FROM cafe_tables WHERE id = ?) WHERE table_id = ? AND status = 'pending'").run(to, to, from);
  const changed = () => { broadcast('tables'); broadcast('orders'); consoles()?.sync(); };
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
      ORDER BY s.ended_at DESC LIMIT 1`).get(tableId, nowMs() - 30 * 60000) || null;
    return { ...r, session: live ? priced(shown(live)) : null, last, now: nowMs(), pricing: pricing(), console: consoles()?.shown(tableId) ?? null };
  }

  function floor() {
    const now = nowMs(), live = new Map();
    for (const s of db.prepare("SELECT * FROM play_sessions WHERE status != 'ended'").all()) live.set(s.table_id, withSegments(shown(s)));
    const next = new Map();
    for (const b of db.prepare("SELECT id, table_id, customer_name, phone, start_at, end_at FROM reservations WHERE status = 'booked' AND end_at > ? AND start_at < ? ORDER BY start_at DESC").all(now, now + 3 * 3600000)) next.set(b.table_id, b);
    const list = db.prepare(`SELECT t.id, t.name, t.seats, t.kind, t.rate, t.status, t.notes, t.sort, COUNT(o.id) open_orders, COALESCE(SUM(${OWED}), 0) total, MIN(o.created_at) since
      FROM cafe_tables t LEFT JOIN orders o ON o.table_id = t.id AND ${OPEN_TABLE} WHERE t.active = 1 GROUP BY t.id ORDER BY t.kind = '', t.sort, t.id`).all();
    return {
      now, pricing: pricing(), packages: packages(), kinds: KINDS,
      requests: planAllows('pro') ? db.prepare("SELECT COUNT(*) n FROM booking_requests WHERE status = 'pending' AND start_at >= ?").get(now).n : 0,
      rooms: list.map(t => ({ ...t, total: roundMoney(t.total), session: live.get(t.id) || null, reservation: next.get(t.id) || null, console: consoles()?.shown(t.id) ?? null })),
    };
  }

  // ---- what is agreed when a room starts, and can be corrected while it plays ----
  function packageFor(id, r) {
    const pkg = db.prepare('SELECT * FROM play_packages WHERE id = ? AND active = 1').get(Number(id)) || refuse(404, 'Package not found', 'الباقة مش موجودة');
    if (pkg.kind && pkg.kind !== r.kind) refuse(400, 'This package is for another kind of room', 'الباقة دي لنوع تاني من الأوض');
    return pkg;
  }
  // body: discount_type + discount_value, or the older discount (%). was = the discount they already have: it stays as it is unless it is changed
  function discountOf(body, user, was = {}) {
    const old = { type: was.discount_type === 'amount' ? 'amount' : 'percent', value: num(was.discount_value), big: was.discount_big ? 1 : 0, by: was.discount_by ?? null };
    if (body.discount_value === undefined && body.discount === undefined) return old;
    const type = body.discount_value !== undefined && body.discount_type === 'amount' ? 'amount' : 'percent', raw = Number(body.discount_value ?? body.discount ?? 0);
    if (!(raw >= 0 && raw <= (type === 'percent' ? 100 : 1e6))) refuse(400, type === 'percent' ? 'The discount must be from 0 to 100%' : 'Check the discount amount', type === 'percent' ? 'الخصم لازم يكون من ٠ إلى ١٠٠٪' : 'راجع مبلغ الخصم');
    const value = type === 'percent' ? Math.round(raw * 100) / 100 : roundMoney(raw);
    if (value === old.value && (type === old.type || !value)) return old;
    needAbility(user, 'give_discounts');
    const big = can(user, 'discounts') ? 1 : 0, s = getSettings();
    if (!big) { // a cashier's limit is said straight away where it can be; the bill checks all of it again when the clock stops
      const cap = Math.min(100, Math.max(0, num(s.max_discount, 20))), most = s.max_discount_egp === '' ? Infinity : num(s.max_discount_egp, Infinity);
      if (type === 'percent' ? value > cap : value > most)
        refuse(400, `A discount above ${type === 'percent' ? cap + '%' : most} needs the owner (or a manager allowed to give big discounts)`, `خصم أكتر من ${type === 'percent' ? cap + '٪' : most} محتاج المالك (أو مدير مسموح له بالخصومات الكبيرة)`);
    }
    return { type, value, big, by: value ? user.id : null };
  }
  // when they really came in: someone forgot to start the clock. Never in the future, over 12 hours ago, or while others were playing in the room.
  function startTime(value, tableId, sid = 0, oldest = Infinity) {
    const now = nowMs();
    let at = Number(value);
    if (!Number.isFinite(at) || at <= 0) refuse(400, 'Check the start time', 'راجع وقت البداية');
    if (at > now + 60000) refuse(400, 'The start time can’t be in the future', 'وقت البداية مينفعش يكون لسه مجاش');
    at = Math.min(Math.round(at), now);
    if (at < Math.min(now - 12 * 3600000, oldest)) refuse(400, 'The start time can be up to 12 hours ago', 'وقت البداية ممكن يرجع لحد ١٢ ساعة بس');
    const busy = db.prepare("SELECT MAX(g.end_at) t FROM play_segments g JOIN play_sessions s ON s.id = g.session_id WHERE g.table_id = ? AND s.id != ? AND s.cancelled = ''").get(tableId, sid).t || 0;
    if (at < busy) {
      if (busy - at >= 60000) refuse(409, `Others were playing in this room until ${clock(busy)}`, `كان فيه ناس بتلعب في الأوضة دي لحد ${clock(busy)}`);
      at = busy; // the same minute: a time is typed without its seconds
    }
    return at;
  }

  // ---- the clock ----
  function start({ params, body, user }) {
    requireOwnShift(user, 'take orders');
    const id = tx(() => {
      const r = freeRoom(params.id), now = body.started_at ? startTime(body.started_at, r.id) : nowMs();
      const pkg = body.package_id ? packageFor(body.package_id, r) : null, off = discountOf(body, user);
      // the last group's playtime is still to be paid: never mix two groups on one bill without being told
      if (body.same_bill !== true && db.prepare(`SELECT 1 FROM orders o JOIN play_sessions s ON s.order_id = o.id WHERE o.table_id = ? AND ${OPEN_TABLE} LIMIT 1`).get(r.id))
        refuse(409, 'The last group’s time in this room is not paid yet. Take the payment first, or start on the same bill.', 'وقت المجموعة اللي فاتت في الأوضة دي لسه مدفعش. حصّل الحساب الأول، أو ابدأ على نفس الفاتورة.', { unpaid: true });
      const customer = planAllows('pro') && body.customer_declined !== true ? customerForSale.forRoom(body.customer_name, body.customer_phone) : null;
      const planned = pkg ? pkg.minutes : Math.min(1440, Math.max(0, parseInt(body.planned_minutes) || 0)) || null;
      const sid = Number(db.prepare(`INSERT INTO play_sessions(table_id, customer_id, customer_name, package_id, package_name, package_minutes, package_price, planned_minutes, players, started_at, opened_by, note, code, discount_type, discount_value, discount_big, discount_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(r.id, customer?.id ?? null, body.customer_declined === true ? '' : str(body.customer_name || customer?.name, 60), pkg?.id ?? null, pkg?.name ?? '', pkg?.minutes ?? null, pkg?.price ?? null,
        planned, Math.min(99, Math.max(0, parseInt(body.players) || 0)), now, user.id, str(body.note, 200), newCode(), off.type, off.value, off.big, off.by).lastInsertRowid);
      openSegment(sid, r, now);
      if (body.reservation_id && !db.prepare("UPDATE reservations SET status = 'arrived', session_id = ? WHERE id = ? AND table_id = ? AND status = 'booked'").run(sid, Number(body.reservation_id), r.id).changes)
        refuse(409, 'This reservation has changed. Refresh and try again.', 'الحجز ده اتغير. حدّث وجرّب تاني.');
      return r.id;
    });
    changed();
    return roomOf(id);
  }
  function pause({ params }) {
    tx(() => { const s = mustBeLive(params.id); if (s.status !== 'active') refuse(409, 'The clock is already paused', 'الوقت متوقف بالفعل'); closeSegment(s.id, nowMs()); db.prepare("UPDATE play_sessions SET status = 'paused' WHERE id = ?").run(s.id); });
    changed(); return roomOf(Number(params.id));
  }
  function resume({ params }) {
    tx(() => { const s = mustBeLive(params.id); if (s.status !== 'paused') refuse(409, 'The clock is already running', 'الوقت شغال بالفعل'); openSegment(s.id, roomRow(params.id), nowMs()); db.prepare("UPDATE play_sessions SET status = 'active' WHERE id = ?").run(s.id); });
    changed(); return roomOf(Number(params.id));
  }
  // ---- the agreed time is over and the room's console goes off by itself (consoles.js) ----
  const stoppedByTime = s => s.status === 'paused' && !!s.time_up && s.time_up === s.planned_minutes;
  const overBy = (s, now = nowMs()) => (s.status === 'active' && s.planned_minutes && s.time_up !== s.planned_minutes ? Pricing.compute(s, pricing(), now).minutes - s.planned_minutes : -1e6);
  // the rooms whose time has just run out, once for each time agreed
  const due = () => db.prepare("SELECT * FROM play_sessions WHERE status = 'active' AND planned_minutes > 0 AND time_up IS NOT planned_minutes").all().map(withSegments).filter(s => overBy(s) >= 0).map(s => s.table_id);
  // off = the console did go off: the clock waits with it. The seconds that took are not charged; when nobody was there to turn it off (this PC was
  // closed) they did play on, and that is. → false when more time was agreed meanwhile
  // slack: minutes. The lounge PC says it is over, and its clock and the main copy's can be a few seconds apart.
  function timeUp(tableId, off = true, slack = 0) {
    const done = tx(() => {
      const now = nowMs(), s = liveOn(tableId), left = s ? -overBy(s, now) : 1; // one “now”: a millisecond over the agreed time would cost a whole step of the rounding
      if (left > slack || !s.planned_minutes) return false;
      const over = Math.max(0, -left);
      db.prepare('UPDATE play_sessions SET time_up = planned_minutes WHERE id = ?').run(s.id);
      if (!off) return true;
      closeSegment(s.id, over <= 2 ? Math.floor(now - over * 60000) : now);
      db.prepare("UPDATE play_sessions SET status = 'paused' WHERE id = ?").run(s.id);
      return true;
    });
    if (done) changed();
    return done;
  }
  // more (or less) time agreed, when they came in, a package, a discount, players, the customer's name, a note
  function change({ params, body, user }) {
    const later = tx(() => {
      const s = mustBeLive(params.id), r = roomRow(params.id);
      const later = body.started_at === undefined ? null : moveStart(s, body.started_at, r, user);
      const off = discountOf(body, user, s);
      db.prepare('UPDATE play_sessions SET discount_type = ?, discount_value = ?, discount_big = ?, discount_by = ? WHERE id = ?').run(off.type, off.value, off.big, off.by, s.id);
      let pkg = null;
      if (body.package_id !== undefined && (Number(body.package_id) || null) !== s.package_id) { // the package they already have keeps the price it was sold at
        pkg = body.package_id ? packageFor(body.package_id, r) : null;
        db.prepare('UPDATE play_sessions SET package_id = ?, package_name = ?, package_minutes = ?, package_price = ? WHERE id = ?').run(pkg?.id ?? null, pkg?.name ?? '', pkg?.minutes ?? null, pkg?.price ?? null, s.id);
      }
      const planned = body.planned_minutes === undefined ? (pkg ? pkg.minutes : s.planned_minutes) : Math.min(1440, Math.max(0, parseInt(body.planned_minutes) || 0)) || null;
      const customer = planAllows('pro') && body.customer_phone !== undefined ? customerForSale.forRoom(body.customer_name, body.customer_phone) : null;
      if (customer) { // they gave their number after the room was started: the drinks so far are theirs too
        db.prepare('UPDATE play_sessions SET customer_id = ? WHERE id = ?').run(customer.id, s.id);
        db.prepare(`UPDATE orders SET customer_id = ? WHERE id IN (SELECT o.id FROM orders o WHERE o.table_id = ? AND o.customer_id IS NULL AND ${OPEN_TABLE} AND o.created_at >= datetime(? / 1000, 'unixepoch'))`).run(customer.id, s.table_id, s.started_at);
      }
      db.prepare('UPDATE play_sessions SET planned_minutes = ?, players = ?, customer_name = ?, note = ? WHERE id = ?').run(planned,
        body.players === undefined ? s.players : Math.min(99, Math.max(0, parseInt(body.players) || 0)), body.customer_name === undefined ? s.customer_name : str(body.customer_name || customer?.name, 60), body.note === undefined ? s.note : str(body.note, 200), s.id);
      if (stoppedByTime(s) && planned !== s.planned_minutes && (!planned || planned > priced(s).minutes)) { // more time for a room whose console went off: they play on
        openSegment(s.id, r, nowMs());
        db.prepare("UPDATE play_sessions SET status = 'active' WHERE id = ?").run(s.id);
      }
      return later;
    });
    if (later) waNotify('important', `🕐 وقت البداية اتأخر — ${later.name}\nكان ${clock(later.from)} وبقى ${clock(later.to)} (أقل ${hm((later.to - later.from) / 60000)})\nبواسطة ${user.name} — ${waWhen()}`);
    changed(); return roomOf(Number(params.id));
  }
  // earlier charges more: anyone who runs the clocks may do it. Later charges less, so it follows the rule of cancelling: past 5 minutes it takes
  // someone allowed to refund, and the owner is told (→ what to tell them).
  function moveStart(s, value, r, user) {
    const first = s.segments[0], at = startTime(value, first.table_id, s.id, first.start_at);
    if (at === first.start_at) return null;
    if (first.end_at && at >= first.end_at) refuse(400, `They paused or changed room at ${clock(first.end_at)}: the start has to be before that`, `وقفوا الوقت أو غيروا الأوضة الساعة ${clock(first.end_at)}: البداية لازم تكون قبلها`);
    if (at - (s.start_was ?? first.start_at) > 5 * 60000 && !can(user, 'refunds')) refuse(403, 'Only someone allowed to refund can make the start more than 5 minutes later', 'تأخير البداية أكتر من ٥ دقايق لازم حد مسموح له بالمرتجع');
    db.prepare('UPDATE play_segments SET start_at = ? WHERE id = ?').run(at, first.id);
    db.prepare('UPDATE play_sessions SET started_at = ?, start_was = COALESCE(start_was, ?) WHERE id = ?').run(at, first.start_at, s.id);
    return at > first.start_at ? { name: r.name, from: first.start_at, to: at } : null;
  }
  // moved to another room: the time so far keeps its price, the rest is at the new room's; the drinks go with them
  function move({ params, body }) {
    const from = Number(params.id), to = Number(body.to);
    tx(() => {
      const s = mustBeLive(from);
      if (from === to) refuse(400, 'Choose a different room', 'اختار أوضة تانية');
      const r = freeRoom(to), now = nowMs();
      if (db.prepare(`SELECT 1 FROM orders o WHERE o.table_id = ? AND ${OPEN_TABLE} LIMIT 1`).get(to)) refuse(409, 'That room still has an unpaid bill', 'الأوضة دي لسه عليها فاتورة مدفعتش');
      if (s.status === 'active') { closeSegment(s.id, now); openSegment(s.id, r, now); }
      db.prepare('UPDATE play_sessions SET table_id = ? WHERE id = ?').run(to, s.id);
      db.prepare(`UPDATE orders SET table_id = ? WHERE table_id = ? AND payment_status = 'unpaid' AND status != 'cancelled' AND account_id IS NULL`).run(to, from);
      phoneFollows(from, to);
    });
    changed(); return roomOf(to);
  }

  // stop the clock; the playtime becomes an unpaid order on the room's bill
  function endClock(s, room, user, { at, expected, ...body } = {}) {
    let now = nowMs();
    const lastStart = Math.max(...s.segments.map(g => g.start_at));
    if (at && at <= now && now - at < 15 * 60000 && at >= lastStart) now = at; // the moment the cashier was shown the price
    closeSegment(s.id, now);
    const done = priced(withSegments(s), now);
    if (expected !== undefined && expected !== null && Math.abs(num(expected) - done.amount) > 0.009)
      refuse(409, 'The price changed while the window was open. Look at it again.', 'السعر اتغير والشباك مفتوح. راجعه تاني.', { changed: true });
    let orderId = null, by = null;
    if (done.amount > 0) {
      const off = discountOf(body, user, s);
      by = off.by;
      const what = s.package_id ? s.package_name : say('Playtime', 'وقت اللعب');
      const parts = done.segments.map(g => `${clock(g.start_at)}–${clock(g.end_at || now)}`), rates = [...new Set(done.segments.map(g => g.rate))];
      const note = [parts.length > 4 ? `${parts[0].split('–')[0]}–${parts.at(-1).split('–')[1]}` : parts.join(' · '),
        s.package_id ? (done.overtime >= 1 ? say(`+${hm(done.overtime)} extra`, `+${hm(done.overtime)} زيادة`) : '') : say(`${rates.join(' / ')} per hour`, `${rates.join(' / ')} في الساعة`)].filter(Boolean).join(' · ');
      orderId = Number(db.prepare(`INSERT INTO orders(number, token, type, table_id, customer_id, guest_name, source, discount_type, discount_value, note, user_id, prep)
        VALUES (?,?,'dine_in',?,?,?,'pos',?,?,'',?,'done')`).run(nextOrderNumber(), require('node:crypto').randomBytes(8).toString('hex'), room.id, s.customer_id, s.customer_name, off.type, off.value, user.id).lastInsertRowid);
      db.prepare('INSERT INTO order_items(order_id, item_id, name, unit_price, qty, options, note) VALUES (?, NULL, ?, ?, 1, ?, ?)').run(orderId, `${what} — ${room.name} (${hm(done.minutes)})`, done.amount, '[]', note);
      recalc(orderId);
      if (off.value > 0) enforceDiscountCap(orderId, off.big || can(user, 'discounts') ? 'admin' : 'cashier'); // one a manager gave is not refused to the cashier who takes the money
    }
    db.prepare("UPDATE play_sessions SET status = 'ended', ended_at = ?, minutes = ?, amount = ?, order_id = ?, closed_by = ? WHERE id = ?").run(now, done.minutes, done.amount, orderId, user.id, s.id);
    return { orderId, room: room.name, by };
  }
  // Two clocks were running in one room when the lounge's two copies were joined (backend/sync/rooms.js): this one stops, and its time goes on the
  // room's bill. → what the owner is told
  function stopForJoin(sid, at) {
    const s = withSegments(db.prepare("SELECT * FROM play_sessions WHERE id = ? AND status != 'ended'").get(sid));
    if (!s) return null;
    const room = db.prepare('SELECT id, name FROM cafe_tables WHERE id = ?').get(s.table_id) || { id: s.table_id, name: '' };
    if (at) closeSegment(sid, at);
    const { orderId } = endClock(withSegments(s), room, { id: s.opened_by, role: 'admin', owner: true });
    if (at) db.prepare('UPDATE play_sessions SET ended_at = ? WHERE id = ?').run(at, sid);
    return { room: room.name, started_at: s.started_at, order: orderId ? db.prepare('SELECT id, number, total FROM orders WHERE id = ?').get(orderId) : null };
  }
  // the owner hears of a discount once, when the clock stops: only then is it known how much money it is
  function tellDiscount({ orderId, room, by }, user) {
    if (orderId) discountGiven(orderFull(orderId), user, { room, givenBy: by && by !== user.id ? db.prepare('SELECT name FROM users WHERE id = ?').get(by)?.name : '' });
  }
  function stop({ params, body, user }) {
    requireOwnShift(user, 'take orders');
    const done = tx(() => endClock(mustBeLive(params.id), roomRow(params.id), user, { at: num(body.at), expected: body.expected, discount: body.discount, discount_type: body.discount_type, discount_value: body.discount_value }));
    tellDiscount(done, user);
    changed();
    return { order: done.orderId ? orderFull(done.orderId) : null };
  }
  // one bill per group: this room stops, and everything on it (time and drinks) goes on another room's or table's bill
  function join({ params, body, user }) {
    requireOwnShift(user, 'take orders');
    const from = Number(params.id), to = Number(body.to);
    const done = tx(() => {
      if (from === to) refuse(400, 'Choose a different room', 'اختار أوضة تانية');
      roomRow(to);
      const done = endClock(mustBeLive(from), roomRow(from), user);
      db.prepare(`UPDATE orders SET table_id = ? WHERE table_id = ? AND payment_status = 'unpaid' AND status != 'cancelled' AND account_id IS NULL`).run(to, from);
      phoneFollows(from, to);
      return done;
    });
    tellDiscount(done, user);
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
      openSegment(last.id, r, nowMs());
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
      closeSegment(s.id, nowMs());
      db.prepare("UPDATE play_sessions SET status = 'ended', ended_at = ?, minutes = ?, amount = 0, closed_by = ?, cancelled = ? WHERE id = ?").run(nowMs(), s.minutes, user.id, reason, s.id);
      return { s, r, reason };
    });
    waNotify('important', `❌ إلغاء وقت من غير حساب — ${out.r.name}\nلعب ${hm(out.s.minutes)} (${arMoney(out.s.amount)})\nالسبب: ${out.reason}\nبواسطة ${user.name} — ${waWhen()}`);
    changed(); return { ok: true };
  }

  // ---- ordering from the room by phone ----
  // a slip for this group: its QR opens the menu with their room and code already filled in
  function orderSlip({ params }) {
    if (!phonesOrder()) refuse(409, 'Ordering from the phone is switched off (Settings → Online menu)', 'الطلب من الموبايل مقفول (الإعدادات ← المنيو الأونلاين)');
    const s = mustBeLive(params.id), r = roomRow(params.id);
    return { name: r.name, code: s.code, qr: qrDataUri(`${guestBase()}?t=${r.id}&c=${s.code}`) };
  }
  // the QR to stick up in each room: it chooses the room, and the code is still asked for
  function roomStickers() {
    if (!guestBase()) refuse(409, 'Put your menu online first', 'حط المنيو أونلاين الأول');
    return db.prepare("SELECT id, name FROM cafe_tables WHERE active = 1 AND kind != '' ORDER BY sort, id").all().map(r => ({ ...r, qr: qrDataUri(`${guestBase()}?t=${r.id}`) }));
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
    if (db.prepare("SELECT 1 FROM reservations WHERE table_id = ? AND status = 'booked' AND end_at > ?").get(id, nowMs())) refuse(409, 'This room has reservations. Cancel or move them first.', 'الأوضة دي عليها حجوزات. الغيها أو انقلها الأول.');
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

  // what is being played now, for the dashboard, the bot and the end of a shift
  function playing() {
    const list = floor().rooms.filter(r => r.kind);
    return { rooms: list.length, free: list.filter(r => !r.session && r.status === 'active').length, live: list.filter(r => r.session).map(r => { const s = priced(r.session); return { id: r.id, name: r.name, kind: r.kind, status: s.status, minutes: Math.round(s.minutes), amount: s.net, owed: r.total,
      left: s.planned_minutes ? Math.round(s.planned_minutes - s.minutes) : null }; }) };
  }

  function saveSettings(body, put) {
    for (const [k, max] of Object.entries(TIME_SETTINGS)) {
      if (body[k] === undefined) continue;
      const n = Number(body[k]);
      if (!(n >= 0 && n <= max)) refuse(400, 'Check the time and rounding numbers', 'راجع أرقام الوقت والتقريب');
      put(k, String(n));
    }
    for (const k of ['play_sound', 'online_booking', 'ps_control', 'ps_time_up_off']) if (body[k] !== undefined) put(k, body[k] === '1' || body[k] === true ? '1' : '0');
  }

  const TILL = ['cashier', 'waiter'];
  route('GET', '/api/rooms', TILL, floor);
  route('GET', '/api/rooms/qr', [], roomStickers);
  route('GET', '/api/rooms/:id/slip', TILL, orderSlip);
  route('POST', '/api/rooms', [], saveRoom);
  route('PUT', '/api/rooms/:id', [], saveRoom);
  route('DELETE', '/api/rooms/:id', [], deleteRoom);
  for (const [name, run] of Object.entries({ start, pause, resume, change })) route('POST', `/api/rooms/:id/${name}`, TILL, ctx => { needAbility(ctx.user, 'rooms_clock'); return run(ctx); });
  // the lounge PC, when the main copy is on the crft server: the agreed time is over and it turned the console off (consoles.js)
  route('POST', '/api/rooms/:id/time-up', 'public', ({ params, body, till }) => { if (!till) refuse(404, 'Not found', 'مش موجود'); return { done: timeUp(Number(params.id), body.off !== false, 0.2) }; });
  route('POST', '/api/rooms/:id/move', ['cashier'], ctx => { needAbility(ctx.user, 'move_tables'); return move(ctx); });
  route('POST', '/api/rooms/:id/join', ['cashier'], ctx => { needAbility(ctx.user, 'move_tables'); return join(ctx); });
  route('POST', '/api/rooms/:id/stop', ['cashier'], stop);
  route('POST', '/api/rooms/:id/reopen', ['cashier'], reopen);
  route('POST', '/api/rooms/:id/cancel', ['cashier'], cancel);
  route('GET', '/api/play-packages', [], () => packages(true));
  route('POST', '/api/play-packages', [], savePackage);
  route('PUT', '/api/play-packages/:id', [], savePackage);
  route('DELETE', '/api/play-packages/:id', [], deletePackage);
  const isPlaytime = orderId => !!db.prepare('SELECT 1 FROM play_sessions WHERE order_id = ?').get(Number(orderId));
  return { KINDS, roomOf, floor, playing, packages, saveSettings, isPlaytime, say, due, timeUp, stopForJoin };
};
