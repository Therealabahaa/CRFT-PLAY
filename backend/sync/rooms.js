'use strict';

const { schemaOf, invert, rowOf, writeRow, q } = require('./rows');
const { net } = require('./bills');

// 🎮 The rooms' clocks, when the lounge played on with no internet and the main copy was used meanwhile (part of merge.js).
//
// One clock (play_sessions with its play_segments) is brought in as a whole, never half from here and half from there: two people stopping, pausing
// or moving the same group would otherwise leave periods that overlap, and the group would pay twice for them.
//   - stopped in both places: two bills for the same time. One of them stands (bills.js: the paid one, otherwise the lounge's).
//   - stopped in one place: that stop stands. When the other place went on with it later, that time is a clock of its own.
//   - going on in both places, changed in both: the lounge's clock stands (its PlayStation follows it).
//   - two different clocks in one room: the lounge's goes on, the other one stops now and its time goes on the room's bill.
// Nobody's time is lost, and the owner is told whenever somebody should look.
const CLOCK = [
  'status',
  'table_id',
  'started_at',
  'start_was',
  'time_up',
  'minutes',
  'amount',
  'ended_at',
  'order_id',
  'closed_by',
  'cancelled',
];
// 0 = going on, 1 = over with nothing to pay (or cancelled), 2 = over, on a bill
const stateOf = (s) => (s.status !== 'ended' ? 0 : s.order_id ? 2 : 1);
const keyOf = (o) => o.t + JSON.stringify(o.k);
const time = (ms) =>
  new Date(Number(ms)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

// Two clocks can be in one room for a moment while the rows are brought in. → puts the rule back
function loosen(db) {
  const rule = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'play_one_live'")
    .get()?.sql;
  if (rule) db.exec('DROP INDEX play_one_live');
  return () => rule && db.exec(rule);
}

function rooms({ db, ops, since, again = [], maps, note, stopRoom, plain = false }) {
  const schema = schemaOf(db);
  const idHere = (id) => maps.play_sessions?.[id] ?? id;
  const roomName = (id) => rowOf(db, 'cafe_tables', { id })?.name || '#' + id;
  const out = { ops, since, pairs: new Map(), playLines: new Set() };
  const carried = [], // time that went on in the other place after the stop that stands
    arrived = [], // bookings accepted in both places, whose people came to the lounge
    answered = []; // booking requests accepted in one place and declined in the other

  function bySession(list, lounge) {
    const map = new Map(),
      at = (id) => map.get(id) || map.set(id, { row: null, segs: [] }).get(id);
    for (const o of list) {
      if (o.t === 'play_sessions') at(lounge && o.o !== 'i' ? idHere(o.k.id) : o.k.id).row = o;
      if (o.t !== 'play_segments') continue;
      const id = o.b?.session_id ?? o.a?.session_id;
      if (id !== undefined) at(lounge && o.o !== 'i' ? idHere(id) : id).segs.push(o);
      else {
        const seg = lounge ? (maps.play_segments?.[o.k.id] ?? o.k.id) : o.k.id,
          known = rowOf(db, 'play_segments', { id: seg })?.session_id;
        if (known) at(known).segs.push(o);
      }
    }
    return map;
  }

  function arbitrate() {
    const main = net(since),
      there = bySession(ops, true),
      here = bySession(main, false),
      gone = new Set(), // rows of the lounge that are not brought in
      undone = new Map(); // what is taken back here: row → true, or the columns
    const newThere = new Set(
        ops.filter((o) => o.t === 'play_sessions' && o.o === 'i').map((o) => o.k.id)
      ),
      newHere = new Set(main.filter((o) => o.t === 'play_sessions' && o.o === 'i').map((o) => o.k.id));
    const undo = (rows) => {
      for (const o of invert(rows)) if (o.o === 'i' || rowOf(db, o.t, o.k)) writeRow(db, o, schema);
      for (const o of rows) undone.set(keyOf(o), true);
    };
    const undoColumns = (o, cols) => {
      const mine = cols.filter((c) => c in o.b);
      if (!mine.length) return;
      writeRow(
        db,
        { t: o.t, o: 'u', k: o.k, b: Object.fromEntries(mine.map((c) => [c, o.a[c] ?? null])) },
        schema
      );
      undone.set(keyOf(o), mine);
    };
    const rowsOfBill = (list, id) =>
      list.filter(
        (o) =>
          (o.t === 'orders' && o.k.id === id) ||
          (['order_items', 'order_payments'].includes(o.t) &&
            (o.a?.order_id === id ||
              o.b?.order_id === id ||
              (o.o === 'u' && rowOf(db, o.t, o.k)?.order_id === id)))
      );
    // periods the losing side added after the stop that stands
    const later = (side, end) =>
      side.segs.filter((o) => o.o === 'i' && o.b.start_at >= end - 1000).map((o) => o.b);

    const untouched = { row: null, segs: [] };
    for (const id of new Set([...there.keys(), ...here.keys()])) {
      if (newThere.has(id) || newHere.has(id)) continue;
      const c = there.get(id) || untouched,
        m = here.get(id) || untouched;
      const now = rowOf(db, 'play_sessions', { id });
      if (!now) continue;
      const base = { ...now, ...m.row?.a },
        C = { ...base, ...c.row?.b },
        M = now,
        bill = base.order_id,
        clock = (side) => side.segs.length > 0 || CLOCK.some((x) => side.row && x in side.row.b),
        name = roomName(M.table_id);

      if (bill) {
        // it was over, and somebody continued it (rooms.js: "Continue the clock" takes its bill away)
        const reC = C.order_id !== bill,
          reM = M.order_id !== bill;
        if (reC !== reM) {
          const other = rowsOfBill(reC ? main : ops, bill);
          if (!other.length) continue; // only the clock was touched there, by nobody else
          const live = stateOf(reC ? C : M) === 0;
          if (reC) {
            if (!live) {
              // the bill was used here, and another one was made there for all of it: both stay
              for (const o of ops)
                if (o.o === 'd' && (o.a?.order_id === bill || (o.t === 'orders' && o.k.id === bill))) gone.add(o);
            } else {
              for (const o of [c.row, ...c.segs, ...rowsOfBill(ops, bill)]) if (o) gone.add(o);
              carried.push({ row: C, segs: later(c, base.ended_at), lounge: true });
            }
          } else {
            const own = rowsOfBill(main, bill);
            if (!live) undo(own);
            else {
              const more = later(m, base.ended_at);
              undo([m.row, ...m.segs, ...own].filter(Boolean));
              carried.push({ row: M, segs: more, lounge: false });
            }
          }
          note(
            'clock' + id,
            `The clock of ${name} was continued ${reC ? 'at the lounge with no internet' : 'online'} while its bill was used in the other place. The bill was kept${live ? ', and the time after it is a clock of its own' : ', and there is another one for the same time'}. Check the room’s bills.`,
            `وقت ${name} اتكمّل ${reC ? 'في المحل من غير نت' : 'أونلاين'} وفاتورته كانت بتتستخدم في المكان التاني. الفاتورة اتسابت${live ? '، والوقت اللي بعدها بقى وقت لوحده' : '، وفيه فاتورة تانية لنفس الوقت'}. راجع فواتير الأوضة.`
          );
          continue;
        }
      }

      if (c === untouched || m === untouched) continue; // only one side had to do with this clock
      const sc = stateOf(C),
        sm = stateOf(M);
      if (sc === 2 && sm === 2 && C.order_id !== bill && M.order_id !== bill) {
        out.pairs.set(C.order_id, M.order_id); // bills.js picks one, and the clock goes with it
        const line = ops.find((o) => o.t === 'order_items' && o.o === 'i' && o.b.order_id === C.order_id);
        if (line) out.playLines.add(line.k.id);
        note(
          'clock' + id,
          `The clock of ${name} was stopped at the lounge with no internet and online too. Only one of the two bills for that time was kept.`,
          `وقت ${name} اتقفل في المحل من غير نت واتقفل أونلاين كمان. اتسابت فاتورة واحدة بس من الاتنين للوقت ده.`
        );
        continue;
      }
      if (sm > sc || (sm === sc && sm > 0)) {
        // this one stands
        for (const o of [c.row, ...c.segs]) if (o) gone.add(o);
        const more = sc === 0 ? later(c, M.ended_at) : [];
        if (more.length) carried.push({ row: C, segs: more, lounge: true });
        if (sm !== sc)
          note(
            'clock' + id,
            `The clock of ${name} was stopped online at ${time(M.ended_at)}, and it was used at the lounge with no internet too. The online stop was kept${more.length ? ', and the time after it is a clock of its own' : ''}. Check it.`,
            `وقت ${name} اتقفل أونلاين الساعة ${time(M.ended_at)}، واتستخدم في المحل من غير نت كمان. اتساب قفل الأونلاين${more.length ? '، والوقت اللي بعده بقى وقت لوحده' : ''}. راجعه.`
          );
      } else if (sc > sm) {
        const more = sm === 0 ? later(m, C.ended_at) : [];
        undo([m.row, ...m.segs].filter(Boolean));
        if (more.length) carried.push({ row: M, segs: more, lounge: false });
        note(
          'clock' + id,
          `The clock of ${name} was stopped at the lounge at ${time(C.ended_at)} with no internet, and it was changed online too. The lounge’s stop was kept${more.length ? ', and the time after it is a clock of its own' : ''}. Check it.`,
          `وقت ${name} اتقفل في المحل الساعة ${time(C.ended_at)} من غير نت، واتغير أونلاين كمان. اتساب قفل المحل${more.length ? '، والوقت اللي بعده بقى وقت لوحده' : ''}. راجعه.`
        );
      } else if (clock(c) && clock(m)) {
        if (m.segs.length) undo(m.segs);
        if (m.row) {
          undoColumns(m.row, CLOCK);
          const to = m.row.b.table_id; // it had moved to another room here, and its drinks with it
          if (to !== undefined)
            for (const o of main)
              if (o.t === 'orders' && o.o === 'u' && o.b.table_id === to && o.a.table_id === base.table_id)
                undoColumns(o, ['table_id']);
        }
        note(
          'clock' + id,
          `The clock of ${name} was paused, continued or moved both at the lounge with no internet and online. The lounge’s clock was kept. Check its time.`,
          `وقت ${name} اتوقف أو اتكمّل أو اتنقل في المحل من غير نت وأونلاين كمان. اتساب وقت المحل. راجع الوقت.`
        );
      }
    }

    out.ops = ops.filter((o) => !gone.has(o));
    out.since = since.flatMap((o) => {
      const what = undone.get(keyOf(o));
      if (!what) return [o];
      if (what === true || o.o !== 'u') return [];
      const less = (row) => Object.fromEntries(Object.entries(row).filter(([c]) => !what.includes(c)));
      const b = less(o.b);
      return Object.keys(b).length ? [{ ...o, a: less(o.a), b }] : [];
    });
    // asked for by the lounge, done here without it hearing back, and done there again: both stay when somebody went on with the one here
    for (const o of again)
      if (o.t === 'play_sessions' && o.o === 'i' && newThere.size)
        note(
          'room' + o.b.table_id,
          `The connection dropped while the clock of ${roomName(o.b.table_id)} was being started. Check that its time is not counted twice.`,
          `النت قطع والوقت بيبدأ في ${roomName(o.b.table_id)}. اتأكد إن الوقت مش محسوب مرتين.`
        );
    requests();
  }

  // The same online booking request accepted in both places is one booking. Declined in one and accepted in the other: the room is kept for them
  function requests() {
    for (const o of ops) {
      if (o.t !== 'booking_requests' || o.o !== 'u') continue;
      const now = rowOf(db, 'booking_requests', o.k),
        both = [o.b.status, now?.status];
      if (both.includes('accepted') && both.includes('rejected')) {
        answered.push({ now, booking: both[0] === 'accepted' && o.b.reservation_id });
        out.ops = out.ops.filter((x) => x !== o);
      }
      if (o.b.status !== 'accepted' || now?.status !== 'accepted' || !now.reservation_id || now.reservation_id === o.b.reservation_id) continue;
      const made = out.ops.find(
        (x) => x.t === 'reservations' && x.o === 'i' && x.k.id === o.b.reservation_id
      );
      if (!made) continue;
      out.ops = out.ops.filter((x) => x !== made && x !== o);
      if (made.b.status !== 'booked')
        arrived.push({ id: now.reservation_id, status: made.b.status, session: made.b.session_id });
    }
  }

  const newId = (t) => db.prepare(`SELECT COALESCE(MAX(id), 0) + 1 n FROM ${q(t)}`).get().n;
  // the time after the stop that stands: a clock of its own, in the same room, for the same people
  function carryOn({ row, segs, lounge }) {
    const own = (t, id) => (lounge ? (maps[t]?.[id] ?? id) : id),
      id = newId('play_sessions'),
      percent = row.discount_type === 'percent';
    writeRow(
      db,
      {
        t: 'play_sessions',
        o: 'i',
        k: { id },
        b: {
          ...row,
          id,
          order_id: null,
          table_id: own('cafe_tables', row.table_id),
          customer_id: own('customers', row.customer_id),
          opened_by: own('users', row.opened_by),
          discount_by: percent ? own('users', row.discount_by) : null,
          discount_value: percent ? row.discount_value : 0, // an amount was taken off the bill that stands
          package_id: null, // and the package is on it
          package_name: '',
          package_minutes: null,
          package_price: null,
          planned_minutes: null,
          time_up: null,
          start_was: null,
          started_at: segs[0].start_at,
          ended_at: null,
          closed_by: null,
          minutes: 0,
          amount: 0,
        },
      },
      schema
    );
    for (const s of segs) {
      const seg = newId('play_segments');
      writeRow(
        db,
        {
          t: 'play_segments',
          o: 'i',
          k: { id: seg },
          b: { ...s, id: seg, session_id: id, table_id: own('cafe_tables', s.table_id) },
        },
        schema
      );
    }
    return id;
  }

  // Two clocks that ran in one room at the same time, one from each place: whoever runs the lounge knows if it was one group or two
  function sameTime(told) {
    const from = (list, map) =>
      new Set(list.filter((o) => o.t === 'play_sessions' && o.o !== 'd').map((o) => map(o.k.id)));
    const lounge = from(ops, idHere),
      main = from(net(since), (id) => id);
    const other = db.prepare(
      `SELECT DISTINCT b.id, x.table_id, MAX(x.start_at, y.start_at) at FROM play_segments x JOIN play_segments y ON y.table_id = x.table_id AND y.session_id != x.session_id
        JOIN play_sessions a ON a.id = x.session_id JOIN play_sessions b ON b.id = y.session_id
        WHERE x.session_id = ? AND a.cancelled = '' AND b.cancelled = ''
          AND x.start_at + 60000 < COALESCE(y.end_at, 9e15) AND y.start_at + 60000 < COALESCE(x.end_at, 9e15)`
    );
    for (const id of lounge)
      for (const b of other.all(id)) {
        if (!main.has(b.id) || told.has(b.table_id)) continue;
        told.add(b.table_id);
        note(
          'time' + b.table_id,
          `${roomName(b.table_id)} has two clocks for the same time (${time(b.at)}): one from the lounge with no internet and one from online. If it was the same group, cancel one of the two bills.`,
          `${roomName(b.table_id)} عليها وقتين لنفس الساعة (${time(b.at)}): واحد من المحل من غير نت وواحد أونلاين. لو نفس الناس الغي فاتورة منهم.`
        );
      }
  }

  // once all rows are in
  out.after = () => {
    const mine = new Set(), // the clocks as the lounge has them: these go on
      told = new Set(); // rooms the owner is told about
    for (const o of ops) if (o.t === 'play_sessions') mine.add(idHere(o.k.id));
    for (const x of carried) {
      const id = carryOn(x);
      if (x.lounge) mine.add(id);
    }
    for (const { id, status, session } of arrived)
      writeRow(
        db,
        {
          t: 'reservations',
          o: 'u',
          k: { id },
          b: { status, session_id: session ? idHere(session) : null },
        },
        schema
      );
    for (const { now, booking } of answered) {
      if (booking)
        writeRow(
          db,
          {
            t: 'booking_requests',
            o: 'u',
            k: { id: now.id },
            b: { status: 'accepted', reservation_id: maps.reservations?.[booking] ?? booking, reason: '' },
          },
          schema
        );
      note(
        'answered' + now.id,
        `The online booking of ${now.name} (${now.phone}) was accepted ${booking ? 'at the lounge and declined online' : 'online and declined at the lounge'}. The room is booked for them: call them to be sure, or cancel it.`,
        `حجز ${now.name} الأونلاين (${now.phone}) اتقبل ${booking ? 'في المحل واترفض أونلاين' : 'أونلاين واترفض في المحل'}. الأوضة محجوزة ليهم: كلّمهم واتأكد، أو الغي الحجز.`
      );
    }
    // a clock can never run twice at once
    for (const { session_id, first } of db
      .prepare(
        `SELECT session_id, MIN(id) first FROM play_segments WHERE end_at IS NULL GROUP BY session_id HAVING COUNT(*) > 1`
      )
      .all())
      db.prepare('DELETE FROM play_segments WHERE session_id = ? AND end_at IS NULL AND id != ?').run(session_id, first);
    const live = db
      .prepare(
        `SELECT id, table_id, started_at FROM play_sessions WHERE status != 'ended' ORDER BY table_id, started_at`
      )
      .all();
    const byRoom = new Map();
    for (const s of live) byRoom.set(s.table_id, [...(byRoom.get(s.table_id) || []), s]);
    for (const [room, list] of byRoom) {
      if (rowOf(db, 'cafe_tables', { id: room })?.active === 0) {
        writeRow(db, { t: 'cafe_tables', o: 'u', k: { id: room }, b: { active: 1 } }, schema);
        note(
          'removed' + room,
          `${roomName(room)} was removed in one place while people were playing in it in the other, so it was kept.`,
          `${roomName(room)} اتمسحت في مكان وفيه ناس بتلعب فيها في المكان التاني، فاتسابت.`
        );
      }
      if (list.length < 2) continue;
      const stays = list.find((s) => mine.has(s.id)) || list[0];
      for (const s of list) {
        if (s === stays) continue;
        told.add(room);
        const r = stopRoom(s.id),
          on = r?.order ? ` #${String(r.order.number).padStart(3, '0')}` : '';
        note(
          'two' + s.id,
          `${roomName(room)} was started at the lounge with no internet and online too (${time(stays.started_at)} and ${time(s.started_at)}). The lounge’s clock goes on; the other one was stopped and its time is on the room’s bill${on}. If it is the same group, cancel that bill.`,
          `${roomName(room)} اتشغّلت في المحل من غير نت واتشغّلت أونلاين كمان (${time(stays.started_at)} و${time(s.started_at)}). وقت المحل مكمّل، والتاني اتقفل ووقته على فاتورة الأوضة${on}. لو نفس الناس الغي الفاتورة دي.`
        );
      }
    }
    sameTime(told);
    // two bookings at the same time
    const booked = ops
      .filter((o) => o.t === 'reservations' && o.o !== 'd')
      .map((o) => maps.reservations?.[o.k.id] ?? o.k.id);
    for (const id of new Set(booked)) {
      const r = rowOf(db, 'reservations', { id });
      if (r?.status !== 'booked') continue;
      const hit = db
        .prepare(
          `SELECT * FROM reservations WHERE table_id = ? AND status IN ('booked', 'arrived') AND start_at < ? AND end_at > ? AND id != ?`
        )
        .get(r.table_id, r.end_at, r.start_at, id);
      if (!hit) continue;
      const day = new Date(r.start_at).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit' });
      note(
        'booked' + [id, hit.id].sort((a, b) => a - b).join('-'),
        `${roomName(r.table_id)} is booked twice on ${day}: ${r.customer_name} at ${time(r.start_at)} and ${hit.customer_name} at ${time(hit.start_at)}. Move one of them.`,
        `${roomName(r.table_id)} محجوزة مرتين يوم ${day}: ${r.customer_name} الساعة ${time(r.start_at)} و${hit.customer_name} الساعة ${time(hit.start_at)}. انقل واحد فيهم.`
      );
    }
  };
  if (!plain) arbitrate();
  return out;
}

module.exports = Object.assign(rooms, { loosen });
