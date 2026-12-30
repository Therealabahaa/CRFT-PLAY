'use strict';
// 🔗 What each linked device is for: a waiter's device only serves tables whoever signs in, a kitchen screen shows the orders and nothing else, a new
// device takes over from an old one, and the owner is warned about an order that was not sent. On the lounge Wi-Fi and through crft's server.
const assert = require('node:assert/strict');
const test = require('node:test');
const { lounge, until } = require('./main-copy-world');

const staff = async (boss) => {
  const ids = {};
  for (const [name, role, pin] of [
    ['Mona', 'cashier', '1122'],
    ['Sami', 'waiter', '3344'],
  ])
    ids[name] = (await boss('POST', '/api/users', { name, role, pin })).id;
  return ids;
};
const shifts = (c) => c.look('SELECT COUNT(*) n FROM shifts')[0].n;

// the same on both kinds of device: job(what) links a new one and answers with how it asks
async function jobs(c, link) {
  const boss = c.on.pc,
    ids = await staff(boss);
  await boss('POST', '/api/devices/code', { job: 'waiter' }, 400); // waiters are off
  await boss('POST', '/api/tablets', { job: 'waiter' }, 400);
  await boss('PUT', '/api/settings', { tables_on: '1', waiters_on: '1' });
  const table = (await boss('POST', '/api/tables', { name: 'T1', seats: 4 })).id;
  await boss('POST', '/api/shifts/open', {});
  await c.same();
  const before = shifts(c);

  const waiter = await link({ job: 'waiter' });
  assert.equal((await waiter('GET', '/api/login-info')).job, 'waiter');
  const mona = (await waiter('POST', '/api/login', '', { user_id: ids.Mona, pin: '1122' })).token;
  assert.equal(shifts(c), before, 'a cashier who signs in on a waiter’s device starts no shift');
  const me = await waiter('GET', '/api/me', mona);
  assert.deepEqual([me.user.role, me.user.owner, me.device.job], ['waiter', false, 'waiter']);
  const items = [{ item_id: c.latte.id, qty: 1 }];
  await waiter('POST', '/api/orders', mona, { type: 'takeaway', items, pay: { method: 'cash' } }, 400); // a waiter needs a table
  const o = await waiter('POST', '/api/orders', mona, {
    type: 'dine_in',
    table_id: table,
    items,
    pay: { method: 'cash' },
    discount_type: 'amount',
    discount_value: 20,
  });
  assert.deepEqual([o.payment_status, o.discount, o.total], ['unpaid', 0, 50], 'no payment and no discount');
  await waiter('POST', `/api/orders/${o.id}/pay`, mona, { method: 'cash' }, 403);
  // the owner on it is a waiter too
  const own = (await waiter('POST', '/api/login', '', { user_id: 1, pin: '1234' })).token;
  await waiter('GET', '/api/devices', own, undefined, 403);
  await waiter('PUT', '/api/settings', own, { cafe_name: 'Taken' }, 403);
  await waiter('GET', '/api/expenses', own, undefined, 403);

  const kitchen = await link({ job: 'kitchen' });
  assert.deepEqual(
    await kitchen('GET', '/api/login-info'),
    { language: 'en', job: 'kitchen' },
    'no staff names'
  );
  assert.equal((await kitchen('GET', '/api/me')).user.role, 'kitchen');
  const board = await kitchen('GET', '/api/prep'),
    it = board.find((x) => x.id === o.id);
  assert.equal(it.items[0].name, 'Latte');
  assert.equal(it.table_name, 'T1');
  assert.ok(!/price|total|phone|cost|"unit/.test(JSON.stringify(board)), JSON.stringify(it));
  await kitchen('POST', `/api/orders/${o.id}/prep`, '', { prep: 'ready' });
  await c.same();
  assert.equal(c.look('SELECT prep FROM orders WHERE id = ?', o.id)[0].prep, 'ready');
  for (const [m, p, b] of [
    ['POST', '/api/login', { user_id: 1, pin: '1234' }],
    ['GET', '/api/staff'],
    ['GET', '/api/orders'],
    ['GET', '/api/menu'],
    ['GET', '/api/devices'],
    ['POST', '/api/prep/clear', { which: 'all' }],
    ['POST', `/api/orders/${o.id}/cancel`, {}],
  ])
    await kitchen(m, p, own, b, 403); // even with the owner's sign-in
  return { ids, waiter, kitchen, mona, order: o };
}

test('devices on the lounge Wi-Fi, while the lounge runs from crft’s server', async (t) => {
  const c = await lounge(t, 'jobs-lan'),
    boss = c.on.pc;
  const link = async (what, name = what.job || 'Till') => {
    const { code } = await boss('POST', '/api/devices/code', what);
    const { key, id } = await c.pc.tablet('POST', '/api/devices/link', '', { code, name });
    return Object.assign(c.w.call(c.pc.url, { 'x-test-remote': '1', 'X-Crft-Device': key }), { id });
  };
  const { waiter, kitchen, mona, ids, order } = await jobs(c, link);
  const list = async () => (await boss('GET', '/api/devices')).devices;
  assert.deepEqual(
    (await list()).map((d) => [d.name, d.job]),
    [
      ['waiter', 'waiter'],
      ['kitchen', 'kitchen'],
    ]
  );
  await boss('POST', '/api/devices/code', { job: 'boss' }, 400);

  // no internet: the waiter and the kitchen go on, with the same limits
  c.w.line.cut();
  await c.offline();
  await waiter('POST', '/api/orders', mona, { type: 'takeaway', items: [], pay: {} }, 400);
  await kitchen('POST', `/api/orders/${order.id}/prep`, '', { prep: 'preparing' });
  assert.equal((await kitchen('GET', '/api/prep')).find((o) => o.id === order.id).prep, 'preparing');
  await kitchen('GET', '/api/orders', '', undefined, 403);
  c.w.line.back();
  await c.online();
  await c.same();
  assert.equal(c.look('SELECT prep FROM orders WHERE id = ?', order.id)[0].prep, 'preparing');

  // an order that was not sent
  await waiter('POST', '/api/devices/unsent', mona, { items: 3 });
  assert.deepEqual(
    (await list()).map((d) => d.unsent),
    [3, 0]
  );
  await waiter('POST', '/api/devices/unsent', '', { items: 0 });
  assert.equal((await list())[0].unsent, 0);

  // a new device in its place: no name asked, the same job, and the old one is out at once
  const made = await boss('POST', '/api/devices/code', { replaces: waiter.id });
  await waiter('GET', '/api/me', mona); // still works until then
  const { key, id, name } = await c.pc.tablet('POST', '/api/devices/link', '', { code: made.code });
  assert.deepEqual([id, name], [waiter.id, 'waiter']);
  assert.equal((await waiter('GET', '/api/me', mona, undefined, 403)).device_link, true);
  const now = c.w.call(c.pc.url, { 'x-test-remote': '1', 'X-Crft-Device': key });
  assert.equal((await now('GET', '/api/login-info')).job, 'waiter');
  assert.equal((await list()).length, 2);

  // the right code with no name keeps the code
  const plain = await boss('POST', '/api/devices/code', { job: '' });
  assert.equal(
    (await c.pc.tablet('POST', '/api/devices/link', '', { code: plain.code, name: ' ' }, 400)).needs_name,
    true
  );
  const till = c.w.call(c.pc.url, {
    'x-test-remote': '1',
    'X-Crft-Device': (await c.pc.tablet('POST', '/api/devices/link', '', { code: plain.code, name: 'Till' }))
      .key,
  });
  const tt = (await till('POST', '/api/login', '', { user_id: ids.Mona, pin: '1122' })).token;
  assert.equal((await till('GET', '/api/me', tt)).user.role, 'cashier');

  // another job for it: the same key, other limits. Only from the lounge PC.
  const tid = (await list()).at(-1).id;
  await till('PUT', '/api/devices/' + tid, tt, { name: 'Till', job: '' }, 403);
  await boss('PUT', '/api/devices/' + tid, { name: '', job: 'kitchen' }, 400);
  await boss('PUT', '/api/devices/' + tid, { name: 'Bar', job: 'kitchen' });
  await till('GET', '/api/orders', tt, undefined, 403);
  assert.equal((await till('GET', '/api/login-info')).job, 'kitchen');

  // removed while a code for its replacement waits: that code is nothing now
  const dead = await boss('POST', '/api/devices/code', { replaces: tid });
  await boss('DELETE', '/api/devices/' + tid);
  await c.pc.tablet('POST', '/api/devices/link', '', { code: dead.code, name: 'X' }, 400);
  await boss('POST', '/api/devices/code', { replaces: tid }, 404);
});

test('devices with a link, on crft’s server', async (t) => {
  const c = await lounge(t, 'jobs-host'),
    boss = c.on.pc;
  const connect = (url, more) =>
    fetch(c.w.H + '/host/api/tablet', {
      method: 'POST',
      headers: more.cookie ? { Cookie: more.cookie } : {},
      body: JSON.stringify({ code: url.split('/t/')[1].split('#')[0], ...more }),
    });
  const cookie = (r) => r.headers.get('set-cookie').split(';')[0];
  const open = (k, more = {}) => Object.assign(c.w.call(c.w.H, { Cookie: k, ...more }), { cookie: k });
  const link = async (what, name = what.job || 'Till') => {
    const l = await boss('POST', '/api/tablets', what),
      r = await connect(l.url, { pin: l.pin, name });
    assert.equal(r.status, 200);
    return open(cookie(r));
  };
  const { waiter, mona, kitchen } = await jobs(c, link);
  const list = async () => (await boss('GET', '/api/tablets')).tablets;
  assert.deepEqual(
    (await list()).map((d) => [d.name, d.job]),
    [
      ['Tablet', ''],
      ['waiter', 'waiter'],
      ['kitchen', 'kitchen'],
    ]
  );
  // what comes from outside does not say which device it is
  const liar = open(kitchen.cookie, { 'x-crft-job': '', 'x-crft-tablet': '1' });
  await liar('GET', '/api/orders', '', undefined, 403);

  const [first, w] = await list();
  await waiter('POST', '/api/devices/unsent', '', { items: 2 });
  assert.equal((await list())[1].unsent, 2);

  // a new device in its place
  const l = await boss('POST', '/api/tablets', { replaces: w.id });
  assert.match(l.url, /#same$/);
  assert.equal((await connect(l.url, { pin: '000000' })).status, 403);
  await waiter('GET', '/api/me', mona); // still works until then
  const now = open(cookie(await connect(l.url, { pin: l.pin })));
  await waiter('GET', '/api/me', mona, undefined, 401);
  assert.equal((await now('GET', '/api/login-info')).job, 'waiter');
  const after = (await list()).find((x) => x.id === w.id);
  assert.deepEqual([after.name, after.job, after.unsent], ['waiter', 'waiter', 0]);
  assert.equal((await list()).length, 3);

  // a device that is in the list already takes over from another: it is there once
  const again = await boss('POST', '/api/tablets', { replaces: w.id });
  const both = open(cookie(await connect(again.url, { pin: again.pin, cookie: kitchen.cookie })));
  assert.equal((await both('GET', '/api/login-info')).job, 'waiter');
  await kitchen('GET', '/api/prep', '', undefined, 401);
  assert.deepEqual(
    (await list()).map((x) => x.name),
    ['Tablet', 'waiter']
  );

  // another job: from another device only, so a lounge with no PC cannot lock its owner out
  await c.on.tab('PUT', '/api/tablets/' + first.id, { name: 'Front', job: '' });
  await c.on.tab('PUT', '/api/tablets/' + first.id, { name: 'Front', job: 'kitchen' }, 400);
  assert.equal((await c.on.tab('GET', '/api/tablets')).tablets[0].this, true);
  await boss('PUT', '/api/tablets/' + first.id, { name: 'Front', job: 'kitchen' });
  await c.on.tab('GET', '/api/orders', undefined, 403);
  await boss('PUT', '/api/tablets/' + first.id, { name: 'Front', job: '' });
  await c.on.tab('GET', '/api/tablets');

  // removed while its replacement's link waits
  const dead = await boss('POST', '/api/tablets', { replaces: w.id });
  await boss('DELETE', '/api/tablets/' + w.id);
  assert.equal((await connect(dead.url, { pin: dead.pin })).status, 403);
  await until(
    'it is out',
    async () => (await fetch(c.w.H + '/api/me', { headers: { Cookie: both.cookie } })).status === 401
  );
});
