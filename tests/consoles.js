'use strict';
// 🎮 The PlayStations follow the rooms' clocks (backend/lounge/consoles.js), against pretend consoles on this PC (tests/fake-playstation.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');
const { describe, test } = require('node:test');
const ps = require('../backend/lounge/playstation/protocol');
const fakePlayStation = require('./fake-playstation');
const hex = (...x) => Buffer.from(x.join('').replace(/\s/g, ''), 'hex');
const { parts } = ps;

async function until(what, check, ms = 12000) {
  for (const end = Date.now() + ms; Date.now() < end; await delay(60)) { const v = await check(); if (v) return v; }
  assert.fail('never happened: ' + what);
}
async function lounge(t, addresses, pace = {}, { internet = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'play-consoles-')), port = 41000 + Math.floor(Math.random() * 8000);
  const env = { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max', KUR_NO_TG_BOT: '1',
    KUR_PS_TEST: JSON.stringify({ extra: addresses, near: !internet, pace: { tick: 150, look: 300, listen: 250, wake: 4000, rest: 1500, alone: 700, again: 1500, setup: 0, ...pace } }) };
  if (!internet) env.NODE_OPTIONS = `--require ${JSON.stringify(path.join(__dirname, 'no-internet.js').replaceAll('\\', '/'))}`; // and the whole network is asked, as in a lounge
  delete env.KUR_PLAIN;
  let log = '', server, db;
  const open = async () => {
    log = '';
    server = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [server.stdout, server.stderr]) s.on('data', x => { log += x; });
    for (let i = 0; !log.includes('is running') && i < 100 && server.exitCode === null; i++) await delay(100);
    assert.ok(log.includes('is running'), log);
  };
  const close = async () => { if (server.exitCode !== null) return; const stopped = once(server, 'exit'); server.kill(); await stopped; };
  t.after(async () => { db?.close(); await close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await open();
  const as = token => async (method, endpoint, body, status = 200) => {
    const r = await fetch(`http://127.0.0.1:${port}${endpoint}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, status, `${method} ${endpoint} ${JSON.stringify(data)}`);
    return data;
  };
  const login = async (user_id, pin) => as((await as('')('POST', '/api/login', { user_id, pin })).token);
  const call = await login(1, '1234');
  db = new DatabaseSync(path.join(dir, 'play.db'));
  db.exec('PRAGMA busy_timeout = 4000');
  await call('PUT', '/api/settings', { language: 'en', play_round_to: '1' });
  await call('POST', '/api/shifts/open', {});
  const ago = (room, minutes) => db.prepare("UPDATE play_segments SET start_at = start_at - ? WHERE end_at IS NULL AND session_id = (SELECT id FROM play_sessions WHERE table_id = ? AND status != 'ended')").run(Math.round(minutes * 60000), room);
  const room = async id => (await call('GET', '/api/rooms')).rooms.find(r => r.id === id);
  const ACCOUNT = parts.accountNumber('4242424242424242');
  db.prepare("INSERT INTO psn_accounts(id, name, added_at) VALUES (?, 'arena', 1)").run(ACCOUNT); // signed in on PlayStation's page
  const pairWith = async (id, fake) => {
    await call('POST', '/api/rooms/consoles/find');
    fake.showCode('13374201', ACCOUNT);
    return call('POST', `/api/rooms/${id}/console`, { console: fake.id, pin: '1337 4201', account: ACCOUNT });
  };
  const again = async () => { await close(); await open(); return login(1, '1234'); };
  return { call, login, db, ago, room, pairWith, again, ACCOUNT, log: () => log };
}
const console_ = async (t, o) => { const c = await fakePlayStation(o); t.after(() => c.close()); return c; };

// each test has its own addresses (127.0.0.x), so a few run at the same time
describe('PlayStation control', { concurrency: 4 }, () => {

test('the messages are the ones a console expects (values made with chiaki, and playactor’s own)', () => {
  const nonce = hex('3e7e7a825973adab2f694346bd44dab5'), PS5 = { type: 'PS5' }, PS4 = { type: 'PS4', version: '09000000' }, OLD = { type: 'PS4', version: '07500000' };
  assert.deepEqual(parts.initVector(PS4, nonce, 0), hex('ac489977f92ac55bb9093c33b6113c46'));
  assert.deepEqual(parts.initVector(PS5, nonce, 0), hex('9044408273f8044dca767b5a16394d64'));
  assert.deepEqual(parts.pinKey(PS4, 78703893, 0x1e), hex('edfc1dc5a2fe2d7f09198575336c1316'));
  assert.deepEqual(parts.pinKey(PS5, 78703893, 0x1e), hex('e29d644c141b9d617431a56d34cfc17f'));
  const server = hex('ae92e764882651ef89018cfa696c6938'), key = hex('74a59c9693c2083ba6a84ba050fa8e5a');
  assert.deepEqual(parts.sessionNonce(PS4, server), hex('92bee219b9d5b1abc6494577a421e9bd'));
  assert.deepEqual(parts.sessionKey(PS4, key, server), hex('67408c5e65665ad291a832ebe2d90abb'));
  const oldNonce = hex('430967ae364b1c452662377abf3fe939'), oldKey = hex('d2789f5185a799a24452779c2b83cf07');
  const c = require('node:crypto').createCipheriv('aes-128-cfb', parts.sessionKey(OLD, oldKey, oldNonce), parts.initVector(OLD, parts.sessionNonce(OLD, oldNonce), 0x0102030405060708n));
  assert.deepEqual(c.update(hex('1337c0ffee')), hex('404863ebb4'));
  const body = parts.pairingRequest(PS5, '13374201', 'AAAAAAAAAEI=', hex('1337deadbeefc0ffee426368 69616b69')).body.toString('hex');
  assert.equal(body.length, 2 * (480 + 107));
  assert.equal(body.slice(0xc7 * 2, 0xcf * 2), '67dd36ad47d4c2ce');
  assert.equal(body.slice(0x191 * 2, 0x199 * 2), '8ed494ee70eba06b');
  assert.ok(body.endsWith('b444c33edc7eaca50ca55f7988c31ec4fd893b5c64dd7741a324f483ee61919bdfc5b712343be1c66fb6ec0fc6f38bd6c653bd501115aaa75ed916405b312627fd8a98949dc8b245507cb7ec4fde1bdac6bd449964b3d6cedfc0dd95f39e4e4718c47c23bb45499830c465'), 'the whole locked part, as chiaki makes it');
  assert.equal(parts.wakeCredential(Buffer.from('1a2b3c4d').toString('hex')), String(0x1a2b3c4d));
});

test('the address after signing in at PlayStation gives the account’s number, and nothing else is kept', async () => {
  const good = 'https://remoteplay.dl.playstation.net/remoteplay/redirect?code=v3.abc&cid=1', asked = [];
  const sony = async (url, o) => { asked.push([url, o.method || 'GET', String(o.body || '')]); return { ok: true, json: async () => (o.method === 'POST' ? { access_token: 'tok' } : { user_id: '4242424242424242', online_id: 'arena' }) }; };
  assert.deepEqual(await ps.accountFrom(' ' + good + ' ', sony), { id: parts.accountNumber('4242424242424242'), name: 'arena' });
  assert.match(asked[0][2], /code=v3\.abc/); assert.equal(asked.length, 2);
  for (const bad of ['', 'hello', 'https://evil.example/remoteplay/redirect?code=1', 'https://remoteplay.dl.playstation.net/remoteplay/redirect']) await assert.rejects(ps.accountFrom(bad, sony), { code: 'address' });
  await assert.rejects(ps.accountFrom(good, async () => ({ ok: false, status: 400 })), { code: 'sony' });
  await assert.rejects(ps.accountFrom(good, async () => { throw new Error('offline'); }), { code: 'internet' });
});

test('off until the owner switches it on: a lounge without it works as before', async t => {
  const tv = await console_(t, { address: '127.0.3.2', id: 'AA01', name: 'PS5-1' });
  const { call, room, pairWith } = await lounge(t, ['127.0.3.2']);
  assert.equal((await call('GET', '/api/me')).settings.ps_control, '0');
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 });
  await pairWith(id, tv);
  assert.equal((await room(id)).console, null, 'nothing about it on the rooms screen');
  await delay(1500);
  assert.equal(tv.on, true, 'on with no clock, and left alone');
  await call('POST', `/api/rooms/${id}/start`, {}); await call('POST', `/api/rooms/${id}/pause`, {});
  await delay(800);
  assert.equal(tv.rests + tv.wakes, 0);
  await call('POST', `/api/rooms/${id}/console/again`, {}, 404);
});

test('pairing: found on the network, the code on its screen, a wrong code, and moving it to another room without a new one', async t => {
  const one = await console_(t, { address: '127.0.4.2', id: 'AA01', name: 'PS5-1' }), four = await console_(t, { address: '127.0.4.3', id: 'BB01', name: 'PS4-1', type: 'PS4', version: '11020000', on: false });
  const { call, login, db, ACCOUNT, pairWith } = await lounge(t, ['127.0.4.2', '127.0.4.3']);
  const a = (await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 })).id, b = (await call('POST', '/api/rooms', { name: 'Room 2', kind: 'PS5', rate: 60 })).id;
  const table = (await call('POST', '/api/rooms', { name: 'Billiards', kind: 'billiards', rate: 60 })).id;
  const found = await call('POST', '/api/rooms/consoles/find');
  assert.deepEqual(found.map(c => [c.id, c.type, c.on, c.paired]), [['BB01', 'PS4', false, false], ['AA01', 'PS5', true, false]]);
  one.showCode('13374201', ACCOUNT);
  await call('POST', `/api/rooms/${a}/console`, { console: 'AA01', pin: '123', account: ACCOUNT }, 400);
  await call('POST', `/api/rooms/${a}/console`, { console: 'AA01', pin: '13374201', account: 'nobody' }, 400);
  await call('POST', `/api/rooms/${table}/console`, { console: 'AA01', pin: '13374201', account: ACCOUNT }, 404);
  assert.match((await call('POST', `/api/rooms/${a}/console`, { console: 'AA01', pin: '99999999', account: ACCOUNT }, 502)).error, /did not accept the code/);
  let all = await call('POST', `/api/rooms/${a}/console`, { console: 'AA01', pin: '١٣٣٧٤٢٠١', account: ACCOUNT });
  assert.equal(all.rooms[0].console.name, 'PS5-1');
  assert.ok(!/regist_key|rp_key/.test(JSON.stringify([all, await call('GET', '/api/rooms/consoles'), await call('GET', '/api/rooms')])), 'its keys never leave the PC');
  all = await call('POST', `/api/rooms/${b}/console`, { console: 'AA01' });
  assert.deepEqual(all.rooms.map(r => r.console?.id ?? null), [null, 'AA01'], 'moved');
  all = await call('DELETE', `/api/rooms/${b}/console`, {});
  assert.deepEqual(all.rooms.map(r => r.console), [null, null]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM consoles').get().n, 1, 'its pairing is kept');
  four.on = true; await pairWith(b, four);
  assert.equal(db.prepare("SELECT type FROM consoles WHERE table_id = ?").get(b).type, 'PS4');
  const cashier = await call('POST', '/api/users', { name: 'Mona', role: 'cashier', pin: '2222' });
  const mona = await login(cashier.id, '2222');
  await mona('GET', '/api/rooms/consoles', undefined, 403); await mona('DELETE', `/api/rooms/${b}/console`, {}, 403);
});

test('it follows the clock: start, pause, continue, another room, stop, continue after stopping', async t => {
  const one = await console_(t, { address: '127.0.5.2', id: 'AA01', name: 'PS5-1' }), four = await console_(t, { address: '127.0.5.3', id: 'BB01', name: 'PS4-1', type: 'PS4', version: '11020000' });
  const { call, room, pairWith } = await lounge(t, ['127.0.5.2', '127.0.5.3'], { alone: 60000 });
  const a = (await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 })).id, b = (await call('POST', '/api/rooms', { name: 'Room 2', kind: 'PS4', rate: 60 })).id;
  await pairWith(a, one); await pairWith(b, four);
  one.on = four.on = false;
  await call('PUT', '/api/settings', { ps_control: '1' });
  await until('both seen', async () => (await room(a)).console?.seen && (await room(b)).console?.seen);
  assert.equal((await room(a)).console.on, false);
  const act = (id, what, body = {}) => call('POST', `/api/rooms/${id}/${what}`, body);
  await act(a, 'start'); await until('on with the clock', () => one.on);
  await until('and the screen says so', async () => (await room(a)).console.on === true && !(await room(a)).console.busy);
  await act(a, 'pause'); await until('off while paused', () => !one.on);
  await act(a, 'resume'); await until('on again', () => one.on);
  assert.equal(four.wakes, 0, 'the other room was left alone');
  await until('settled', async () => !(await room(a)).console.busy);
  await act(a, 'move', { to: b }); await until('the new room’s is on and the old one’s off', () => four.on && !one.on);
  await until('settled', async () => !(await room(b)).console.busy);
  await delay(1100); await act(b, 'stop'); await until('off when they stop', () => !four.on);
  await act(b, 'reopen'); await until('on when the clock goes on', () => four.on);
  await until('settled', async () => !(await room(b)).console.busy);
  await act(b, 'cancel', { reason: 'test' }); await until('off when it is cancelled', () => !four.on);
  assert.deepEqual([one.refused, four.refused], [[], []]);
});

test('the agreed time ends: it goes off, the clock waits at that minute, and more time plays on', async t => {
  const one = await console_(t, { address: '127.0.6.2', id: 'AA01', name: 'PS5-1' });
  const { call, room, pairWith, ago } = await lounge(t, ['127.0.6.2'], { alone: 60000 });
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 });
  const pack = await call('POST', '/api/play-packages', { name: 'An hour', minutes: 60, price: 50 }) && (await call('GET', '/api/play-packages'))[0];
  await pairWith(id, one); await call('PUT', '/api/settings', { ps_control: '1' });
  await call('POST', `/api/rooms/${id}/start`, { package_id: pack.id });
  await until('settled', async () => { const c = (await room(id)).console; return c?.on && !c.busy; });
  ago(id, 60.2);
  await until('off by itself', () => !one.on);
  const over = await until('the clock waits', async () => { const r = await room(id); return r.session.status === 'paused' && r; });
  assert.equal(over.session.time_up, 60); assert.equal(over.console.alert.kind, 'time_up');
  assert.equal((await call('GET', '/api/tables/' + id)).room.session.amount, 50, 'exactly the package: the seconds it took to go off cost nothing');
  await call('POST', `/api/rooms/${id}/change`, { planned_minutes: 60, note: 'x' }); await delay(500);
  assert.equal(one.on, false, 'the same time agreed again is not more time');
  await call('POST', `/api/rooms/${id}/change`, { planned_minutes: 90 });
  await until('on for the extra time', () => one.on);
  assert.equal((await room(id)).session.status, 'active');
  await until('settled', async () => !(await room(id)).console.busy);
  ago(id, 30.2); await until('off again at 90', () => !one.on);
  await until('waiting', async () => (await room(id)).session.status === 'paused');
  await call('POST', `/api/rooms/${id}/resume`, {}); await until('let them go on', () => one.on);
  await delay(1200); assert.equal(one.on, true, '“Continue” after the end is not turned off again'); assert.equal((await room(id)).session.status, 'active');
  ago(id, 30); assert.equal((await call('POST', `/api/rooms/${id}/stop`, {})).order.total, 111, '50 + 30 at 60/h + 30 and the seconds so far');
});

test('only a warning at the end of the time, when the owner prefers that', async t => {
  const one = await console_(t, { address: '127.0.7.2', id: 'AA01', name: 'PS5-1' });
  const { call, room, pairWith, ago } = await lounge(t, ['127.0.7.2']);
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 });
  await pairWith(id, one); await call('PUT', '/api/settings', { ps_control: '1', ps_time_up_off: '0' });
  await call('POST', `/api/rooms/${id}/start`, { planned_minutes: 30 }); ago(id, 31); await delay(1500);
  assert.equal(one.on, true); assert.equal((await room(id)).session.status, 'active');
});

test('on with no clock: turned off and reported once; a room under maintenance is left alone', async t => {
  const one = await console_(t, { address: '127.0.8.2', id: 'AA01', name: 'PS5-1' });
  const { call, room, pairWith } = await lounge(t, ['127.0.8.2']);
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 });
  await pairWith(id, one); await call('PUT', `/api/rooms/${id}`, { status: 'maintenance' }); await call('PUT', '/api/settings', { ps_control: '1' });
  await until('seen', async () => (await room(id)).console?.on); await delay(1300);
  assert.equal(one.on, true, 'games are being updated in it');
  await call('PUT', `/api/rooms/${id}`, { status: 'active' });
  await until('off', () => !one.on);
  const first = await until('reported', async () => (await room(id)).console.alert);
  assert.equal(first.kind, 'no_clock');
  one.on = true; await until('off again', () => !one.on);
  await until('reported again', async () => (await room(id)).console.alert.id > first.id);
});

test('a console that does not answer, or does not go off, never holds up the clock or the bill', async t => {
  const one = await console_(t, { address: '127.0.9.2', id: 'AA01', name: 'PS5-1' });
  const { call, room, pairWith, ago } = await lounge(t, ['127.0.9.2'], { wake: 1500, rest: 500 });
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 });
  await pairWith(id, one); one.on = false; await call('PUT', '/api/settings', { ps_control: '1' });
  await until('seen', async () => (await room(id)).console?.seen);
  one.silent = true;
  const began = Date.now(); await call('POST', `/api/rooms/${id}/start`, { planned_minutes: 30 }); assert.ok(Date.now() - began < 1000, 'the clock did not wait for it');
  assert.equal((await until('told', async () => (await room(id)).console.alert)).kind, 'not_on');
  one.silent = false; await call('POST', `/api/rooms/${id}/console/again`, {}); await until('on, asked again from the room', () => one.on);
  await until('the message is gone', async () => !(await room(id)).console.alert && !(await room(id)).console.busy);
  one.stubborn = true; ago(id, 31);
  assert.equal((await until('told', async () => (await room(id)).console.alert, 20000)).kind, 'not_off');
  assert.equal((await room(id)).session.status, 'active', 'they are still playing, so it is still charged');
  const id_ = (await room(id)).console.alert.id;
  await call('POST', `/api/rooms/${id}/stop`, {}); await delay(4000);
  assert.equal((await room(id)).console.alert.id, id_, 'said once, however often it is tried');
  one.stubborn = false; await until('and it goes off when it can', () => !one.on, 15000);
});

test('no internet at the lounge: linked with an account kept before, it follows the clock, also after crft Play is opened again', async t => {
  const one = await console_(t, { address: '127.0.11.2', id: 'AA01', name: 'PS5-1', on: false });
  const { call, ago, pairWith, again, log } = await lounge(t, ['127.0.11.2'], {}, { internet: false });
  await call('PUT', '/api/settings', { ps_control: '1' });
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 });
  const why = await call('POST', '/api/rooms/consoles/account', { address: 'https://remoteplay.dl.playstation.net/remoteplay/redirect?code=v3.abc' }, 502);
  assert.match(why.error, /needs the internet, once/); assert.match(log(), /no internet: auth\.api\.sony/, 'the internet really is cut');
  one.on = true; await pairWith(id, one);
  await until('no clock: off', () => !one.on);
  const follows = async use => {
    await use('POST', `/api/rooms/${id}/start`, { planned_minutes: 60 }); await until('start: on', () => one.on);
    await use('POST', `/api/rooms/${id}/pause`, {}); await until('pause: off', () => !one.on);
    await use('POST', `/api/rooms/${id}/resume`, {}); await until('continue: on', () => one.on);
    ago(id, 61); await until('the time is up: off', () => !one.on);
  };
  await follows(call);
  const later = await again();
  const { session } = (await later('GET', '/api/rooms')).rooms.find(r => r.id === id);
  await later('POST', `/api/rooms/${id}/stop`, {}); assert.ok(session, 'its time waited for the cashier');
  await until('seen again', async () => (await later('GET', '/api/rooms')).rooms.find(r => r.id === id).console.seen);
  await later('POST', `/api/rooms/${id}/console/try`, { on: true }); assert.equal(one.on, true);
  assert.doesNotMatch(log(), /no internet: .*(sony|playstation)/i, 'and it asks nothing of Sony');
});

test('the try buttons in Settings, and a new address from the router', async t => {
  const one = await console_(t, { address: '127.0.10.2', id: 'AA01', name: 'PS5-1' });
  const { call, db, pairWith, room } = await lounge(t, ['127.0.10.2'], { setup: 60000 });
  const { id } = await call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60 });
  await pairWith(id, one);
  await call('POST', `/api/rooms/${id}/console/try`, { on: false }, 409); await call('PUT', '/api/settings', { ps_control: '1' });
  await delay(1500); assert.equal(one.on, true, 'just paired: the owner is standing at it');
  db.prepare("UPDATE consoles SET address = '127.0.10.9'").run();
  assert.equal((await call('POST', `/api/rooms/${id}/console/try`, { on: false })).rooms[0].console.on, false); assert.equal(one.on, false);
  assert.equal((await call('POST', `/api/rooms/${id}/console/try`, { on: true })).rooms[0].console.on, true); assert.equal(one.on, true);
  await until('the new address is kept', () => db.prepare('SELECT address FROM consoles').get().address === '127.0.10.2');
  await call('POST', `/api/rooms/${id}/start`, {}); await call('POST', `/api/rooms/${id}/console/try`, { on: false }, 409);
  assert.ok(await room(id));
});

});
