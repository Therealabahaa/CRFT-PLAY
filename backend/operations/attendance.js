'use strict';

const { HttpError, str, isDate } = require('../validation');

// Login and manual clock-in must share the same open-entry check and arrival rules.
// Authentication failures use the same per-employee map as sign-in.
module.exports = function attendance({
  db,
  messageText,
  broadcast,
  can,
  canSetClock,
  utcMs,
  clockTiming,
  attMinutes,
  attendanceDetails,
  failures,
  recordPasswordFailure,
  pinMatches,
  waNotify,
  waWhen,
}) {
  const attOpen = (uid) =>
    db
      .prepare('SELECT * FROM attendance WHERE user_id = ? AND clock_out IS NULL ORDER BY id DESC LIMIT 1')
      .get(uid);

  const clockRule = (uid) =>
    db.prepare('SELECT opens, due, ends, mode, rate, overtime FROM clock_rules WHERE user_id = ?').get(uid);

  const clockNow = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
  function arrivalStatus(uid, ci = clockNow()) {
    const rule = clockRule(uid);
    const timing = clockTiming(rule, ci, uid);
    if (
      rule &&
      db
        .prepare('SELECT 1 FROM attendance WHERE user_id = ? AND workday = ? LIMIT 1')
        .get(uid, timing.workday)
    ) {
      timing.late = timing.early = 0;
    }
    return { rule, ...timing };
  }

  function clockIn(uid, note = '') {
    if (attOpen(uid)) return null;
    const ci = clockNow(),
      { rule, early, late, workday } = arrivalStatus(uid, ci);
    db.prepare('INSERT INTO attendance(user_id, clock_in, note, clock_rule, workday) VALUES (?,?,?,?,?)').run(
      uid,
      ci,
      note,
      rule ? JSON.stringify(rule) : null,
      workday
    );
    if (early) {
      const name = db.prepare('SELECT name FROM users WHERE id = ?').get(uid).name;
      waNotify(
        'important',
        `⏰ حضور مبكر — ${name}\nسجّل الحضور قبل الموعد بـ ${early} دقيقة · بداية الحضور ${rule.opens}\n${waWhen()}`
      );
    }
    return { late_minutes: late, early_minutes: early };
  }
  function todayMinutes(uid) {
    // worked so far today (local day), counting only the part of each entry that falls today
    const day = new Date().toLocaleDateString('sv'),
      start = utcMs(db.prepare('SELECT kur_day_start(?) t').get(day).t);
    return db
      .prepare(
        'SELECT * FROM attendance WHERE user_id = ? AND (clock_out IS NULL OR clock_out >= kur_day_start(?))'
      )
      .all(uid, day)
      .reduce(
        (a, r) =>
          a +
          Math.max(
            0,
            ((r.clock_out ? utcMs(r.clock_out) : Date.now()) - Math.max(utcMs(r.clock_in), start)) / 60000
          ),
        0
      );
  }
  const fmtMin = (m) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m`;

  // The owner does not keep hours: not on the clock screen, not on the Attendance page. Filtered after the queries, so each
  // query runs exactly as before. A manager (role admin) still clocks in like anyone else.
  const clocks = (u) => u.role !== 'owner';
  // the clock screen: who works here and who is in right now
  const clockScreen = () =>
    db
      .prepare(`SELECT id, name, role FROM users WHERE active = 1 ORDER BY name`)
      .all()
      .map((u) => {
        const o = attOpen(u.id),
          { rule, early, late } = arrivalStatus(u.id);
        return {
          id: u.id,
          name: u.name,
          role: u.role,
          in_since: o ? o.clock_in : null,
          window: rule ? { opens: rule.opens, due: rule.due, ends: rule.ends, early, late } : null,
        };
      })
      .filter(clocks);

  // Clock-in checks the selected employee's password, regardless of who is signed in to the till.
  function recordClock({ body }) {
    const uid = Number(body.user_id),
      u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(uid);
    if (!u) throw new HttpError(400, messageText('Choose who'));
    const open = attOpen(uid);
    if (!clocks(u) && !open) throw new HttpError(400, messageText('The owner does not clock in'));
    if ((body.action === 'in' && open) || (body.action === 'out' && !open)) {
      throw new HttpError(409, messageText('Attendance changed. Check the clock screen and try again.'));
    }
    if (open) {
      db.prepare(`UPDATE attendance SET clock_out = datetime('now') WHERE id = ?`).run(open.id);
      const worked = attMinutes(db.prepare('SELECT * FROM attendance WHERE id = ?').get(open.id)).minutes;
      broadcast('attendance');
      return { state: 'out', name: u.name, worked: fmtMin(worked), today: fmtMin(todayMinutes(uid)) };
    }
    if (typeof body.pin !== 'string' || !body.pin.trim())
      throw new HttpError(400, messageText('Type your password'));
    const f = failures.get(uid);
    if (f && f.count >= 5 && Date.now() < f.until)
      throw new HttpError(429, messageText('Too many wrong attempts. Wait a minute.'));
    if (!pinMatches(u, body.pin)) {
      recordPasswordFailure(uid, f);
      throw new HttpError(403, messageText('Wrong password'));
    }
    failures.delete(uid);
    const arrival = clockIn(uid);
    broadcast('attendance');
    return { state: 'in', name: u.name, ...arrival, today: fmtMin(todayMinutes(uid)) };
  }

  // the Attendance page: who is here now, and every entry and each person's hours for a period (local days)
  function attendanceReport({ query, user }) {
    const manage = canSetClock(user);
    const today = new Date().toLocaleDateString('sv'),
      from = isDate(query.from) ? query.from : today,
      to = isDate(query.to) ? query.to : today;
    const rows = db
      .prepare(
        `SELECT a.*, u.name, u.role, e.name AS edited_by_name FROM attendance a JOIN users u ON u.id = a.user_id LEFT JOIN users e ON e.id = a.edited_by
    WHERE a.clock_in < kur_day_end(?) AND (a.clock_out IS NULL OR a.clock_out >= kur_day_start(?)) ORDER BY a.clock_in DESC`
      )
      .all(to, from)
      .map((a) => ({
        ...attendanceDetails(a),
        start_date: new Date(utcMs(a.clock_in)).toLocaleDateString('sv'),
      }))
      .filter(clocks);
    if (!can(user, 'payroll'))
      for (const a of rows) {
        delete a.late_deduction;
        delete a.overtime_pay;
      }
    const people = new Map();
    for (const a of rows) {
      const p = people.get(a.user_id) || {
        user_id: a.user_id,
        name: a.name,
        role: a.role,
        minutes: 0,
        days: new Set(),
        entries: 0,
        flagged: 0,
      };
      p.minutes += a.minutes;
      p.days.add(new Date(utcMs(a.clock_in)).toLocaleDateString('sv'));
      p.entries++;
      if (a.capped) p.flagged++;
      people.set(a.user_id, p);
    }
    const here = db
      .prepare(
        `SELECT a.id, a.clock_in, u.id AS user_id, u.name, u.role FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.clock_out IS NULL ORDER BY a.clock_in`
      )
      .all()
      .map((a) => ({ ...a, ...attMinutes(a) }))
      .filter(clocks);
    return {
      from,
      to,
      here,
      rows,
      people: [...people.values()]
        .map((p) => ({ ...p, days: p.days.size }))
        .sort((a, b) => b.minutes - a.minutes),
      can_set_clock: !!manage,
      staff: db
        .prepare('SELECT id, name, role FROM users WHERE active = 1 ORDER BY name')
        .all()
        .map((u) => (manage ? { ...u, rule: clockRule(u.id) || null } : u))
        .filter(clocks),
    };
  }

  const attTime = (v) => {
    const t = str(v, 30)
      .replace('T', ' ')
      .replace(/\.\d+Z?$|Z$/, '');
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(t))
      throw new HttpError(400, messageText('Enter a date and time'));
    return t.length === 16 ? t + ':00' : t;
  };
  function attCheck(clockIn, clockOut) {
    if (utcMs(clockIn) > Date.now() + 60000 || (clockOut && utcMs(clockOut) > Date.now() + 60000))
      throw new HttpError(400, messageText('That time is in the future'));
    if (clockOut && utcMs(clockOut) <= utcMs(clockIn))
      throw new HttpError(400, messageText('Left has to be after arrived'));
    if (clockOut && utcMs(clockOut) - utcMs(clockIn) > 24 * 3600e3)
      throw new HttpError(400, messageText('One entry can’t be longer than 24 hours — split it into days'));
  }

  function addAttendance({ body, user }) {
    // add a day someone forgot to clock (times are sent in UTC)
    const uid = Number(body.user_id),
      ci = attTime(body.clock_in),
      co = body.clock_out ? attTime(body.clock_out) : null;
    const who = db.prepare('SELECT role FROM users WHERE id = ?').get(uid);
    if (!who) throw new HttpError(400, messageText('Choose who'));
    if (!clocks(who)) throw new HttpError(400, messageText('The owner does not clock in'));
    attCheck(ci, co);
    if (!co && attOpen(uid)) throw new HttpError(400, messageText('They are already clocked in'));
    const rule = clockRule(uid);
    const id = Number(
      db
        .prepare(
          'INSERT INTO attendance(user_id, clock_in, clock_out, note, edited_by, clock_rule, workday) VALUES (?,?,?,?,?,?,?)'
        )
        .run(
          uid,
          ci,
          co,
          str(body.note, 200) || 'Added by hand',
          user.id,
          rule ? JSON.stringify(rule) : null,
          clockTiming(rule, ci, uid).workday
        ).lastInsertRowid
    );
    broadcast('attendance');
    return { id };
  }

  function editAttendance({ params, body, user }) {
    // fix a time (e.g. a forgotten clock-out)
    const a = db.prepare('SELECT * FROM attendance WHERE id = ?').get(Number(params.id));
    if (!a) throw new HttpError(404, messageText('Not found'));
    const ci = body.clock_in ? attTime(body.clock_in) : a.clock_in,
      co =
        body.clock_out === '' || body.clock_out === null
          ? null
          : body.clock_out
            ? attTime(body.clock_out)
            : a.clock_out;
    attCheck(ci, co);
    const day = clockTiming(
      a.clock_rule && JSON.parse(a.clock_rule),
      ci,
      a.user_id,
      ci === a.clock_in ? a.workday : null,
      a.id
    ).workday;
    db.prepare(
      'UPDATE attendance SET clock_in = ?, clock_out = ?, note = ?, edited_by = ?, workday = ? WHERE id = ?'
    ).run(ci, co, body.note !== undefined ? str(body.note, 200) : a.note, user.id, day, a.id);
    broadcast('attendance');
    return { ok: true };
  }

  function endAttendance({ params, user }) {
    // clock someone out now (they left without doing it)
    const a = db
      .prepare('SELECT * FROM attendance WHERE id = ? AND clock_out IS NULL')
      .get(Number(params.id));
    if (!a) throw new HttpError(400, messageText('Already clocked out'));
    db.prepare(
      `UPDATE attendance SET clock_out = datetime('now'), edited_by = ?, note = CASE WHEN note = '' THEN 'Clocked out by ' || ? ELSE note END WHERE id = ?`
    ).run(user.id, user.name, a.id);
    broadcast('attendance');
    return { ok: true };
  }

  const deleteAttendance = ({ params }) => {
    db.prepare('DELETE FROM attendance WHERE id = ?').run(Number(params.id));
    broadcast('attendance');
    return { ok: true };
  };

  return {
    clockIn,
    todayMinutes,
    fmtMin,
    clockScreen,
    recordClock,
    attendanceReport,
    addAttendance,
    editAttendance,
    endAttendance,
    deleteAttendance,
  };
};
