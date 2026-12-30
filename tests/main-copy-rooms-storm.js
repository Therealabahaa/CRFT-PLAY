'use strict';
// 🎮☁️ A bad evening: the lounge's PC and a tablet run the rooms at random while the internet drops, answers get lost, and the PC or the crft server is
// switched off in the middle. Whatever happened, both copies end up the same, every group's clock is there, and no time is on two bills untold.
// STORM_SEED=n repeats one evening; STORM_ROUNDS=n makes it longer.
const assert = require('node:assert/strict');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { rooms } = require('./main-copy-world');

let seed = Number(process.env.STORM_SEED) || Math.floor(Math.random() * 1e9);
const first = seed;
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const some = (list) => list[Math.floor(random() * list.length)];

test('a bad evening (seed ' + first + ')', async (t) => {
  const r = await rooms(t, 'evening', 5),
    { c, ids } = r,
    did = {},
    started = new Set(),
    paid = new Set(),
    used = { pc: new Set(), tab: new Set() };
  let n = 0;
  await c.on.pc('POST', '/api/play-packages', { name: 'Two hours', minutes: 120, price: 100, active: true });
  const PLAYING = ['pause', 'resume', 'stop', 'stop', 'stop', 'cancel', 'move', 'join', 'change', 'package', 'discount', 'drink'],
    EMPTY = ['start', 'start', 'start', 'reopen', 'drink'],
    ANY = ['pay', 'pay', 'pay', 'book'];
  async function act(side) {
    const go = c.on[side],
      room = some(ids),
      at = `/api/rooms/${room}/`;
    let kind = 'look';
    try {
      const now = (await go('GET', '/api/rooms')).rooms.find((x) => x.id === room).session;
      kind = random() < 0.25 ? some(ANY) : some(now ? PLAYING : EMPTY);
      if (kind === 'pause' && now.status === 'paused') kind = 'resume';
      if (kind === 'resume' && now.status === 'active') kind = 'pause';
      if (kind === 'start') {
        const ref = `${side}-${++n}`;
        await go('POST', at + 'start', {
          ...(used[side].has(room) ? {} : { started_at: Date.now() - Math.floor(random() * 50) * 60000 }),
          same_bill: true,
          note: ref,
        });
        started.add(ref);
        used[side].add(room);
      } else if (['pause', 'resume', 'stop', 'reopen'].includes(kind)) await go('POST', at + kind, {});
      else if (kind === 'cancel') await go('POST', at + kind, { reason: 'storm' });
      else if (kind === 'move' || kind === 'join') await go('POST', at + kind, { to: some(ids) });
      else if (kind === 'change')
        await go('POST', at + 'change', { planned_minutes: some([0, 60, 120]), players: some([1, 2, 4]) });
      else if (kind === 'package') await go('POST', at + 'change', { package_id: some([null, 1]) });
      else if (kind === 'discount')
        await go('POST', at + 'change', { discount_type: 'percent', discount_value: some([0, 10]) });
      else if (kind === 'drink') await r.drink(go, room);
      else if (kind === 'book') {
        const start = Date.now() + Math.floor(random() * 40) * 3600000;
        await go('POST', '/api/reservations', {
          table_id: room,
          customer_name: 'G' + ++n,
          phone: '01000000000',
          start_at: start,
          end_at: start + 3600000,
        });
      } else {
        const list = await go('GET', '/api/orders?limit=60'),
          o = some((list.orders || list).filter((x) => x.payment_status === 'unpaid' && x.status !== 'cancelled'));
        if (!o) return;
        await go('POST', `/api/orders/${o.id}/pay`, { method: some(['cash', c.card]) });
        paid.add(o.total);
      }
      did[kind] = (did[kind] || 0) + 1;
    } catch (e) {
      did[kind + ' refused'] = (did[kind + ' refused'] || 0) + 1;
      if (
        !/fetch failed|ECONN|other side closed|terminated|40\d !== 200|502 !== 200|503 !== 200/.test(
          String(e.message) + e.cause?.message
        )
      )
        throw e;
    }
  }
  const both = async (times) => {
    for (let i = 0; i < times; i++) await Promise.all([act('pc'), act('tab')]);
  };

  const rounds = Number(process.env.STORM_ROUNDS) || 5;
  for (let round = 0; round < rounds; round++) {
    const trouble = some(['cut', 'cut', 'cut', 'lose', 'pc off', 'server off', 'flicker']);
    await both(3);
    if (trouble === 'cut' || trouble === 'pc off') c.w.line.cut();
    if (trouble === 'lose') c.w.line.loseAnswerOf('"path":"/api/rooms/');
    if (trouble === 'server off') await c.w.host().kill();
    if (trouble === 'flicker')
      for (let i = 0; i < 4; i++) {
        c.w.line.cut();
        await act('pc');
        c.w.line.back();
        await Promise.all([act('pc'), delay(random() * 300)]);
      }
    await both(8);
    if (trouble === 'pc off') {
      const busy = act('pc');
      await delay(random() * 40);
      await c.pc.run.kill(); // in the middle of something
      await busy;
      await Promise.all([act('tab'), c.pc.start()]);
      await both(3);
    }
    if (trouble === 'server off') await c.w.restartHost();
    c.w.line.back();
    if (random() < 0.5) await both(2); // the internet comes back in the middle of work
    await c.online();
    await c.same();
    const where = `round ${round} (${trouble}), seed ${first}`;
    try {
      r.sound();
    } catch (e) {
      e.message += '\n' + where;
      throw e;
    }
    const known = new Set(c.look('SELECT note FROM play_sessions').map((x) => x.note));
    for (const ref of started) assert.ok(known.has(ref), `the clock ${ref} is lost: ${where}`);
    // the same room at the same time in two clocks: only when the owner was told about that room
    const told = c.look('SELECT en FROM till_notes').map((x) => x.en).join('\n');
    for (const x of c.look(
      `SELECT DISTINCT t.name, a.id a, b.id b FROM play_segments x JOIN play_segments y ON x.table_id = y.table_id AND x.session_id < y.session_id
        JOIN play_sessions a ON a.id = x.session_id JOIN play_sessions b ON b.id = y.session_id JOIN cafe_tables t ON t.id = x.table_id
        WHERE a.cancelled = '' AND b.cancelled = '' AND x.start_at + 61000 < COALESCE(y.end_at, 9e15) AND y.start_at + 61000 < COALESCE(x.end_at, 9e15)`
    ))
      assert.ok(told.includes(x.name + ' '), `${x.name} has two clocks at once (${x.a}, ${x.b}) and nobody was told: ${where}`);
    assert.deepEqual(
      c.look(
        "SELECT id FROM orders WHERE payment_status = 'paid' AND ABS(paid_total - (SELECT COALESCE(SUM(amount), 0) FROM order_payments WHERE order_id = orders.id)) > 0.01"
      ),
      [],
      'payments: ' + where
    );
    assert.deepEqual(
      c.look(
        "SELECT o.id FROM orders o JOIN play_sessions s ON s.order_id = o.id WHERE o.status != 'cancelled' AND ABS(o.subtotal - s.amount) > 0.01"
      ),
      [],
      'the bill is what the clock says: ' + where
    );
    assert.equal(c.look('PRAGMA quick_check')[0].quick_check, 'ok');
  }
  t.diagnostic(JSON.stringify(did));
  t.diagnostic(`${started.size} rooms started, ${paid.size} bills paid`);
  t.diagnostic([...new Set(c.look('SELECT en FROM till_notes').map((x) => x.en.replace(/Room \d|\d\d:\d\d|#\d+/g, '…')))].join('\n'));
});
