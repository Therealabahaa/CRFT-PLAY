'use strict';
// Attendance and payroll integration with local Telegram stub.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

async function cafe(t, type) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-attendance-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  let log = '';
  const server = spawn(process.execPath, ['-r',path.join(__dirname,'fake-telegram.js'),path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max', FAKE_TG_PORT: String(port+10000), ...(type ? { KUR_PLAN_TYPE: type } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  const owner = as((await as('')('POST', '/api/login', { user_id: 1, pin: '1234' })).token);
  await owner('PUT', '/api/settings', { language: 'en' });
  return { owner, login: async (user_id, pin) => as((await as('')('POST', '/api/login', { user_id, pin })).token) };
}

const schedule = { opens: '08:45', due: '09:00', ends: '17:00', mode: 'minute', rate: 2, overtime: 90 };
const stamp = time => new Date('2026-05-' + time).toISOString().slice(0, 19).replace('T', ' ');
test('free drinks roll forward by employee and item, deduct stock once and create zero-total orders', async t => {
  const { request, stop, start, dir, port } = await require('./test-cafe')(t);
  const pathDrinks = '/api/staff-drinks';
  const rules = pathDrinks + '/rules';
  const ali = await request('POST', '/api/users', { name: 'Ali', role: 'staff', pin: '7890' });
  const mona = await request('POST', '/api/users', { name: 'Mona', role: 'cashier', pin: '1122' });
  const tea = await request('POST', '/api/items', { name: 'Tea', price: 30, sizes: [
    { name: 'Small', price: 30 }, { name: 'Large', price: 40, factor: 2 },
  ] });
  const leaves = await request('POST', '/api/ingredients', { name: 'Leaves', unit: 'g', stock: 8, cost: 1 });
  await request('PUT', '/api/items/' + tea.id + '/recipe', { mode: 'recipe', lines: [{ ingredient_id: leaves.id, qty: 2 }] });
  await request('PUT', '/api/settings', { block_when_out: '1' });
  const rule = { user_id: null, item_id: tea.id, size: 'Large', qty: 1, days: 3 };
  await request('POST', rules, { ...rule, days: 0 }, 400);
  const shared = await request('POST', rules, rule);
  const first = { user_id: ali.id, rule_id: shared.id, qty: 1, client_ref: 'one' };
  await request('POST', pathDrinks, first, 400);
  const { token } = await request('POST', '/api/login', { user_id: mona.id, pin: '1122' });
  const cashier = (endpoint, body, status) => request('POST', endpoint, body, status, { Authorization: 'Bearer ' + token });
  await cashier(rules, rule, 403);
  await cashier(pathDrinks, { ...first, qty: 2 }, 409);
  const claim = await cashier(pathDrinks, first);
  assert.equal((await cashier(pathDrinks, first)).id, claim.id);
  const left = async id => (await request('GET', pathDrinks + '?user_id=' + id)).drinks[0];
  assert.equal((await left(ali.id)).left, 0);
  assert.equal((await left(mona.id)).left, 1);
  await cashier(pathDrinks, { ...first, client_ref: 'again' }, 409);
  const personal = await request('POST', rules, { ...rule, user_id: ali.id, qty: 3 });
  assert.equal((await left(ali.id)).left, 2);
  const second = { ...first, rule_id: personal.id, client_ref: 'two' };
  await cashier(pathDrinks, { ...second, qty: 2 }, 400);
  await cashier(pathDrinks, second);
  assert.equal((await left(ali.id)).left, 1);
  const { current, staff_drink_items } = await request('GET', '/api/reports/overview');
  assert.deepEqual([current.orders, current.paid_orders, current.sales, current.staff_drinks, current.staff_drink_cost, current.net], [2, 0, 0, 2, 8, -8]);
  assert.deepEqual(staff_drink_items, [{ user_id: ali.id, employee: 'Ali', drink: 'Tea · Large', orders: 2, qty: 2, cost: 8 }]);
  const sales = await request('GET', '/api/orders?channel=staff_drink');
  assert.equal(sales.length, 2);
  assert.equal(sales[1].id, claim.order_id);
  assert.equal(sales[1].guest_name, 'Ali');
  assert.equal(sales[1].staff_name, 'Mona');
  assert.equal(sales[1].payment_status, 'free');
  assert.equal(sales[1].summary, '1× Tea · Large');
  assert.equal((await request('GET', '/api/orders/summary')).free_orders, 2);
  const order = await request('GET', '/api/orders/' + claim.order_id);
  assert.equal(order.number, claim.receipt.number);
  assert.equal(order.items[0].unit_price, 0);
  assert.equal(order.payments.length, 0);
  await request('POST', '/api/orders/' + order.id + '/cancel', { mode: 'mistake' }, 409);
  await request('PUT', '/api/orders/' + order.id + '/items', { items: [] }, 409);
  assert.equal((await request('GET', '/api/ingredients')).find(g => g.id === leaves.id).stock, 0);
  assert.equal((await request('GET', rules)).recent[0].cashier, 'Mona');
  await request('PUT', '/api/permissions', { roles: { cashier: { staff_sale: false } } });
  await cashier(pathDrinks, { ...second, client_ref: 'blocked' }, 403);
  await stop();
  const db = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'play.db'));
  db.exec("UPDATE staff_drinks SET created_at=datetime('now','localtime','-3 days','utc') WHERE client_ref='one'");
  db.close();
  await start();
  assert.equal((await left(ali.id)).left, 2);
  await request('DELETE', rules + '/' + personal.id);
  assert.equal((await left(ali.id)).left, 0);
  await request('PUT', '/api/settings', { block_when_out: '0' });
  const bob = await request('POST', '/api/users', { name: 'Bob', role: 'cashier', pin: '3421' });
  await request('PUT', '/api/permissions', { roles: { cashier: { staff_sale: true } } });
  const tills = await Promise.all([mona, bob].map(({ id }) =>
    request('POST', '/api/login', { user_id: id, pin: id === bob.id ? '3421' : '1122' })));
  const responses = await Promise.all(tills.map(({ token }, index) =>
    fetch('http://127.0.0.1:' + port + pathDrinks, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ ...first, user_id: mona.id, client_ref: 'race-' + index }),
    })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
});

test('free drinks respect the Sales switch, queue both copies once and allow a ticket retry without taking more stock', async t => {
  const { request, recovery } = await require('./test-cafe')(t, 'printer');
  const remote = (url, body, status) => request('POST', url, body, status, { 'x-crft-remote-link': '1' });
  const drinks = '/api/staff-drinks';
  const person = await request('POST', '/api/users', { name: 'Ali & Sam', role: 'staff', pin: '1234' });
  const tea = await request('POST', '/api/items', { name: 'Tea', price: 30 });
  const leaves = await request('POST', '/api/ingredients', { name: 'Leaves', unit: 'g', stock: 10, cost: 2 });
  await request('PUT', '/api/items/' + tea.id + '/recipe', { mode: 'recipe', lines: [{ ingredient_id: leaves.id, qty: 2 }] });
  const rule = await request('POST', drinks + '/rules', { user_id: null, item_id: tea.id, qty: 5, days: 3 });
  await request('POST', '/api/shifts/open', {});
  const claim = { user_id: person.id, rule_id: rule.id, qty: 2, client_ref: 'staff-remote' };
  const stock = async () => (await request('GET', '/api/ingredients')).find(i => i.id === leaves.id).stock;
  await request('PUT', '/api/settings', { language: 'en', staff_drinks_on: '0', printer: 'Receipt', ticket_printer: 'Bar' });
  assert.equal((await request('GET', '/api/menu')).staff_drinks, false);
  await request('GET', drinks, undefined, 409);
  await remote(drinks, claim, 409);
  assert.equal(await stock(), 10);
  await request('PUT', '/api/settings', { staff_drinks_on: '1' });
  assert.equal((await request('GET', '/api/menu')).staff_drinks, true);
  const first = await remote(drinks, claim);
  const print = '/api/orders/' + first.receipt.id + '/print';
  assert.equal(first.receipt.total, 0);
  assert.equal(first.repeated, false);
  assert.equal((await remote(drinks, claim)).repeated, true);
  await recovery({ startPrinting: true });
  const waitFor = async status => {
    for (let i = 0; i < 50; i++) {
      if ((await request('GET', print)).map(j => j.status).join() === status) return;
      await delay(50);
    }
    assert.fail('Missing print status ' + status);
  };
  await waitFor('sent,failed');
  await remote(print, { which: 'ticket' });
  await waitFor('sent,sent');
  const jobs = await recovery({ jobs: true });
  assert.deepEqual(jobs.map(j => j.opts.printer), ['Receipt', 'Bar', 'Bar']);
  for (const j of jobs) {
    assert.match(j.html, /Free drinks/);
    assert.match(j.html, /Ali &amp; Sam/);
    assert.match(j.html, /2 × Tea/);
    assert.match(j.html, /#001/);
  }
  assert.match(jobs[0].html, /TOTAL<\/b><b>[^<]* 0\.00/);
  assert.doesNotMatch(jobs[0].html, /undefined|NaN/);
  assert.equal(await stock(), 6);
  await request('PUT', '/api/settings', { auto_print: '0' });
  const manual = await remote(drinks, { ...claim, client_ref: 'manual' });
  assert.deepEqual(await request('GET', '/api/orders/' + manual.receipt.id + '/print'), []);
  assert.equal(await stock(), 2);
  assert.equal((await request('GET', drinks + '/rules')).recent.length, 2);
});

test('only a new free drink sends an owner alert with the recipient and cashier', async t => {
  const { owner, login } = await cafe(t);
  const cashier = await owner('POST', '/api/users', { name: 'Mona', role: 'cashier', pin: '1122' });
  const person = await owner('POST', '/api/users', { name: 'Ali', role: 'staff', pin: '7890' });
  const tea = await owner('POST', '/api/items', { name: 'Tea', price: 30 });
  const rule = await owner('POST', '/api/staff-drinks/rules', { user_id: null, item_id: tea.id, qty: 2, days: 3 });
  const till = await login(cashier.id, '1122');
  await till('PUT', '/api/settings', { staff_drinks_on: '0' }, 403);
  await owner('PUT', '/api/whatsapp', { telegram_token: '123:FAKE', telegram_chat: '111', important: true, commands: false });
  const claim = { user_id: person.id, rule_id: rule.id, qty: 2, client_ref: 'alert' };
  await till('POST', '/api/staff-drinks', claim);
  await till('POST', '/api/staff-drinks', claim);
  await till('POST', '/api/staff-drinks', { ...claim, client_ref: 'extra' }, 409);
  await delay(1250);
  const alerts = (await owner('GET', '/api/whatsapp')).recent.filter(x => x.ok && x.text.includes('مشروبات مجانية للموظفين #001'));
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /Ali · 2 × Tea/);
  assert.match(alerts[0].text, /Mona/);
});

test('legacy free drink receipts appear once in Sales, preserve allowance usage and leave new order numbers intact', async t => {
  const { request, stop, start, dir } = await require('./test-cafe')(t);
  await request('POST', '/api/shifts/open', {});
  const ali = await request('POST', '/api/users', { name: 'Ali', role: 'staff', pin: '7890' });
  const tea = await request('POST', '/api/items', { name: 'Tea', price: 10 });
  const rule = await request('POST', '/api/staff-drinks/rules', { user_id: null, item_id: tea.id, qty: 5, days: 3 });
  const { shift } = await request('GET', '/api/shifts/current');
  await stop();
  const db = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'play.db'));
  db.exec('DROP INDEX staff_drink_order; ALTER TABLE staff_drinks DROP COLUMN order_id');
  db.prepare(`INSERT INTO staff_drinks (client_ref,user_id,employee,item_id,drink,rule_id,qty,cost,cashier_id,cashier,shift_id)
    VALUES ('older',?,'Ali',?,'Tea',?,2,4,1,'Owner',?)`).run(ali.id, tea.id, rule.id, shift.id);
  db.close();
  await start();
  await stop();
  await start();
  const list = await request('GET', '/api/orders');
  assert.equal(list.length, 1);
  assert.equal(list[0].number, 'FD1');
  assert.equal((await request('GET', '/api/orders/' + list[0].id)).items[0].qty, 2);
  assert.deepEqual(await request('GET', '/api/orders/' + list[0].id + '/print'), []);
  assert.equal((await request('GET', '/api/staff-drinks?user_id=' + ali.id)).drinks[0].left, 3);
  const sale = await request('POST', '/api/orders', { items: [{ item_id: tea.id, qty: 1 }], pay: { method: 'cash', tendered: 10 } });
  assert.equal(sale.number, 1);
  const { current } = await request('GET', '/api/reports/overview');
  assert.deepEqual([current.orders, current.paid_orders, current.avg, current.sales, current.staff_drink_cost], [2, 1, 10, 10, 4]);
});

test('All staff grants 15 drinks to each person independently', async t => {
  const { request } = await require('./test-cafe')(t);
  const drinks = '/api/staff-drinks';
  const tea = await request('POST', '/api/items', { name: 'Tea', price: 10 });
  const ali = await request('POST', '/api/users', { name: 'Ali', role: 'staff', pin: '7890' });
  const mona = await request('POST', '/api/users', { name: 'Mona', role: 'cashier', pin: '1122' });
  const rule = await request('POST', drinks + '/rules', { user_id: null, item_id: tea.id, qty: 15, days: 30 });
  const { token } = await request('POST', '/api/login', { user_id: mona.id, pin: '1122' });
  const take = (user_id, qty, client_ref, status = 200) => request('POST', drinks,
    { user_id, qty, client_ref, rule_id: rule.id }, status, { Authorization: 'Bearer ' + token });
  const remaining = async id => (await request('GET', drinks + '?user_id=' + id)).drinks[0].left;
  await take(ali.id, 1, 'first');
  assert.equal(await remaining(ali.id), 14);
  assert.equal(await remaining(mona.id), 15);
  await take(ali.id, 14, 'rest');
  await take(ali.id, 1, 'over', 409);
  await take(mona.id, 15, 'another-person');
  assert.equal(await remaining(mona.id), 0);
  assert.equal(await remaining(ali.id), 0);
  const report = await request('GET', '/api/reports/overview');
  assert.equal(report.byDay.reduce((n, d) => n + d.orders, 0), 3);
  assert.equal((await request('GET', '/api/shifts/current')).shift.totals.orders, 3);
  assert.deepEqual(report.staff_drink_items.map(r => [r.employee, r.drink, r.qty, r.orders]),
    [['Ali', 'Tea', 15, 2], ['Mona', 'Tea', 15, 1]]);
});

test('free drink rules follow current roles, with separate balances and personal overrides', async t => {
  const { request, stop, start, dir } = await require('./test-cafe')(t);
  const drinks = '/api/staff-drinks', rules = drinks + '/rules';
  const tea = await request('POST', '/api/items', { name: 'Tea', price: 10 });
  const rule = { user_id: null, item_id: tea.id, qty: 1, days: 3 };
  const shared = await request('POST', rules, rule);
  const mona = await request('POST', '/api/users', { name: 'Mona', role: 'cashier', pin: '1122' });
  // Reproduce an existing installation before role targeting was added.
  await stop();
  const db = new (require('node:sqlite').DatabaseSync)(path.join(dir, 'play.db'));
  db.exec(`DROP INDEX drink_per_target;
    ALTER TABLE staff_drink_rules DROP COLUMN role;
    ALTER TABLE staff_drink_rules DROP COLUMN custom_role_id;
    CREATE UNIQUE INDEX drink_per_person ON staff_drink_rules(COALESCE(user_id,0),item_id)`);
  db.close();
  await start();
  const balance = async id => (await request('GET', drinks + '?user_id=' + id)).drinks.map(r => [r.id, r.left]);
  assert.deepEqual(await balance(mona.id), [[shared.id, 1]]);
  const cashiers = await request('POST', rules, { ...rule, role: 'cashier', qty: 2 });
  const ali = await request('POST', '/api/users', { name: 'Ali', role: 'cashier', pin: '7890' });
  await request('POST', rules, { ...rule, role: 'cashier' }, 409);
  await request('POST', rules, { ...rule, role: 'cashier', user_id: ali.id }, 400);
  await request('POST', rules, { ...rule, role: 'c9999' }, 400);
  assert.deepEqual(await balance(1), [[shared.id, 1]]);
  const { token } = await request('POST', '/api/login', { user_id: mona.id, pin: '1122' });
  const claim = (id, status) => request('POST', drinks, { user_id: ali.id, rule_id: id, qty: 1, client_ref: 'claim-' + id },
    status, { Authorization: 'Bearer ' + token });
  await claim(shared.id, 409);
  await claim(cashiers.id, 200);
  assert.deepEqual(await balance(ali.id), [[cashiers.id, 1]]);
  assert.deepEqual(await balance(mona.id), [[cashiers.id, 2]]);
  const personal = await request('POST', rules, { ...rule, user_id: ali.id, qty: 4 });
  assert.deepEqual(await balance(ali.id), [[personal.id, 3]]);
  await request('POST', rules, { ...rule, id: personal.id, role: 'cashier' }, 409);
  assert.deepEqual(await balance(ali.id), [[personal.id, 3]]);
  await request('POST', rules, { ...rule, id: personal.id, role: 'waiter' });
  assert.deepEqual(await balance(ali.id), [[cashiers.id, 1]]);
  const role = await request('POST', '/api/roles', { name: 'Baristas', base: 'cashier' });
  await request('PUT', '/api/users/' + ali.id, { role: 'c' + role.id });
  assert.deepEqual(await balance(ali.id), [[shared.id, 0]]);
  const special = await request('POST', rules, { ...rule, role: 'c' + role.id, qty: 5 });
  assert.deepEqual(await balance(ali.id), [[special.id, 4]]);
  await request('DELETE', '/api/roles/' + role.id);
  assert.deepEqual(await balance(ali.id), [[cashiers.id, 1]]);
  assert.ok(!(await request('GET', rules)).rules.some(r => r.id === special.id));
});

test('clock-in requires the selected employee password even from a signed-in till', async t => {
  const { owner } = await cafe(t);
  const { id } = await owner('POST', '/api/users', { name: 'Ali', role: 'staff', pin: '7890' });
  const { id: secondId } = await owner('POST', '/api/users', { name: 'Dana', role: 'staff', pin: '5678' });
  const clock = (body, status) => owner('POST', '/api/clock', { user_id: id, ...body }, status);
  const onDuty = async userId => !!(await owner('GET', '/api/clock')).find(u => u.id === userId).in_since;

  await clock({}, 400);
  await clock({ action: 'in', pin: '1234' }, 403);
  await clock({ action: 'out' }, 409);
  assert.equal(await onDuty(id), false);
  assert.equal((await clock({ action: 'in', pin: '7890' })).state, 'in');
  await clock({ action: 'in', pin: '7890' }, 409);
  assert.equal(await onDuty(id), true);
  assert.equal((await clock({ action: 'out' })).state, 'out');
  assert.equal(await onDuty(id), false);

  for (let i = 0; i < 5; i++) await clock({ action: 'in', pin: '0000' }, 403);
  await clock({ action: 'in', pin: '7890' }, 429);
  assert.equal(await onDuty(id), false);
  assert.equal((await clock({ user_id: secondId, action: 'in', pin: '5678' })).state, 'in');
});

test('attendance changes flow to pay once, at the original rate, and paid payroll stays frozen', async t => {
  const {owner} = await cafe(t);
  const {id} = await owner('POST', '/api/users', {name:'Ali',role:'staff',pin:'7890'});
  const rule = '/api/attendance/rules/' + id;
  const detail = () => owner('GET', '/api/payroll/detail?month=2026-05&user_id=' + id);
  const work = (a,b) => owner('POST','/api/attendance',{user_id:id,clock_in:stamp(a),clock_out:stamp(b)});
  await owner('PUT','/api/payroll/profile/' + id,{pay_type:'monthly',rate:4000});
  await owner('PUT',rule,{...schedule,rate:-1},400);
  await owner('PUT',rule,{...schedule,ends:'08:50'},400);
  await owner('PUT',rule,schedule);
  const first = await work('10T09:12','10T12:00');
  await work('10T13:00','10T17:10');
  await work('10T17:15','10T17:35');
  let d = await detail();
  assert.equal(d.work_days,1);
  assert.equal(d.work_shifts,3);
  for (const work_display of ['days','shifts','hours']) {
    assert.equal((await owner('PUT','/api/settings',{work_display})).work_display,work_display);
    const row=(await owner('GET','/api/payroll?month=2026-05')).employees.find(e=>e.id===id);
    assert.deepEqual([row.work_days,row.work_shifts,row.net],[1,3,d.net]);
  }
  await owner('PUT','/api/settings',{work_display:'weeks'},400);
  assert.equal(d.late_minutes,12); assert.equal(d.late_deduction,24);
  assert.equal(d.overtime_minutes,30); assert.equal(d.overtime_pay,45); assert.equal(d.net,4021);
  await owner('PUT',rule,{...schedule,mode:'fixed',rate:50,overtime:120});
  await owner('PUT','/api/attendance/'+first.id,{clock_in:stamp('10T09:10')});
  await work('11T09:05','11T17:15');
  d = await detail();
  assert.equal(d.deductions,70); assert.equal(d.additions,75); assert.equal(d.net,4005);
  await owner('POST','/api/payroll/pay',{user_id:id,month:'2026-05',method:'transfer'});
  await owner('PUT',rule,{enabled:false});
  await owner('PUT','/api/payroll/profile/'+id,{rate:5000,allowance:250,insurance:60});
  const profile = await owner('GET','/api/payroll/profile/'+id);
  assert.equal(profile.rate,5000);
  assert.equal(profile.allowance,250);
  assert.equal(profile.insurance,60);
  assert.equal((await owner('GET','/api/payroll/detail?month=2026-06&user_id='+id)).net,5190);
  assert.equal((await detail()).net,4005);
  assert.ok((await owner('GET','/api/expenses')).some(e=>e.category==='Salaries' && e.amount===4005));
});

test('overnight hourly pay replaces regular minutes with overtime and counts the deadline as on time',async t=>{
  const {owner}=await cafe(t);
  const {id}=await owner('POST','/api/users',{name:'Sam',role:'staff',pin:'9876'});
  await owner('PUT','/api/payroll/profile/'+id,{pay_type:'hourly',rate:60});
  await owner('PUT','/api/attendance/rules/'+id,{...schedule,opens:'21:45',due:'22:00',ends:'06:00'});
  await owner('POST','/api/attendance',{user_id:id,clock_in:stamp('12T22:00'),clock_out:stamp('13T06:20')});
  const d=await owner('GET','/api/payroll/detail?month=2026-05&user_id='+id);
  assert.equal(d.work_days,1); assert.equal(d.work_shifts,1);
  assert.equal(d.regular_minutes,480);assert.equal(d.overtime_minutes,20);
  assert.equal(d.base,480);assert.equal(d.overtime_pay,30);assert.equal(d.late_minutes,0);assert.equal(d.net,510);
});

test('early arrival is allowed and alerts the owner, and staff cannot change the rule',async t=>{
  const {owner,login}=await cafe(t);
  const {id}=await owner('POST','/api/users',{name:'Dana',role:'cashier',pin:'1234'});
  const time = n=>new Date(Date.now()+n*60000).toTimeString().slice(0,5);
  const rule='/api/attendance/rules/'+id;
  await owner('PUT',rule,{...schedule,opens:time(20),due:time(30),ends:time(480)});
  await owner('PUT','/api/whatsapp',{telegram_token:'123:FAKE',telegram_chat:'111',important:true,commands:false});
  const dana=await login(id,'1234');
  await dana('PUT',rule,{enabled:false},403);
  await dana('GET','/api/payroll/profile/'+id,undefined,403);
  assert.ok((await dana('GET','/api/clock')).find(u=>u.id===id).in_since);
  const att = await owner('GET','/api/attendance');
  assert.ok(att.rows[0].early_minutes>0);
  for(let n=0;n<20;n++) {
    const {recent}=await owner('GET','/api/whatsapp');
    if(recent.some(x=>x.ok && x.text.includes('حضور مبكر') && x.text.includes('Dana')))return;
    await delay(100);
  }
  assert.fail('no early arrival alert');
});

test('only owners price staff tabs, including cost, discounts, full price and frozen payroll',async t=>{
  const {owner,login}=await cafe(t);
  const month=new Date().toLocaleDateString('sv').slice(0,7);
  const {id:manager}=await owner('POST','/api/users',{name:'Sam',role:'admin',pin:'7890'});
  const {id:staff}=await owner('POST','/api/users',{name:'Ana',role:'cashier',pin:'6789'});
  const sam=await login(manager,'7890');
  const endpoint='/api/permissions/tab-prices';
  const full={mode:'full'},cost={mode:'cost'},discount={mode:'discount',pct:25};
  const rules={owner:cost,manager:discount,employee:full};
  await sam('PUT',endpoint,rules,403);
  await sam('PUT','/api/settings',{staff_discount:99},403);
  await owner('PUT',endpoint,{...rules,employee:{mode:'discount',pct:101}},400);
  await owner('PUT',endpoint,rules);
  assert.equal((await sam('GET','/api/me')).settings.tab_prices,undefined);
  await owner('POST','/api/shifts/open',{});
  const {id}=await owner('POST','/api/items',{name:'Tea',price:100});
  await owner('PUT','/api/items/'+id+'/ready',{bought:12,total_paid:360});
  const accounts=await owner('GET','/api/accounts');
  const buy=name=>owner('POST','/api/orders',{account_id:accounts.find(a=>a.name===name).id,items:[{item_id:id,qty:1}]});
  const details=uid=>owner('GET','/api/payroll/detail?month='+month+'&user_id='+uid);
  const order=await buy('Owner');
  assert.equal(order.total,30);
  assert.equal((await buy('Sam')).paid_total,75);
  assert.equal((await buy('Ana')).paid_total,100);
  await owner('PUT',endpoint,{owner:discount,manager:full,employee:cost});
  assert.equal((await details(manager)).deductions,100);
  assert.equal((await details(staff)).deductions,30);
  assert.equal((await details(1)).tab.drinks[0].charge,75);
  const take=await owner('POST','/api/payroll/tab',{user_id:1,month,order_ids:[order.id],discount:99});
  assert.equal(take.amount,75);
  await owner('PUT','/api/payroll/profile/'+staff,{pay_type:'monthly',rate:500});
  await owner('POST','/api/payroll/pay',{user_id:staff,month,method:'cash'});
  await owner('PUT',endpoint,{owner:full,manager:cost,employee:discount});
  assert.equal((await details(staff)).net,470);
  assert.equal((await details(manager)).deductions,30);
  assert.equal((await buy('Owner')).total,100);
  assert.equal((await buy('Ana')).paid_total,75);
  const account=accounts.find(a=>a.name==='Owner').id;
  await owner('POST','/api/accounts/'+account+'/settle',{method:'cash',amount:20});
  await owner('PUT',endpoint,{owner:cost,manager:cost,employee:discount});
  assert.equal((await owner('GET','/api/accounts/'+account)).balance,80);
  assert.equal((await buy('Owner')).total,30);
  assert.equal((await owner('GET','/api/accounts/'+account)).balance,110);
  await owner('PUT','/api/settings',{staff_discount:'10'});
  assert.equal((await buy('Ana')).paid_total,90);
});

test('the owner keeps no hours: not on the clock screen or the Attendance page, and cannot clock in', async t => {
  const { owner, login } = await cafe(t);
  const { id: sam } = await owner('POST', '/api/users', { name: 'Sam', role: 'admin', pin: '7890' });
  const { id: ali } = await owner('POST', '/api/users', { name: 'Ali', role: 'staff', pin: '5678' });
  const roles = list => list.map(u => u.role).sort();
  assert.deepEqual(roles(await owner('GET', '/api/clock')), ['admin', 'staff']);
  await owner('POST', '/api/clock', { user_id: 1, action: 'in', pin: '1234' }, 400);
  await owner('POST', '/api/attendance', { user_id: 1, clock_in: '2026-05-04T09:00', clock_out: '2026-05-04T17:00' }, 400);
  assert.equal((await owner('POST', '/api/clock', { user_id: sam, action: 'in', pin: '7890' })).state, 'in'); // a manager still clocks in
  assert.equal((await owner('POST', '/api/clock', { user_id: ali, action: 'in', pin: '5678' })).state, 'in');
  await login(sam, '7890');
  const today = new Date().toLocaleDateString('sv');
  const page = await owner('GET', '/api/attendance?from=' + today + '&to=' + today);
  for (const list of [page.rows, page.here, page.people, page.staff]) assert.ok(list.every(x => x.role !== 'owner'), JSON.stringify(list));
  assert.deepEqual(roles(page.here), ['admin', 'staff']);
  assert.deepEqual(roles(page.staff), ['admin', 'staff']);
});
