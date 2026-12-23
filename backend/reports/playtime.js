'use strict';

// How the rooms worked in a period: the time played, what it earned, how full they were and who played.
// Time belongs to the day the clock was stopped, money to the day it was paid, like every other sale in the reports.
module.exports = function playtimeReports({ db, inDays, roundMoney }) {
  const PAID = `o.payment_status = 'paid' AND ${inDays('o.paid_at')}`;
  const NET = 'o.paid_total - o.tax';
  const isTime = 'EXISTS (SELECT 1 FROM play_sessions s WHERE s.order_id = o.id)';
  const ended = `s.status = 'ended' AND ${inDays("datetime(s.ended_at / 1000, 'unixepoch')")}`;
  const ms = (text) => Date.parse(text.replace(' ', 'T') + 'Z');

  // Playtime and everything else, side by side.
  function income(from, to) {
    const r = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN ${isTime} THEN ${NET} ELSE 0 END), 0) play, COALESCE(SUM(${NET}), 0) total FROM orders o WHERE ${PAID}`
      )
      .get(from, to);
    return { play: roundMoney(r.play), drinks: roundMoney(r.total - r.play) };
  }

  // How long the place was open: the time with a shift running. A shift left open by mistake counts for one day at most.
  function openMinutes(from, to) {
    const { a, b } = db.prepare('SELECT kur_day_start(?) a, kur_day_end(?) b').get(from, to);
    const start = ms(a),
      end = Math.min(ms(b), Date.now());
    let until = start,
      total = 0;
    for (const s of db
      .prepare(
        'SELECT opened_at, closed_at FROM shifts WHERE opened_at < ? AND (closed_at IS NULL OR closed_at > ?) ORDER BY opened_at'
      )
      .all(b, a)) {
      const opened = ms(s.opened_at),
        begin = Math.max(until, opened),
        stop = Math.min(end, opened + 864e5, s.closed_at ? ms(s.closed_at) : end);
      if (stop > begin) {
        total += stop - begin;
        until = stop;
      }
    }
    return Math.round(total / 60000);
  }

  function totals(from, to) {
    const t = db
      .prepare(
        `SELECT COUNT(*) sessions, COALESCE(SUM(s.minutes), 0) minutes, COALESCE(SUM(s.players), 0) players
      FROM play_sessions s WHERE s.cancelled = '' AND ${ended}`
      )
      .get(from, to);
    const cancelled = db
      .prepare(`SELECT COUNT(*) n, COALESCE(SUM(s.minutes), 0) minutes FROM play_sessions s WHERE s.cancelled != '' AND ${ended}`)
      .get(from, to);
    const owed = db
      .prepare(
        `SELECT COALESCE(SUM(o.total), 0) n FROM play_sessions s JOIN orders o ON o.id = s.order_id
      WHERE o.payment_status = 'unpaid' AND o.status != 'cancelled' AND ${ended}`
      )
      .get(from, to).n;
    const money = income(from, to);
    return {
      sessions: t.sessions,
      minutes: Math.round(t.minutes),
      average: t.sessions ? Math.round(t.minutes / t.sessions) : 0,
      revenue: money.play,
      drinks: money.drinks,
      owed: roundMoney(owed),
      cancelled: cancelled.n,
      cancelled_minutes: Math.round(cancelled.minutes),
    };
  }

  // Minutes and money of every clock, by the room it was really played in: a group that moved counts in both rooms.
  function played(from, to) {
    const rows = db
      .prepare(
        `SELECT s.id, s.table_id, s.package_name, s.minutes, s.cancelled, ${ended} here,
        CASE WHEN ${PAID} THEN ${NET} ELSE 0 END paid
      FROM play_sessions s LEFT JOIN orders o ON o.id = s.order_id
      WHERE s.status = 'ended' AND s.cancelled = '' AND ((${ended}) OR (${PAID}))`
      )
      .all(from, to, from, to, from, to, from, to);
    const parts = db.prepare(
      'SELECT table_id, rate, start_at, COALESCE(end_at, start_at) end_at FROM play_segments WHERE session_id = ? ORDER BY id'
    );
    return rows.map((r) => ({ ...r, parts: parts.all(r.id) }));
  }

  function report(from, to) {
    const rooms = new Map(),
      kinds = new Map(),
      packages = new Map(),
      byDay = new Map(),
      hours = Array(24).fill(0),
      heat = new Map();
    const blank = (meta) => ({ ...meta, sessions: 0, minutes: 0, revenue: 0 });
    for (const r of db
      .prepare('SELECT id, name, kind, rate, active FROM cafe_tables ORDER BY active DESC, sort, id')
      .all())
      rooms.set(r.id, blank({ ...r, drinks: 0 }));
    const group = (map, key, meta) => map.get(key) || map.set(key, blank(meta)).get(key);
    for (const r of played(from, to)) {
      const time = r.parts.map((p) => p.end_at - p.start_at),
        all = time.reduce((a, n) => a + n, 0);
      const weight = r.parts.map((p, i) => time[i] * (p.rate || 1)),
        sum = weight.reduce((a, n) => a + n, 0);
      const seen = new Set();
      r.parts.forEach((p, i) => {
        const room = rooms.get(p.table_id);
        if (!room) return;
        const kind = group(kinds, room.kind, { kind: room.kind });
        for (const g of [room, kind]) {
          if (r.here) g.minutes += all ? (r.minutes * time[i]) / all : 0;
          g.revenue += sum ? (r.paid * weight[i]) / sum : i ? 0 : r.paid;
          if (r.here && !seen.has(g)) g.sessions++;
          seen.add(g);
        }
        if (!r.here) return;
        // minutes played in each hour of the day, and in each hour of each weekday
        for (let at = p.start_at; at < p.end_at; ) {
          const d = new Date(at),
            next = Math.min(
              p.end_at,
              new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime()
            );
          if (!(next > at)) break;
          const n = (next - at) / 60000,
            key = d.getDay() + ':' + d.getHours();
          hours[d.getHours()] += n;
          heat.set(key, (heat.get(key) || 0) + n);
          at = next;
        }
      });
      if (r.package_name) {
        const g = group(packages, r.package_name, { name: r.package_name });
        if (r.here) g.sessions++;
        if (r.here) g.minutes += r.minutes;
        g.revenue += r.paid;
      }
    }
    for (const d of db
      .prepare(
        `SELECT date(s.ended_at / 1000, 'unixepoch', 'localtime') d, SUM(s.minutes) minutes FROM play_sessions s
      WHERE s.cancelled = '' AND ${ended} GROUP BY d`
      )
      .all(from, to))
      byDay.set(d.d, Math.round(d.minutes));
    // drinks and snacks bought in each room
    for (const d of db
      .prepare(
        `SELECT o.table_id id, SUM(${NET}) sales FROM orders o WHERE o.table_id IS NOT NULL AND NOT ${isTime} AND ${PAID} GROUP BY o.table_id`
      )
      .all(from, to))
      if (rooms.has(d.id)) rooms.get(d.id).drinks = roundMoney(d.sales);

    const open = openMinutes(from, to);
    const finish = (g) => ({
      ...g,
      minutes: Math.round(g.minutes),
      revenue: roundMoney(g.revenue),
      per_hour: g.minutes >= 1 ? roundMoney(g.revenue / (g.minutes / 60)) : 0,
    });
    const best = (a, b) => b.revenue - a.revenue || b.minutes - a.minutes;
    const used = [...rooms.values()].filter((r) => r.kind && (r.active || r.sessions || r.revenue)).map(finish);
    const working = used.filter((r) => r.active).length;
    const t = totals(from, to);
    const roomDrinks = roundMoney(used.reduce((a, r) => a + r.drinks, 0));
    return {
      ...t,
      open_minutes: open,
      used_pct: open && working ? Math.min(100, Math.round((t.minutes / (open * working)) * 100)) : null,
      per_hour: t.minutes ? roundMoney(t.revenue / (t.minutes / 60)) : 0,
      per_group: t.sessions ? roundMoney((t.revenue + roomDrinks) / t.sessions) : 0,
      room_drinks: roomDrinks,
      rooms: used
        .map(({ active, ...r }) => ({
          ...r,
          used_pct: open ? Math.min(100, Math.round((r.minutes / open) * 100)) : null,
        }))
        .sort(best),
      kinds: [...kinds.values()].map(finish).sort(best),
      packages: [...packages.values()].map(finish).sort(best),
      hours: hours.map(Math.round),
      heat: [...heat].map(([key, minutes]) => {
        const [dow, h] = key.split(':').map(Number);
        return { dow, h, minutes: Math.round(minutes) };
      }),
      days: Object.fromEntries(byDay),
      customers: customers(from, to),
    };
  }

  // Who played: the saved customers of the period, and how many groups left no details.
  function customers(from, to) {
    const list = db
      .prepare(
        `SELECT c.id, c.name, c.phone, COUNT(*) visits, SUM(s.minutes) minutes,
        EXISTS (SELECT 1 FROM play_sessions x WHERE x.customer_id = c.id AND x.cancelled = '' AND x.ended_at < CAST(strftime('%s', kur_day_start(?)) AS INTEGER) * 1000) back
      FROM play_sessions s JOIN customers c ON c.id = s.customer_id WHERE s.cancelled = '' AND ${ended} GROUP BY c.id`
      )
      .all(from, from, to);
    const spent = db.prepare(
      `SELECT COALESCE(SUM(${NET}), 0) n FROM orders o WHERE o.customer_id = ? AND ${PAID}`
    );
    const known = list.reduce((a, c) => a + c.visits, 0),
      groups = db
        .prepare(`SELECT COUNT(*) n FROM play_sessions s WHERE s.cancelled = '' AND ${ended}`)
        .get(from, to).n;
    return {
      total: list.length,
      returning: list.filter((c) => c.back || c.visits > 1).length,
      unknown: groups - known,
      top: list
        .map(({ back, ...c }) => ({
          ...c,
          minutes: Math.round(c.minutes),
          spent: roundMoney(spent.get(c.id, from, to).n),
        }))
        .sort((a, b) => b.spent - a.spent || b.minutes - a.minutes)
        .slice(0, 50),
    };
  }

  return { totals, report };
};
