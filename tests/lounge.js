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
  const rep = (await call('GET', '/api/reports/overview')).play;
  assert.equal(rep.sessions, 1); assert.equal(rep.revenue, 91); assert.equal(rep.drinks, 30); assert.ok([90, 91].includes(rep.minutes)); assert.equal(rep.rooms[0].drinks, 30); assert.equal(rep.rooms[0].revenue, 91); assert.equal(rep.rooms[0].name, 'Room 1');
  assert.ok(Math.abs(rep.hours.reduce((a, b) => a + b, 0) - rep.minutes) <= 2);
  const day = new Date().toLocaleDateString('sv'), sales = await call('GET', `/api/reports/summary?from=${day}&to=${day}`).catch(() => null);
  if (sales) assert.ok(JSON.stringify(sales).includes('121'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM play_sessions').get().n, 1);
  await call('DELETE', '/api/rooms/' + id); // kept off the list, its history stays
  assert.equal((await call('GET', '/api/rooms')).rooms.length, 0);
  assert.equal((await call('GET', '/api/reports/overview')).play.rooms[0].name, 'Room 1');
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
  assert.equal((await call('GET', '/api/reports/overview')).play.cancelled, 1);
});

test('a start time put right, a package changed, a discount in % or money', async t => {
  const { call, login, db } = await lounge(t);
  await call('PUT', '/api/settings', { language: 'en', max_discount: '20', max_discount_egp: '30', play_round_to: '1' });
  const { id } = await call('POST', '/api/rooms', { name: 'A', kind: 'PS5', rate: 60 }), b = (await call('POST', '/api/rooms', { name: 'B', kind: 'PS5', rate: 60 })).id;
  await call('POST', '/api/play-packages', { name: 'Two hours', minutes: 120, price: 100 });
  const pack = (await call('GET', '/api/play-packages'))[0].id, u = await call('POST', '/api/users', { name: 'Sara', role: 'cashier', pin: '5678' });
  const till = await login(u.id, '5678'), min = 60000, start = Date.now(), post = (who, what, body, status) => who('POST', `/api/rooms/${id}/${what}`, body, status);
  // forgotten: they came in 40 minutes ago
  await post(till, 'start', { started_at: start + 10 * min }, 400); await post(till, 'start', { started_at: start - 13 * 60 * min }, 400); await post(till, 'start', { started_at: 'x' }, 400);
  let s = (await post(till, 'start', { started_at: start - 40 * min + 5000, discount_type: 'percent', discount_value: 10 })).session;
  assert.equal(s.amount, 40); assert.equal(s.net, 36); assert.equal(s.started_at, start - 40 * min + 5000);
  assert.equal((await call('GET', '/api/rooms')).rooms.find(r => r.id === id).session.segments[0].start_at, s.started_at);
  // earlier is anyone's; later than it was takes someone who may refund
  s = (await post(till, 'change', { started_at: start - 60 * min + 5000 })).session;
  assert.equal(s.amount, 60); assert.equal(s.start_was, start - 40 * min + 5000);
  s = (await post(till, 'change', { started_at: start - 36 * min + 5000 })).session; assert.equal(s.amount, 36, 'four minutes later than first written');
  await post(till, 'change', { started_at: start - 20 * min }, 403);
  assert.equal((await post(call, 'change', { started_at: start - 30 * min + 5000 })).session.amount, 30);
  await post(till, 'change', { started_at: start - 60 * min + 5000 });
  // the discount: within the cashier's limit, or a manager's, which the cashier can still take the money for
  await post(till, 'change', { discount_type: 'percent', discount_value: 50 }, 400); await post(till, 'change', { discount_type: 'amount', discount_value: 31 }, 400);
  await post(till, 'change', { discount_type: 'percent', discount_value: 101 }, 400); await post(till, 'change', { discount_type: 'amount', discount_value: -1 }, 400);
  await post(till, 'change', { discount_type: 'amount', discount_value: 25 }); // over 20% of an hour: found when the bill is made
  await post(till, 'stop', {}, 400);
  assert.equal((await post(call, 'change', { discount_type: 'amount', discount_value: 25 })).session.discount_big, 0, 'the same discount again changes nothing');
  assert.equal((await post(call, 'change', { discount_type: 'percent', discount_value: 50 })).session.net, 30);
  assert.equal((await post(till, 'change', { planned_minutes: 90 })).session.discount_value, 50, 'other changes leave it alone');
  // the hours become a package, and back
  s = (await post(till, 'change', { package_id: pack })).session; assert.equal(s.amount, 100); assert.equal(s.planned_minutes, 120);
  s = (await post(till, 'change', { package_id: pack, planned_minutes: 150 })).session; assert.equal(s.planned_minutes, 150);
  s = (await post(till, 'change', { package_id: null, planned_minutes: 0 })).session; assert.equal(s.amount, 60); assert.equal(s.package_name, ''); assert.equal(s.planned_minutes, null);
  await post(till, 'pause', {}); await post(till, 'resume', {});
  await post(call, 'change', { started_at: Date.now() }, 400); // not after the first pause
  const { order } = await post(till, 'stop', { expected: 60 });
  assert.equal(order.discount, 30); assert.equal(order.total, 30);
  await call('POST', `/api/tables/${id}/pay`, { method: 'cash' });
  // a room is never counted twice for the same hour
  await post(till, 'start', { started_at: start - 30 * min }, 409);
  await till('POST', `/api/rooms/${b}/start`, { started_at: start - 30 * min + 5000, package_id: pack });
  // money off, given while stopping; a discount bigger than the time leaves nothing to pay, never less
  const sold = await call('POST', `/api/rooms/${b}/stop`, { discount_type: 'amount', discount_value: 500 });
  assert.equal(sold.order.total, 0); assert.equal(sold.order.discount, 100);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM play_sessions WHERE status != 'ended'").get().n, 0);
});

// a pretend Telegram: what the lounge's bot would have sent to the owner
async function withTelegram(t, extra = {}) {
  const tg = 49500 + Math.floor(Math.random() * 400), fake = path.join(__dirname, 'fake-telegram.js').replace(/\\/g, '/');
  const it = await lounge(t, { FAKE_TG_PORT: String(tg), NODE_OPTIONS: `--require "${fake}"`, ...extra });
  const sent = async () => (await (await fetch(`http://127.0.0.1:${tg}/calls`)).json()).calls.filter(c => c.method === 'sendMessage').map(c => c.body.text);
  const heard = async (n, wait = 9000) => { for (const end = Date.now() + wait; Date.now() < end;) { const all = await sent(); if (all.length >= n) return all; await delay(100); } return sent(); };
  const connect = extra => it.call('PUT', '/api/whatsapp', { telegram_token: '123:FAKE', telegram_chat: '111', low_stock: false, important: false, commands: false, ...extra });
  return { ...it, sent, heard, connect };
}

test('the owner is told of a discount: who gave it, on what, and how much money it was', async t => {
  const { call, login, heard, sent, connect } = await withTelegram(t);
  await call('PUT', '/api/settings', { language: 'en', play_round_to: '1', max_discount: '20' });
  const { id } = await call('POST', '/api/rooms', { name: 'Room 7', kind: 'PS5', rate: 60 }), min = 60000, start = Date.now();
  const b = (await call('POST', '/api/rooms', { name: 'Room 8', kind: 'PS5', rate: 60 })).id;
  const cola = await call('POST', '/api/items', { name: 'Cola', price: 20 });
  const u = await call('POST', '/api/users', { name: 'Sara', role: 'cashier', pin: '5678' }), till = await login(u.id, '5678');
  const saved = await connect({ daily: false });
  assert.deepEqual([saved.discounts, saved.daily, saved.important], [true, false, false]);
  // agreed when the room starts by one person, the clock stopped by another: said once, when the money is known
  await till('POST', `/api/rooms/${id}/start`, { started_at: start - 60 * min + 5000, customer_name: 'Omar' });
  await call('POST', `/api/rooms/${id}/change`, { discount_type: 'percent', discount_value: 25 });
  const boss = (await call('GET', '/api/me')).user.name;
  assert.equal((await sent()).length, 0, 'nothing while they play');
  const { order } = await till('POST', `/api/rooms/${id}/stop`, {}); assert.equal(order.total, 45);
  let [msg] = await heard(1);
  assert.match(msg, /🏷 خصم 25% — وقت Room 7/); assert.match(msg, /العميل: Omar/); assert.match(msg, /60\.00/); assert.match(msg, /45\.00/); assert.match(msg, /أقل 15\.00/);
  assert.ok(msg.includes('الخصم من ' + boss) && msg.includes('قفل الوقت Sara'), msg);
  // a sale: with a discount, without one, and one given to it afterwards. Changing something else says nothing more.
  const line = [{ item_id: cola.id, qty: 2 }];
  await till('POST', '/api/orders', { items: line, discount_type: 'amount', discount_value: 5, pay: { method: 'cash' } });
  const plain = await till('POST', '/api/orders', { items: line, table_id: id });
  await till('PATCH', '/api/orders/' + plain.id, { discount_type: 'percent', discount_value: 10 });
  await till('PATCH', '/api/orders/' + plain.id, { discount_type: 'percent', discount_value: 10, note: 'no ice' });
  await till('PUT', `/api/orders/${plain.id}/items`, { items: [{ item_id: cola.id, qty: 3 }], discount_type: 'percent', discount_value: 20 });
  // on the house, given while stopping
  await call('POST', `/api/rooms/${b}/start`, { started_at: start - 30 * min + 5000 });
  await call('POST', `/api/rooms/${b}/stop`, { discount_type: 'percent', discount_value: 100 });
  const all = await heard(5, 12000); await delay(1200);
  assert.equal((await sent()).length, 5, all.join('\n---\n'));
  assert.match(all[1], /خصم 5\.00 .*بيع سريع/); assert.match(all[1], /2× Cola/); assert.match(all[1], /بواسطة Sara/);
  assert.match(all[2], /خصم 10% .*Room 7/); assert.match(all[3], /خصم 20%/); assert.match(all[4], /مجاني — وقت Room 8/);
  // switched off in Settings
  await connect({ discounts: false, daily: false });
  await till('POST', '/api/orders', { items: line, discount_type: 'amount', discount_value: 5, pay: { method: 'cash' } });
  await delay(1500); assert.equal((await sent()).length, 5);
});

test('the summary of the day: sent once after the day is over, with each room, and not lost when crft Play was closed', async t => {
  const { call, db, heard, sent, connect } = await withTelegram(t, { KUR_SUMMARY_EVERY: '300' });
  const DAY = 86400000, day = n => new Date(Date.now() - n * DAY).toLocaleDateString('sv'), mark = () => db.prepare("SELECT value FROM settings WHERE key = 'daily_summary_sent'").get()?.value;
  await call('PUT', '/api/settings', { language: 'en', play_round_to: '1' });
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 }); await call('POST', '/api/rooms', { name: 'Room 2', kind: 'PS5', rate: 60 });
  const cola = await call('POST', '/api/items', { name: 'Cola', price: 20 });
  await call('POST', '/api/shifts/open', {});
  await call('POST', `/api/rooms/${id}/start`, { started_at: Date.now() - 90 * 60000 + 5000 });
  await call('POST', '/api/orders', { items: [{ item_id: cola.id, qty: 1 }], table_id: id });
  await call('POST', `/api/rooms/${id}/stop`, {});
  await call('POST', `/api/tables/${id}/pay`, { method: 'cash' });
  await delay(500);
  assert.equal(mark(), day(1), 'before Telegram is set up nothing is kept for later');
  await connect(); await delay(900);
  assert.equal((await sent()).length, 0, 'today is not over');
  // the same day, two days ago; then crft Play stayed closed yesterday
  db.exec('BEGIN');
  db.exec(`UPDATE play_segments SET start_at = start_at - ${2 * DAY}, end_at = end_at - ${2 * DAY}; UPDATE play_sessions SET started_at = started_at - ${2 * DAY}, ended_at = ended_at - ${2 * DAY};
    UPDATE orders SET created_at = datetime(created_at, '-2 days'), paid_at = datetime(paid_at, '-2 days');`);
  db.prepare("UPDATE settings SET value = ? WHERE key = 'daily_summary_sent'").run(day(3));
  db.exec('COMMIT');
  const [msg] = await heard(1); await delay(900);
  assert.equal((await sent()).length, 1, 'once, and nothing about a day with no business');
  assert.equal(mark(), day(1));
  assert.match(msg, /🌙 ملخص يوم/); assert.match(msg, /الإيراد: 110\.00/); assert.match(msg, /وقت اللعب: 90\.00/); assert.match(msg, /1 س (29|30) د/);
  assert.match(msg, /• Room 1 — .*90\.00.*مشروبات 20\.00/); assert.match(msg, /محدش لعب في: Room 2/);
  assert.ok((await call('GET', '/api/whatsapp')).recent.some(r => r.kind === 'daily' && r.ok));
  assert.equal((await call('GET', '/api/me')).settings.daily_summary_sent, undefined);
  // Telegram out of reach: the day is kept and tried again later; switched off: the days are let go
  const { DatabaseSync: Mem } = require('node:sqlite'), store = new Mem(':memory:'); store.exec('CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)');
  let up = false, on = true; const out = [];
  const m = require('../backend/operations/owner-messages')({ db: store, arMoney: n => n + ' EGP', waWhen: () => '', waNotify() {}, wants: () => on, logError: e => { throw new Error(e); },
    playtime: { report: () => ({ sessions: 1, minutes: 60, revenue: 60, drinks: 0, owed: 0, cancelled: 0, rooms: [] }) }, reportTotals: d => ({ sales: d === '2026-03-03' ? 0 : 60, net: 1 }), sendSure: async (kind, text) => { if (up) out.push(text); return up; } });
  const at = s => new Date(s), last = () => store.prepare("SELECT value FROM settings WHERE key = 'daily_summary_sent'").get().value;
  await m.sendDays(at('2026-03-01T12:00:00')); assert.equal(last(), '2026-02-28');
  await m.sendDays(at('2026-03-02T00:01:00')); assert.equal(last(), '2026-02-28', 'not sent, so not marked');
  up = true; await m.sendDays(at('2026-03-02T00:10:00')); assert.equal(out.length, 0, 'waits before trying again');
  await m.sendDays(at('2026-03-02T00:40:00')); assert.equal(out.length, 1); assert.equal(last(), '2026-03-01');
  await m.sendDays(at('2026-03-20T09:00:00')); assert.equal(out.length, 8, 'a week back at most'); assert.equal(last(), '2026-03-19');
  on = false; await m.sendDays(at('2026-03-25T09:00:00')); assert.equal(last(), '2026-03-24'); on = true; await m.sendDays(at('2026-03-25T09:01:00')); assert.equal(out.length, 8);
});

test('the owner’s dashboard is about the rooms', async t => {
  const { call } = await lounge(t);
  await call('PUT', '/api/settings', { language: 'en', play_round_to: '1' });
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 }); const broken = await call('POST', '/api/rooms', { name: 'Room 2', kind: 'PS5', rate: 60, status: 'maintenance' });
  assert.ok(broken.id); await call('POST', '/api/shifts/open', {});
  await call('POST', `/api/rooms/${id}/start`, { started_at: Date.now() - 60 * 60000 + 5000 }); await call('POST', `/api/rooms/${id}/stop`, {});
  const start = Date.now() + 5 * 60000; await call('POST', '/api/reservations', { table_id: id, customer_name: 'Ziad', phone: '01012345678', start_at: start, end_at: start + 3600000 });
  let d = await call('GET', '/api/reports/dashboard');
  assert.equal(d.play.owed, 60); assert.equal(d.play.revenue, 0); assert.equal(d.maintenance, 1); assert.deepEqual(d.upcoming.map(b => [b.name, b.room]), [['Ziad', 'Room 1']]);
  await call('POST', `/api/tables/${id}/pay`, { method: 'cash' });
  d = await call('GET', '/api/reports/dashboard');
  assert.deepEqual([d.play.owed, d.play.revenue, d.play.rooms[0].name, d.play.rooms[0].revenue, d.play.sessions], [0, 60, 'Room 1', 60, 1]);
  assert.equal(d.play.hours.length, 24); assert.equal(d.play.customers, undefined);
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

test('someone in a room orders from their phone and it lands on that room’s bill', async t => {
  const { call, port, db } = await lounge(t);
  await call('PUT', '/api/settings', { language: 'en', online_menu: '1', online_slug: 'my-lounge', phone_orders: '1' });
  const one = (await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 })).id, two = (await call('POST', '/api/rooms', { name: 'Room 2', kind: 'PS5', rate: 60 })).id;
  const shut = (await call('POST', '/api/rooms', { name: 'Broken', kind: 'PS4', rate: 40 })).id;
  await call('PUT', '/api/rooms/' + shut, { name: 'Broken', kind: 'PS4', rate: 40, status: 'maintenance' });
  const { shift } = await call('POST', '/api/shifts/open', {});
  const cola = await call('POST', '/api/items', { name: 'Cola', price: 15 });
  const code = (await call('POST', `/api/rooms/${one}/start`, {})).session.code, code2 = (await call('POST', `/api/rooms/${two}/start`, {})).session.code;
  assert.match(code, /^[1-9][0-9]{3}$/); assert.notEqual(code, code2);
  let n = 0;
  const guest = (p, body) => fetch(`http://127.0.0.1:${port}/guest${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-crft-guest': '41.1.1.' + ++n, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const ask = (d, extra) => ({ device: d.repeat(32), name: 'Omar', phone: '0101234567' + n % 10, items: [{ item_id: cola.id, qty: 2 }], ...extra });
  assert.deepEqual((await (await guest('/menu.json')).json()).rooms, [{ id: one, name: 'Room 1' }, { id: two, name: 'Room 2' }], 'names only, and not the room under maintenance');
  const page = await (await guest('/?t=Room 2')).text();
  assert.ok(page.includes('Which room are you in?') && page.includes(`ROOM="${two}"`), 'a link for one room has it chosen');
  assert.equal((await guest('/order', ask('a', {}))).status, 400, 'the room must be chosen');
  assert.equal((await guest('/order', ask('a', { room: String(shut) }))).status, 400);
  assert.equal((await guest('/order', ask('a', { room: '9999' }))).status, 400);
  assert.equal((await guest('/order', ask('a', { room: String(one) }))).status, 400, 'the code is needed');
  assert.equal((await guest('/order', ask('a', { room: String(one), code: code2 }))).status, 400, 'another room’s code is no use');
  const arabic = code.replace(/[0-9]/g, d => '٠١٢٣٤٥٦٧٨٩'[d]); // typed with an Arabic keyboard
  const sent = await guest('/order', ask('a', { room: String(one), code: arabic })); assert.equal(sent.status, 200, 'order'); const { token } = await sent.json();
  assert.equal((await (await guest(`/p/${token}.json`)).json()).room, 'Room 1');
  await guest('/order', ask('b', { room: String(two), code: code2 }));
  await guest('/order', ask('c', { room: '0' }));
  const [a, b, c] = await call('GET', '/api/phone-orders');
  assert.deepEqual([a, b, c].map(p => [p.tbl, p.table_id, p.type, p.clock_off]), [['Room 1', one, 'dine_in', 0], ['Room 2', two, 'dine_in', 0], ['', null, 'takeaway', null]]);
  // accepted: on the room's bill, unpaid until the room pays
  const o = await call('POST', '/api/orders', { type: 'dine_in', table_id: one, phone_order_id: a.id, guest_name: a.name, items: [{ item_id: cola.id, qty: 2 }] });
  assert.equal(o.table_name, 'Room 1'); assert.equal(o.online, 1); assert.equal(o.payment_status, 'unpaid');
  assert.equal((await call('GET', '/api/tables/' + one)).total, 30);
  await call('POST', '/api/orders', { type: 'dine_in', table_id: one, phone_order_id: a.id, items: [{ item_id: cola.id, qty: 2 }] }, 400); // once only
  const followed = await (await guest(`/p/${token}.json`)).json();
  assert.equal(followed.step, 'accepted', 'followed without a tracking QR on receipts'); assert.equal(followed.room, 'Room 1');
  // the time stops in room 2: its request is marked, and its code is finished
  await call('POST', `/api/rooms/${two}/cancel`, { reason: 'test' });
  assert.equal((await call('GET', '/api/phone-orders')).find(p => p.id === b.id).clock_off, 1);
  assert.equal((await guest('/order', ask('e', { room: String(two), code: code2 }))).status, 400, 'the code ended with the time');
  // the group moves while a new request waits: it goes with them, and so does their code
  assert.equal((await guest('/order', ask('d', { room: String(one), code }))).status, 200);
  await call('POST', `/api/rooms/${one}/move`, { to: two });
  assert.equal((await call('GET', '/api/phone-orders')).filter(p => p.table_id === two && p.tbl === 'Room 2').length, 2);
  assert.equal((await call('GET', '/api/rooms')).rooms.find(r => r.id === two).session.code, code);
  for (const p of await call('GET', '/api/phone-orders')) await call('POST', `/api/phone-orders/${p.id}/reject`, {});
  // not an unpaid counter order: it waits with the room's bill like any table, and can go to the next shift
  const close = await call('POST', `/api/shifts/${shift.id}/close`, { counted_cash: 0 }, 409);
  assert.match(close.error, /Room 2/); assert.doesNotMatch(close.error, /Online/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM phone_orders WHERE status = 'accepted'").get().n, 1);
});

test('the room code: on the till, on the slip and the stickers, and not open to guessing', async t => {
  const { call, port, db } = await lounge(t);
  await call('PUT', '/api/settings', { language: 'en' });
  const id = (await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 })).id;
  await call('POST', '/api/rooms', { name: 'Sofa', kind: '', rate: 0 });
  await call('POST', '/api/shifts/open', {});
  const cola = await call('POST', '/api/items', { name: 'Cola', price: 15 });
  const started = await call('POST', `/api/rooms/${id}/start`, {});
  assert.equal(started.session.code, '', 'not shown while nobody can order from a phone');
  await call('GET', `/api/rooms/${id}/slip`, undefined, 409);
  await call('PUT', '/api/settings', { online_menu: '1', online_slug: 'my-lounge', phone_orders: '1' });
  const slip = await call('GET', `/api/rooms/${id}/slip`), code = slip.code;
  assert.equal(code, db.prepare('SELECT code FROM play_sessions').get().code); assert.match(slip.qr, /^data:image/);
  assert.deepEqual((await call('GET', '/api/rooms/qr')).map(r => r.name), ['Room 1'], 'a place with no clock has no code, so no sticker');
  const guest = (p, ip, body) => fetch(`http://127.0.0.1:${port}/guest${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-crft-guest': ip, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const order = (d, ip, sent, phone = '01012345678') => guest('/order', ip, { device: d.repeat(32), name: 'Omar', phone, room: String(id), code: sent, items: [{ item_id: cola.id, qty: 1 }] });
  assert.ok((await (await guest(`/?t=${id}&c=${code}`, '41.2.2.1')).text()).includes(`CODE="${code}"`), 'the slip’s link fills the code in');
  assert.ok((await (await guest(`/?t=${id}`, '41.2.2.1')).text()).includes('CODE=""'), 'the sticker’s does not');
  assert.ok(!(await (await guest('/menu.json', '41.2.2.1')).text()).includes(code), 'the code is never given to a phone');
  // someone guessing: five tries, and after that even the right code is refused to that phone and says nothing new
  const wrong = code === '1111' ? '2222' : '1111';
  for (let i = 0; i < 5; i++) assert.equal((await order('a', '41.3.3.3', wrong)).status, 400);
  assert.equal((await order('a', '41.3.3.3', code)).status, 429);
  for (const d of ['b', 'c']) for (let i = 0; i < 5; i++) await order(d, '41.3.3.3', wrong); // new "phones" on the same connection
  assert.equal((await order('d', '41.3.3.3', code)).status, 429, 'nor by changing phones');
  // someone really in the room, on their own connection, is not held up
  assert.equal((await order('e', '41.4.4.4', code)).status, 200);
  // stopped and started again: a new code
  await call('POST', `/api/rooms/${id}/cancel`, { reason: 'test' });
  const next = (await call('POST', `/api/rooms/${id}/start`, {})).session.code;
  assert.notEqual(next, code);
  assert.equal((await order('f', '41.5.5.5', code, '01012345679')).status, 400, 'an old slip is no use to the next group');
  assert.equal((await order('f', '41.5.5.5', next, '01012345679')).status, 200);
});

test('the lounge has its own roles: attendant, buffet and shift supervisor', async t => {
  const { call, login } = await lounge(t);
  // no buffet screen until the owner wants one: no Buffet role either
  assert.deepEqual((await call('GET', '/api/roles')).map(r => r.name), ['مشرف الوردية']);
  await call('PUT', '/api/settings', { board_on: '1' });
  assert.deepEqual((await call('GET', '/api/roles')).map(r => r.name), ['مشرف الوردية', 'البوفيه']);
  await call('PUT', '/api/settings', { language: 'en' });
  const [boss, buffet] = await call('GET', '/api/roles');
  assert.deepEqual([boss.name, buffet.name], ['Shift supervisor', 'Buffet']);
  const { id: room } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 });
  await call('POST', '/api/shifts/open', {});
  const tea = await call('POST', '/api/items', { name: 'Tea', price: 10 });
  const hire = async (name, role) => { const u = await call('POST', '/api/users', { name, role, pin: '5678' }); return login(u.id, '5678'); };
  const attendant = await hire('Samy', 'waiter'), maker = await hire('Nour', buffet.key), head = await hire('Adel', boss.key);
  assert.equal((await maker('GET', '/api/me')).user.title, 'Buffet');
  await maker('POST', `/api/rooms/${room}/start`, {}, 403);
  await attendant('POST', `/api/rooms/${room}/start`, {});
  await attendant('POST', `/api/rooms/${room}/stop`, {}, 403); // money is the cashier's
  const o = await attendant('POST', '/api/orders', { table_id: room, items: [{ item_id: tea.id, qty: 1 }] });
  assert.equal((await maker('GET', '/api/prep')).length, 1);
  assert.deepEqual(await maker('GET', '/api/prep/cancellations'), []);
  await maker('POST', `/api/orders/${o.id}/prep`, { prep: 'ready' });
  await maker('POST', '/api/prep/clear', { which: 'all' }, 403);
  const { perms } = (await head('GET', '/api/me')).user;
  assert.ok(perms.refunds && perms.expected_cash && !perms.payroll);
  // the owner decides: the board can be taken from the attendant, and a deleted role does not come back
  await call('PUT', '/api/permissions', { roles: { waiter: { board: false } } });
  await attendant('GET', '/api/prep', undefined, 403);
});

test('customers: saved when a room starts, found by name or number, or left out', async t => {
  const { call, login, ago, db } = await lounge(t);
  await call('PUT', '/api/settings', { language: 'en', currency: 'EGP' });
  const rooms = []; for (const name of ['Room 1', 'Room 2', 'Room 3']) rooms.push((await call('POST', '/api/rooms', { name, kind: 'PS5', rate: 60 })).id);
  const cola = await call('POST', '/api/items', { name: 'Cola', price: 15 });
  await call('POST', '/api/shifts/open', {});
  const find = body => call('POST', '/api/pos/customer-match', { room: true, ...body }), saved = async () => (await call('GET', '/api/reports/customers')).customers;
  await call('POST', `/api/rooms/${rooms[0]}/start`, { customer_name: 'Omar', customer_phone: '12' }, 400); // not a number
  await call('POST', `/api/rooms/${rooms[0]}/start`, { customer_name: '', customer_phone: '01011112222' }, 400); // new, and no name
  const first = await call('POST', `/api/rooms/${rooms[0]}/start`, { customer_name: 'Omar', customer_phone: '٠١٠١١١١٢٢٢٢' });
  assert.ok(first.session.customer_id);
  // nobody is asked again for the drinks, even when quick sales ask
  await call('PUT', '/api/settings', { ask_customer_info: '1' });
  const drink = await call('POST', '/api/orders', { table_id: rooms[0], items: [{ item_id: cola.id, qty: 2 }] });
  assert.equal(drink.customer_id, first.session.customer_id);
  await call('PUT', '/api/settings', { ask_customer_info: '0' });
  ago(rooms[0], 90);
  await call('POST', `/api/rooms/${rooms[0]}/stop`, {});
  await call('POST', `/api/tables/${rooms[0]}/pay`, { method: 'cash' });
  let [m] = (await find({ query: 'oma' })).matches;
  assert.deepEqual([m.name, m.phone, m.visits, Math.round(m.minutes)], ['Omar', '01011112222', 1, 90]);
  assert.equal((await find({ query: '1111' })).matches[0].name, 'Omar');
  assert.equal((await find({ query: '+20 101 111 2222', phone: '+20 101 111 2222' })).name, 'Omar');
  // the number alone is enough the next time, and they are not saved twice
  const again = await call('POST', `/api/rooms/${rooms[0]}/start`, { customer_phone: '+20 101 111 2222' });
  assert.deepEqual([again.session.customer_id, again.session.customer_name], [first.session.customer_id, 'Omar']);
  // no details: nothing is kept
  const none = await call('POST', `/api/rooms/${rooms[1]}/start`, { customer_declined: true, customer_name: 'X', customer_phone: '01099999999' });
  assert.deepEqual([none.session.customer_id, none.session.customer_name], [null, '']);
  // only a name: on the room, not in the list
  assert.equal((await call('POST', `/api/rooms/${rooms[2]}/start`, { customer_name: 'Ziad' })).session.customer_name, 'Ziad');
  assert.equal((await saved()).length, 1);
  // …and saved later, while they play: the drinks they already had are theirs too
  const early = await call('POST', '/api/orders', { table_id: rooms[2], items: [{ item_id: cola.id, qty: 1 }] });
  const later = await call('POST', `/api/rooms/${rooms[2]}/change`, { customer_name: 'Ziad', customer_phone: '01055556666' });
  assert.ok(later.session.customer_id);
  assert.equal(db.prepare('SELECT customer_id FROM orders WHERE id = ?').get(early.id).customer_id, later.session.customer_id);
  const omar = (await saved()).find(c => c.name === 'Omar');
  assert.deepEqual([omar.visits, Math.round(omar.minutes)], [1, 90]); assert.ok(omar.spent >= 120 && omar.spent <= 121, 'the time and the drinks');
  assert.equal((await call('GET', '/api/reports/customers/' + omar.id)).customer.visits, 1);
  for (const sort of ['visits', 'hours', 'spent']) assert.equal((await call('GET', '/api/reports/customers?sort=' + sort)).customers[0].name, 'Omar');
  // whoever starts rooms may look customers up there; the quick sale lookup stays the cashier's
  const u = await call('POST', '/api/users', { name: 'Samy', role: 'waiter', pin: '5678' }), attendant = await login(u.id, '5678');
  assert.equal((await attendant('GET', '/api/me')).user.title, 'attendant', 'the name badge never says waiter');
  assert.equal((await attendant('POST', '/api/pos/customer-match', { room: true, query: 'omar' })).matches.length, 1);
  await attendant('POST', '/api/pos/customer-match', { query: 'omar' }, 403);
  await call('PUT', '/api/permissions', { roles: { waiter: { rooms_clock: false } } });
  await attendant('POST', '/api/pos/customer-match', { room: true, query: 'omar' }, 403);
});

test('the words of a lounge are in the code itself: no café word is left to show', () => {
  const root = path.join(__dirname, '..'), arabicWords = require('../public/ar.js');
  const english = /\b(?:tables?|waiters?|baristas?|cafés?|POS)\b/i, arabic = /ترابيز|طاول|ويتر|جرسون|باريستا|كافيه|مقهى|نقطة البيع|شاشة البيع/;
  const old = new Set(['Waiter tablets are switched off']); // kept for sign-ins saved before
  for (const [key, value] of Object.entries(arabicWords)) {
    if (!old.has(key)) assert.doesNotMatch(key.replace(/crft Café/g, ''), english);
    assert.doesNotMatch(value, arabic);
  }
  // what is written straight into tr('…'), ui('…') and messageText('…'), markup left out
  const files = ['server.js', ...['public', 'backend'].flatMap(d => fs.readdirSync(path.join(root, d), { recursive: true }).filter(f => f.endsWith('.js') && !/(^|[\\/])(ar|i18n)\.js$/.test(f)).map(f => path.join(d, f)))];
  assert.ok(files.length > 100);
  for (const f of files) for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/\b(?:tr|ui|messageText)\(?\s*(?:'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\$]|\\.)*))/g))
    assert.doesNotMatch((m[1] ?? m[2]).replace(/<[^>]*>?/g, ' ').replace(/crft Café/g, ''), english, f);
});
