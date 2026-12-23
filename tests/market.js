'use strict';
// ☕🛒 Café & supermarket: shared barcodes, validation, copies and the till menu.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

async function cafe(t, type, legacy, telegram) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-market-'));
  if (legacy) {
    const db = new (require('node:sqlite').DatabaseSync)(path.join(dir,'play.db'));
    db.exec('CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)');
    db.prepare("INSERT INTO settings VALUES ('business_type', ?), ('tables_on','1')").run(legacy);
    db.close();
  }
  const port = 41000 + Math.floor(Math.random() * 8000);
  let log = '';
  const server = spawn(process.execPath, [...(telegram ? ['-r', path.join(__dirname, 'fake-telegram.js')] : []), path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max', KUR_NO_TG_BOT: '1', FAKE_TG_PORT: String(port + 10000), ...(type ? { KUR_PLAN_TYPE: type } : {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  return { owner, port, login: async (user_id, pin) => as((await as('')('POST', '/api/login', { user_id, pin })).token) };
}

test('café & supermarket: barcodes on items, sold at the till', async t => {
  const { owner, login } = await cafe(t);
  await owner('PUT', '/api/settings', { business_type: 'market' });
  const { settings } = await owner('GET', '/api/me');
  assert.equal(settings.business_type, 'cafe');
  assert.equal(settings.barcode_sales, '1');
  const chips = await owner('POST', '/api/items', { name: 'Chips', price: 10, unit_cost: 7, opening_qty: 24, barcode: '6221031490012' });
  const second = await owner('POST', '/api/items', { name: 'Chips 2', price: 12, unit_cost: 0, opening_qty: 0, barcode: '6221031490012' });
  await owner('POST', '/api/items', { name: 'Bad', price: 1, barcode: 'ab cd' }, 400);
  const water = await owner('POST', '/api/items', { name: 'Water', price: 5 });
  await owner('PUT', '/api/items/' + water.id, { barcode: '6223000000017' });
  await owner('PUT', '/api/items/' + water.id, { barcode: '6221031490012' });
  await owner('PUT', '/api/items/' + water.id, { name: 'Water 600ml' }); // left out = kept
  const copy = await owner('POST', `/api/items/${chips.id}/duplicate`, {});
  // the till's menu carries the barcodes (the scanner finds the item there)
  const cashier = await owner('POST', '/api/users', { name: 'Dana', role: 'cashier', pin: '1111' });
  const dana = await login(cashier.id, '1111');
  const menu = await dana('GET', '/api/menu');
  const code = id => menu.items.find(i => i.id === id)?.barcode;
  for (const item of [chips, second, water]) assert.equal(code(item.id), '6221031490012');
  assert.equal((await owner('GET', '/api/menu?all=1')).items.find(i => i.id === copy.id).barcode, '');
  await dana('POST', '/api/items', { name: 'Gum', price: 2, barcode: '123456' }, 403); // adding to the menu stays with whoever may change it
  // stock for a scanned packet: bought ready to sell
  const sell = (item_id,qty) => ({items:[{item_id,qty}],pay:{method:'cash'}});
  await owner('PUT','/api/settings',{block_when_out:'1'});
  await dana('POST','/api/orders',sell(second.id,1),400);
  await dana('POST','/api/orders',sell(water.id,1),400);
  await dana('POST','/api/orders',sell(chips.id,25),400);
  await dana('POST','/api/orders',{items:[{item_id:chips.id,qty:18},{item_id:chips.id,qty:7}],pay:{method:'cash'}},400);
  const sale = await dana('POST', '/api/orders', { items: [{ item_id: chips.id, qty: 2 }], pay: { method: 'cash' } });
  assert.equal(sale.total, 20);
  const stock = (await owner('GET', '/api/ingredients')).find(g => g.product_id === chips.id);
  assert.equal(stock.stock, 22);
  assert.equal(stock.cost, 7);
});

test('supermarket barcode can stand in for a name and requires explicit cost and stock', async t => {
  const {owner}=await cafe(t);
  const packet={barcode:'000123',price:10,opening_qty:2,unit_cost:0};
  const add=(body,status=200)=>owner('POST','/api/items',body,status);
  await add(packet,400);
  await owner('PUT','/api/settings',{business_type:'supermarket',block_when_out:'1'});
  await add({...packet,barcode:''},400);
  for(const unit_cost of [null,undefined,'',' ',false,-1,'abc']) await add({...packet,unit_cost},400);
  for(const opening_qty of [null,undefined,'',-1,1.5]) await add({...packet,opening_qty},400);
  const a=await add(packet), b=await add({...packet,name:'   '});
  const menu=(await owner('GET','/api/menu?all=1')).items;
  assert.equal(menu.find(i=>i.id===a.id).name,'000123');
  assert.equal(menu.find(i=>i.id===b.id).name,'000123 (2)');
  await owner('POST','/api/shifts/open',{});
  const sale={items:[{item_id:a.id,qty:2}],pay:{method:'cash'}};
  await owner('POST','/api/orders',sale);
  await owner('POST','/api/orders',sale,400);
  assert.equal((await owner('GET','/api/menu')).items.find(i=>i.id===a.id).out_of_stock,true);
  const last={...sale,items:[{item_id:b.id,qty:1}]};
  await owner('POST','/api/orders',last);
  await owner('PUT','/api/inventory/tracking',{mode:'off'});
  await owner('POST','/api/orders',last);
  await owner('POST','/api/orders',last,400);
  const fresh=await add({...packet,barcode:'000124',unit_cost:3});
  assert.equal((await owner('GET','/api/menu')).items.find(i=>i.id===fresh.id).barcode_stock,2);
  await owner('PUT','/api/inventory/tracking',{mode:'key'});
  const weighed=await add({...packet,barcode:'000125',by_weight:true,opening_qty:0.5,unit_cost:20});
  const grams=grams=>({...sale,items:[{item_id:weighed.id,qty:1,grams}]});
  assert.equal((await owner('GET','/api/menu')).items.find(i=>i.id===weighed.id).out_of_stock,false);
  await owner('POST','/api/orders',grams(501),400);
  await owner('POST','/api/orders',grams(500));
  await owner('PUT','/api/settings',{block_when_out:'0'});
  await owner('POST','/api/orders',grams(50));
  const balance=async id=>(await owner('GET','/api/menu')).items.find(i=>i.id===id).barcode_stock;
  assert.equal(await balance(weighed.id),-50);
  await owner('PUT','/api/inventory/tracking',{mode:'all'});
  assert.equal(await balance(a.id),0);
  const single={...sale,items:[{item_id:a.id,qty:1}]};
  await owner('POST','/api/orders',single);
  assert.equal(await balance(a.id),-1);
  const stock = (await owner('GET','/api/ingredients')).find(g=>g.product_id===a.id);
  await owner('POST','/api/purchases',{lines:[{ingredient_id:stock.id,purchase_unit:'Piece',purchase_qty:10,size:1,total_cost:50}]});
  assert.equal(await balance(a.id),9);
  await owner('PUT','/api/inventory/tracking',{mode:'off'});
  await owner('POST','/api/orders',single);
  assert.equal(await balance(a.id),8);
});

test('period profit deducts manual cash out and expenses once', async t => {
  const { owner } = await cafe(t);
  const { shift } = await owner('POST', '/api/shifts/open', {});
  const item = await owner('POST', '/api/items', { name: 'Water', price: 15 });
  const sale = await owner('POST', '/api/orders', { items: [{ item_id: item.id, qty: 1 }], pay: { method: 'cash' } });
  const move = (type, amount) => owner('POST', `/api/shifts/${shift.id}/movement`, { type, amount, reason: 'Supplies' });
  await move('out', 12.5);
  await move('in', 50);
  await owner('POST', '/api/expenses', { category: 'Electricity', amount: 25, method: 'drawer' });
  await owner('POST', '/api/expenses', { category: 'Rent', amount: 90, method: 'bank' });
  await owner('POST', `/api/shifts/${shift.id}/close`, { counted_cash: 27.5 });
  await owner('POST', '/api/shifts/open', {});
  await owner('POST', `/api/orders/${sale.id}/cancel`, { mode: 'return', reason: 'test' });
  assert.equal((await owner('GET', '/api/shifts/current')).shift.cash_out, 15);
  const day = new Date().toLocaleDateString('sv');
  const { current: c, previous } = await owner('GET', `/api/reports/overview?from=${day.slice(0, 7)}-01&to=${day}`);
  assert.equal(c.op_expenses, 115);
  assert.equal(c.manual_cash_out, 12.5);
  assert.deepEqual([c.cash_out, c.manual_cash_out, c.drawer_expenses, c.drawer_stock, c.drawer_refunds], [52.5, 12.5, 25, 0, 15]);
  assert.equal(previous.cash_out, 0);
  assert.equal(c.total_expenses, 127.5);
  assert.equal(c.net, -127.5);
  assert.equal(previous.total_expenses, 0);
});

test('restaurant plan supports packaged products without changing plan', async t => {
  const { owner } = await cafe(t, 'restaurant');
  await owner('PUT', '/api/settings', { business_type: 'supermarket' }, 403);
  const s = await owner('PUT', '/api/settings', { barcode_sales: '1' });
  assert.equal(s.business_type, 'restaurant');
  assert.equal(s.barcode_sales, '1');
  await owner('POST','/api/items',{barcode:'55555',price:10,unit_cost:5,opening_qty:1});
});

test('Shift gross profit follows completed sales and historical costs, separately from expenses', async t => {
  const { owner, login } = await cafe(t);
  await owner('PUT','/api/settings',{ business_type: 'market' });
  const staff = await owner('POST','/api/users',{ name: 'Cashier', role: 'cashier', pin: '8742' });
  const item = await owner('POST','/api/items',{ name: 'Lunch', barcode: '21012', price: 100, unit_cost: 70, opening_qty: 10 });
  const { shift } = await owner('POST','/api/shifts/open',{});
  const cashier = await login(staff.id, '8742');
  const sale = await owner('POST','/api/orders',{ items:[{ item_id:item.id, qty:1 }], pay:{method:'cash'} });
  await owner('POST','/api/shifts/'+shift.id+'/movement',{type:'out', amount:5, reason:'Taxi'});
  const check = t => assert.deepEqual([t.sales, t.cogs, t.gross, t.missing_costs], [100,70,30,0]);
  check((await owner('GET','/api/shifts/current')).shift.totals);
  assert.equal((await cashier('GET','/api/shifts/current')).shift.totals.gross, undefined);
  const report = (await owner('GET','/api/reports/overview')).current;
  check(report);
  assert.equal(report.net,25);
  check((await owner('POST','/api/shifts/'+shift.id+'/close',{counted_cash:95})).shift.totals);
  check((await owner('GET','/api/shifts'))[0].totals);
  assert.equal((await owner('GET','/api/reports/details')).shifts[0].gross,30);
  await owner('POST','/api/shifts/open',{});
  await owner('POST','/api/orders/'+sale.id+'/cancel',{mode:'return', reason:'test'});
  const refunded = (await owner('GET','/api/shifts')).find(s=>s.id===shift.id);
  assert.deepEqual([refunded.totals.sales,refunded.totals.cogs,refunded.totals.gross],[0,0,0]);
});

test('Shift payment totals are entered once, with method fees, a mandatory discrepancy note and no made-up order methods', async t=>{
  const {owner}=await cafe(t);
  const settings = patch=>owner('PUT','/api/settings',patch);
  await settings({payment_method:{add:'Visa'}});
  await settings({payment_method:{add:'InstaPay'}});
  await settings({shift_payments:'1',card_fee:'2',instapay_fee:'1'});
  const item=await owner('POST','/api/items',{name:'Coffee',price:100});
  const {shift}=await owner('POST','/api/shifts/open',{});
  const sell=()=>owner('POST','/api/orders',{items:[{item_id:item.id,qty:1}],pay:{method:'shift'}});
  const first = await sell();
  assert.equal(first.payment_method,'shift');
  await sell();
  const open=(await owner('GET','/api/shifts/current')).shift;
  assert.equal(open.needs_tenders,true);
  assert.deepEqual([open.totals.cash,open.totals.deferred],[0,200]);
  const close=(body,status=200)=>owner('POST','/api/shifts/'+shift.id+'/close',body,status);
  await close({},400);
  await close({shift_tenders:{cash:200}},400);
  await close({shift_tenders:{cash:200,instapay:-1,card:1}},400);
  const shift_tenders={cash:75,card:100,instapay:20};
  await close({shift_tenders},400);
  const closed=(await close({shift_tenders,note:'Short five',counted_cash:75})).shift;
  assert.deepEqual([closed.totals.cash,closed.totals.card,closed.totals.other,closed.payment_difference,closed.difference],[75,100,20,-5,0]);
  await close({shift_tenders,note:'retry'},400);
  await settings({shift_payments:'0',card_fee:'6'});
  const report=await owner('GET','/api/reports/overview');
  assert.deepEqual([report.current.sales,report.current.payment_fees,report.payment_difference],[200,2.2,-5]);
  assert.deepEqual([report.cashflow.sales_cash,report.cashflow.sales_bank],[75,120]);
  assert.equal(report.shift_tenders.length,3);
  const card = await owner('GET','/api/reports/payments?method=card');
  assert.deepEqual([card.totals.amount,card.totals.fees,card.settlements.length],[100,2,1]);
  assert.equal((await owner('GET','/api/orders?method=shift&scope=day')).length,2);
  assert.equal((await owner('GET','/api/me')).settings.payment_methods.find(m=>m.id==='card').used,true);
  await owner('POST','/api/shifts/open',{});
  await owner('POST','/api/orders/'+first.id+'/cancel',{mode:'return'},400);
  await owner('POST','/api/orders/'+first.id+'/cancel',{mode:'return',refund_method:'cash'});
  assert.equal((await owner('GET','/api/shifts/current')).shift.cash_out,100);
  assert.equal((await owner('GET','/api/reports/overview')).cashflow.sales_cash,-25);
  assert.equal((await owner('POST','/api/orders',{items:[{item_id:item.id,qty:1}],pay:{method:'cash'}})).payment_method,'cash');
});

test('drawer stock and a manual withdrawal with a refund-like note stay separate', async t => {
  const { owner } = await cafe(t);
  const { shift } = await owner('POST', '/api/shifts/open', {});
  const ing = await owner('POST', '/api/ingredients', { name: 'Beans', unit: 'g', stock: 0, cost: 1 });
  await owner('POST', '/api/purchases', { pay_method: 'drawer', lines: [
    { ingredient_id: ing.id, purchase_unit: 'Bag', purchase_qty: 1, size: 10, total_cost: 70 }
  ] });
  await owner('POST', '/api/shifts/' + shift.id + '/movement', { type: 'out', amount: 5, reason: 'Refund of order #123' });
  const { current: c } = await owner('GET', '/api/reports/overview');
  assert.deepEqual([c.cash_out, c.manual_cash_out, c.drawer_stock, c.drawer_refunds, c.net], [75, 5, 70, 0, -5]);
});

test('supermarket uses counter checkout and preserves restaurant preferences', async t => {
  const { owner } = await cafe(t);
  const save = body => owner('PUT','/api/settings',body);
  const old = await save({ business_type:'both', tables_on:'1', waiters_on:'1', service_charge:10, barcode_sales:'0' });
  assert.equal(old.business_type,'restaurant');
  const s = await save({business_type:'supermarket'});
  assert.deepEqual([s.barcode_sales,s.tables_on,s.waiters_on,s.service_charge],['1','0','0','0']);
  await owner('POST','/api/shifts/open',{});
  const item = await owner('POST','/api/items',{barcode:'78901',price:100,unit_cost:60,opening_qty:2});
  const order = await owner('POST','/api/orders',{type:'dine_in',items:[{item_id:item.id,qty:1}],pay:{method:'cash'}});
  assert.equal(order.total,100);
  assert.equal(order.type,'takeaway');
  const back = await save({business_type:'restaurant'});
  assert.deepEqual([back.barcode_sales,back.tables_on,back.waiters_on,back.service_charge],['0','1','1','10']);
});

test('supermarket can switch table service on and off with its own settings', async t => {
  const { owner, login } = await cafe(t);
  const save = (body, status) => owner('PUT','/api/settings',body,status);
  await save({business_type:'cafe',tables_on:'0',service_charge:5});
  assert.equal((await save({business_type:'supermarket'})).tables_on,'0');
  const on = await save({tables_on:'1',waiters_on:'1',service_charge:10});
  assert.deepEqual([on.tables_on,on.waiters_on,on.service_charge],['1','1','10']);
  await owner('POST','/api/shifts/open',{});
  await owner('POST','/api/tables',{name:'T1',seats:2});
  const [table] = await owner('GET','/api/tables');
  const item = await owner('POST','/api/items',{name:'Cola',barcode:'78901',price:100,unit_cost:60,opening_qty:9});
  await owner('PUT','/api/items/'+item.id+'/market-rule',{kind:'percent',value:20});
  const waiter = await owner('POST','/api/users',{name:'Sam',role:'waiter',pin:'2222'});
  const sam = await login(waiter.id,'2222');
  const items = [{item_id:item.id,qty:1}];
  const bill = await sam('POST','/api/orders',{type:'dine_in',table_id:table.id,items});
  assert.deepEqual([bill.type,bill.payment_status,bill.discount,bill.total],['dine_in','unpaid',20,88]); // the shelf offer, then 10% service
  const till = await owner('POST','/api/orders',{items,pay:{method:'cash'}});
  assert.deepEqual([till.type,till.total],['takeaway',80]); // the counter has no service charge
  await save({tables_on:'0',waiters_on:'0'},409);
  await save({business_type:'cafe'},409);
  assert.equal((await owner('GET','/api/me')).settings.tables_on,'1');
  await owner('POST','/api/orders/'+bill.id+'/pay',{method:'cash'});
  const off = await save({tables_on:'0',waiters_on:'0'});
  assert.deepEqual([off.tables_on,off.waiters_on,off.service_charge],['0','0','0']);
  await owner('POST','/api/orders',{table_id:table.id,items},400);
  const back = await save({business_type:'cafe'});
  assert.deepEqual([back.tables_on,back.service_charge],['0','5']);
});

test('a product that already has several barcodes keeps them, with one stock', async t => {
  const { owner } = await cafe(t);
  await owner('PUT','/api/settings',{business_type:'supermarket'});
  const get = async id => (await owner('GET','/api/menu?all=1')).items.find(i=>i.id===id);
  const codes = async id => { const i = await get(id); return [i.barcode,...i.more_barcodes]; };
  const {id} = await owner('POST','/api/items',{name:'Chips',barcode:'1001',more_barcodes:['1002',' ','1001','1002'],price:10,unit_cost:5,opening_qty:20});
  assert.deepEqual(await codes(id),['1001','1002']); // blanks and repeats dropped
  await owner('PUT','/api/items/'+id,{more_barcodes:['1002','1003']});
  await owner('PUT','/api/items/'+id,{price:12}); // left out = kept
  assert.deepEqual(await codes(id),['1001','1002','1003']);
  assert.equal((await get(id)).barcode_stock,20);
  await owner('PUT','/api/items/'+id,{more_barcodes:['bad code']},400);
  await owner('PUT','/api/items/'+id,{more_barcodes:Array.from({length:21},(_,n)=>'20'+n+'0')},400);
  const copy = await owner('POST','/api/items/'+id+'/duplicate',{});
  assert.deepEqual((await get(copy.id)).more_barcodes,[]);
  await owner('PUT','/api/items/'+id,{barcode:'',more_barcodes:['1002','1003']});
  assert.deepEqual(await codes(id),['1002','1003']); // the next one becomes the main barcode
  const file = Buffer.from('Barcode,Name,Price,Cost,Stock\n1003,chips,10,5,1\n').toString('base64');
  await owner('POST','/api/items/import',{products:true,file},400); // already this product's barcode
});

test('staff price: one item, one stock, its own button and permission', async t => {
  const { owner, login } = await cafe(t);
  await owner('PUT','/api/settings',{business_type:'supermarket'});
  const { id } = await owner('POST','/api/items',{name:'7up',barcode:'7001',price:30,staff_price:20,unit_cost:14,opening_qty:10});
  const plain = await owner('POST','/api/items',{name:'Gum',barcode:'7002',price:5,unit_cost:2,opening_qty:10});
  const get = async i => (await owner('GET','/api/menu?all=1')).items.find(x=>x.id===i);
  assert.deepEqual([(await get(id)).staff_price,(await get(plain.id)).staff_price],[20,null]);
  await owner('PUT','/api/items/'+id,{price:30}); assert.equal((await get(id)).staff_price,20); // left out = kept
  await owner('PUT','/api/items/'+id,{staff_price:-1},400);
  const user = await owner('POST','/api/users',{name:'Mona',role:'cashier',pin:'2222'}), mona = await login(user.id,'2222');
  const items = [{item_id:id,qty:2},{item_id:plain.id,qty:1}], pay = {method:'cash'};
  assert.equal((await mona('POST','/api/orders',{items,pay})).total,65);
  const staff = [{...items[0],staff:true},{...items[1],staff:true}];
  const mix = await mona('POST','/api/orders',{items:[items[0],staff[0]],pay}); // two at the customer price, then two at the staff price
  assert.deepEqual([mix.total,mix.items.map(i=>i.staff)],[100,[0,1]]);
  await owner('POST',`/api/orders/${mix.id}/cancel`,{mode:'mistake'});
  const sale = await mona('POST','/api/orders',{items:staff,pay,expected_total:45});
  assert.deepEqual([sale.total,sale.staff_sale],[45,1]); // an item with no staff price keeps its own
  assert.equal((await get(id)).barcode_stock,6);
  assert.equal((await mona('PUT',`/api/orders/${sale.id}/items`,{items:[{item_id:id,qty:3,staff:true}],approver_id:1,approver_pin:'1234'})).total,60); // changed later: still at the staff price
  const today = new Date().toLocaleDateString('sv'), rep = (await owner('GET',`/api/reports/overview?from=${today}&to=${today}`)).current;
  assert.deepEqual([rep.staff_orders,rep.staff_sales],[1,60]);
  const roles = (await owner('GET','/api/permissions'));
  assert.ok(roles.abilities.some(a=>a.key==='staff_sale'));
  await owner('PUT','/api/permissions',{roles:{cashier:{staff_sale:false}}});
  await mona('POST','/api/orders',{items:staff,pay},403);
  const plainSale = await mona('POST','/api/orders',{items,pay}); await mona('PUT',`/api/orders/${plainSale.id}/items`,{items:staff,approver_id:1,approver_pin:'1234'},403); // nor by editing a sale
  await owner('PUT','/api/items/'+id,{staff_price:''}); assert.equal((await get(id)).staff_price,null);
});

test('what the staff took: in Reports, in Sales and on Telegram', async t => {
  const { owner, port } = await cafe(t, undefined, undefined, true);
  await owner('PUT','/api/settings',{business_type:'supermarket'});
  await owner('PUT','/api/whatsapp',{telegram_token:'123:FAKE',telegram_chat:'111',important:true,commands:false});
  await owner('POST','/api/shifts/open',{});
  const { id } = await owner('POST','/api/items',{name:'7up',barcode:'7001',price:30,staff_price:20,unit_cost:14,opening_qty:20});
  const alerts = async n => { for (let i=0;;i++) { const l = (await (await fetch(`http://127.0.0.1:${port+10000}/calls`)).json()).calls.map(c=>c.body.text||'').filter(x=>x.includes('👤')); if (l.length>=n || i>40) return l; await delay(100); } };
  const line = (qty,staff) => ({item_id:id,qty,...(staff?{staff:true}:{})}), pay = {method:'cash'};
  const sale = await owner('POST','/api/orders',{items:[line(1),line(2,true)],pay}); // the customer's one is not the staff's
  let told = await alerts(1);
  assert.equal(told.length,1); assert.match(told[0],/2× 7up/); assert.doesNotMatch(told[0],/1× 7up/);
  await owner('PUT',`/api/orders/${sale.id}/items`,{items:[line(1),line(5,true)]});
  told = await alerts(2);
  assert.match(told[1],/3× 7up/); // only what was added
  await owner('PUT',`/api/orders/${sale.id}/items`,{items:[line(1),line(4,true)]});
  await owner('POST','/api/orders',{items:[line(1)],pay});
  await delay(400); assert.equal((await alerts(2)).length,2);
  await owner('PUT','/api/items/'+id,{price:50}); // a later price does not change what is already reported
  const day = new Date().toLocaleDateString('sv'), q = `from=${day}&to=${day}`, want = [{name:'7up',qty:4,paid:80,list:120,less:40}];
  assert.deepEqual((await owner('GET','/api/reports/overview?'+q)).staff_items,want);
  assert.deepEqual((await owner('GET','/api/orders/summary?scope=range&'+q)).staff_items,want);
  assert.deepEqual((await owner('GET','/api/reports/details?'+q)).staff_lines.map(l=>[l.name,l.qty,l.paid]),[['7up',4,80]]);
  await owner('POST',`/api/orders/${sale.id}/cancel`,{mode:'mistake'});
  assert.deepEqual((await owner('GET','/api/reports/overview?'+q)).staff_items,[]);
});

test('tabs can be switched off; what is owed can still be paid', async t => {
  const { owner } = await cafe(t);
  await owner('POST','/api/shifts/open',{});
  const item = await owner('POST','/api/items',{name:'Tea',price:20}), acc = await owner('POST','/api/accounts',{name:'Sara'});
  const tab = {items:[{item_id:item.id,qty:1}],account_id:acc.id};
  await owner('POST','/api/orders',tab); // on by default
  const table = async () => { const x = (await owner('GET','/api/tables'))[0] || await owner('POST','/api/tables',{name:'T1'}); return x.id; };
  await owner('PUT','/api/settings',{tables_on:'1'});
  const off = await owner('PUT','/api/settings',{tabs_on:'0'});
  assert.deepEqual([off.tabs_on,off.tabs_owing],['0',true]);
  await owner('POST','/api/orders',tab,400);
  const tid = await table();
  await owner('POST','/api/orders',{items:tab.items,table_id:tid});
  await owner('POST',`/api/tables/${tid}/pay`,{method:'tab',tab_name:'Ali'},400);
  await owner('POST',`/api/tables/${tid}/pay`,{method:'cash'});
  const open = (await owner('GET','/api/accounts/'+acc.id)).open;
  await owner('POST',`/api/accounts/${acc.id}/settle`,{order_ids:open.map(o=>o.id),method:'cash'});
  assert.equal((await owner('GET','/api/me')).settings.tabs_owing,false);
  await owner('PUT','/api/settings',{tabs_on:'1'});
  await owner('POST','/api/orders',tab);
});

test('returns: shop items go back on the shelf, made drinks are waste, and some of a sale can come back', async t => {
  const { owner } = await cafe(t);
  await owner('PUT','/api/settings',{business_type:'supermarket'});
  await owner('POST','/api/shifts/open',{});
  const can = await owner('POST','/api/items',{name:'Can',barcode:'8001',price:30,unit_cost:14,opening_qty:10,expiry:'2099-01-01'});
  const milk = await owner('POST','/api/ingredients',{name:'Milk',unit:'ml',cost:0.1,stock:1000});
  const latte = await owner('POST','/api/items',{name:'Latte',price:50});
  await owner('PUT',`/api/items/${latte.id}/recipe`,{mode:'recipe',lines:[{ingredient_id:milk.id,qty:100}]});
  const stock = async () => { const g=await owner('GET','/api/ingredients'); return [g.find(x=>x.product_id===can.id).stock,g.find(x=>x.id===milk.id).stock]; };
  const start = await stock(), items = [{item_id:can.id,qty:3},{item_id:latte.id,qty:1}];
  const sell = () => owner('POST','/api/orders',{items,pay:{method:'cash'}});
  const log = async id => (await owner('GET','/api/orders/'+id)).items;
  const a = await sell();
  assert.deepEqual(a.items.map(i=>!!i.packet),[true,false]);
  const [c1,l1] = a.items, sold = await stock();
  assert.deepEqual(sold,[start[0]-3,start[1]-100]);
  // one can of three: the money is shown first and nothing is saved
  const one = {mode:'return',lines:[{id:c1.id,qty:1},{id:l1.id,qty:0}],shelf:[c1.id]};
  assert.deepEqual(await owner('POST',`/api/orders/${a.id}/cancel`,{...one,preview:true}),{amount:30});
  assert.deepEqual([(await stock())[0],(await owner('GET','/api/orders/'+a.id)).paid_total],[sold[0],140]);
  const part = await owner('POST',`/api/orders/${a.id}/cancel`,one);
  assert.deepEqual([part.returned,part.paid_total,part.payment_status,part.items.map(i=>i.qty)],[30,110,'paid',[2,1]]);
  assert.deepEqual(await stock(),[sold[0]+1,sold[1]]);
  for (const lines of [[{id:c1.id,qty:3}],[{id:c1.id,qty:-1}],[{id:999999,qty:1}],[{id:c1.id,qty:0},{id:l1.id,qty:0}]]) await owner('POST',`/api/orders/${a.id}/cancel`,{mode:'return',lines},400);
  // a damaged can: money back, but the stock stays down
  const bad = await owner('POST',`/api/orders/${a.id}/cancel`,{mode:'return',lines:[{id:c1.id,qty:1}],shelf:[]});
  assert.deepEqual([bad.returned,(await stock())[0]],[30,sold[0]+1]);
  // the rest of it: the can to the shelf, the latte is waste
  const all = await owner('POST',`/api/orders/${a.id}/cancel`,{mode:'return',lines:[{id:c1.id,qty:1},{id:l1.id,qty:1}],shelf:[c1.id]});
  assert.equal(all.payment_status,'refunded');
  assert.deepEqual(await stock(),[start[0]-1,sold[1]]);
  const today = new Date().toLocaleDateString('sv'), r = await owner('GET',`/api/reports/overview?from=${today}&to=${today}`);
  assert.equal(r.wasteBy.find(w=>w.c==='return').cost,24); // one can (14) and the milk of one latte (10)
  // profit of what is left of a sale counts only what the customer kept
  const b = await sell();
  await owner('POST',`/api/orders/${b.id}/cancel`,{mode:'return',lines:[{id:b.items[0].id,qty:2}],shelf:[b.items[0].id]});
  const now = (await owner('GET',`/api/reports/overview?from=${today}&to=${today}`)).current;
  assert.deepEqual([now.sales,now.cogs],[80,24]);
  // an older shift: only the whole order
  const s = (await owner('GET','/api/shifts/current')).shift;
  await owner('POST',`/api/shifts/${s.id}/close`,{counted_cash:80});
  await owner('POST','/api/shifts/open',{});
  await owner('POST',`/api/orders/${b.id}/cancel`,{mode:'return',lines:[{id:b.items[0].id,qty:0},{id:b.items[1].id,qty:1}]},400);
  const before = await stock();
  await owner('POST',`/api/orders/${b.id}/cancel`,{mode:'return',shelf:[b.items[0].id]});
  assert.deepEqual(await stock(),[before[0]+1,before[1]]);
});

test('saved hybrid shop types keep food service when upgraded', async t => {
  for (const [legacy,kind,barcode] of [['market','cafe','1'],['both','restaurant','0']]) {
    const {owner} = await cafe(t, 'both', legacy);
    const {settings:s} = await owner('GET','/api/me');
    assert.deepEqual([s.business_type,s.barcode_sales,s.tables_on],[kind,barcode,'1']);
  }
});

test('cartons, dated batches, automatic offers, reports, product import', async t=>{
  const {owner}=await cafe(t);
  await owner('PUT','/api/settings',{business_type:'supermarket',block_when_out:'1',scale_prefix:'22'});
  await owner('POST','/api/shifts/open',{});
  const add=body=>owner('POST','/api/items',{price:10,unit_cost:3,opening_qty:50,...body});
  const item=await add({barcode:'10001',name:'Juice',expiry:'2030-01-01',sizes:[{name:'Piece',price:10},{name:'Carton',price:200,factor:24}]});
  const g=(await owner('GET','/api/ingredients')).find(g=>g.product_id===item.id);
  await owner('POST','/api/purchases',{supplier:'Fruit',on_account:true,lines:[{ingredient_id:g.id,purchase_qty:1,size:24,total_cost:72,expiry:'2029-12-20'}]});
  const lots=()=>owner('GET','/api/inventory/expiry');
  const sale=(it,qty,size='',status=200)=>owner('POST','/api/orders',{items:[{item_id:it.id,qty,size}],pay:{method:'cash'}},status);
  const order=await sale(item,2,'Carton');
  assert.equal(order.total,400);
  assert.deepEqual((await lots()).map(l=>l.remaining),[26]);
  await sale(item,2,'Carton',400);
  await owner('POST','/api/orders/'+order.id+'/cancel',{mode:'mistake',reason:'test'});
  assert.deepEqual((await lots()).map(l=>l.remaining),[24,50]);
  const single=await add({barcode:'10001',name:'Small juice',sizes:[{name:'Small',price:4}]});
  assert.equal((await sale(single,1,'Small')).total,4);
  const plain=await add({barcode:'01234',name:'Tea'});
  const rules=d=>owner('PUT','/api/items/'+plain.id+'/market-rule',d);
  await rules({min:6,wholesale:7,kind:'free',group:2});
  assert.equal((await sale(plain,3)).total,20);
  assert.equal((await sale(plain,7)).total,49);
  await rules({kind:'bundle',group:3,value:23});
  assert.equal((await sale(plain,4)).total,33);
  await rules({kind:'percent',value:15,until:'2020-01-01'});
  assert.equal((await sale(plain,2)).total,20);
  await rules({kind:'percent',value:15});
  assert.equal((await sale(plain,2)).total,17);
  const imp={file:Buffer.from('Barcode,Name,Price,Cost,Stock,Expiry\n000001,Orange,10,5,3,2030-01-01\n000001,Apple,12,6,4,').toString('base64'),products:true};
  assert.equal((await owner('POST','/api/items/import',imp)).count,2);
  await owner('POST','/api/items/import',{...imp,apply:true});
  await owner('POST','/api/items/import',{...imp,apply:true},400);
  assert.equal((await owner('GET','/api/menu')).items.filter(i=>i.barcode==='000001').length,2);
  const stockBefore=(await owner('GET','/api/menu')).items.find(i=>i.id===plain.id).barcode_stock;
  await owner('POST','/api/orders',{items:[{item_id:plain.id,qty:1}],pay:{method:'cash'},expected_total:100},409);
  assert.equal((await owner('GET','/api/menu')).items.find(i=>i.id===plain.id).barcode_stock,stockBefore);
  await owner('POST','/api/inventory/count',{category:'counting',lines:[{ingredient_id:g.id,counted:1,expected:1}]},409);
  for(let n=0;n<3;n++)await owner('POST','/api/market-event',{action:'clear',detail:'test'});
  const rep=await owner('GET','/api/reports/market');
  assert.equal(rep.review.find(r=>r.action==='clear').n,3);
  assert.ok(rep.events.length&&rep.profit.length&&rep.value>0);
  assert.equal(rep.suppliers[0].owed,72);
});

for (const mode of ['all','key','off']) test('barcode stock goes negative and restocks under '+mode+' ingredient tracking', async t=>{
  const {owner}=await cafe(t);
  await owner('PUT','/api/settings',{business_type:'supermarket',block_when_out:'0'});
  const {id}=await owner('POST','/api/items',{name:'Milk',barcode:'009001',price:10,opening_qty:0,unit_cost:5});
  const raw=await owner('POST','/api/ingredients',{name:'Flour',unit:'g',stock:0,cost:1});
  await owner('PUT','/api/inventory/tracking',{mode,...(mode==='key'?{key_ids:[raw.id]}:{})});
  const item=async()=>(await owner('GET','/api/menu')).items.find(i=>i.id===id);
  assert.equal((await item()).barcode_untracked,0);
  await owner('POST','/api/shifts/open',{});
  const sale={items:[{item_id:id,qty:1}],pay:{method:'cash'}};
  await owner('POST','/api/orders',sale);
  assert.equal((await item()).barcode_stock,-1);
  await owner('PUT','/api/settings',{block_when_out:'1'});
  await owner('POST','/api/orders',sale,400);
  const g=(await owner('GET','/api/ingredients')).find(i=>i.product_id===id);
  assert.equal(g.stocked,true);
  await owner('POST','/api/purchases',{lines:[{ingredient_id:g.id,expected_product:id,purchase_unit:'Piece',purchase_qty:10,size:1,total_cost:50}]});
  assert.equal((await item()).barcode_stock,9);
});

test('bakery has separate weight and scanning preferences and keeps table service',async t=>{
  const {owner}=await cafe(t,'cafe');
  const save=patch=>owner('PUT','/api/settings',patch);
  await save({business_type:'cafe',barcode_sales:'0',weight_sales:'0',tables_on:'1'});
  const bakery=await save({business_type:'bakery'});
  assert.equal(bakery.business_type,'bakery');
  assert.equal(bakery.tables_on,'1');
  assert.equal(bakery.barcode_sales,'1');
  assert.equal(bakery.weight_sales,'1');
  const bread=await owner('POST','/api/items',{name:'Bread',price:40,by_weight:1});
  assert.ok(bread.id);
  await save({weight_sales:'0'});
  const back=await save({business_type:'cafe'});
  assert.equal(back.barcode_sales,'0');
  assert.equal(back.weight_sales,'0');
  assert.equal((await save({business_type:'bakery'})).weight_sales,'0');
});
