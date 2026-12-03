const crypto = require('crypto');
const { db, tx, audit, settings } = require('./db');
const { HttpError, bad, notFound } = require('./util');

const hours = [0.5, 1, 1.5, 2, 3, 4, 5, 6, 8];
const day = 86400000;
const rooms = () => db.prepare("SELECT id, name, rate_single FROM consoles WHERE deleted = 0 AND status = 'active' ORDER BY sort, id").all();
function enabled() {
  const s = settings();
  return s.online_menu === '1' && !!s.online_slug && s.online_booking !== '0' && require('./plan').allows('max');
}
function conflict(room, start, end, skip = 0) {
  return db.prepare("SELECT customer_name, start_at FROM reservations WHERE console_id = ? AND status IN ('booked','arrived') AND start_at < ? AND end_at > ? AND id != ?").get(room, end, start, skip);
}
function available(room, start, end) {
  if (!rooms().some(r => r.id === room)) throw bad('console_not_found');
  if (conflict(room, start, end)) throw new HttpError(409, 'reservation_conflict');
}
function request(data, ip) {
  const now = Date.now();
  const name = String(data.name || '').trim().slice(0, 40);
  let phone = String(data.phone || '').replace(/\D/g, '').replace(/^(?:0020|20)(?=1\d{9}$)/, '');
  if (/^1\d{9}$/.test(phone)) phone = '0' + phone;
  if (name.length < 2) throw bad('name_required');
  if (!/^01\d{9}$/.test(phone)) throw bad('invalid_phone');
  const device = String(data.device || '');
  if (!/^[a-f0-9]{16,32}$/.test(device)) throw bad('invalid_device');
  const stamp = data.date + 'T' + data.time;
  const start = new Date(stamp).getTime();
  const local = new Date(start);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(stamp) || !Number.isFinite(start) ||
      new Date(start - local.getTimezoneOffset() * 60000).toISOString().slice(0, 16) !== stamp ||
      start < now || start > now + 60 * day || !hours.includes(Number(data.hours))) throw bad('invalid_time');
  const end = start + Number(data.hours) * 3600000;
  const room = Number(data.room);
  return tx(() => {
    available(room, start, end);
    const limits = db.prepare(`SELECT
      count(*) FILTER (WHERE status='pending' AND start_at>=:now) waiting,
      count(*) FILTER (WHERE status='pending' AND start_at>=:now AND (device=:device OR phone=:phone)) personal,
      count(*) FILTER (WHERE status='pending' AND start_at>=:now AND ip=:ip) local,
      count(*) FILTER (WHERE created_at>=:since AND device=:device) device_hour,
      count(*) FILTER (WHERE created_at>=:since AND ip=:ip) ip_hour FROM booking_requests
      WHERE (status='pending' AND start_at>=:now) OR created_at>=:since`).get({now, device, phone, ip, since: now - 3600000});
    if (limits.waiting >= 30 || limits.personal >= 2 || limits.local >= 6 || limits.device_hour >= 4 || limits.ip_hour >= 12)
      throw new HttpError(429, 'too_many_requests');
    const token = crypto.randomBytes(8).toString('hex');
    db.prepare('INSERT INTO booking_requests(token,console_id,name,phone,start_at,end_at,notes,device,ip,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(token, room, name, phone, start, end, String(data.notes || '').trim().slice(0, 200), device, ip, now);
    return {token};
  });
}
function pending() {
  return db.prepare(`SELECT b.id,b.name,b.phone,b.start_at,b.end_at,b.notes,c.name room FROM booking_requests b
    JOIN consoles c ON c.id=b.console_id WHERE b.status='pending' AND b.start_at>=? ORDER BY b.start_at,b.id`).all(Date.now());
}
function decide(id, decision, reason, userId) {
  if (!['accepted','rejected'].includes(decision)) throw bad('invalid_status');
  return tx(() => {
    const b = db.prepare('SELECT * FROM booking_requests WHERE id=?').get(id);
    if (!b) throw notFound();
    if (b.status !== 'pending' || b.start_at < Date.now()) throw new HttpError(409,'invalid_status');
    let reservation = null;
    if (decision === 'accepted') {
      available(b.console_id, b.start_at, b.end_at);
      reservation = Number(db.prepare('INSERT INTO reservations(console_id,customer_name,phone,start_at,end_at,notes,user_id,created_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(b.console_id,b.name,b.phone,b.start_at,b.end_at,b.notes,userId,Date.now()).lastInsertRowid);
    }
    db.prepare('UPDATE booking_requests SET status=?, reservation_id=?,reason=?,handled_by=? WHERE id=?')
      .run(decision,reservation,String(reason || '').slice(0,120),userId,id);
    audit(userId,'booking.' + decision,{id,reservation});
    return {reservation_id: reservation};
  });
}
function track(token) {
  const b = db.prepare(`SELECT b.status step,b.reason,c.name room,coalesce(r.start_at,b.start_at) start_at,coalesce(r.end_at,b.end_at) end_at,r.status outcome
    FROM booking_requests b LEFT JOIN reservations r ON r.id=b.reservation_id JOIN consoles c ON c.id=coalesce(r.console_id,b.console_id)
    WHERE b.token=? AND coalesce(r.end_at,b.end_at)>?`).get(token,Date.now()-2*day);
  if (!b) throw notFound();
  if (b.step === 'pending' && b.start_at < Date.now()) b.step = 'expired';
  if (['cancelled','no_show','arrived'].includes(b.outcome)) b.step = b.outcome;
  return b;
}
module.exports = {request, pending, decide, track, enabled, rooms, hours, conflict};
