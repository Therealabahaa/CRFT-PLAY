'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const rules = require('../public/currency');

const cafe = require('./test-cafe');

test('remote checkout commits slips once and can reprint one failed copy', async t => {
  const app = await cafe(t, 'printer'), call = app.request;
  const remote = (method, url, body, status) => call(method, url, body, status, { 'x-crft-remote-link': '1' });
  const item = await call('POST', '/api/items', { name: 'Coffee & milk', price: 42 });
  await call('POST', '/api/shifts/open', {});
  await call('PUT', '/api/settings', { language: 'en', payment_method: { add: 'Card' }, printer: 'Test printer', paper: '58' });
  const sale = { items: [{ item_id: item.id, qty: 1 }], pay: { method: 'card' }, client_ref: 'remote-test' };
  const order = await remote('POST', '/api/orders', sale);
  await remote('POST', '/api/orders', sale);
  const statusUrl = '/api/orders/' + order.id + '/print';
  assert.equal((await remote('GET', '/api/me')).settings.remote_printer, true);
  assert.equal((await call('GET', '/api/me')).settings.remote_printer, false);
  assert.deepEqual((await remote('GET', statusUrl)).map(j => j.status), ['queued', 'queued']);
  const local = await call('POST', '/api/orders', { ...sale, client_ref: 'local' });
  assert.deepEqual(await call('GET', '/api/orders/' + local.id + '/print'), []);
  await app.stop(); await app.start();
  await app.recovery({ startPrinting: true });
  async function waitFor(expected) {
    for (let i = 0; i < 50; i++) {
      const jobs = await remote('GET', statusUrl);
      if (jobs.map(j => j.status).join() === expected) return jobs;
      await delay(50);
    }
    assert.fail(JSON.stringify(await remote('GET', statusUrl)));
  }
  const jobs = await waitFor('sent,failed');
  assert.match(jobs[1].error, /out of paper/);
  await remote('POST', statusUrl, { which: 'ticket' });
  await waitFor('sent,sent');
  const printed = await app.recovery({ jobs: true });
  assert.deepEqual(printed.map(p => p.title), ['receipt-', 'barista-', 'barista-'].map(prefix => prefix + order.number));
  assert.match(printed[0].html, /Coffee &amp; milk/);
  assert.match(printed[0].html, /EGP 42.00/);
  assert.match(printed[1].html, /BARISTA TICKET/);
  assert.equal(printed[0].opts.printer, 'Test printer');
  assert.equal(printed[1].opts.printer, 'Test printer', 'no ticket printer chosen: the ticket prints with the receipt');
  assert.equal(printed[0].opts.paper, '58');
  // a printer of its own for barista tickets (e.g. at the bar): tickets go there, receipts stay where they were
  await call('PUT', '/api/settings', { ticket_printer: 'Bar printer' });
  await remote('POST', statusUrl, { which: 'both' });
  for (let i = 0; i < 50 && (await app.recovery({ jobs: true })).length < 5; i++) await delay(50);
  const both = (await app.recovery({ jobs: true })).slice(-2);
  assert.deepEqual(both.map(p => [p.title.split('-')[0], p.opts.printer]), [['receipt', 'Test printer'], ['barista', 'Bar printer']]);
  await call('PUT', '/api/settings', { ticket_printer: '' });
  // a tablet on the café Wi-Fi: it reaches the PC by its network address, with no Remote Control marker
  const lanIp = Object.values(os.networkInterfaces()).flat().find(a => a && !a.internal && a.family === 'IPv4' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))?.address;
  if (lanIp) {
    let device = '';
    const lan = async (method, url, body) => (await fetch(`http://${lanIp}:${app.port}${url}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + app.token(), ...(device ? { 'X-Crft-Device': device } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) })).json();
    assert.equal((await lan('GET', '/api/me')).device_link, true); // 🔗 an unlinked tablet gets nothing
    device = (await lan('POST', '/api/devices/link', { code: (await call('POST', '/api/devices/code')).code, name: 'Tablet' })).key;
    assert.equal((await lan('GET', '/api/me')).settings.remote_printer, true);
    const tablet = await lan('POST', '/api/orders', { ...sale, client_ref: 'tablet' });
    const tabletJobs = async () => (await call('GET', '/api/orders/' + tablet.id + '/print')).map(j => j.status).join();
    for (let i = 0; i < 50 && await tabletJobs() !== 'sent,sent'; i++) await delay(50);
    assert.equal(await tabletJobs(), 'sent,sent');
    assert.deepEqual((await app.recovery({ jobs: true })).slice(-2).map(p => p.title), ['receipt-', 'barista-'].map(prefix => prefix + tablet.number));
  } else t.diagnostic('no café network on this PC — the Wi-Fi tablet check is skipped');
  await call('PUT', '/api/settings', { auto_print: '0' });
  const off = await remote('POST', '/api/orders', { ...sale, client_ref: 'off' });
  assert.deepEqual(await remote('GET', '/api/orders/' + off.id + '/print'), []);
});

test('JOD survives checkout, delivery offers, separate payouts, reports and restart', async t => {
  const app = await cafe(t), call = app.request;
  assert.equal(rules.digits('JOD'), 3);
  assert.equal(rules.round(1.235, 'EGP'), 1.24);
  assert.equal(rules.digits('JPY'), 0);
  assert.equal((await call('GET', '/api/me')).settings.choose_currency, true);
  await call('PUT', '/api/settings', { currency: 'bad' }, 400);
  await call('PUT', '/api/settings', { currency: 'JOD', cafe_name: '' }, 400);
  assert.equal((await call('GET', '/api/me')).settings.currency, 'EGP');
  await call('PUT', '/api/settings', { currency: 'JOD', transfer_label: 'Local transfer' });
  const a = await call('POST', '/api/talabat/platforms', { name: 'North', commission: 10 });
  const b = await call('POST', '/api/talabat/platforms', { name: 'South', commission: 20 });
  const item = await call('POST', '/api/items', { name: 'Coffee', price: 2.375, delivery_prices: { [a.id]: 3.125 } });
  await call('PUT', '/api/talabat/platforms/' + a.id, { name: 'North', commission: 10, discount: 5, offer_on: true, offer_items: { [item.id]: 8 } });
  await call('PUT', '/api/settings', { currency: 'EGP' }, 409);
  await call('POST', '/api/shifts/open', {});
  const sell = (platform, method, ref) => call('POST', '/api/orders', { channel: 'talabat', platform_id: platform.id, client_ref: ref, items: [{ item_id: item.id, qty: 1 }], pay: { method } });
  const first = await sell(a, 'talabat', 'north');
  assert.equal(first.platform_name, 'North');
  assert.equal(first.paid_total, 2.875);
  assert.equal(first.commission, 0.288);
  assert.equal((await sell(a, 'talabat', 'north')).id, first.id);
  assert.equal((await sell(b, 'talabat_cash', 'south')).commission, 0.475);
  assert.equal((await call('GET', '/api/shifts/current')).shift.totals.cash, 2.375);
  const payout = { platform_id: a.id, amount: 2.586, client_ref: 'deposit-1' };
  assert.equal((await call('POST', '/api/talabat/payouts', payout)).balance, 0.001);
  assert.equal((await call('POST', '/api/talabat/payouts', payout)).balance, 0.001);
  assert.equal((await call('GET', '/api/talabat?platform_id=' + b.id)).total.balance, -0.475);
  await call('POST', '/api/talabat/payouts', { ...payout, client_ref: 'deposit-2', amount: 0.001 });
  const ledger = await call('GET', '/api/talabat?platform_id=' + a.id);
  assert.equal(ledger.total.balance, 0); assert.equal(ledger.payouts.length, 2);
  const overview = await call('GET', '/api/reports/overview');
  assert.equal(overview.talabat.card_sales, 2.875);
  assert.equal(overview.talabat.commission, 0.763);
  await call('PUT', '/api/talabat/platforms/' + a.id, { name: 'Renamed', commission: 30, active: false });
  await call('POST', '/api/orders', { channel: 'talabat', platform_id: a.id, items: [{ item_id: item.id }] }, 400);
  await app.stop(); await app.start();
  const old = await call('GET', '/api/orders/' + first.id);
  assert.equal(old.platform_name, 'North'); assert.equal(old.commission_rate, 10);
  assert.equal((await call('GET', '/api/me')).settings.currency, 'JOD');
});

test('pre-platform EGP records migrate once with their original sales, offers, price and payout', async t => {
  const app = await cafe(t), call = app.request;
  await call('PUT', '/api/settings', { talabat_commission: '12', talabat_offer_on: '1', talabat_discount: '10' });
  const item = await call('POST', '/api/items', { name: 'Tea', price: 50, talabat_price: 60 });
  await call('POST', '/api/shifts/open', {});
  const sale = await call('POST', '/api/orders', { channel: 'talabat', items: [{ item_id: item.id }], pay: { method: 'talabat' } });
  await call('POST', '/api/talabat/payouts', { amount: 30 });
  await app.stop();
  // Remove the new metadata to reproduce the previous on-disk schema in this test's own database.
  const db = new DatabaseSync(path.join(app.dir, 'play.db'));
  db.exec(`DELETE FROM settings WHERE key='delivery_platforms_v1'; DROP TABLE delivery_prices; DROP TABLE delivery_platforms;
    ALTER TABLE orders DROP COLUMN platform_id; ALTER TABLE orders DROP COLUMN platform_name;
    ALTER TABLE orders DROP COLUMN commission_rate; ALTER TABLE talabat_payouts DROP COLUMN platform_id;`);
  db.close();
  for (let i = 0; i < 2; i++) {
    await app.start();
    const me = await call('GET', '/api/me'), platform = me.settings.delivery_platforms[0];
    assert.equal(me.settings.currency, 'EGP'); assert.equal(me.settings.currency_locked, true);
    assert.equal(platform.name, 'Talabat'); assert.equal(platform.discount, 10); assert.equal(platform.commission, 12);
    const old = await call('GET', '/api/orders/' + sale.id);
    assert.equal(old.platform_id, 1); assert.equal(old.paid_total, 54); assert.equal(old.commission, 6.48);
    assert.equal((await call('GET', '/api/menu')).items[0].delivery_prices[1], 60);
    const ledger = await call('GET', '/api/talabat?platform_id=1');
    assert.equal(ledger.payouts.length, 1); assert.equal(ledger.total.balance, 17.52);
    await app.stop();
  }
});

test('language follows the café across restarts, including RTL and validation copy', async t => {
  const app = await cafe(t), call = app.request;
  const page = () => fetch('http://127.0.0.1:' + app.port + '/').then(r => r.text());
  assert.match(await page(), /<html lang="en" dir="ltr">/);
  assert.equal((await call('PUT', '/api/settings', { language: 'ar' })).language, 'ar');
  await app.stop(); await app.start();
  assert.match(await page(), /<html lang="ar" dir="rtl">/);
  assert.equal((await call('GET', '/api/login-info')).language, 'ar');
  assert.equal((await call('PUT', '/api/settings', { language: 'fr' }, 400)).error, 'اختر الإنجليزية أو العربية');
  await call('PUT', '/api/settings', { language: 'en' });
  assert.match(await page(), /<html lang="en" dir="ltr">/);
});

test('daily and weekly settlements retain historical periods across a schedule change', async t => {
  const app = await cafe(t), call = app.request;
  await call('PUT', '/api/settings', { currency: 'JOD' });
  const endpoint = '/api/talabat/platforms';
  const a = await call('POST', endpoint, { name: 'A', commission: 10, payout_schedule: 'weekly' });
  const b = await call('POST', endpoint, { name: 'B' });
  assert.equal(b.payout_schedule, 'monthly');
  await call('PUT', endpoint + '/' + a.id, { name: 'A', payout_schedule: 'yearly' }, 400);
  const item = await call('POST', '/api/items', { name: 'Save', price: 10.125 });
  await call('POST', '/api/shifts/open', {});
  const sale = method => call('POST', '/api/orders', { channel: 'talabat', platform_id: a.id, items: [{ item_id: item.id, qty: 1 }], pay: { method } });
  const sunday = await sale('talabat'), monday = await sale('talabat_cash');
  await call('PUT', endpoint + '/' + a.id, { name: 'A', commission: 10, payout_schedule: 'daily' });
  const daily = await sale('talabat');
  await app.stop();
  const db = new DatabaseSync(path.join(app.dir, 'play.db'));
  const date = db.prepare("UPDATE orders SET paid_at = ? || ' 12:00:00' WHERE id=?");
  date.run('2027-01-03', sunday.id); date.run('2027-01-04', monday.id); date.run('2027-01-04', daily.id); db.close();
  await app.start();
  const ledger = () => call('GET', '/api/talabat?platform_id=' + a.id);
  const periods = (await ledger()).periods;
  const row = (rows, schedule, start) => rows.find(r => r.schedule === schedule && r.start === start);
  assert.equal(row(periods,'weekly','2026-12-28').owed, 9.112);
  assert.equal(row(periods,'weekly','2027-01-04').owed, -1.013);
  assert.equal(row(periods,'daily','2027-01-04').owed, 9.112);
  const payout = { platform_id: a.id, date: '2027-03-12', amount: 4.111, payout_schedule: 'weekly', period_start: '2026-12-28', client_ref: 'late' };
  const pay = body => call('POST', '/api/talabat/payouts', body);
  const posted = await pay(payout); assert.equal((await pay(payout)).id, posted.id);
  await call('POST', '/api/talabat/payouts', { ...payout, period_start: '2027-01-03', client_ref: 'bad' }, 400);
  await call('POST', '/api/talabat/payouts', { ...payout, date: '2027-02-30', client_ref: 'bad-date' }, 400);
  assert.equal(row((await ledger()).periods, 'weekly','2026-12-28').owed, 5.001);
  assert.equal((await pay({ ...payout, amount: 5.001, client_ref: 'final' })).balance, 8.099);
  assert.equal((await call('GET', '/api/talabat?platform_id=' + b.id)).total.balance, 0);
});

test('only the bound crft account can reset an active owner, preserving sales and revoking owner sessions', async t => {
  const app = await cafe(t, true), call = app.request;
  const cashier = await call('POST', '/api/users', { name: 'Morning', role: 'cashier', pin: '9876' });
  const item = await call('POST', '/api/items', { name: 'Coffee', price: 3 });
  await call('POST', '/api/shifts/open', {});
  const order = await call('POST', '/api/orders', { items: [{ item_id: item.id, qty: 1 }], pay: { method: 'cash', tendered: 3 } });
  const input = { ownerId: 1, username: 'example', password: 'test-account-password', newPassword: 'new-test-password' };
  const proof = { status: 200, ok: true, account_id: 17 };
  assert.equal(await app.recovery({ input, proof: { ...proof, account_id: 19 }, bind: 19 }), 'denied');
  assert.equal(await app.recovery({ input, proof: { status: 403, ok: false } }), 'denied');
  assert.equal(await app.recovery({ input, proof: { status: 429 } }), 'limited');
  assert.equal(await app.recovery({ input, proof: { status: 0 } }), 'offline');
  assert.equal(await app.recovery({ input: { ...input, ownerId: cashier.id }, proof }), 'denied');
  assert.equal(await app.recovery({ input: { ...input, newPassword: 'xx' }, proof }), 'invalid');
  assert.equal((await call('GET', '/api/me')).user.id, 1);
  assert.equal(await app.recovery({ input, proof }), 'ok');
  await call('GET', '/api/me', undefined, 401);
  await call('POST', '/api/login', { user_id: 1, pin: '1234' }, 401);
  const owner = await call('POST', '/api/login', { user_id: 1, pin: input.newPassword });
  assert.ok(owner.token);
  const response = await fetch('http://127.0.0.1:' + app.port + '/api/orders/' + order.id, { headers: { Authorization: 'Bearer ' + owner.token } });
  assert.equal((await response.json()).paid_total, 3);
  assert.ok((await call('POST', '/api/login', { user_id: cashier.id, pin: '9876' })).token);
});

test('two active staff cannot share a name (the sign-in list and their tabs would be ambiguous)', async t => {
  const app = await cafe(t, true), call = app.request;
  const sara = await call('POST', '/api/users', { name: 'Sara', role: 'cashier', pin: '1111' });
  await call('POST', '/api/users', { name: ' sara ', role: 'cashier', pin: '2222' }, 400);
  const other = await call('POST', '/api/users', { name: 'Sara M', role: 'cashier', pin: '2222' });
  await call('PUT', '/api/users/' + other.id, { name: 'SARA' }, 400);
  await call('PUT', '/api/users/' + sara.id, { active: false });
  await call('PUT', '/api/users/' + other.id, { name: 'Sara' });
  await call('PUT', '/api/users/' + sara.id, { active: true }, 400);
});
