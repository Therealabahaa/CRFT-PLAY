'use strict';
// 📱 A lounge that lives on a tablet with no PC: started from play.crft.live with the crft account, sells, survives a restart, opens on a second
// tablet, a forgotten owner password, a full account, and a PC that joins it later.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { world, until, online } = require('./main-copy-world');

const me = { username: 'Beans', password: 'right' };
// the page at /start, and the tablet it becomes
function page(w, ip = '203.0.113.5') {
  return async (what, body = {}, status = 200) => {
    const r = await fetch(w.H + '/host/api/start/' + what, {
      method: 'POST',
      headers: { 'X-Forwarded-For': ip },
      body: JSON.stringify({ ...me, ...body }),
    });
    const j = await r.json();
    assert.equal(r.status, status, what + ' ' + JSON.stringify(j));
    const cookie = r.headers.get('set-cookie');
    return { ...j, call: cookie && w.call(w.H, { Cookie: cookie.split(';')[0] }), cookie };
  };
}
const signedIn = async (call, pin, user_id = 1) => {
  const { token } = await call('POST', '/api/login', '', { user_id, pin });
  return (m, p, b, s) => call(m, p, token, b, s);
};
const rows = (w, table) => {
  const d = new DatabaseSync(path.join(w.hostData, 'host.db'), { readOnly: true });
  try {
    return d.prepare(`SELECT * FROM ${table}`).all();
  } finally {
    d.close();
  }
};
const latteSale = (id) => ({
  type: 'takeaway',
  items: [{ item_id: id, qty: 2 }],
  pay: { method: 'cash' },
});

test('started on a tablet, sells, a second tablet, a new password, and a PC later', async (t) => {
  const w = await world(t, 'nopc'),
    ask = page(w);
  assert.match(
    await (await fetch(w.H + '/')).text(),
    /start\//,
    'without a lounge the page to start one opens'
  );
  assert.equal((await fetch(w.H + '/api/me')).status, 401);
  assert.deepEqual((await ask('look')).lounges, []);

  const a = await ask('new', { lounge: 'Tablet Lounge', pin: 'secret1', language: 'ar', tz: 'Africa/Cairo' });
  assert.match(a.cookie, /HttpOnly/);
  const info = await a.call('GET', '/api/login-info');
  assert.deepEqual([info.language, info.crft, info.staff.length], ['ar', true, 1]);
  await a.call('POST', '/api/login', '', { user_id: 1, pin: '1234' }, 401);
  const one = await signedIn(a.call, 'secret1');
  const { settings, till, plan } = await one('GET', '/api/me');
  assert.deepEqual([settings.cafe_name, plan], ['Tablet Lounge', 'max']);
  assert.deepEqual([till.main, till.pc, till.pc_on], [true, false, false]);
  assert.equal(settings.remote_printer, false, 'it prints from the tablet itself');

  // the menu, a shift, sales, the report
  await one('PUT', '/api/settings', { currency: 'EGP', tax_rate: '0' });
  const latte = await one('POST', '/api/items', { name: 'Latte', price: 50 });
  await one('POST', '/api/shifts/open', {});
  const o = await one('POST', '/api/orders', latteSale(latte.id));
  assert.equal(o.total, 100);
  const day = new Date().toLocaleDateString('sv');
  assert.match(JSON.stringify(await one('GET', `/api/reports/lines?from=${day}&to=${day}`)), /Latte/);

  // its copy outside the crft server
  const [{ vault }] = rows(w, 'mains');
  await until('a copy is on the crft account', () => w.crft.vaults.get(vault)?.key);
  await one('POST', '/api/cloud/upload', {});
  assert.equal((await one('GET', '/api/branches')).branches.length, 1);
  await one('PUT', '/api/cloud', { on: false }, 400);

  // nobody outside reaches what only the server asks
  for (const p of ['first', 'owner', 'door', 'linked'])
    assert.notEqual(
      (await fetch(w.H + '/till/' + p, { method: 'POST', body: '{"pin":"9999"}' })).status,
      200
    );

  // the server starts again
  await w.restartHost();
  const again = await until('it is back', () => one('GET', '/api/me'));
  assert.equal(again.settings.cafe_name, 'Tablet Lounge');
  assert.doesNotMatch(
    again.settings.receipt_footer || '',
    /Kur/,
    'a new lounge never prints the app’s old name'
  );
  assert.ok(!again.settings.receipt_logo, 'nor its old logo');

  // a second tablet
  const seen = await ask('look');
  assert.deepEqual(seen.lounges, [{ vault, name: 'Tablet Lounge' }]);
  // the crft account alone does not link a device: a name for it, and the owner's password of the lounge
  await ask('open', { vault, owner: 'secret1' }, 400);
  await ask('open', { vault, device: 'Kitchen' }, 400);
  await ask('open', { vault, device: 'Kitchen', owner: '1234' }, 403);
  const b = await ask('open', { vault, device: 'Kitchen', owner: 'secret1' }),
    two = await signedIn(b.call, 'secret1');
  await two('POST', '/api/orders', latteSale(latte.id));
  assert.equal((await one('GET', '/api/orders')).length ?? 2, 2);
  const { tablets } = await one('GET', '/api/tablets');
  assert.deepEqual(
    tablets.map((x) => x.name),
    ['Tablet 1', 'Kitchen']
  );
  await one('DELETE', '/api/tablets/' + tablets[1].id);
  await two('GET', '/api/me', undefined, 401);

  // the owner forgot the password
  await ask('open', { vault, device: 'Bar', pin: '12' }, 400);
  await ask('open', { vault, device: 'Bar', pin: 'newpass', password: 'wrong' }, 403);
  const c = await ask('open', { vault, device: 'Bar', pin: 'newpass' });
  await one('GET', '/api/me', undefined, 401);
  await c.call('POST', '/api/login', '', { user_id: 1, pin: 'secret1' }, 401);
  const three = await signedIn(c.call, 'newpass');

  // they buy a PC: it opens the lounge, and the tablet goes on
  await three('POST', '/api/cloud/upload', {});
  process.env.CRFT_CLOUD_URL = w.crft.url();
  const pc = await w.pc('PC-A', async (data, key) => {
    fs.mkdirSync(data, { recursive: true });
    const s = require('../desktop/branch-setup')({
        dataDir: data,
        machine: () => 'PC-A',
        account: w.crft.account,
        log: () => {},
        licence: { valid: () => true, save: (tk) => fs.writeFileSync(key, tk) },
      }),
      offer = await s.signIn('beans', 'right', 'PC-A');
    assert.deepEqual(await s.choose({ kind: 'open', id: offer.choose.branches[0].id }), { ok: true });
  });
  await until('the PC is connected', () => pc.login('newpass'));
  await online(pc);
  await pc.api('POST', '/api/orders', pc.token, latteSale(latte.id));
  const now = await until('the tablet knows of the PC', async () => {
    const x = await three('GET', '/api/me');
    return x.till.pc_on && x;
  });
  assert.deepEqual([now.till.pc, now.settings.remote_printer], [true, true]);
  const d = new DatabaseSync(w.mainDb(vault), { readOnly: true });
  assert.equal(d.prepare('SELECT COUNT(*) n FROM orders').get().n, 3);
  d.close();
  assert.equal(w.crft.devices.size, 1, 'the PC took the lounge’s place on the account');
});

test('refused: a smaller plan, a wrong password, a full account; nothing is left behind', async (t) => {
  const w = await world(t, 'nopc-no'),
    ask = page(w),
    good = { lounge: 'Late', pin: 'secret1' };
  w.crft.plan = 'pro';
  assert.match((await ask('look', {}, 403)).error, /Max/);
  await ask('new', good, 403);
  w.crft.plan = 'max';
  await ask('new', { ...good, password: 'wrong' }, 403);
  await ask('new', { ...good, pin: '123' }, 400);
  await ask('new', { ...good, lounge: ' ' }, 400);
  await ask('open', { vault: 'f'.repeat(64), device: 'Till', owner: 'secret1' }, 404);
  await ask('toString', {}, 404);
  assert.equal(w.crft.devices.size, 0);
  for (let i = 0; i < 5; i++) w.crft.signIn('PC-' + i);
  assert.match((await ask('new', good, 403)).error, /free place/);
  for (const table of ['mains', 'lounges', 'tablets']) assert.deepEqual(rows(w, table), [], table);

  // a place is free now; the button pressed twice makes one lounge
  for (const k of [...w.crft.devices.keys()].slice(0, 2)) w.crft.devices.delete(k);
  const twice = await Promise.allSettled([ask('new', good), page(w)('new', good)]);
  assert.equal(twice.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(rows(w, 'mains').length, 1);
  assert.equal(w.crft.devices.size, 4);
  assert.deepEqual(rows(w, 'starts'), []);

  // a lounge with no PC below Max: closed with a word about it, and back after the upgrade
  const { call: tab } = await until('it is on the account', () =>
      ask('open', { vault: rows(w, 'mains')[0].vault, device: 'Till', owner: 'secret1' })
    ),
    h = new DatabaseSync(path.join(w.hostData, 'host.db'));
  h.exec("PRAGMA busy_timeout = 5000; UPDATE mains SET plan = 'pro'");
  assert.match((await tab('GET', '/api/login-info', '', undefined, 403)).error, /no PC is in the Max/);
  h.exec("UPDATE mains SET plan = 'max'");
  h.close();
  await tab('GET', '/api/login-info');

  // guessing passwords
  const guess = page(w, '198.51.100.9');
  for (let i = 0; i < 20; i++) await guess('look', { password: 'x' + i }, 403);
  await guess('look', {}, 429);
  await ask('look');
});

test('a full server says so and takes nobody', async (t) => {
  const w = await world(t, 'nopc-full', { HOST_MIN_FREE_MB: '99999999' });
  assert.match((await page(w)('new', { lounge: 'X', pin: 'secret1' }, 503)).error, /full/);
  assert.equal(w.crft.devices.size, 0);
});

test('signed in on crft.live already: nothing to type, and the pass does no more than that', async (t) => {
  const w = await world(t, 'nopc-pass');
  const jar = (r) => r.headers.getSetCookie().map((c) => c.split(';')[0]);
  const visit = (url, cookies = []) =>
    fetch(url, {
      redirect: 'manual',
      headers: { Accept: 'text/html', Cookie: cookies.filter((c) => !c.endsWith('=')).join('; ') },
    });
  const post = async (what, body, cookies, status = 200) => {
    const r = await fetch(w.H + '/host/api/start/' + what, {
      method: 'POST',
      headers: { Cookie: cookies.join('; ') },
      body: JSON.stringify(body),
    });
    const j = await r.json();
    assert.equal(r.status, status, what + ' ' + JSON.stringify(j));
    return { ...j, set: r.headers.getSetCookie() };
  };
  // a browser that is not signed in there comes back to the page that asks
  const out = await visit(w.H + '/');
  assert.equal(out.status, 303);
  assert.match(out.headers.get('location'), /\/api\/play-pass\?challenge=[a-f0-9]{64}$/);
  assert.match(out.headers.getSetCookie()[0], /crft_ask=.*HttpOnly; SameSite=Strict/);
  const no = await visit(out.headers.get('location'));
  assert.equal(no.headers.get('location'), w.H + '/start?in=no');
  assert.equal((await visit(no.headers.get('location'))).status, 200);
  await post('look', {}, [], 400);

  // one that is
  w.crft.browser = me;
  const trip = async () => {
    const a = await visit(w.H + '/start'),
      b = await visit(a.headers.get('location'));
    return { ask: jar(a), back: b.headers.get('location') };
  };
  const stolen = await trip();
  const wrong = await visit(stolen.back); // the code in another browser
  assert.equal(wrong.headers.get('location'), '/start?in=no');
  const mine = await trip(),
    ok = await visit(mine.back, mine.ask);
  assert.equal(ok.headers.get('location'), '/start?in=yes');
  const pass = jar(ok).filter((c) => c.startsWith('crft_pass='));
  assert.equal(
    (await visit(mine.back, mine.ask)).headers.get('location'),
    '/start?in=no',
    'a code works once'
  );
  assert.deepEqual((await post('look', {}, pass)).lounges, []);
  await post('look', { pass: pass[0].split('=')[1] }, [], 400); // only from its cookie
  const made = await post(
    'new',
    { lounge: 'Passed', pin: 'secret1', language: 'en', tz: 'Africa/Cairo' },
    pass
  );
  assert.ok(
    made.set.some((c) => /^crft_pass=;.*Max-Age=0/.test(c)),
    'the pass is gone once the lounge opens'
  );
  const lounge = await until('the lounge is there', async () => (await post('look', {}, pass)).lounges[0]);
  await post('open', { vault: lounge.vault, device: 'Till' }, pass, 400);
  await post('open', { vault: lounge.vault, device: 'Till', owner: 'secret1' }, pass);
  // a new owner password needs the account's password, not only a browser that was left signed in
  await post('open', { vault: lounge.vault, device: 'Till', pin: 'taken99' }, pass, 400);
  await post(
    'open',
    { vault: lounge.vault, device: 'Till', pin: 'taken99', username: 'Beans', password: 'wrong' },
    pass,
    403
  );
  await post('open', { vault: lounge.vault, device: 'Till', pin: 'secret2', ...me }, pass);
});
