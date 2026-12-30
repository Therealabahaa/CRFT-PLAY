'use strict';
// 🎮☁️ PlayStations with the lounge's main copy on the crft server: whoever starts or stops a room, from anywhere, the lounge's PC switches its
// console. With no internet it follows its own copy; with the PC off the clocks go on and nothing is switched.
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { rooms, until } = require('./main-copy-world');
const fakePlayStation = require('./fake-playstation');
const { parts } = require('../backend/lounge/playstation/protocol');

const ACCOUNT = parts.accountNumber('4242424242424242');
const AT = ['127.0.40.2', '127.0.40.3'];
const PS = {
  extra: AT,
  near: false,
  pace: { tick: 150, look: 300, listen: 250, wake: 4000, rest: 1500, alone: 1500, again: 1500, setup: 0 },
};

test('the consoles follow the rooms from anywhere, with and without the internet, and when the PC comes back', async (t) => {
  const tv = [];
  for (const [i, address] of AT.entries()) {
    const c = await fakePlayStation({ address, id: 'AA0' + (i + 1), name: 'PS5-' + (i + 1) });
    t.after(() => c.close());
    tv.push(c);
  }
  const [one, two] = tv;
  const r = await rooms(t, 'consoles', 3, {
      KUR_TILL_SEEN: '9000',
      onlyPc: {
        KUR_PS_TEST: JSON.stringify(PS),
        NODE_OPTIONS: `--require "${__dirname.replace(/\\/g, '/')}/pretend-sony.js"`,
      },
    }),
    { pc, tab, ids, c } = r,
    [a, b, plain] = ids;
  const room = async (who, id) => (await who('GET', '/api/rooms')).rooms.find((x) => x.id === id),
    settled = (who, id, on) =>
      until(`room ${id} is ${on ? 'on' : 'off'} on the screen`, async () => {
        const x = (await room(who, id)).console;
        return x && x.on === on && !x.busy && x;
      });

  // its keys come only from the lounge's PC itself, never from a screen, wherever it is
  const keep = { account: { id: ACCOUNT, name: 'arena' } };
  for (const who of [pc, tab]) {
    await who('POST', '/api/rooms/consoles/keep', keep, 404);
    await who('POST', `/api/rooms/${a}/time-up`, {}, 404);
  }
  // linking is done on the PC: a tablet on the crft server cannot reach a console
  assert.equal((await tab('GET', '/api/rooms/consoles')).here, false);
  await tab('POST', '/api/rooms/consoles/find', {}, 409);
  await tab('POST', `/api/rooms/${a}/console`, { console: 'AA01', pin: '13374201', account: ACCOUNT }, 409);
  await tab('POST', `/api/rooms/${a}/console/try`, { on: true }, 409);
  await pc('POST', '/api/rooms/consoles/account', {
    address: 'https://remoteplay.dl.playstation.net/remoteplay/redirect?code=v3.abc&cid=1',
  });
  for (const [i, id] of [a, b].entries()) {
    await pc('POST', '/api/rooms/consoles/find', {});
    tv[i].showCode('13374201', ACCOUNT);
    await pc('POST', `/api/rooms/${id}/console`, { console: tv[i].id, pin: '13374201', account: ACCOUNT });
  }
  one.on = two.on = false;
  await tab('PUT', '/api/settings', { ps_control: '1' });
  await c.same();
  assert.deepEqual(
    (await tab('GET', '/api/rooms/consoles')).rooms.map((x) => x.console?.name ?? null),
    ['PS5-1', 'PS5-2', null],
    'the links are on the main copy too'
  );
  await settled(tab, a, false);

  // the agreed time ends
  await tab('POST', `/api/rooms/${b}/start`, { planned_minutes: 30, started_at: Date.now() - 29.93 * 60000 });
  await until('on for the last seconds', () => two.on);
  await until('off when the time is over', () => !two.on);
  const over = await until('and its clock waits, on the main copy', async () => {
    const x = await room(tab, b);
    return x.session.status === 'paused' && x;
  });
  assert.equal(over.session.time_up, 30);
  const bill = await r.stop(pc, b);
  assert.equal(bill.total, 30);
  await r.pay(tab, bill);

  // from a tablet, over the internet
  await r.start(tab, a);
  await until('on with the clock', () => one.on);
  await settled(tab, a, true);
  await settled(pc, a, true);
  assert.equal((await room(tab, plain)).console, null);
  await tab('POST', `/api/rooms/${a}/pause`);
  await until('off while paused', () => !one.on);
  await settled(tab, a, false);
  await pc('POST', `/api/rooms/${a}/resume`);
  await until('on again', () => one.on);
  await settled(tab, a, true);
  await tab('POST', `/api/rooms/${a}/move`, { to: b });
  await until('it moved with the group', () => two.on && !one.on);
  await settled(tab, b, true);
  // the screen stays dark: a tablet asks again, and the PC does it
  two.on = false;
  await settled(tab, b, false);
  await tab('POST', `/api/rooms/${b}/console/again`, {});
  await until('on, asked again from the tablet', () => two.on);
  await settled(tab, b, true);

  // somebody turns one on with no clock: off again, and the tablets see why
  one.on = true;
  await until('off, no clock', () => !one.on);
  assert.equal((await until('told', async () => (await room(tab, a)).console.alert)).kind, 'no_clock');

  await r.pay(tab, await r.stop(tab, b));
  await until('off with the clock', () => !two.on);
  await settled(tab, b, false);
  await c.same();
  r.sound();

  // no internet: the PC follows its own copy, whatever the tablets do meanwhile
  const wakes = one.wakes;
  await r.apart(async () => {
    await r.start(pc, a);
    await until('on with no internet', () => one.on);
    await pc('POST', `/api/rooms/${a}/pause`);
    await until('off with no internet', () => !one.on);
    await pc('POST', `/api/rooms/${a}/resume`);
    await until('on with no internet', () => one.on);
    await r.start(tab, b);
    await delay(1200);
    assert.equal(two.on, false, 'the tablet’s start did not reach the lounge');
  });
  assert.equal(one.wakes, wakes + 2);
  await until('it arrives with the internet, and the console goes on', () => two.on);
  await delay(1000);
  assert.equal(one.on, true, 'the other one was not touched when all came together');
  await settled(tab, a, true);
  await settled(tab, b, true);

  // the PC is off: the clocks go on, and the tablets are told that nothing is switched
  await c.pc.run.kill();
  await until('the tablets know', async () => (await room(tab, a)).console?.on === null);
  assert.match((await tab('POST', `/api/rooms/${a}/console/again`, {}, 409)).error, /lounge PC is off/);
  await r.pay(tab, await r.stop(tab, a));
  await tab('POST', `/api/rooms/${b}/pause`);
  await tab('POST', `/api/rooms/${b}/resume`);
  await delay(800);
  assert.deepEqual([one.on, two.on], [true, true], 'nobody is there to switch them');
  await c.pc.start();
  await c.online();
  await c.same();
  await until('nobody plays in the first room any more: off', () => !one.on, 30000);
  await delay(800);
  assert.equal(two.on, true, 'and the group that is still playing is left alone');
  r.sound();
});
