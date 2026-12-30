'use strict';
// ☁️ The lounge's main copy on the crft server, with this PC as its till (backend/sync, cloud-host/mains.js). Three real programs run here: a
// stand-in crft.live, the crft server (with the lounge's main copy) and the lounge's PC. The internet is a line between them that the test cuts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { world, until, online, offline, same } = require('./main-copy-world');

test('the main copy on the crft server: the PC follows it, sells with no internet, and tablets sell with the PC off', async (t) => {
  const w = await world(t, 'a'),
    pc = await w.pc('PC-A');
  await pc.login();
  await pc.api('PUT', '/api/settings', pc.token, { language: 'en', cafe_name: 'Always Lounge', tax_rate: '0' });
  const latte = await pc.api('POST', '/api/items', pc.token, { name: 'Latte', price: 50 }),
    beans = await pc.api('POST', '/api/ingredients', pc.token, {
      name: 'Beans',
      unit: 'g',
      stock: 10000,
      cost: 1,
    });
  await pc.api('PUT', `/api/items/${latte.id}/recipe`, pc.token, {
    mode: 'recipe',
    lines: [{ ingredient_id: beans.id, qty: 10 }],
  });
  const cashier = await pc.api('POST', '/api/users', pc.token, {
    name: 'Sara',
    role: 'cashier',
    pin: '4321',
  });
  const st = await pc.api('PUT', '/api/cloud', pc.token, { on: true }),
    vault = st.vault;

  // the owner moves the main copy to the crft server
  await pc.api('POST', '/api/tablets', pc.token, { name: 'Tablet 1' }, 400);
  const moved = await pc.api('POST', '/api/cloud/main', pc.token, { on: true });
  assert.equal(moved.on, true);
  assert.equal(moved.online, true, JSON.stringify(moved));
  await same(w, pc, vault);

  // selling on the PC: it is in the main copy too, and in both the same
  await pc.api('POST', '/api/shifts/open', pc.token, {});
  const sale = (who, token, more = {}) =>
    who('POST', '/api/orders', token, {
      type: 'takeaway',
      items: [{ item_id: latte.id, qty: 1 }],
      pay: { method: 'cash' },
      ...more,
    });
  const stock = async (who, token) =>
    (await who('GET', '/api/ingredients', token)).find((x) => x.id === beans.id).stock;
  const first = await sale(pc.api, pc.token);
  assert.equal(first.payment_status, 'paid', JSON.stringify(first));
  assert.equal(await stock(pc.api, pc.token), 9990, 'the PC shows the stock the main copy has');
  await same(w, pc, vault);

  // a tablet with a link: used once; then this browser belongs to the lounge
  const link = await pc.api('POST', '/api/tablets', pc.token, {});
  assert.match(link.qr, /^data:image/);
  assert.match(link.pin, /^\d{6}$/);
  assert.ok(!link.url.includes(link.pin), 'the PIN is not in the link');
  assert.match(await (await fetch(link.url)).text(), /tablet\.js/);
  const code = link.url.split('/t/')[1],
    chrome =
      'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    connect = (more, on = code, cookie = '') =>
      fetch(w.H + '/host/api/tablet', {
        method: 'POST',
        headers: { 'User-Agent': chrome, Cookie: cookie },
        body: JSON.stringify({ code: on, pin: link.pin, name: 'Counter', ...more }),
      });
  const wrong = link.pin === '111111' ? '222222' : '111111';
  assert.equal((await connect({ pin: undefined })).status, 403, 'the link alone opens nothing');
  assert.match((await (await connect({ pin: wrong })).json()).error, /Tries left: 3/);
  assert.equal((await connect({ name: ' ' })).status, 400, 'a device needs a name');
  const c = await connect();
  assert.equal(c.status, 200);
  assert.equal((await connect()).status, 403, 'the link works once');
  // guessing: five wrong PINs and that link is thrown away
  const other = await pc.api('POST', '/api/tablets', pc.token, {}),
    guess = other.pin === '111111' ? '222222' : '111111',
    at = other.url.split('/t/')[1];
  for (let i = 0; i < 5; i++) assert.equal((await connect({ pin: guess }, at)).status, 403);
  assert.equal((await connect({ pin: other.pin }, at)).status, 403, 'even the right PIN is too late');
  const cookie = c.headers.get('set-cookie').split(';')[0],
    tab = w.call(w.H, { Cookie: cookie });
  assert.equal((await fetch(w.H + '/api/login-info')).status, 401, 'nobody without a link');
  assert.equal((await fetch(w.H + '/till/look', { method: 'POST' })).status, 403);
  await tab('POST', '/api/login', '', { user_id: cashier.id, pin: '0000' }, 401);
  const tt = (await tab('POST', '/api/login', '', { user_id: cashier.id, pin: '4321' })).token;
  const owner = tab,
    ot = (await tab('POST', '/api/login', '', { user_id: 1, pin: '1234' })).token;
  const fromTablet = await sale(tab, tt);
  await until(
    'the PC shows the tablet’s sale',
    async () => (await pc.api('GET', '/api/orders/' + fromTablet.id, pc.token)).id === fromTablet.id
  );
  await same(w, pc, vault);

  // the PC is switched off: the tablet goes on
  await pc.run.kill();
  for (let i = 0; i < 3; i++) await sale(tab, tt);
  assert.equal(await stock(tab, ot), 9950);
  await pc.start();
  await online(pc);
  await until(
    'the PC has what was sold while it was off',
    async () => (await stock(pc.api, pc.token)) === 9950
  );
  await same(w, pc, vault);

  // no internet at the lounge: both sell. Nothing waits, nothing is lost, stock adds up.
  w.line.cut();
  await offline(pc);
  const alone = [];
  for (let i = 0; i < 4; i++) alone.push(await sale(pc.api, pc.token));
  assert.equal(await stock(pc.api, pc.token), 9910);
  for (let i = 0; i < 2; i++) await sale(tab, tt);
  await pc.api('PUT', `/api/items/${latte.id}`, pc.token, { price: 55 }); // the PC changes a price…
  await pc.api('POST', '/api/connections/whatsapp/test', pc.token, {}, 503).catch(() => {});
  // …and it is switched off and on again before the internet is back
  await pc.run.kill();
  await pc.start();
  assert.equal(await stock(pc.api, pc.token), 9910, 'its own work is still there');
  alone.push(await sale(pc.api, pc.token));
  w.line.back();
  await online(pc);
  assert.equal(
    await stock(pc.api, pc.token),
    10000 - 10 * (1 + 1 + 3 + 5 + 2),
    'the sales of both sides took from the stock'
  );
  await same(w, pc, vault);
  const all = await tab('GET', '/api/orders?limit=100', tt).then((r) => r.orders || r);
  assert.equal(all.length, 12, 'every sale once');
  assert.equal(new Set(all.map((o) => o.id)).size, 12);
  assert.equal((await tab('GET', '/api/menu', tt)).items.find((i) => i.id === latte.id).price, 55);
  const shift = (await pc.api('GET', '/api/shifts/current', pc.token)).shift;
  assert.equal(shift.totals.cash, 11 * 50 + 55, 'the drawer: ' + JSON.stringify(shift.totals));
  assert.deepEqual(
    (await pc.api('GET', '/api/me', pc.token)).till_notes,
    [],
    'nothing for the owner to look at'
  );

  // the answer to a sale is lost on the way: the cashier's sale is there once
  const before = (await tab('GET', '/api/orders?limit=100', tt).then((r) => r.orders || r)).length;
  w.line.loseAnswerOf('"path":"/api/orders"');
  const lost = await sale(pc.api, pc.token, { client_ref: 'lost-answer-1' });
  assert.ok(lost.id, 'the cashier noticed nothing');
  assert.ok(w.line.isCut(), 'the line did break');
  await sale(pc.api, pc.token);
  w.line.back();
  await online(pc);
  await same(w, pc, vault);
  assert.equal((await tab('GET', '/api/orders?limit=100', tt).then((r) => r.orders || r)).length, before + 2);
  assert.equal(await stock(pc.api, pc.token), 10000 - 140);
  w.line.loseAnswerOf('"path":"/api/expenses"');
  await pc.api('POST', '/api/expenses', pc.token, {
    category: 'Supplies',
    amount: 33,
    note: 'lost answer',
    method: 'cash',
  });
  assert.ok(w.line.isCut());
  w.line.back();
  await online(pc);
  await same(w, pc, vault);
  const spent = JSON.stringify(await owner('GET', '/api/expenses?from=2000-01-01&to=2100-01-01', ot));
  assert.equal(spent.split('lost answer').length, 2, 'the expense is there once');

  // the same thing changed on both sides: the main copy's stays, and the owner is told
  w.line.cut();
  await offline(pc);
  await pc.api('PUT', `/api/items/${latte.id}`, pc.token, { price: 60 });
  await owner('PUT', `/api/items/${latte.id}`, ot, { price: 70 });
  w.line.back();
  await online(pc);
  await same(w, pc, vault);
  assert.equal((await pc.api('GET', '/api/menu', pc.token)).items.find((i) => i.id === latte.id).price, 70);
  const notes = (await pc.api('GET', '/api/me', pc.token)).till_notes;
  assert.equal(notes.length, 1, JSON.stringify(notes));
  assert.match(notes[0].text, /Latte/);

  // the crft server stops without closing: the PC goes on alone, and the lounge is whole again when it is back
  await w.host().kill();
  await offline(pc);
  await sale(pc.api, pc.token);
  await w.restartHost();
  await online(pc);
  await same(w, pc, vault);

  // a removed tablet is out at once
  const list = (await pc.api('GET', '/api/tablets', pc.token)).tablets;
  assert.deepEqual(
    list.map((x) => [x.name, x.device]),
    [['Counter', 'Android tablet · Chrome']]
  );
  assert.match(
    (await fetch(w.H + '/', { headers: { Cookie: cookie } })).headers.get('set-cookie') || '',
    /crft_host=.*Max-Age=31536000/,
    'a device in use stays remembered'
  );
  // linked again on the same browser: the same device under its new name, not one more
  const more = await pc.api('POST', '/api/tablets', pc.token, {});
  assert.equal(
    (await connect({ pin: more.pin, name: 'Front' }, more.url.split('/t/')[1], cookie)).status,
    200
  );
  assert.deepEqual(
    (await pc.api('GET', '/api/tablets', pc.token)).tablets.map((x) => x.name),
    ['Front']
  );
  await pc.api('DELETE', '/api/tablets/' + list[0].id, pc.token);
  assert.equal((await fetch(w.H + '/api/login-info', { headers: { Cookie: cookie } })).status, 401);

  // and back to the PC: everything is there, and it works as before
  const count = (await pc.api('GET', '/api/orders?limit=100', pc.token).then((r) => r.orders || r)).length;
  const back = await pc.api('POST', '/api/cloud/main', pc.token, { on: false });
  assert.equal(back.on, false);
  await sale(pc.api, pc.token);
  assert.equal(
    (await pc.api('GET', '/api/orders?limit=100', pc.token).then((r) => r.orders || r)).length,
    count + 1
  );
  assert.ok(!fs.existsSync(w.mainDb(vault)), 'it is not run there any more');
});
