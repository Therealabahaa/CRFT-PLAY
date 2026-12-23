'use strict';
// 🎮 Rooms: the clock, packages, moving and joining, the playtime on the bill, reservations and booking requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');

async function lounge(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'play-lounge-'));
  const port = 41000 + Math.floor(Math.random() * 8000), env = { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max', KUR_NO_TG_BOT: '1', ...extra };
  delete env.KUR_PLAIN;
  let log = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [server.stdout, server.stderr]) s.on('data', x => { log += x; });
  let db; t.after(async () => { db?.close(); if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 100 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  const as = token => async (method, endpoint, body, status = 200) => {
    const r = await fetch(`http://127.0.0.1:${port}${endpoint}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, status, `${method} ${endpoint} ${JSON.stringify(data)}`);
    return data;
  };
  const login = async (user_id, pin) => as((await as('')('POST', '/api/login', { user_id, pin })).token);
  db = new DatabaseSync(path.join(dir, 'play.db'));
  // the clock is moved back instead of waiting: the running period started this many minutes ago
  const ago = (room, minutes) => { const s = db.prepare("SELECT id FROM play_sessions WHERE table_id = ? AND status != 'ended'").get(room); db.prepare('UPDATE play_segments SET start_at = start_at - ? WHERE session_id = ? AND end_at IS NULL').run(minutes * 60000, s.id); };
  return { call: await login(1, '1234'), login, db, ago, port };
}

test('a room: start, drinks, pause, stop, pay — and it is money like any other sale', async t => {
  const { call, db, ago } = await lounge(t);
  const me = await call('GET', '/api/me');
  assert.equal(me.settings.business_type, 'lounge'); assert.equal(me.settings.tables_on, '1'); assert.equal(me.settings.language, 'ar');
  await call('PUT', '/api/settings', { language: 'en', play_round_to: '1' });
  await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5' }, 400); // no price
  await call('POST', '/api/rooms', { name: 'Room 1', kind: 'spaceship', rate: 60 }, 400);
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 });
  await call('POST', '/api/rooms', { name: 'room 1', kind: 'PS4', rate: 40 }, 400); // same name
  await call('POST', `/api/rooms/${id}/start`, {}, 400); // no shift yet
  const shift = (await call('POST', '/api/shifts/open', {})).shift;
  const cola = await call('POST', '/api/items', { name: 'Cola', price: 15 });
  const started = await call('POST', `/api/rooms/${id}/start`, { customer_name: 'Omar', planned_minutes: 60 });
  assert.equal(started.session.status, 'active');
  await call('POST', `/api/rooms/${id}/start`, {}, 409); // already playing
  ago(id, 30);
  await call('POST', `/api/rooms/${id}/pause`, {}); await call('POST', `/api/rooms/${id}/pause`, {}, 409);
  let floor = await call('GET', '/api/rooms');
  assert.equal(floor.rooms[0].session.segments.length, 1);
  await call('POST', `/api/rooms/${id}/resume`, {}); ago(id, 60.5);
  await call('POST', '/api/orders', { items: [{ item_id: cola.id, qty: 2 }], table_id: id });
  const live = (await call('GET', '/api/tables/' + id)).room;
  assert.equal(live.session.amount, 91, '30 + 60.5 min at 60/h, rounded up');
  await call('DELETE', '/api/rooms/' + id, undefined, 409);
  await call('POST', `/api/rooms/${id}/stop`, { expected: 20 }, 409); // not the price shown
  const { order } = await call('POST', `/api/rooms/${id}/stop`, { expected: 91, at: Date.now() });
  assert.equal(order.total, 91); assert.match(order.items[0].name, /Playtime — Room 1 \(1:31\)|Playtime — Room 1 \(1:30\)/); assert.equal(order.service, 0);
  await call('PUT', `/api/orders/${order.id}/items`, { items: [{ item_id: cola.id, qty: 1 }] }, 400); // the time is not edited like a drink
  const table = await call('GET', '/api/tables/' + id);
  assert.equal(table.total, 121); assert.equal(table.room.session, null); assert.ok(table.room.last, 'can be continued while unpaid');
  await call('POST', `/api/rooms/${id}/start`, {}, 409); // the last group has not paid
  const paid = await call('POST', `/api/tables/${id}/pay`, { method: 'cash', seen: Object.fromEntries(table.orders.map(o => [o.id, { rev: o.rev, total: o.total }])) });
  assert.equal(paid.total, 121);
  const now = (await call('GET', '/api/shifts/current')).shift;
  assert.equal(now.id, shift.id); assert.equal(now.expected_now, 121, 'the drawer');
  const rep = await call('GET', '/api/reports/rooms');
  assert.equal(rep.totals.sessions, 1); assert.equal(rep.totals.revenue, 91); assert.ok([90, 91].includes(rep.totals.minutes)); assert.equal(rep.rooms[0].name, 'Room 1');
  assert.ok(Math.abs(rep.hours.reduce((a, b) => a + b, 0) - rep.totals.minutes) <= 2);
  const day = new Date().toLocaleDateString('sv'), sales = await call('GET', `/api/reports/summary?from=${day}&to=${day}`).catch(() => null);
  if (sales) assert.ok(JSON.stringify(sales).includes('121'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM play_sessions').get().n, 1);
  await call('DELETE', '/api/rooms/' + id); // kept off the list, its history stays
  assert.equal((await call('GET', '/api/rooms')).rooms.length, 0);
  assert.equal((await call('GET', '/api/reports/rooms')).rooms[0].name, 'Room 1');
});

test('a package covers its time, then the hour price; the least time and the free minutes', async t => {
  const { call, ago } = await lounge(t);
  await call('PUT', '/api/settings', { language: 'en', play_round_to: '5', play_min_minutes: '30', play_grace_minutes: '3' });
  await call('PUT', '/api/settings', { play_round_to: '-1' }, 400);
  const a = (await call('POST', '/api/rooms', { name: 'A', kind: 'PS5', rate: 60 })).id, b = (await call('POST', '/api/rooms', { name: 'B', kind: 'billiards', rate: 80 })).id;
  await call('POST', '/api/play-packages', { name: 'x', minutes: 0, price: 10 }, 400);
  await call('POST', '/api/play-packages', { name: '2 hours', kind: 'PS5', minutes: 120, price: 100 });
  const [pkg] = await call('GET', '/api/play-packages');
  await call('POST', '/api/shifts/open', {});
  await call('POST', `/api/rooms/${b}/start`, { package_id: pkg.id }, 400); // for PS5 only
  await call('POST', `/api/rooms/${a}/start`, { package_id: pkg.id }); ago(a, 90);
  assert.equal((await call('GET', '/api/tables/' + a)).room.session.amount, 100);
  ago(a, 60);
  const { order } = await call('POST', `/api/rooms/${a}/stop`, {});
  assert.ok([130, 135].includes(order.total), 'two hours at the package price + 30 min at 60/h, in steps of 5'); assert.match(order.items[0].note, /extra/);
  await call('POST', `/api/rooms/${b}/start`, {}); ago(b, 2);
  assert.equal((await call('POST', `/api/rooms/${b}/stop`, {})).order, null, 'the first minutes are free: nothing on the bill');
  await call('POST', `/api/rooms/${b}/start`, {}); ago(b, 10);
  assert.equal((await call('POST', `/api/rooms/${b}/stop`, {})).order.total, 40, 'half an hour at least');
});

test('moving to another room, one bill for two rooms, a clock stopped by mistake', async t => {
  const { call, ago } = await lounge(t);
  await call('PUT', '/api/settings', { language: 'en', play_round_to: '5' });
  const ids = []; for (const [name, rate] of [['A', 60], ['B', 120], ['C', 60]]) ids.push((await call('POST', '/api/rooms', { name, kind: 'PS5', rate })).id);
  const [a, b, c] = ids, tea = await call('POST', '/api/items', { name: 'Tea', price: 10 });
  await call('POST', '/api/shifts/open', {});
  await call('POST', `/api/rooms/${a}/start`, {}); ago(a, 29.99);
  await call('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], table_id: a });
  await call('POST', `/api/rooms/${a}/move`, { to: a }, 400);
  await call('POST', `/api/rooms/${a}/move`, { to: b }); ago(b, 29.99);
  let t2 = await call('GET', '/api/tables/' + b);
  assert.equal(t2.room.session.amount, 90, '30 min at 60 + 30 min at 120'); assert.equal(t2.total, 10, 'the tea moved too');
  await call('POST', `/api/rooms/${c}/start`, {}); ago(c, 59.9);
  await call('POST', `/api/rooms/${b}/join`, { to: c });
  t2 = await call('GET', '/api/tables/' + c);
  assert.equal(t2.total, 100); assert.ok(t2.room.session, 'the other room keeps playing');
  assert.equal((await call('GET', '/api/tables/' + b)).orders.length, 0);
  await call('POST', `/api/rooms/${b}/reopen`, {}, 409); // its time is on another bill
  await call('POST', `/api/rooms/${c}/stop`, {});
  const back = await call('POST', `/api/rooms/${c}/reopen`, {});
  assert.equal(back.session.segments.length, 2); assert.equal((await call('GET', '/api/tables/' + c)).total, 100);
  await call('POST', `/api/rooms/${c}/stop`, { discount: 50 });
  assert.equal((await call('GET', '/api/tables/' + c)).total, 130, '100 + half of the hour');
  assert.equal((await call('POST', `/api/tables/${c}/pay`, { method: 'cash' })).total, 130);
  await call('POST', `/api/rooms/${c}/reopen`, {}, 409); // paid
});

test('what a cashier may do: discounts within the limit, no cancelling a long game', async t => {
  const { call, login, ago } = await lounge(t);
  await call('PUT', '/api/settings', { language: 'en', max_discount: '10' });
  const { id } = await call('POST', '/api/rooms', { name: 'A', kind: 'PS5', rate: 60 });
  const u = await call('POST', '/api/users', { name: 'Sara', role: 'cashier', pin: '5678' });
  let till = await login(u.id, '5678');
  await till('POST', '/api/me/pin', { pin: '56789', old_pin: '5678' }).catch(() => {});
  // (a cashier’s shift opens by itself when they sign in)
  await till('POST', '/api/rooms', { name: 'Z', kind: 'PS5', rate: 1 }, 403);
  await till('POST', `/api/rooms/${id}/start`, {});
  await till('POST', `/api/rooms/${id}/cancel`, {}, 400); // why?
  await till('POST', `/api/rooms/${id}/cancel`, { reason: 'wrong room' });
  await till('POST', `/api/rooms/${id}/start`, {}); ago(id, 60);
  await till('POST', `/api/rooms/${id}/cancel`, { reason: 'x' }, 403);
  await till('POST', `/api/rooms/${id}/stop`, { discount: 50 }, 400);
  assert.ok((await till('GET', '/api/tables/' + id)).room.session, 'a refused discount leaves the clock running');
  await till('POST', `/api/rooms/${id}/stop`, { discount: 10 });
  assert.equal((await call('GET', '/api/reports/rooms')).totals.cancelled, 1);
});

test('reservations, and rooms asked for from the phone', async t => {
  const { call, port, db } = await lounge(t);
  await call('PUT', '/api/settings', { language: 'en', online_menu: '1', online_slug: 'my-lounge' });
  const { id } = await call('POST', '/api/rooms', { name: 'A', kind: 'PS5', rate: 60 });
  await call('POST', '/api/shifts/open', {});
  const h = 3600000, at = Math.ceil(Date.now() / h) * h + h;
  await call('POST', '/api/reservations', { table_id: id, customer_name: '', start_at: at, end_at: at + h }, 400);
  const r = await call('POST', '/api/reservations', { table_id: id, customer_name: 'Ali', phone: '01000000000', start_at: at, end_at: at + h });
  await call('POST', '/api/reservations', { table_id: id, customer_name: 'Mona', start_at: at + h / 2, end_at: at + 2 * h }, 409);
  assert.equal((await call('GET', '/api/rooms')).rooms[0].reservation.customer_name, 'Ali');
  await call('DELETE', '/api/rooms/' + id, undefined, 409);
  await call('POST', `/api/rooms/${id}/start`, { reservation_id: r.id, customer_name: 'Ali' });
  assert.equal((await call('GET', '/api/reservations')).reservations[0].status, 'arrived');
  // a customer's page, as crft.live passes it to this PC
  const guest = (p, body) => fetch(`http://127.0.0.1:${port}/guest${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-crft-guest': '41.1.1.1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const page = await guest('/'); assert.equal(page.status, 200); assert.match(await page.text(), /Request a room/);
  assert.equal((await (await guest('/menu.json')).json()).booking, true);
  const d = new Date(at + 30 * h), day = d.toLocaleDateString('sv'), time = d.toTimeString().slice(0, 5);
  const ask = { kind: 'book', room: String(id), name: 'Huda', phone: '+20 101 234 5678', date: day, time, hours: '2', device: 'a'.repeat(24) };
  assert.equal((await guest('/order', { ...ask, phone: '12' })).status, 400);
  const sent = await guest('/order', ask); assert.equal(sent.status, 200); const { token } = await sent.json();
  assert.match(await (await guest('/t/' + token)).text(), /Waiting/);
  assert.equal((await call('GET', '/api/rooms')).requests, 1);
  const { requests: [q] } = await call('GET', '/api/reservations');
  assert.equal(q.phone, '01012345678');
  await call('POST', '/api/booking-requests/' + q.id, { decision: 'accepted' }); await call('POST', '/api/booking-requests/' + q.id, { decision: 'accepted' }, 409);
  assert.equal((await (await guest(`/t/${token}.json`)).json()).step, 'accepted');
  assert.equal((await guest('/order', { ...ask, device: 'b'.repeat(24) })).status, 409); // now it is taken
  assert.equal(db.prepare("SELECT COUNT(*) n FROM reservations WHERE status = 'booked'").get().n, 1);
});
