'use strict';
// 🎮☁️ The rooms when the lounge's PC has no internet and a tablet on the main copy goes on with the same rooms (backend/sync/rooms.js):
// nobody's time is lost, no group pays twice for the same time, and the owner is told what to look at.
const assert = require('node:assert/strict');
const test = require('node:test');
const { rooms, site, until } = require('./main-copy-world');

const HOUR = 3600000;
test('stopped, paid, paused, moved and started on both sides', async (t) => {
  const r = await rooms(t, 'rooms', 14),
    { pc, tab, ids, bills, live, clocks } = r,
    [a, b, d, e, f, g, h, i, j, k, l, m, n, o] = ids;
  for (const room of [a, b, d, e, f, g, h, i]) await r.start(pc, room, 60);
  await r.start(pc, m, 60);
  await r.c.same();
  // no internet, and nothing clashes: a room each, a drink each
  await r.apart(async () => {
    await r.stop(pc, a).then((x) => r.pay(pc, x));
    await r.drink(tab, b, 2);
    await r.drink(pc, b, 1);
  });
  assert.deepEqual(bills(a), [[60, 'paid']]);
  assert.equal(bills(b).reduce((s, x) => s + x[0], 0), 150, 'both sides’ drinks are on the room');
  assert.equal(live(b).length, 1);
  assert.deepEqual(await r.notes(), []);

  await r.apart(async () => {
    // b: stopped in both places, paid in neither
    await r.stop(pc, b);
    await r.stop(tab, b);
    // d: stopped in both, paid at the lounge.  e: stopped in both, paid on the tablet.  f: paid in both
    await r.pay(pc, await r.stop(pc, d));
    await r.stop(tab, d);
    await r.stop(pc, e);
    await r.pay(tab, await r.stop(tab, e), r.c.card);
    await r.pay(pc, await r.stop(pc, f));
    await r.pay(tab, await r.stop(tab, f), r.c.card);
    // g: paused at the lounge, stopped online.  h: stopped at the lounge, paused online
    await pc('POST', `/api/rooms/${g}/pause`);
    await r.stop(tab, g);
    await tab('POST', `/api/rooms/${h}/pause`);
    await r.stop(pc, h);
    // i: moved at the lounge, moved to another room online
    await pc('POST', `/api/rooms/${i}/move`, { to: j });
    await tab('POST', `/api/rooms/${i}/move`, { to: k });
    // l: started in both.  n: started only online.  o: only at the lounge
    await r.start(tab, l, 30);
    await r.start(pc, l, 10);
    await r.start(tab, n, 5);
    await r.start(pc, o, 5);
    // m: paused and continued in both
    for (const who of [pc, tab]) {
      await who('POST', `/api/rooms/${m}/pause`);
      await who('POST', `/api/rooms/${m}/resume`);
    }
  });
  const time = (room) =>
    r.c
      .look(
        "SELECT o.total, o.payment_status s FROM orders o JOIN play_sessions s ON s.order_id = o.id WHERE o.table_id = ? AND o.status != 'cancelled'",
        room
      )
      .map((x) => [Math.round(x.total), x.s]);
  assert.deepEqual(time(b), [[60, 'unpaid']], 'the time is there once');
  assert.deepEqual(time(d), [[60, 'paid']]);
  assert.deepEqual(time(e), [[60, 'paid']]);
  assert.deepEqual(time(f), [[60, 'paid']]);
  assert.equal(
    r.c.look('SELECT SUM(amount) n FROM order_payments WHERE order_id = (SELECT order_id FROM play_sessions WHERE table_id = ?)', f)[0].n,
    60
  );
  for (const room of [b, d, e, f, g, h]) assert.equal(live(room).length, 0);
  assert.deepEqual(time(g), [[60, 'unpaid']]);
  assert.deepEqual(time(h), [[60, 'unpaid']]);
  assert.deepEqual([live(i).length, live(j).length, live(k).length], [0, 1, 0], 'the lounge moved them there');
  assert.deepEqual([live(l).length, time(l)], [1, [[30, 'unpaid']]], 'the other start is on the room’s bill');
  assert.ok(Math.abs(live(l)[0].started_at - (Date.now() - 8 * 60000)) < 60000, 'and the lounge’s goes on');
  assert.deepEqual([live(n).length, live(o).length, live(m).length], [1, 1, 1]);
  assert.equal(clocks(m).length, 1);
  const told = (await r.notes()).join('\n');
  for (const room of [b, d, e, f, g, h, l, m]) assert.match(told, new RegExp(`Room ${ids.indexOf(room) + 1}\\b`), told);
  for (const room of [n, o]) assert.doesNotMatch(told, new RegExp(`Room ${ids.indexOf(room) + 1}\\b`));
  assert.match(told, /paid twice/, 'the money taken twice');
  await r.seen();
  // everything can still be stopped and paid
  for (const room of [j, l, m, n, o]) {
    const at = r.c.look("SELECT id FROM play_sessions WHERE table_id = ? AND status != 'ended'", room)[0];
    assert.ok(at);
    await r.stop(tab, room);
  }
  await r.c.same();
  r.sound();
});

test('continued after the bill, cancelled, removed, and booked twice', async (t) => {
  const r = await rooms(t, 'again', 8),
    { pc, tab, ids, live, clocks } = r,
    [a, b, d, e, f, g, h] = ids;
  for (const room of [a, b, d, e, f, g]) await r.start(pc, room, 60);
  const [A, B, D] = [await r.stop(pc, a), await r.stop(pc, b), await r.stop(pc, d)];
  await r.c.same();
  const tomorrow = new Date(Date.now() + 24 * HOUR);
  tomorrow.setHours(20, 0, 0, 0);
  const book = (who, customer_name, at = 0) =>
    who('POST', '/api/reservations', {
      table_id: h,
      customer_name,
      phone: '01012345678',
      start_at: tomorrow.getTime() + at,
      end_at: tomorrow.getTime() + at + 2 * HOUR,
    });
  await r.apart(async () => {
    // a: continued at the lounge, paid online.  b: the other way round.  d: continued at the lounge and stopped again, paid online
    await pc('POST', `/api/rooms/${a}/reopen`);
    await r.pay(tab, A);
    await tab('POST', `/api/rooms/${b}/reopen`);
    await r.pay(pc, B);
    await pc('POST', `/api/rooms/${d}/reopen`);
    await r.stop(pc, d);
    await r.pay(tab, D);
    // e: cancelled at the lounge, stopped and paid online.  f: more time and a name at the lounge, a drink online
    await pc('POST', `/api/rooms/${e}/cancel`, { reason: 'they left' });
    await r.pay(tab, await r.stop(tab, e));
    await pc('POST', `/api/rooms/${f}/change`, { planned_minutes: 180, players: 4 });
    await tab('POST', `/api/rooms/${f}/change`, { customer_name: 'Ali' });
    await r.drink(tab, f);
    // g: stopped at the lounge, and the room is removed there after its bill is paid; online it goes on
    await r.pay(pc, await r.stop(pc, g));
    await pc('DELETE', `/api/rooms/${g}`);
    await tab('POST', `/api/rooms/${g}/change`, { players: 2 });
    await book(pc, 'Sara');
    await book(tab, 'Omar', HOUR);
  });
  const paid = (order) => r.c.look('SELECT payment_status s FROM orders WHERE id = ?', order.id)[0]?.s;
  assert.deepEqual([paid(A), paid(B), paid(D)], ['paid', 'paid', 'paid'], 'money that was taken stays');
  for (const room of [a, b]) {
    assert.equal(live(room).length, 1, 'they still play');
    assert.equal(clocks(room).length, 2, 'the paid time, and the time after it');
    assert.ok(Date.now() - live(room)[0].started_at < 60000, 'which starts now');
  }
  assert.equal(live(e).length, 0);
  assert.deepEqual(
    r.c.look("SELECT payment_status s FROM orders o WHERE table_id = ? AND status != 'cancelled'", e).map((x) => x.s),
    ['paid']
  );
  const [F] = live(f);
  assert.deepEqual([F.planned_minutes, F.players, F.customer_name], [180, 4, 'Ali'], 'both changes are there');
  assert.equal(live(g).length, 0);
  const told = (await r.notes()).join('\n');
  assert.match(told, /booked twice/);
  for (const x of ['Room 1', 'Room 2', 'Room 4']) assert.ok(told.includes(x), x + '\n' + told);
  assert.ok(!told.includes('Room 5'), told);
});

test('the answer to a start is lost, and the PC is switched off in the middle', async (t) => {
  const r = await rooms(t, 'lost', 3),
    { pc, tab, ids, live } = r,
    [a, b, d] = ids;
  // the main copy started the room, but the lounge never heard: it starts the room itself and works alone
  r.c.w.line.loseAnswerOf(`"path":"/api/rooms/${a}/start"`);
  await r.start(pc, a, 20);
  await until('it did arrive', () => live(a)[0]);
  await r.drink(tab, a);
  r.c.w.line.back();
  await r.c.online();
  await r.c.same();
  r.sound();
  assert.equal(live(a).length, 1);
  const charged = r.c.look('SELECT COUNT(*) n FROM play_sessions WHERE table_id = ?', a)[0].n;
  assert.ok(charged === 1 || (await r.notes()).join().includes('Room 1'), 'twice only if the owner is told');

  // a stop whose answer is lost is one stop
  await r.start(pc, b, 60);
  await r.c.same();
  r.c.w.line.loseAnswerOf(`"path":"/api/rooms/${b}/stop"`);
  await r.stop(pc, b);
  r.c.w.line.back();
  await r.c.online();
  await r.c.same();
  r.sound();
  assert.equal(r.c.look("SELECT COUNT(*) n FROM orders WHERE table_id = ? AND status != 'cancelled'", b)[0].n, 1);

  // the PC goes off with no internet while a room plays on it; the tablet goes on alone; the PC comes back
  r.c.w.line.cut();
  await r.c.offline();
  await r.start(pc, d, 40);
  await r.c.pc.run.kill();
  await r.drink(tab, a, 3);
  await r.c.pc.start();
  r.c.w.line.back();
  await r.c.online();
  await r.c.same();
  r.sound();
  assert.equal(live(d).length, 1, 'the room started with no internet is there');
  assert.equal(Math.round((await r.stop(tab, d)).total), 40);
});

test('the clock of the lounge’s PC is wrong: the time played is right', async (t) => {
  // this PC is 7 minutes ahead of the crft server
  const r = await rooms(t, 'skew', 3, { onlyPc: { NODE_OPTIONS: `--require "${__dirname.replace(/\\/g, '/')}/shift-clock.js"`, TEST_CLOCK_MINUTES: '7' } }),
    { pc, tab, ids, live } = r,
    [a, b, d] = ids;
  await r.start(tab, a);
  await until('the lounge has it', async () => (await pc('GET', '/api/rooms')).rooms.find((x) => x.id === a).session);
  assert.equal((await r.stop(pc, a)).total, 5, 'just started, whatever the PC’s clock says');
  await r.c.same();
  await r.start(tab, b);
  await r.c.same();
  await r.apart(async () => {
    await pc('POST', `/api/rooms/${b}/pause`);
    await pc('POST', `/api/rooms/${b}/resume`);
    await r.start(pc, d);
  });
  for (const room of [b, d]) {
    const [s] = live(room);
    assert.ok(Math.abs(s.started_at - Date.now()) < 60000, 'started now: ' + new Date(s.started_at).toISOString());
    for (const p of r.parts(s.id)) assert.ok(p.start_at <= Date.now() + 5000, 'no period in the future');
  }
});

test('an online booking request answered at the lounge and on a tablet is one booking', async (t) => {
  const web = await site(t),
    r = await rooms(t, 'requests', 4, { CRFT_REMOTE_URL: web.url, CRFT_MENU_URL: web.url }),
    { pc, tab, ids, c } = r;
  await pc('PUT', '/api/settings', { online_menu: '1', online_slug: 'always', online_booking: '1' });
  await until('the line to crft.live is up', () => web.lines.size);
  const day = new Date(Date.now() + 26 * HOUR),
    two = (n) => String(n).padStart(2, '0'),
    date = `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
  const asked = [];
  for (const [i, room] of ids.entries()) {
    const a = await web.guest('/guest/order', {
      kind: 'book',
      device: String(i).repeat(32),
      name: 'Guest ' + (i + 1),
      phone: '0100000000' + i,
      room,
      date,
      time: '18:00',
      hours: 2,
    });
    assert.equal(a.status, 200, a.body);
    asked.push(JSON.parse(a.body).token);
  }
  await c.same();
  const all = (await pc('GET', '/api/reservations')).requests;
  assert.deepEqual(
    all.map((x) => x.name),
    ['Guest 1', 'Guest 2', 'Guest 3', 'Guest 4']
  );
  assert.equal(new Date(all[0].start_at).getHours(), 18, 'six in the evening at the lounge');
  const [one, both, no, late] = all.map((x) => x.id),
    answer = (who, id, decision) => who('POST', `/api/booking-requests/${id}`, { decision });
  await r.apart(async () => {
    await answer(pc, one, 'accepted');
    await answer(pc, both, 'accepted');
    await answer(tab, both, 'accepted');
    await answer(pc, no, 'rejected');
    await answer(tab, no, 'rejected');
    await answer(tab, late, 'accepted');
  });
  assert.deepEqual(
    c.look('SELECT customer_name, status FROM reservations ORDER BY customer_name').map((x) => [x.customer_name, x.status]),
    [
      ['Guest 1', 'booked'],
      ['Guest 2', 'booked'],
      ['Guest 4', 'booked'],
    ]
  );
  assert.deepEqual(
    c.look('SELECT b.status, r.customer_name FROM booking_requests b LEFT JOIN reservations r ON r.id = b.reservation_id ORDER BY b.id').map((x) => [x.status, x.customer_name]),
    [
      ['accepted', 'Guest 1'],
      ['accepted', 'Guest 2'],
      ['rejected', null],
      ['accepted', 'Guest 4'],
    ]
  );
  assert.deepEqual(await r.notes(), []);
  // accepted in one place and declined in the other: the room is kept for them, and the owner calls them
  const ask = async (n, time) => {
    const a = await web.guest('/guest/order', {
      kind: 'book',
      device: String(n).repeat(32),
      name: 'Guest ' + n,
      phone: '0100000000' + n,
      room: ids[0],
      date,
      time,
      hours: 1,
    });
    assert.equal(a.status, 200, a.body);
    await c.same();
    return (await pc('GET', '/api/reservations')).requests.find((x) => x.name === 'Guest ' + n).id;
  };
  const five = await ask(5, '21:00'),
    six = await ask(6, '22:00');
  await r.apart(async () => {
    await answer(pc, five, 'accepted');
    await answer(tab, five, 'rejected');
    await answer(tab, six, 'accepted');
    await answer(pc, six, 'rejected');
  });
  assert.deepEqual(
    c
      .look(
        'SELECT b.status, r.customer_name, r.status s FROM booking_requests b JOIN reservations r ON r.id = b.reservation_id WHERE b.id >= ? ORDER BY b.id',
        five
      )
      .map((x) => [x.status, x.customer_name, x.s]),
    [
      ['accepted', 'Guest 5', 'booked'],
      ['accepted', 'Guest 6', 'booked'],
    ]
  );
  const told = await r.notes();
  assert.equal(told.length, 2, told.join('\n'));
  assert.match(told.join('\n'), /Guest 5 \(01000000005\) was accepted at the lounge and declined online/);
  assert.match(told.join('\n'), /Guest 6 \(01000000006\) was accepted online and declined at the lounge/);
});
