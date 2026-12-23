'use strict';
// ⚖️ selling by weight (coffee beans by the gram), 🧾 tax included in the prices, 🇸🇦 the Saudi simplified tax invoice (ZATCA QR),
// ⏱ named shifts (Morning, Evening, Night…), and 💳 the card machine fee taken off the profit.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const CafeSlips = require('../public/order-slips.js');

async function cafe(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-wvs-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  let log = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', text => { log += text; });
  t.after(async () => { if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  const as = token => async (method, endpoint, body, status = 200) => {
    const r = await fetch('http://127.0.0.1:' + port + endpoint, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, status, method + ' ' + endpoint + ' ' + JSON.stringify(data));
    return data;
  };
  const login = async (user_id, pin) => as((await as('')('POST', '/api/login', { user_id, pin })).token);
  const owner = await login(1, '1234');
  await owner('PUT', '/api/settings', { language: 'en', payment_method: { add: 'Card' } });
  return { owner, login, guest: as(''), port };
}
// the ZATCA QR text: base64 of tag, length, value (UTF-8)
function tlv(b64) {
  const b = Buffer.from(b64, 'base64'), out = {};
  for (let p = 0; p < b.length;) { const tag = b[p], len = b[p + 1]; out[tag] = b.toString('utf8', p + 2, p + 2 + len); p += 2 + len; }
  return out;
}

test('coffee beans sold by the gram: price, receipt name, stock, remake', async t => {
  const { owner } = await cafe(t);
  await owner('PUT', '/api/settings', { weight_sales: '1' });
  const beans = await owner('POST', '/api/ingredients', { name: 'Brazil beans', unit: 'g', cost: 0.4 });
  const item = await owner('POST', '/api/items', { name: 'Brazil', price: 800, by_weight: true, sizes: [{ name: 'S', price: 1 }, { name: 'L', price: 2 }] });
  await owner('PUT', `/api/items/${item.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: beans.id, qty: 1000 }] }); // what 1 kg uses
  const menu = await owner('GET', '/api/menu');
  const it = menu.items.find(i => i.id === item.id);
  assert.equal(it.by_weight, 1); assert.deepEqual(it.sizes, [], 'a weight item has no sizes');
  await owner('POST', '/api/shifts/open', {});
  await owner('POST', '/api/orders', { items: [{ item_id: item.id, qty: 1 }], pay: { method: 'cash' } }, 400); // the grams are needed
  const o = await owner('POST', '/api/orders', { items: [{ item_id: item.id, qty: 2, grams: 300 }], pay: { method: 'cash' } });
  assert.equal(o.items[0].name, 'Brazil (300 g)');
  assert.equal(o.items[0].unit_price, 240); assert.equal(o.items[0].grams, 300);
  assert.equal(o.total, 480);
  const g = (await owner('GET', '/api/ingredients')).find(x => x.id === beans.id);
  assert.equal(g.stock, -600, '2 × 300 g came off the stock');
  const kg = await owner('POST', '/api/orders', { items: [{ item_id: item.id, qty: 1, grams: 1250 }], pay: { method: 'cash' } });
  assert.equal(kg.items[0].name, 'Brazil (1.25 kg)'); assert.equal(kg.total, 1000);
  // remade: the same weight again, as waste
  await owner('POST', `/api/orders/${o.id}/remake`, { reason: 'other', note: 'spilled', lines: [{ order_item_id: o.items[0].id, qty: 1 }] });
  assert.equal((await owner('GET', '/api/ingredients')).find(x => x.id === beans.id).stock, -2150);
});

test('ready-made beans by weight: bought by the kg, stock in grams', async t => {
  const { owner } = await cafe(t);
  const item = await owner('POST', '/api/items', { name: 'House blend', price: 600, by_weight: true });
  await owner('PUT', `/api/items/${item.id}/ready`, { bought: 5, total_paid: 1500, min_stock: 1 }); // 5 kg for 1500 → 0.3 a gram
  const g = (await owner('GET', '/api/ingredients')).find(x => x.product_id === item.id);
  assert.equal(g.unit, 'g'); assert.equal(g.stock, 5000); assert.equal(g.min_stock, 1000); assert.equal(Math.round(g.cost * 1e6) / 1e6, 0.3);
  await owner('POST', '/api/shifts/open', {});
  await owner('POST', '/api/orders', { items: [{ item_id: item.id, qty: 1, grams: 250 }], pay: { method: 'cash' } });
  assert.equal((await owner('GET', '/api/ingredients')).find(x => x.product_id === item.id).stock, 4750);
});

test('prices that include VAT, and the Saudi simplified tax invoice with its ZATCA QR', async t => {
  const { owner } = await cafe(t);
  await owner('PUT', '/api/settings', { zatca_on: '1' }, 400); // no VAT number yet
  await owner('PUT', '/api/settings', { vat_number: '123' }, 400);
  await owner('PUT', '/api/settings', { cafe_name: 'Bun Café', vat_number: '310122393500003', seller_name: 'مقهى البن', tax_rate: '15', tax_inclusive: '1', zatca_on: '1' });
  const tea = await owner('POST', '/api/items', { name: 'Tea', price: 23 });
  await owner('POST', '/api/shifts/open', {});
  const o = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 5 }], pay: { method: 'cash' } });
  assert.equal(o.total, 115, 'the menu price is what the customer pays');
  assert.equal(o.tax, 15, 'the VAT inside 115 at 15%');
  assert.equal(o.tax_rate, 15); assert.equal(o.tax_incl, 1);
  assert.ok(o.zatca, 'a paid order is a tax invoice');
  assert.equal(o.zatca.net, 100); assert.equal(o.zatca.invoice_no, 'INV-' + String(o.id).padStart(6, '0'));
  const q = tlv(o.zatca.tlv);
  assert.equal(q[1], 'مقهى البن'); assert.equal(q[2], '310122393500003');
  assert.match(q[3], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(q[4], '115.00'); assert.equal(q[5], '15.00');
  assert.match(o.zatca.qr, /^data:image\/svg\+xml;base64,/);
  // the receipt printed from it
  const s = { ...(await owner('GET', '/api/me')).settings };
  const html = CafeSlips.render(o, 'customer', s).inner;
  for (const must of ['فاتورة ضريبية مبسطة', 'Simplified Tax Invoice', '310122393500003', o.zatca.invoice_no, 'Total excl. VAT', 'Total incl. VAT', 'SAR 115.00'.replace('SAR', s.currency), o.zatca.qr])
    assert.ok(html.includes(must), 'the invoice shows ' + must);
  // reports count sales without the VAT; the setting changing later does not rewrite the order
  await owner('PUT', '/api/settings', { tax_inclusive: '0', zatca_on: '0' });
  const again = await owner('GET', `/api/orders/${o.id}`);
  assert.equal(again.total, 115); assert.equal(again.zatca, undefined);
  const r = await owner('GET', '/api/reports/overview');
  assert.equal(r.current.sales, 100);
  // tax on top
  const o2 = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'cash' } });
  assert.equal(o2.tax, 3.45); assert.equal(o2.total, 26.45);
  assert.ok(!CafeSlips.render(o2, 'customer', s).inner.includes('Simplified Tax Invoice'));
});

test('phase 1: an issued tax invoice never changes; a return or a cancel issues a credit note with its own QR', async t => {
  const { owner } = await cafe(t);
  await owner('PUT', '/api/settings', { cafe_name: 'Bun Café', vat_number: '310122393500003', seller_name: 'مقهى البن', tax_rate: '15', tax_inclusive: '1', zatca_on: '1' });
  const tea = await owner('POST', '/api/items', { name: 'Tea', price: 23 });
  await owner('POST', '/api/shifts/open', {});
  const o = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 5 }], pay: { method: 'cash' } });
  // no editing a paid invoice, not even the payment method
  const err = await owner('PUT', `/api/orders/${o.id}/items`, { items: [{ item_id: tea.id, qty: 4 }] }, 400);
  assert.match(err.error, /tax invoice/);
  await owner('PUT', `/api/orders/${o.id}/items`, { items: o.items.map(i => ({ item_id: i.item_id, qty: i.qty })), method: 'card' }, 400);
  assert.equal((await owner('GET', `/api/orders/${o.id}`)).total, 115, 'the invoice is as it was issued');
  // a return: the invoice stays, a credit note reverses it
  const r = await owner('POST', `/api/orders/${o.id}/cancel`, { mode: 'return', reason: 'too sweet' });
  assert.equal(r.credit_note.no, 'CN-000001'); assert.equal(r.credit_note.invoice_no, 'INV-' + String(o.id).padStart(6, '0'));
  assert.equal(r.credit_note.total, 115); assert.equal(r.credit_note.vat, 15); assert.equal(r.credit_note.net, 100); assert.equal(r.credit_note.reason, 'too sweet');
  const q = tlv(r.credit_note.tlv);
  assert.equal(q[1], 'مقهى البن'); assert.equal(q[2], '310122393500003'); assert.equal(q[4], '115.00'); assert.equal(q[5], '15.00');
  const s = { ...(await owner('GET', '/api/me')).settings }, html = CafeSlips.render(r, 'customer', s).inner;
  for (const must of ['إشعار دائن مبسط', 'Simplified Credit Note', 'CN-000001', r.credit_note.invoice_no, 'too sweet', r.credit_note.qr]) assert.ok(html.includes(must), 'the credit note shows ' + must);
  assert.ok(!html.includes('Simplified Tax Invoice'));
  // a cancel of a paid sale made by mistake: a credit note too, numbered on
  const o2 = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'card' } });
  assert.equal((await owner('POST', `/api/orders/${o2.id}/cancel`, { mode: 'mistake' })).credit_note.no, 'CN-000002');
  // an unpaid order is no invoice: cancelled with no credit note; and with the e-invoice off, paid orders can be edited as before
  const o3 = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }] });
  assert.equal((await owner('POST', `/api/orders/${o3.id}/cancel`, { mode: 'mistake' })).credit_note, undefined);
  await owner('PUT', '/api/settings', { zatca_on: '0' });
  const o4 = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 2 }], pay: { method: 'cash' } });
  await owner('PUT', `/api/orders/${o4.id}/items`, { items: [{ item_id: tea.id, qty: 3 }] });
});

test('the e-invoice\'s second QR opens the same invoice on the customer\'s phone (crft.live/m/<café>/t/<code>)', async t => {
  const { owner, port } = await cafe(t);
  await owner('PUT', '/api/settings', { cafe_name: 'Bun Café', vat_number: '310122393500003', seller_name: 'مقهى البن', tax_rate: '15', tax_inclusive: '1', zatca_on: '1' });
  const tea = await owner('POST', '/api/items', { name: 'Tea', price: 23 });
  await owner('POST', '/api/shifts/open', {});
  const before = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'cash' } });
  assert.equal(before.track_url, undefined, 'no link while the café has no crft.live address (online menu off)');
  await owner('PUT', '/api/settings', { online_menu: '1', online_slug: 'bun-cafe', qr_tracking: '0' });
  const guest = p => fetch(`http://127.0.0.1:${port}/guest${p}`, { headers: { 'x-crft-guest': '203.0.113.7' } });
  const o = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 5 }], pay: { method: 'card' } });
  const code = /^https:\/\/crft\.live\/m\/bun-cafe\/t\/([0-9a-f]{16})$/.exec(o.track_url || '')?.[1];
  assert.ok(code && o.track_qr, 'the invoice carries the link QR, tracking off: ' + o.track_url);
  const j = await (await guest(`/t/${code}.json`)).json();
  assert.equal(j.step, 'invoice', 'tracking is off: the page is the invoice only');
  assert.equal(j.invoice.no, o.zatca.invoice_no); assert.equal(j.invoice.vat_number, '310122393500003'); assert.equal(j.invoice.seller, 'مقهى البن');
  assert.equal(j.invoice.total, 115); assert.equal(j.invoice.vat, 15); assert.equal(j.invoice.net, 100); assert.equal(j.invoice.method, 'card');
  assert.deepEqual(j.invoice.lines, [{ qty: 5, name: 'Tea', amount: 115, options: [] }]);
  assert.equal(j.invoice.qr, o.zatca.qr, 'the same tax QR as on paper');
  const page = await (await guest(`/t/${code}`)).text();
  assert.ok(page.includes('فاتورة ضريبية مبسطة') && page.includes('Simplified Tax Invoice') && page.includes('Your invoice'), 'the page in English, the invoice labels in both');
  // the printed receipt: the tax QR (phase 1: always on the paper), then the crft link QR under it
  const s = { ...(await owner('GET', '/api/me')).settings }, html = CafeSlips.render(o, 'customer', s).inner;
  assert.ok(html.indexOf(o.zatca.qr) < html.indexOf(o.track_qr) && html.includes('امسح لعرض فاتورتك') && html.includes('Scan to view your invoice'));
  assert.ok(!html.includes('track your order'), 'tracking off: the label says invoice only');
  // tracking on too: the same page shows the progress and the invoice
  await owner('PUT', '/api/settings', { qr_tracking: '1' });
  const both = await (await guest(`/t/${code}.json`)).json();
  assert.equal(both.step, 'waiting'); assert.equal(both.invoice.no, o.zatca.invoice_no);
  assert.ok(CafeSlips.render(o, 'customer', { ...s, qr_tracking: '1' }).inner.includes('Scan to view your invoice &amp; track your order'));
  // an unpaid order (a table's open bill) is no invoice yet: no link while tracking is off
  await owner('PUT', '/api/settings', { qr_tracking: '0' });
  const open = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }] });
  assert.equal(open.track_url, undefined);
  await owner('PUT', '/api/settings', { own_delivery_on: '1' });
  const delivery = { name: 'Test recipient', phone: '01012345678', address: '123 Private Street', fee: 10 };
  const sent = await owner('POST', '/api/orders', { type: 'delivery', delivery, items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'card' } });
  const digital = await (await guest('/t/' + sent.track_url.split('/').pop() + '.json')).json();
  assert.equal(digital.invoice.delivery_fee, 10);
  assert.equal(digital.invoice.total, 33);
  assert.doesNotMatch(JSON.stringify(digital), /Private Street|01012345678|Test recipient/);
  // e-invoice off: the link goes, and the page closes
  await owner('PUT', '/api/settings', { zatca_on: '0' });
  assert.equal((await guest(`/t/${code}.json`)).status, 404);
});

test('a long seller name still fits the QR code', () => {
  const { qrMatrix } = require('../qr.js');
  const text = Buffer.from('x'.repeat(300)).toString('base64').slice(0, 400);
  assert.ok(qrMatrix(text).version <= 15);
  assert.throws(() => qrMatrix('x'.repeat(500)));
});

test('named shifts: as many as the owner sets, several cashiers on one shift', async t => {
  const { owner, login, guest } = await cafe(t);
  const sara = await owner('POST', '/api/users', { name: 'Sara', role: 'cashier', pin: '1111' });
  const omar = await owner('POST', '/api/users', { name: 'Omar', role: 'cashier', pin: '2222' });
  assert.deepEqual((await owner('GET', '/api/me')).settings.shifts.map(x => x.from), ['06:00', '16:00']); // ☀️ Morning / 🌙 Night until the owner sets them
  const h = new Date().getHours(), at = n => String((h + n + 24) % 24).padStart(2, '0') + ':00';
  // three shifts; "Evening" holds the time now
  await owner('PUT', '/api/settings', { shift_naming: 'period', shift_list: [{ name: 'Morning', from: at(-10), to: at(-1) }, { name: 'Evening', from: at(-1), to: at(2) }, { name: 'Night', from: at(2), to: at(-10) }] });
  for (const bad of [[], [{ name: '', from: '06:00', to: '10:00' }], [{ name: 'A', from: '25:00', to: '10:00' }], [{ name: 'A', from: '06:00', to: '06:00' }], [{ name: 'A', from: '06:00', to: '10:00' }, { name: 'a', from: '10:00', to: '12:00' }]])
    await owner('PUT', '/api/settings', { shift_list: bad }, 400);
  assert.equal((await owner('GET', '/api/me')).settings.shifts.length, 3);
  const s = await login(sara.id, '1111'); // signing in starts the shift
  const cur = (await s('GET', '/api/shifts/current')).shift;
  assert.equal(cur.label, 'Evening'); assert.equal(cur.shift_name, 'Evening'); assert.equal(cur.user_name, 'Sara');
  const info = await guest('GET', '/api/login-info');
  assert.equal(info.open_shift.shift_name, 'Evening');
  const o = await login(omar.id, '2222'); // joins it
  assert.equal((await o('GET', '/api/shifts/current')).shift.id, cur.id);
  const sw = await o('PUT', `/api/shifts/${cur.id}/label`, { label: 'Night' });
  assert.equal(sw.shift.shift_name, 'Night');
  await o('PUT', `/api/shifts/${cur.id}/label`, { label: 'Lunch' }, 400);
  // named after the cashier again
  await owner('PUT', '/api/settings', { shift_naming: 'cashier' });
  await s('POST', `/api/shifts/${cur.id}/close`, {});
  const s2 = await login(sara.id, '1111');
  const c2 = (await s2('GET', '/api/shifts/current')).shift;
  assert.equal(c2.label, ''); assert.equal(c2.shift_name, 'Sara');
  // opening a named shift by hand
  await s2('POST', `/api/shifts/${c2.id}/close`, {});
  await owner('PUT', '/api/settings', { shift_naming: 'period' });
  const opened = await owner('POST', '/api/shifts/open', { label: 'Morning' });
  assert.equal(opened.shift.label, 'Morning');
});

test('the card machine fee comes off the profit, at the rate of the day it was paid', async t => {
  const { owner } = await cafe(t);
  await owner('PUT', '/api/settings', { card_fee: '2.5' });
  await owner('PUT', '/api/settings', { card_fee: '50' }, 400);
  const tea = await owner('POST', '/api/items', { name: 'Tea', price: 200 });
  await owner('POST', '/api/shifts/open', {});
  const card = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'card' } });
  const cash = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'cash' } });
  assert.equal(card.card_fee, 5); assert.equal(card.card_fee_rate, 2.5); assert.equal(cash.card_fee, 0);
  await owner('PUT', '/api/settings', { card_fee: '10' }); // a new rate never rewrites a payment already taken
  const r = (await owner('GET', '/api/reports/overview')).current;
  assert.equal(r.card_fees, 5);
  assert.equal(r.net, r.gross - r.waste - r.commission - 5 - r.op_expenses);
  // a table bill paid by card later gets the fee of that day
  const card2 = await owner('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'card' } });
  assert.equal(card2.card_fee, 20);
});

test('ending a shift with tables still open: they move to the next shift, which takes their money', async t => {
  const { owner, login } = await cafe(t);
  await owner('PUT', '/api/settings', { tables_on: '1' });
  const latte = await owner('POST', '/api/items', { name: 'Latte', price: 50 });
  await owner('POST', '/api/tables/bulk', { count: 2, prefix: 'Table' });
  const [t1] = await owner('GET', '/api/tables');
  const sara = await owner('POST', '/api/users', { name: 'Sara', role: 'cashier', pin: '1111' });
  const omar = await owner('POST', '/api/users', { name: 'Omar', role: 'cashier', pin: '2222' });
  const s = await login(sara.id, '1111');
  const first = (await s('GET', '/api/shifts/current')).shift;
  await s('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 2 }], table_id: t1.id });
  // without the tick: refused, and told which tables
  const refused = await s('POST', `/api/shifts/${first.id}/close`, {}, 409);
  assert.deepEqual(refused.open_tables.map(x => [x.name, x.total]), [['Table 1', 100]]);
  const closed = (await s('POST', `/api/shifts/${first.id}/close`, { move_tables: true })).shift;
  assert.deepEqual(closed.moved_tables.map(x => [x.name, x.orders, x.total]), [['Table 1', 1, 100]]);
  // still open on the Tables screen; the next shift takes the payment
  assert.equal((await owner('GET', '/api/tables'))[0].open_orders, 1);
  const o = await login(omar.id, '2222');
  const second = (await o('GET', '/api/shifts/current')).shift;
  assert.notEqual(second.id, first.id);
  await o('POST', `/api/tables/${t1.id}/pay`, { method: 'cash' });
  assert.deepEqual((await o('POST', `/api/shifts/${second.id}/close`, {})).shift.moved_tables, []);
  const hist = await owner('GET', '/api/shifts');
  assert.deepEqual([first.id, second.id].map(id => hist.find(x => x.id === id)).map(x => [x.totals.revenue, x.moved_tables.length]), [[0, 1], [100, 0]]); // the money is in the shift that took it
});
test('order numbers: at midnight, or once all the shifts are over', async t => {
  const { owner, login } = await cafe(t);
  const latte = await owner('POST', '/api/items', { name: 'Latte', price: 50 });
  const sara = await owner('POST', '/api/users', { name: 'Sara', role: 'cashier', pin: '1111' });
  const sell = async who => (await who('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], pay: { method: 'cash' } })).number;
  await owner('PUT', '/api/settings', { number_reset: 'never' }, 400);
  await owner('PUT', '/api/settings', { number_reset_shifts: '0' }, 400);
  // named shifts: Morning first. A round starts with Morning; Evening and Night carry on counting
  const h = new Date().getHours(), at = n => String((h + n + 24) % 24).padStart(2, '0') + ':00';
  await owner('PUT', '/api/settings', { number_reset: 'shifts', shift_naming: 'period', shift_list: [{ name: 'Morning', from: at(-1), to: at(4) }, { name: 'Evening', from: at(4), to: at(12) }, { name: 'Night', from: at(12), to: at(-1) }] });
  const s = await login(sara.id, '1111'); // the first shift ever: a new round
  const one = (await s('GET', '/api/shifts/current')).shift;
  assert.deepEqual([await sell(s), await sell(s)], [1, 2]);
  await s('POST', `/api/shifts/${one.id}/close`, {});
  const evening = (await owner('POST', '/api/shifts/open', { label: 'Evening' })).shift;
  assert.equal(await sell(owner), 3); // keeps counting
  await owner('POST', `/api/shifts/${evening.id}/close`, {});
  const morning = (await owner('POST', '/api/shifts/open', { label: 'Morning' })).shift;
  assert.equal(await sell(owner), 1); // Morning starts a new round
  // switched to Evening by mistake → back to the same round as before
  await owner('PUT', `/api/shifts/${morning.id}/label`, { label: 'Evening' });
  assert.equal(await sell(owner), 4); // the round of the shifts before it, which carries on from its highest number
  await owner('PUT', `/api/shifts/${morning.id}/label`, { label: 'Morning' });
  assert.equal(await sell(owner), 5); // its own round again, which also carries on from its highest
  await owner('POST', `/api/shifts/${morning.id}/close`, {});
  // shifts named after the cashier: every 2 shifts
  await owner('PUT', '/api/settings', { shift_naming: 'cashier', number_reset_shifts: '2' });
  // the Morning round had 1 shift: one more, then a new round
  for (const want of [6, 1, 2]) { const sh = (await owner('POST', '/api/shifts/open', {})).shift; assert.equal(await sell(owner), want); await owner('POST', `/api/shifts/${sh.id}/close`, {}); }
  // back to midnight: today's numbers carry on from today's highest
  await owner('PUT', '/api/settings', { number_reset: 'day' });
  const day = (await owner('POST', '/api/shifts/open', {})).shift;
  assert.ok(await sell(owner) > 3);
  await owner('POST', `/api/shifts/${day.id}/close`, {});
});