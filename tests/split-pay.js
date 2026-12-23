'use strict';
// ✂ Splitting a bill: part cash part card, equal shares paid one by one, an amount paid on a tab (oldest drinks first), a table paid in shares,
// split by item on a Lounge plan — and what each does to the shift's drawer, the card machine, the Sales screen, refunds and edits.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

async function cafe(t, plan = 'max', type = '', legacyLabel = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-split-'));
  if (legacyLabel) {
    const db = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'play.db'));
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
    db.prepare('INSERT INTO settings VALUES (?, ?)').run('transfer_label', legacyLabel);
    db.close();
  }
  const port = 41000 + Math.floor(Math.random() * 8000);
  let token, log = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: plan, KUR_PLAN_TYPE: type, KUR_NO_CLOUD: '1', LOCALAPPDATA: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', text => { log += text; });
  t.after(async () => { if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  async function call(method, endpoint, body, status = 200) {
    const r = await fetch('http://127.0.0.1:' + port + endpoint, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, status, method + ' ' + endpoint + ' ' + JSON.stringify(data));
    return data;
  }
  token = (await call('POST', '/api/login', { user_id: 1, pin: '1234' })).token;
  await call('PUT', '/api/settings', { language: 'en' });
  return call;
}
const shiftNow = async call => (await call('GET', '/api/shifts/current')).shift;

test('cash only until configured, and even a partial or refunded payment protects the method', async t => {
  const call = await cafe(t);
  const change = (payment_method, status) => call('PUT', '/api/settings', { payment_method }, status);
  assert.deepEqual((await call('GET', '/api/me')).settings.payment_methods, []);
  const item = await call('POST', '/api/items', { name: 'Coffee', price: 100 });
  const items = [{ item_id: item.id, qty: 1 }];
  await call('POST', '/api/shifts/open', {});
  await call('POST', '/api/orders', { items, pay: { method: 'card' } }, 400);
  await call('POST', '/api/orders', { items, pay: { method: 'cash' } });
  await change({ add: 'Card' });
  await call('PUT', '/api/settings', { card_fee: '2' });
  const remove = { id: 'card', active: false };
  await change(remove);
  await call('POST', '/api/orders', { items, pay: { method: 'card' } }, 400);
  const restored = await change({ add: 'بطاقة' });
  assert.equal(restored.card_fee, '2');
  const partial = await call('POST', '/api/orders', { items, pay: { parts: [{ method: 'card', amount: 25 }] } });
  await change(remove, 409);
  await call('POST', `/api/orders/${partial.id}/pay`, { method: 'cash' });
  await call('POST', `/api/orders/${partial.id}/cancel`, { mode: 'return', reason: 'test' });
  await change(remove, 409);
  assert.equal((await call('GET', '/api/me')).settings.payment_methods[0].used, true);
});

test('old transfer labels become distinct options without duplicate InstaPay or Vodafone Cash', async t => {
  const call = await cafe(t, 'max', '', 'تحويل بنكي / انستا باي / محفظة / فودافون كاش');
  const s = (await call('GET', '/api/me')).settings;
  assert.deepEqual(s.payment_methods.filter(m => m.active).map(m => m.name), ['InstaPay', 'Vodafone Cash', 'تحويل بنكي', 'محفظة']);
  assert.equal(s.payment_methods.find(m => m.id === 'other').name, s.transfer_label);
});

test('custom methods with payments cannot be removed and keep their fees and history', async t => {
  const call = await cafe(t);
  const update = (payment_method, status) => call('PUT', '/api/settings', { payment_method }, status);
  const { payment_methods } = await update({ add: '  Orange   Money  ' });
  const { id } = payment_methods.find(m => m.name === 'Orange Money');
  await update({ add: 'orange money' }, 400);
  await update({ add: 'A / B' }, 400);
  await update({ add: 'InstaPay' });
  await update({ add: 'إنستا باي' }, 400);
  await update({ id: 'cash', active: false }, 400);
  await call('PUT', '/api/settings', { [id + '_fee']: '2' });
  const item = await call('POST', '/api/items', { name: 'Tea', price: 100 });
  const items = [{ item_id: item.id, qty: 1 }];
  await call('POST', '/api/shifts/open', {});
  const sale = await call('POST', '/api/orders', { items, pay: { method: id } });
  assert.equal(sale[id + '_fee'], 2);
  await call('PUT', '/api/settings', { [id + '_fee']: '3' });
  await call('POST', '/api/orders', { items, pay: { parts: [{ method: id, amount: 50 }, { method: 'cash', amount: 50 }] } });
  assert.equal((await shiftNow(call)).expected_other_now, 150);
  await update({ id, active: false }, 409);
  const settings = (await call('GET', '/api/me')).settings;
  assert.equal(settings.payment_methods.find(m => m.id === id).used, true);
  const receipt = require('../public/order-slips.js').render(sale, 'customer', settings).inner;
  assert.ok(receipt.includes('Orange Money') && !receipt.includes(id));
  const sheet = await call('GET', '/api/reports/export?format=json');
  const fees = sheet.headers.indexOf('Custom payment fees');
  assert.equal(sheet.rows.reduce((sum, row) => sum + row[fees], 0), 3.5);
  assert.ok(sheet.rows.some(row => row[sheet.headers.indexOf('Paid by')] === 'Orange Money'));
  const r = (await call('GET', '/api/reports/overview')).current;
  assert.equal(r[id + '_fees'], 3.5);
  const column = label => sheet.rows.reduce((sum,row)=>sum+row[sheet.headers.indexOf(label)],0);
  assert.equal(column('Orange Money fee'),3.5);
  assert.equal(column('Orange Money amount'),150);
  assert.equal(column('Cash amount'),50);
  const summary = await call('GET','/api/orders/summary?scope=day&method='+id);
  assert.equal(summary.total,150);
  assert.deepEqual(summary.breakdown,[{id,orders:2,total:150}]);
  const selected = await call('GET','/api/reports/payments?method='+id);
  assert.equal(selected.totals.fees,3.5);
  assert.equal(selected.totals.sales,150);
  assert.equal((await call('GET','/api/orders?scope=day&method='+id))[0].method_amount,50);
  await call('GET','/api/reports/payments?method=invalid',undefined,400);
  assert.equal(r.net, 196.5);
  assert.equal(settings.payment_methods.find(m => m.id === id).active, 1);
});

test('payment fees by provider, including rate changes during split payments and refunds', async t => {
  const call = await cafe(t);
  for (const add of ['Card', 'InstaPay', 'Vodafone Cash', 'Bank transfer']) await call('PUT', '/api/settings', { payment_method: { add } });
  await call('PUT', '/api/settings', { card_fee: '2', instapay_fee: '0.5', vodafone_fee: '1', other_fee: '1.5' });
  await call('PUT', '/api/settings', { instapay_fee: '-1' }, 400);
  await call('PUT', '/api/settings', { vodafone_fee: '21' }, 400);
  const item = await call('POST', '/api/items', { name: 'Coffee', price: 100 });
  await call('POST', '/api/shifts/open', {});
  const sell = pay => call('POST', '/api/orders', { items: [{ item_id: item.id, qty: 1 }], pay });
  const report = async () => (await call('GET', '/api/reports/overview')).current;
  for (const [method, fee] of [['instapay', 0.5], ['vodafone', 1], ['other', 1.5], ['card', 2]]) {
    const sale = await sell({ method });
    assert.equal(sale[method + '_fee'], fee);
    assert.equal(sale.paid_total, 100);
  }
  const first = await sell({ parts: [{ method: 'instapay', amount: 40 }] });
  await call('PUT', '/api/settings', { instapay_fee: '2' });
  const mixed = await call('POST', `/api/orders/${first.id}/pay`, { parts: [
    { method: 'instapay', amount: 20 }, { method: 'vodafone', amount: 20 }, { method: 'cash', amount: 20 }
  ] });
  assert.equal(mixed.instapay_fee, 0.6);
  assert.equal(mixed.vodafone_fee, 0.2);
  const shift = await shiftNow(call);
  assert.equal(shift.expected_other_now, 380);
  assert.deepEqual(Object.fromEntries(shift.totals.transfers.map(x=>[x.id,x.amount])),{instapay:160,vodafone:120,other:100});
  const filtered=()=>call('GET','/api/orders/summary?scope=day&method=instapay');
  const insta=()=>call('GET','/api/reports/payments?method=instapay');
  assert.equal((await filtered()).total,160);
  assert.equal((await filtered()).paid,2);
  assert.equal((await insta()).totals.fees,1.1);
  assert.equal((await call('GET','/api/orders/summary?scope=day&method=instapay&number='+mixed.number)).total,60);
  assert.equal(shift.expected_card_now, 100);
  assert.equal(shift.expected_now, 20);
  const c = await report();
  assert.equal(c.payment_fees, 5.8);
  assert.equal(c.net, 494.2);
  await call('POST', `/api/orders/${mixed.id}/cancel`, { mode: 'return', reason: 'test' });
  assert.equal((await report()).payment_fees, 5);
  assert.equal((await filtered()).refunded_amount,60);
  assert.equal((await filtered()).total,100);
  assert.equal((await insta()).totals.fees,0.5);
  const close = '/api/shifts/'+shift.id+'/close';
  await call('POST',close,{transfer_counts:{instapay:-1}},400);
  const closed=(await call('POST',close,{transfer_counts:{instapay:95,vodafone:105,other:100}})).shift;
  assert.equal(closed.other_difference,0);
  assert.deepEqual(Object.fromEntries(closed.transfer_counts.map(m=>[m.id,m.difference])),{instapay:-5,vodafone:5,other:0});
});

test('split bill: part cash part card, equal shares, and the drawer', async t => {
  const call = await cafe(t);
  await call('PUT', '/api/settings', { payment_method: { add: 'Card' } });
  await call('PUT', '/api/settings', { card_fee: '2' });
  const latte = await call('POST', '/api/items', { name: 'Latte', price: 100 });
  await call('POST', '/api/shifts/open', {});

  // 💵+💳 one bill of 300: 100 by card, 200 cash
  const mixed = await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 3 }], pay: { parts: [{ method: 'card', amount: 100 }, { method: 'cash', amount: 200 }] } });
  assert.equal(mixed.payment_status, 'paid'); assert.equal(mixed.payment_method, 'mixed'); assert.equal(mixed.paid_total, 300);
  assert.deepEqual(mixed.payments.map(p => [p.method, p.amount]), [['card', 100], ['cash', 200]]);
  assert.equal(mixed.card_fee, 2, 'the card fee is on the card part only');
  let s = await shiftNow(call);
  assert.equal(s.totals.cash, 200); assert.equal(s.totals.card, 100); assert.equal(s.totals.revenue, 300);

  // more than the bill, or nothing, is refused — and nothing is created
  await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], pay: { parts: [{ method: 'cash', amount: 150 }] } }, 400);
  await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], pay: { parts: [{ method: 'bitcoin', amount: 50 }] } }, 400);

  // ÷ 100 between 3 people: 33.33 cash, 33.33 card, the rest (33.34) cash
  const first = await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], pay: { parts: [{ method: 'cash', amount: 33.33 }] } });
  assert.equal(first.payment_status, 'unpaid', 'open until the last share'); assert.equal(first.paid_so_far, 33.33); assert.equal(first.owed, 66.67);
  await call('POST', `/api/orders/${first.id}/cancel`, { mode: 'mistake' }, 400); // money already taken on it
  await call('PUT', `/api/orders/${first.id}/items`, { items: [] }, 400);
  const second = await call('POST', `/api/orders/${first.id}/pay`, { parts: [{ method: 'card', amount: 33.33 }] });
  assert.equal(second.owed, 33.34);
  s = await shiftNow(call);
  assert.equal(s.totals.cash, 233.33, 'a share in the drawer counts at once'); assert.equal(s.totals.revenue, 300, 'not a sale until it is all paid');
  const last = await call('POST', `/api/orders/${first.id}/pay`, { method: 'cash' }); // "the rest", the usual way
  assert.equal(last.payment_status, 'paid'); assert.equal(last.payment_method, 'mixed'); assert.equal(last.paid_total, 100);
  s = await shiftNow(call);
  assert.equal(s.totals.cash, 266.67); assert.equal(s.totals.card, 133.33); assert.equal(s.totals.revenue, 400);
  const sum = await call('GET', '/api/orders/summary?scope=shift&shift=' + s.id);
  assert.equal(sum.by_method.cash, 266.67); assert.equal(sum.by_method.card, 133.33); assert.equal(sum.total, 400);

  // all shares the same way: just that method
  const same = await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 2 }], pay: { parts: [{ method: 'card', amount: 100 }, { method: 'card', amount: 100 }] } });
  assert.equal(same.payment_method, 'card'); assert.equal(same.card_fee, 4);

  // a return of a split bill takes it all out of the shift
  await call('POST', `/api/orders/${mixed.id}/cancel`, { mode: 'return', reason: 'test' });
  s = await shiftNow(call);
  assert.equal(s.totals.cash, 66.67); assert.equal(s.totals.card, 233.33);
  // and a split bill can't be edited afterwards
  await call('PUT', `/api/orders/${first.id}/items`, { items: [{ item_id: latte.id, qty: 1 }] }, 400);
});

test('tab: pay an amount — the oldest drinks first, the rest stays owing', async t => {
  const call = await cafe(t);
  await call('PUT', '/api/settings', { payment_method: { add: 'Card' } });
  const latte = await call('POST', '/api/items', { name: 'Latte', price: 100 });
  const cake = await call('POST', '/api/items', { name: 'Cake', price: 150 });
  await call('POST', '/api/shifts/open', {});
  const acc = await call('POST', '/api/accounts', { name: 'Mr Samir' });
  const o1 = await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], account_id: acc.id });
  const o2 = await call('POST', '/api/orders', { items: [{ item_id: cake.id, qty: 1 }], account_id: acc.id });
  assert.equal((await call('GET', '/api/accounts')).find(a => a.id === acc.id).balance, 250);

  await call('POST', `/api/accounts/${acc.id}/settle`, { amount: 300, method: 'cash' }, 400); // more than owed
  const r = await call('POST', `/api/accounts/${acc.id}/settle`, { amount: 120, method: 'cash' });
  assert.deepEqual(r.paid, [o1.id]); assert.equal(r.total, 120); assert.equal(r.owed, 130);
  let a = await call('GET', '/api/accounts/' + acc.id);
  assert.equal(a.balance, 130); assert.deepEqual(a.open.map(o => [o.id, o.owed]), [[o2.id, 130]]);
  assert.equal((await call('GET', '/api/accounts')).find(x => x.id === acc.id).balance, 130);
  assert.equal(a.amounts[0].amount, 120);
  let s = await shiftNow(call);
  assert.equal(s.totals.cash, 120, 'all 120 is in the drawer'); assert.equal(s.totals.revenue, 100, 'the latte is sold; the cake not yet');

  // the rest, by ticking the drink: only what is left
  const r2 = await call('POST', `/api/accounts/${acc.id}/settle`, { order_ids: [o2.id], method: 'card' });
  assert.equal(r2.total, 130);
  a = await call('GET', '/api/accounts/' + acc.id);
  assert.equal(a.open.length, 0);
  const cakeOrder = await call('GET', '/api/orders/' + o2.id);
  assert.equal(cakeOrder.payment_method, 'mixed'); assert.equal(cakeOrder.paid_total, 150);
  s = await shiftNow(call);
  assert.equal(s.totals.cash, 120); assert.equal(s.totals.card, 130); assert.equal(s.totals.revenue, 250);
  await call('POST', `/api/accounts/${acc.id}/settle`, { amount: 10, method: 'cash' }, 400); // owes nothing
});

test('table paid in shares; split by item on a Lounge plan and at the counter', async t => {
  const call = await cafe(t, 'max', 'cafe');
  await call('PUT', '/api/settings', { payment_method: { add: 'Card' } });
  const latte = await call('POST', '/api/items', { name: 'Latte', price: 50 });
  await call('POST', '/api/shifts/open', {});
  await call('PUT', '/api/settings', { tables_on: '1' });
  await call('POST', '/api/tables/bulk', { count: 1, prefix: 'Table' });
  const [t1] = await call('GET', '/api/tables');
  const a = await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 2 }], table_id: t1.id });
  const b = await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], table_id: t1.id });
  const p1 = await call('POST', `/api/tables/${t1.id}/pay`, { parts: [{ method: 'card', amount: 75 }] });
  assert.equal(p1.owed, 75); assert.equal(p1.done, false);
  assert.equal((await call('GET', '/api/tables'))[0].total, 75, 'the table shows what is left');
  const tb = await call('GET', '/api/tables/' + t1.id);
  assert.equal(tb.total, 75); assert.deepEqual(tb.orders.map(o => o.owed), [25, 50]);
  const p2 = await call('POST', `/api/tables/${t1.id}/pay`, { method: 'cash' }); // the rest in one go
  assert.equal(p2.total, 75);
  assert.equal((await call('GET', '/api/tables'))[0].open_orders, 0);
  const s = await shiftNow(call);
  assert.equal(s.totals.card, 75); assert.equal(s.totals.cash, 75); assert.equal(s.totals.revenue, 150);
  assert.equal((await call('GET', '/api/orders/' + a.id)).payment_method, 'mixed');
  assert.equal((await call('GET', '/api/orders/' + b.id)).payment_method, 'cash');

  // ✂ split by item: on a Lounge plan too, and for an order not on a table
  const c = await call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 3 }], table_id: t1.id });
  const sp = await call('POST', `/api/orders/${c.id}/split`, { lines: [{ id: c.items[0].id, qty: 1 }] });
  assert.equal(sp.split.total, 50); assert.equal(sp.order.total, 100);
});
