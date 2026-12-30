'use strict';
// ☁️ What must go on while the lounge's PC is off: the online menu, orders from customers' phones, the daily copy, and the lounge on a new PC.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { lounge, until, online, site } = require('./main-copy-world');
const { DatabaseSync } = require('node:sqlite');

test('the online menu and orders from phones with the PC off, slips on the PC, the daily copy, and a new PC', async (t) => {
  const web = await site(t),
    c = await lounge(t, 'online', {}, { CRFT_REMOTE_URL: web.url, CRFT_MENU_URL: web.url }),
    { pc, tab } = c.on;
  await pc('PUT', '/api/settings', { online_menu: '1', online_slug: 'always', phone_orders: '1', board_on: '1' });
  await pc('POST', '/api/shifts/open', {});
  await c.same();
  await until('the menu is on the internet', () => web.published.length);
  assert.equal(web.published[0].slug, 'always');
  assert.match(web.published[0].key, /^acct\.PC-A/, 'under the lounge PC’s own sign-in');
  await until('the line to crft.live is up', () => web.lines.size);
  assert.equal(web.lines.size, 1, 'one line only: the main copy has it, the PC has none');

  // a tablet sells: the lounge's printer gets the slips, once
  const jobs = () => {
    const d = new DatabaseSync(path.join(c.pc.data, 'play.db'), { readOnly: true });
    try {
      return d.prepare('SELECT order_id, copy FROM order_print_jobs ORDER BY id').all();
    } finally {
      d.close();
    }
  };
  await until('the PC is seen', async () => (await tab('GET', '/api/me')).settings);
  const before = jobs().length;
  await until('a tablet sale prints at the lounge', async () => {
    const o = await tab('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ item_id: c.latte.id, qty: 1 }],
      pay: { method: 'cash' },
    });
    await c.same();
    return jobs().filter((j) => j.order_id === o.id).length >= 2;
  });
  assert.ok(jobs().length > before);

  // the PC is off
  await c.pc.run.kill();
  const menu = await web.guest('/guest/menu.json');
  assert.equal(menu.status, 200, menu.body);
  assert.equal(JSON.parse(menu.body).ordering, true);
  // and from a tablet, while the PC is off
  await tab('PUT', '/api/items/' + c.latte.id, { price: 60 });
  assert.equal(JSON.parse((await web.guest('/guest/menu.json')).body).items[0].price, 60);
  const sent = await web.guest('/guest/order', {
    device: 'd'.repeat(32),
    phone: '01011112222',
    name: 'Sara',
    type: 'takeaway',
    items: [{ item_id: c.latte.id, qty: 2 }],
  });
  assert.equal(sent.status, 200, sent.body);
  const [waiting] = await tab('GET', '/api/phone-orders');
  assert.deepEqual([waiting.name, waiting.total], ['Sara', 120]);
  const taken = await tab('POST', '/api/orders', {
    phone_order_id: waiting.id,
    type: 'takeaway',
    items: [{ item_id: c.latte.id, qty: 2 }],
    pay: { method: 'cash' },
  });
  assert.equal(taken.payment_status, 'paid');
  await tab('PUT', '/api/settings', { cafe_name: 'Always Open' });
  await until('the new name is on the internet', () => web.published.at(-1).menu.name === 'Always Open');

  // the lounge's own copy on crft.live is kept up by the main copy, and the lounge opens from it on a new PC
  const at = () => c.w.crft.vaults.get(c.vault).at,
    old = at();
  await tab('POST', '/api/cloud/upload', {});
  assert.ok(at() > old, 'a new copy');
  const setup = (data, key) =>
    require('../desktop/branch-setup')({
      dataDir: data,
      machine: () => 'PC-B',
      account: c.w.crft.account,
      log: () => {},
      licence: { valid: () => true, save: (tk) => fs.writeFileSync(key, tk) },
    });
  process.env.CRFT_CLOUD_URL = c.w.crft.url();
  const b = await c.w.pc('PC-B', async (data, key) => {
    fs.mkdirSync(data, { recursive: true });
    const s = setup(data, key),
      offer = await s.signIn('beans', 'right', 'PC-B');
    assert.deepEqual(await s.choose({ kind: 'open', id: offer.choose.branches[0].id }), { ok: true });
  });
  await until('the new PC is connected', () => b.login());
  await online(b);
  const sold = await b.api('POST', '/api/orders', b.token, {
    type: 'takeaway',
    items: [{ item_id: c.latte.id, qty: 1 }],
    pay: { method: 'cash' },
  });
  assert.ok(sold.id > taken.id);
  assert.equal(
    c.look('SELECT COUNT(*) n FROM orders WHERE id = ?', sold.id)[0].n,
    1,
    'it is in the main copy'
  );
  // the line to crft.live goes on under the new PC's sign-in
  await until('the line is the new PC’s', () => [...web.lines.keys()].some((k) => k.startsWith('acct.PC-B')));
  assert.equal((await web.guest('/guest/menu.json')).status, 200);
  await tab('PUT', '/api/settings', { cafe_name: 'Always' });
  await until('published by the new PC', () => web.published.at(-1).key.startsWith('acct.PC-B'));
});

test(
  'the sign-in is renewed on the crft server; an account that ended stops the tablets',
  { timeout: 100000 },
  async (t) => {
    const c = await lounge(t, 'renew', {}, { HOST_RENEW_MS: '700' });
    const key = path.join(path.dirname(path.dirname(c.w.mainDb(c.vault))), 'home', 'PlayStation Cyber', 'license.key');
    await until('it is renewed', () => fs.readFileSync(key, 'utf8').endsWith('.r'));
    await c.on.tab('GET', '/api/me');
    c.w.crft.off = true;
    await until('the tablet is told', async () => {
      const r = await c.on.tab('GET', '/api/me', undefined, 403);
      return /ended/.test(r.error);
    });
    assert.equal((await c.on.pc('GET', '/api/menu')).items.length, 1, 'the lounge PC still has everything');
    c.w.crft.off = false;
    await until('paid again: it goes on', () => c.on.tab('GET', '/api/me'));
  }
);
