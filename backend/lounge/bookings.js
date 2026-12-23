'use strict';

const crypto = require('node:crypto');
const { HttpError, str } = require('../validation');

/* 📅 Reservations: made at the till, or asked for by a customer on crft.live/m/<name> (they wait here until someone confirms them).
   A room is never booked twice for the same time. Times are kept in milliseconds. */
const HOURS = [0.5, 1, 1.5, 2, 3, 4, 5, 6, 8], DAY = 86400000;

module.exports = function bookings({ db, tx, route, broadcast, getSettings, planAllows, guestBase, publicMenu, waNotify, waWhen }) {
  db.exec(`CREATE TABLE IF NOT EXISTS reservations (id INTEGER PRIMARY KEY, table_id INTEGER NOT NULL REFERENCES cafe_tables(id), customer_name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
      start_at INTEGER NOT NULL, end_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'booked', notes TEXT NOT NULL DEFAULT '', user_id INTEGER, session_id INTEGER, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS reservations_start ON reservations(start_at);
    CREATE TABLE IF NOT EXISTS booking_requests (id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'pending', table_id INTEGER NOT NULL REFERENCES cafe_tables(id),
      name TEXT NOT NULL, phone TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL, notes TEXT NOT NULL, device TEXT NOT NULL, ip TEXT NOT NULL, created_at INTEGER NOT NULL,
      reservation_id INTEGER REFERENCES reservations(id), handled_by INTEGER, reason TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS booking_queue ON booking_requests(status, start_at);`);
  const say = (en, ar) => (getSettings().language === 'ar' ? ar : en);
  const refuse = (status, en, ar) => { throw new HttpError(status, say(en, ar)); };
  const rooms = () => db.prepare("SELECT id, name, kind, rate FROM cafe_tables WHERE active = 1 AND kind != '' AND status = 'active' ORDER BY sort, id").all();
  const enabled = () => planAllows('max') && getSettings().online_booking !== '0' && !!guestBase() && rooms().length > 0;

  function available(room, start, end, skip = 0) {
    if (!db.prepare("SELECT 1 FROM cafe_tables WHERE id = ? AND active = 1 AND kind != ''").get(room)) refuse(400, 'This room is not available', 'الأوضة دي مش متاحة');
    const hit = db.prepare("SELECT customer_name, start_at FROM reservations WHERE table_id = ? AND status IN ('booked','arrived') AND start_at < ? AND end_at > ? AND id != ?").get(room, end, start, skip);
    if (hit) refuse(409, 'This room is already booked for that time', 'الأوضة محجوزة في الوقت ده');
  }
  function times(b) {
    const start = Number(b.start_at), end = Number(b.end_at);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start || end - start > DAY) refuse(400, 'Check the reservation time', 'راجع وقت الحجز');
    return [start, end];
  }
  function save({ params, body, user }) {
    const id = Number(params?.id) || 0, name = str(body.customer_name, 60), [start, end] = times(body), room = Number(body.table_id);
    if (!name) refuse(400, 'Write the customer’s name', 'اكتب اسم العميل');
    if (!id && end < Date.now()) refuse(400, 'Choose a time that has not passed', 'اختار وقت لسه مجاش');
    const saved = tx(() => {
      available(room, start, end, id);
      const f = [room, name, str(body.phone, 30), start, end, str(body.notes, 200)];
      if (id) { if (!db.prepare("UPDATE reservations SET table_id=?, customer_name=?, phone=?, start_at=?, end_at=?, notes=? WHERE id=? AND status='booked'").run(...f, id).changes) refuse(409, 'This reservation can no longer be changed', 'الحجز ده مينفعش يتغير'); return id; }
      return Number(db.prepare('INSERT INTO reservations(table_id, customer_name, phone, start_at, end_at, notes, user_id, created_at) VALUES (?,?,?,?,?,?,?,?)').run(...f, user.id, Date.now()).lastInsertRowid);
    });
    broadcast('tables'); return { id: saved };
  }
  function setStatus({ params, body }) {
    if (!['cancelled', 'no_show', 'booked'].includes(body.status)) refuse(400, 'Choose what happened', 'اختار اللي حصل');
    tx(() => {
      const r = db.prepare('SELECT * FROM reservations WHERE id = ?').get(Number(params.id));
      if (!r) refuse(404, 'Not found', 'مش موجود');
      if (r.status === 'arrived') refuse(409, 'They have already arrived', 'العميل وصل بالفعل');
      if (body.status === 'booked') available(r.table_id, r.start_at, r.end_at, r.id);
      db.prepare('UPDATE reservations SET status = ? WHERE id = ?').run(body.status, r.id);
    });
    broadcast('tables'); return { ok: true };
  }
  const list = ({ query }) => {
    const from = Number(query.from) || new Date().setHours(0, 0, 0, 0), to = Number(query.to) || from + 7 * DAY;
    return { reservations: db.prepare('SELECT r.*, t.name room, t.kind FROM reservations r JOIN cafe_tables t ON t.id = r.table_id WHERE r.end_at > ? AND r.start_at < ? ORDER BY r.start_at, r.id').all(from, to),
      requests: db.prepare("SELECT b.id, b.table_id, b.name, b.phone, b.start_at, b.end_at, b.notes, t.name room FROM booking_requests b JOIN cafe_tables t ON t.id = b.table_id WHERE b.status = 'pending' AND b.start_at >= ? ORDER BY b.start_at, b.id").all(Date.now()),
      rooms: rooms() };
  };

  // ---- asked for from the customer's phone ----
  function request(data, ip) {
    const fail = (status, code) => { throw Object.assign(new Error(code), { status }); }; // the page has its own words for each
    const now = Date.now(), name = str(data.name, 40);
    let phone = String(data.phone || '').replace(/\D/g, '').replace(/^(?:0020|20)(?=1\d{9}$)/, '');
    if (/^1\d{9}$/.test(phone)) phone = '0' + phone;
    if (name.length < 2) fail(400, 'name_required');
    if (!(getSettings().currency === 'EGP' ? /^01\d{9}$/ : /^\d{7,15}$/).test(phone)) fail(400, 'invalid_phone');
    const device = String(data.device || '');
    if (!/^[a-f0-9]{16,32}$/.test(device)) fail(400, 'retry');
    const stamp = data.date + 'T' + data.time, start = new Date(stamp).getTime(), hours = Number(data.hours), local = new Date(start);
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(stamp) || !Number.isFinite(start) || new Date(start - local.getTimezoneOffset() * 60000).toISOString().slice(0, 16) !== stamp
      || start < now || start > now + 60 * DAY || !HOURS.includes(hours)) fail(400, 'invalid_time');
    const end = start + hours * 3600000, room = rooms().find(r => r.id === Number(data.room));
    if (!room) fail(400, 'console_not_found');
    const token = tx(() => {
      try { available(room.id, start, end); } catch { fail(409, 'reservation_conflict'); }
      const n = db.prepare(`SELECT count(*) FILTER (WHERE status='pending' AND start_at>=:now) waiting, count(*) FILTER (WHERE status='pending' AND start_at>=:now AND (device=:device OR phone=:phone)) personal,
        count(*) FILTER (WHERE status='pending' AND start_at>=:now AND ip=:ip) near, count(*) FILTER (WHERE created_at>=:since AND device=:device) device_hour, count(*) FILTER (WHERE created_at>=:since AND ip=:ip) ip_hour
        FROM booking_requests WHERE (status='pending' AND start_at>=:now) OR created_at>=:since`).get({ now, device, phone, ip, since: now - 3600000 });
      if (n.waiting >= 30 || n.personal >= 2 || n.near >= 6 || n.device_hour >= 4 || n.ip_hour >= 12) fail(429, 'too_many_requests');
      const t = crypto.randomBytes(8).toString('hex');
      db.prepare('INSERT INTO booking_requests(token, table_id, name, phone, start_at, end_at, notes, device, ip, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(t, room.id, name, phone, start, end, str(data.notes, 200), device, ip, now);
      return t;
    });
    broadcast('tables');
    waNotify('important', `📅 طلب حجز أونلاين\n${name} — ${phone}\n${room.name} — ${waWhen(new Date(start))} (${hours} ساعة)`);
    return { token };
  }
  function decide({ params, body, user }) {
    if (!['accepted', 'rejected'].includes(body.decision)) refuse(400, 'Accept or decline the request', 'اقبل الطلب أو ارفضه');
    tx(() => {
      const b = db.prepare('SELECT * FROM booking_requests WHERE id = ?').get(Number(params.id));
      if (!b) refuse(404, 'Not found', 'مش موجود');
      if (b.status !== 'pending' || b.start_at < Date.now()) refuse(409, 'This request was already answered, or its time has passed', 'الطلب ده اترد عليه، أو وقته فات');
      let made = null;
      if (body.decision === 'accepted') {
        available(b.table_id, b.start_at, b.end_at);
        made = Number(db.prepare('INSERT INTO reservations(table_id, customer_name, phone, start_at, end_at, notes, user_id, created_at) VALUES (?,?,?,?,?,?,?,?)').run(b.table_id, b.name, b.phone, b.start_at, b.end_at, b.notes, user.id, Date.now()).lastInsertRowid);
      }
      db.prepare('UPDATE booking_requests SET status = ?, reservation_id = ?, reason = ?, handled_by = ? WHERE id = ?').run(body.decision, made, str(body.reason, 120), user.id, b.id);
    });
    broadcast('tables'); return { ok: true };
  }
  function track(token) {
    const b = db.prepare(`SELECT b.status step, b.reason, t.name room, coalesce(r.start_at, b.start_at) start_at, coalesce(r.end_at, b.end_at) end_at, r.status outcome FROM booking_requests b
      LEFT JOIN reservations r ON r.id = b.reservation_id JOIN cafe_tables t ON t.id = coalesce(r.table_id, b.table_id) WHERE b.token = ? AND coalesce(r.end_at, b.end_at) > ?`).get(token, Date.now() - 2 * DAY);
    if (!b) return null;
    if (b.step === 'pending' && b.start_at < Date.now()) b.step = 'expired';
    if (['cancelled', 'no_show', 'arrived'].includes(b.outcome)) b.step = b.outcome;
    return b;
  }

  const TILL = ['cashier', 'waiter'];
  route('GET', '/api/reservations', TILL, list);
  route('POST', '/api/reservations', TILL, save);
  route('PUT', '/api/reservations/:id', TILL, save);
  route('POST', '/api/reservations/:id/status', TILL, setStatus);
  route('POST', '/api/booking-requests/:id', ['cashier'], decide);
  const guestPages = require('./guest-pages')({ enabled, rooms, HOURS, request, track, getSettings, publicMenu });
  return { enabled, guestPages };
};
