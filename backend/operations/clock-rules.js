'use strict';

const { HttpError } = require('../validation');

// Attendance records and each person’s clock-in rules: late, early and overtime.
module.exports = function clockRules({
  db,
  utcMs,
  addCol,
  can,
  route,
  messageText,
  roundMoney,
  broadcast,
  addDays,
}) {
  // Attendance times are UTC. Schedule windows use lounge local time.
  db.exec(`CREATE TABLE IF NOT EXISTS attendance (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, clock_in TEXT NOT NULL, clock_out TEXT, note TEXT NOT NULL DEFAULT '',
  edited_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_attendance_user ON attendance(user_id, clock_in);`);
  const MAX_ATT_HOURS = 16; // a clock-out forgotten for days counts at most this much (and is flagged) until someone fixes it
  const attMinutes = (a) => {
    const raw = Math.max(0, ((a.clock_out ? utcMs(a.clock_out) : Date.now()) - utcMs(a.clock_in)) / 60000);
    return { minutes: Math.round(Math.min(raw, MAX_ATT_HOURS * 60)), capped: raw > MAX_ATT_HOURS * 60 };
  };
  // One daily window per employee, in the lounge PC's local time. Save the rule
  // with each arrival so changes to tomorrow's schedule never reprice yesterday.
  db.exec(`CREATE TABLE IF NOT EXISTS clock_rules (
  user_id INTEGER PRIMARY KEY, opens TEXT NOT NULL, due TEXT NOT NULL, ends TEXT NOT NULL,
  mode TEXT NOT NULL, rate REAL NOT NULL, overtime REAL NOT NULL, edited_by INTEGER NOT NULL
)`);
  addCol('attendance', 'clock_rule', 'TEXT');
  addCol('attendance', 'workday', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS attendance_day ON attendance(user_id, workday, clock_in, id)');
  const canSetClock = (user) =>
    user.owner || (user.role === 'admin' && can(user, 'attendance') && can(user, 'payroll'));
  const timeMinute = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const minutesAfter = (time, start) => (timeMinute(time) - timeMinute(start) + 1440) % 1440;
  route('PUT', '/api/attendance/rules/:id', [], ({ params, body, user }) => {
    if (!canSetClock(user))
      throw new HttpError(403, messageText('Managing clock-in rules requires attendance and payroll access'));
    const uid = Number(params.id);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1').get(uid))
      throw new HttpError(400, messageText('Choose who'));
    if (body.enabled === false) db.prepare('DELETE FROM clock_rules WHERE user_id = ?').run(uid);
    else {
      const { opens, due, ends, mode } = body,
        rate = Number(body.rate),
        overtime = Number(body.overtime);
      if (
        ![opens, due, ends].every((v) => typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)) ||
        minutesAfter(ends, opens) <= minutesAfter(due, opens)
      )
        throw new HttpError(
          400,
          messageText('Shift end must follow the on-time deadline within the same shift')
        );
      if (!['fixed', 'minute'].includes(mode) || !Number.isFinite(rate) || rate < 0 || rate > 1e7)
        throw new HttpError(400, messageText('Enter a valid late deduction'));
      if (!(overtime > 0 && overtime <= 1e7 && roundMoney(overtime) > 0))
        throw new HttpError(400, messageText('Enter the hourly overtime rate'));
      db.prepare(
        'INSERT OR REPLACE INTO clock_rules(user_id, opens, due, ends, mode, rate, overtime, edited_by) VALUES (?,?,?,?,?,?,?,?)'
      ).run(uid, opens, due, ends, mode, roundMoney(rate), roundMoney(overtime), user.id);
    }
    broadcast('attendance');
    return { ok: true };
  });
  function clockTiming(rule, ci, uid, savedDay, excludeId = 0) {
    const t = new Date(utcMs(ci)),
      today = t.toLocaleDateString('sv'),
      now = t.toTimeString().slice(0, 5);
    if (!rule) return { workday: today, late: 0, early: 0 };
    // The next shift end anchors the schedule, including an arrival before midnight for a morning finish.
    let endDay = now > rule.ends ? addDays(today, 1) : today;
    let workday = rule.ends < rule.opens ? addDays(endDay, -1) : endDay;
    // A return from a break closer to the previous end than the next start continues that shift.
    if (savedDay) workday = savedDay;
    else {
      const prior = addDays(workday, -1);
      const previousEnd = new Date(addDays(endDay, -1) + 'T' + rule.ends);
      if (
        t - previousEnd < new Date(workday + 'T' + rule.opens) - t &&
        db
          .prepare(
            'SELECT 1 FROM attendance WHERE user_id=? AND workday=? AND id<>? AND clock_out<=? LIMIT 1'
          )
          .get(uid, prior, excludeId, ci)
      )
        workday = prior;
    }
    endDay = rule.ends < rule.opens ? addDays(workday, 1) : workday;
    const start = new Date(workday + 'T' + rule.opens);
    const due = new Date((rule.due < rule.opens ? addDays(workday, 1) : workday) + 'T' + rule.due);
    const end = new Date(endDay + 'T' + rule.ends);
    return {
      workday,
      end,
      early: Math.max(0, Math.ceil((start - t) / 60000)),
      late: Math.max(0, Math.floor((t - due) / 60000)),
    };
  }
  function attendanceDetails(a) {
    const { clock_rule, ...entry } = a;
    const rule = clock_rule && JSON.parse(clock_rule),
      worked = attMinutes(a);
    const timing = clockTiming(rule, a.clock_in, a.user_id, a.workday);
    const first =
      rule &&
      db
        .prepare('SELECT id FROM attendance WHERE user_id = ? AND workday = ? ORDER BY clock_in, id LIMIT 1')
        .get(a.user_id, a.workday);
    const late_minutes = first?.id === a.id ? timing.late : 0;
    const early_minutes = first?.id === a.id ? timing.early : 0;
    const late_deduction = late_minutes
      ? roundMoney(rule.rate * (rule.mode === 'minute' ? late_minutes : 1))
      : 0;
    // Use only completed, worked minutes after shift end and respect the existing forgotten-clock-out cap.
    const start = utcMs(a.clock_in);
    const finish = a.clock_out && Math.min(utcMs(a.clock_out), start + MAX_ATT_HOURS * 3600000);
    const overtime_minutes =
      rule && finish ? Math.max(0, Math.floor((finish - Math.max(start, timing.end)) / 60000)) : 0;
    const overtime_pay = overtime_minutes ? roundMoney((overtime_minutes * rule.overtime) / 60) : 0;
    return {
      ...entry,
      ...worked,
      early_minutes,
      late_minutes,
      late_deduction,
      overtime_minutes,
      overtime_pay,
      due: rule?.due,
      ends: rule?.ends,
      open: !a.clock_out,
    };
  }

  return { attMinutes, canSetClock, clockTiming, attendanceDetails };
};
