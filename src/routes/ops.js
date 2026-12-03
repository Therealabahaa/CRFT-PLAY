const express = require('express');
const { db, tx, money, audit } = require('../db');
const { h, bad, notFound, requireShift, currentShift, int, num, str, range } = require('../util');
const { requirePerm } = require('../auth');
const tg = require('../telegram');

const r = express.Router();

/* Products & stock: src/routes/stock.js (the stock ledger, src/stock.js) */

/* ---------- Expenses ---------- */
const EXPENSE_CATS = ['rent', 'electricity', 'internet', 'maintenance', 'controllers', 'salaries', 'stock', 'other'];

r.get('/expenses', requirePerm('expenses'), h((req, res) => {
  const { from, to } = range(req.query);
  res.json(db.prepare(`SELECT e.*, u.name user_name FROM expenses e LEFT JOIN users u ON u.id = e.user_id
    WHERE spent_at BETWEEN ? AND ? ORDER BY spent_at DESC`).all(from, to));
}));

r.post('/expenses', requirePerm('expenses'), h((req, res) => {
  const b = req.body || {};
  const amount = money(b.amount);
  if (!(amount > 0)) throw bad('invalid_amount');
  if (!EXPENSE_CATS.includes(b.category)) throw bad('invalid_category');
  const id = tx(() => {
    const shift = b.from_drawer ? requireShift() : currentShift();
    let spent = Date.now();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(b.date || '');
    if (m && !b.from_drawer) spent = new Date(+m[1], +m[2] - 1, +m[3], 12).getTime();
    const ins = db.prepare('INSERT INTO expenses(category, amount, note, spent_at, from_drawer, shift_id, user_id, created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(b.category, amount, str(b.note), spent, b.from_drawer ? 1 : 0, b.from_drawer ? shift.id : null, req.user.id, Date.now());
    audit(req.user.id, 'expense.add', { category: b.category, amount, from_drawer: !!b.from_drawer });
    const CAT_AR = { rent: 'إيجار', electricity: 'كهرباء', internet: 'إنترنت', maintenance: 'صيانة', controllers: 'دراعات', salaries: 'مرتبات', other: 'أخرى' };
    tg.notify('important', `🧾 مصروف: ${CAT_AR[b.category] || b.category} — ${tg.egp(amount)}${b.from_drawer ? ' (من الدرج)' : ''}${str(b.note) ? `\n${str(b.note)}` : ''} — بواسطة ${req.user.name}`);
    return Number(ins.lastInsertRowid);
  });
  res.json(db.prepare('SELECT * FROM expenses WHERE id = ?').get(id));
}));

r.delete('/expenses/:id', requirePerm('manage'), h((req, res) => {
  const e = db.prepare('SELECT * FROM expenses WHERE id = ?').get(int(req.params.id));
  if (!e) throw notFound();
  if (e.shift_id) {
    const s = db.prepare('SELECT closed_at FROM shifts WHERE id = ?').get(e.shift_id);
    if (s && s.closed_at) throw bad('shift_closed');
  }
  db.prepare('DELETE FROM expenses WHERE id = ?').run(e.id);
  audit(req.user.id, 'expense.delete', e);
  res.json({ ok: true });
}));

/* ---------- Reservations ---------- */
const bookings = require('../bookings');
r.get('/reservations/requests', h((req, res) => res.json(bookings.pending())));
r.post('/reservations/requests/:id', h((req, res) => {
  res.json(bookings.decide(int(req.params.id), req.body.status, req.body.reason, req.user.id));
}));

r.get('/reservations', h((req, res) => {
  const { from, to } = range(req.query);
  res.json(db.prepare(`SELECT r.*, c.name console_name, c.type console_type FROM reservations r JOIN consoles c ON c.id = r.console_id
    WHERE r.end_at > ? AND r.start_at <= ? ORDER BY r.start_at`).all(from, to));
}));

function saveReservation(b, userId) {
  const name = str(b.customer_name);
  if (!name) throw bad('name_required');
  const start = int(b.start_at);
  const minutes = int(b.minutes, 60);
  if (!start || !(minutes > 0)) throw bad('invalid_time');
  const end = start + minutes * 60000;
  const c = db.prepare('SELECT * FROM consoles WHERE id = ? AND deleted = 0').get(int(b.console_id));
  if (!c || c.status !== 'active') throw notFound('console_not_found');
  const clash = bookings.conflict(c.id, start, end, int(b.id, 0));
  if (clash) throw bad('reservation_conflict', { name: clash.customer_name, start_at: clash.start_at });
  let id = int(b.id, null);
  if (id) {
    if (!db.prepare("SELECT id FROM reservations WHERE id=? AND status='booked'").get(id)) throw bad('invalid_status');
    db.prepare('UPDATE reservations SET console_id = ?, customer_name = ?, phone = ?, start_at = ?, end_at = ?, notes = ? WHERE id = ?')
      .run(c.id, name, str(b.phone), start, end, str(b.notes), id);
  } else {
    id = Number(db.prepare('INSERT INTO reservations(console_id, customer_id, customer_name, phone, start_at, end_at, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(c.id, int(b.customer_id, null), name, str(b.phone), start, end, str(b.notes), userId, Date.now()).lastInsertRowid);
  }
  audit(userId, 'reservation.save', { id, console: c.name, name, start });
  return db.prepare('SELECT * FROM reservations WHERE id = ?').get(id);
}
r.post('/reservations', h((req, res) => {
  res.json(tx(() => saveReservation(req.body || {}, req.user.id)));
}));

r.post('/reservations/:id/status', h((req, res) => {
  const st = req.body.status;
  if (!['cancelled', 'no_show'].includes(st)) throw bad('invalid_status');
  if (!db.prepare("UPDATE reservations SET status = ? WHERE id = ? AND status = 'booked'").run(st, int(req.params.id)).changes) throw bad('invalid_status');
  audit(req.user.id, 'reservation.status', { id: int(req.params.id), status: st });
  res.json({ ok: true });
}));

module.exports = { router: r, EXPENSE_CATS };
