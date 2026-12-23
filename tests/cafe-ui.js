'use strict';
// Run with electron tests/cafe-ui.js. All writes stay in a disposable test profile.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  net = require('node:net');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-settings-'));
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
app.setPath('userData', temp);
app.disableHardwareAcceleration();
let child;
const checkPosOptions = require('./fixtures/pos-options');

async function test() {
  const server = net.createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  const url = 'http://127.0.0.1:' + port;
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    LOCALAPPDATA: temp,
    APPDATA: temp,
    KUR_DATA: temp,
    PORT: String(port),
    KUR_LAN: '',
    KUR_PLAIN: '1', // the shared till screens; the lounge's own are in tests/lounge.js
    KUR_REMOTE_LINK: '',
  };
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let n = 0; n < 100; n++) {
    if (child.exitCode !== null) throw Error('Test server exited');
    if (
      await fetch(url + '/api/login-info')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await delay(100);
  }
  const win = new BrowserWindow({
    show: false,
    width: 1340,
    height: 880,
    webPreferences: { backgroundThrottling: false },
  });
  const run = (s) => win.webContents.executeJavaScript(s);
  async function wait(s) {
    for (let n = 0; n < 80; n++) {
      if (await run(s)) return;
      await delay(80);
    }
    throw Error(s + ' ' + (await run('document.body.innerText.slice(-300)')));
  }
  const audit = async (selector) => {
    if (!process.env.CRFT_AXE) return;
    await run(fs.readFileSync(process.env.CRFT_AXE, 'utf8'));
    const issues = await run(
      `axe.run(${JSON.stringify(selector)},{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}}).then(r=>r.violations.map(v=>[v.id,v.nodes.slice(0,3).map(n=>n.target)]))`
    );
    console.log(selector, JSON.stringify(issues));
  };
  const shot = async (name) => {
    if (!process.env.CRFT_SCREENSHOTS) return;
    await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    await delay(550);
    fs.writeFileSync(
      path.join(process.env.CRFT_SCREENSHOTS, name + '.png'),
      (await win.webContents.capturePage()).toPNG()
    );
  };

  win.webContents.on('console-message', (_event, d) => {
    if (d.level === 'error') console.error(d.message, d.lineNumber);
  });
  await win.loadURL(url);
  await run(`(async()=>{
    const r=await api('/api/login','POST',{user_id:1,pin:'1234'});
    sessionStorage.setItem('kurToken',r.token);state.token=r.token;
    await api('/api/settings','PUT',{currency:'EGP',language:'en',auto_print:'0',counter_type:'dine_in'});
    await api('/api/shifts/open','POST',{});
    await api('/api/ingredients','POST',{name:'Cup',unit:'pcs',stock:25,cost:3});
    await api('/api/items','POST',{name:'Latte',price:50});
    await api('/api/ingredients','POST',{name:'Roast beans',unit:'g',stock:0,cost:0});
    await api('/api/purchases','POST',{supplier:'Roastery',lines:[{ingredient_id:2,purchase_unit:'Bag',purchase_qty:5,size:2000,total_cost:1400}]});
    await api('/api/items/1/recipe','PUT',{mode:'recipe',lines:[{ingredient_id:2,qty:10}]});
    await api('/api/users','POST',{name:'Ahmed',role:'waiter',pin:'2222'});
  })()`);
  await win.loadURL(url + '/?test=en#settings');
  const click = async (sel) => {
    await wait(`document.querySelector(${JSON.stringify(sel)})?.getClientRects().length>0`);
    await run(`document.querySelector(${JSON.stringify(sel)}).click()`);
    await delay(100);
  };
  const fill = (key, v) =>
    run(
      `(()=>{const i=document.querySelector('#modal-root .overlay:last-child [name="${key}"]');i.value=${JSON.stringify(v)};i.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
  const close = () => run("document.querySelectorAll('.overlay').forEach(o=>o._close())");
  await wait("!!document.querySelector('#svc-card')");
  await close();
  await click('[data-stab=receipts]');
  assert.equal(await run("$('[name=ask_receipt]').checked"), false);
  await click('[name=ask_receipt]');
  await wait("state.settings.ask_receipt==='1'");
  assert.equal(await run('state.settings.auto_print'), '0');
  await audit('#receipt-preferences');
  await click('.cp-back');
  await click('[data-stab=sales]');
  assert.equal(await run("$('[name=ask_customer_info]').checked"), false);
  await click('[name=ask_customer_info]');
  await wait("state.settings.ask_customer_info==='1'");
  await audit('#customer-settings');
  await run("api('/api/customers','POST',{name:'Mona',phone:'01012345678'})");
  await run("go('customers')");
  await click('.profile-open');
  await wait("!!$('#customer-profile .profile-stats')");
  assert.ok(await run("$('#customer-profile').innerText.includes('Mona') && !$('.profile-sale')"));
  await close();
  await run("go('pos')");
  await click('#pos-items .tile');
  await click('#c-pay');
  await wait("!!$('#contact-phone')");
  await shot('customer-prompt');
  await audit('#customer-contact');
  await click('#contact-next');
  assert.ok(await run("!!$('#contact-phone') && !$('#confirm')"));
  const typeContact = (field, value) =>
    run(
      `(()=>{const input=$('#contact-${field}'); input.focus(); input.value=${JSON.stringify(value)}; input.dispatchEvent(new Event('input'));})()`
    );
  const contactKey = (key) =>
    run(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}))`
    );
  await typeContact('name', 'mo');
  await wait("!!$('#contact-options [role=option]')");
  await contactKey('Escape');
  assert.ok(await run("$('#contact-options').hidden && !$('#contact-phone').value"));
  await contactKey('ArrowDown');
  await wait("!!$('#contact-options [role=option]')");
  await contactKey('ArrowDown');
  await shot('customer-suggestions');
  await audit('#customer-contact');
  await contactKey('Enter');
  assert.ok(await run("$('#contact-phone').value==='01012345678' && $('#contact-name').value==='Mona'"));
  await typeContact('phone', '٠١٠١');
  await click('#contact-options [role=option]');
  assert.ok(await run("$('#contact-phone').value==='01012345678' && $('#contact-name').value==='Mona'"));
  await click('#contact-declined');
  assert.ok(
    await run("$('#contact-name').disabled && !$('#contact-name').value && !$('#contact-phone').value")
  );
  await click('#contact-next');
  await wait("!!$('#confirm')");
  await close();
  assert.equal(await run("api('/api/customers').then(r=>r.length)"), 1);
  await run("posReset(); go('settings')");
  await wait("!!$('#svc-card')");
  await click('[data-stab=sales]');
  await click('[name=ask_customer_info]');
  await wait("state.settings.ask_customer_info==='0'");
  assert.equal(await run("document.querySelectorAll('.cafe-options input:checked').length"), 0);
  assert.equal(await run("!!document.querySelector('[name=kitchen_cancel_on]')"), false);
  for (const k of ['captains', 'offers']) {
    await click('[name=' + k + '_on]');
    await wait('state.settings.' + k + "_on==='1'");
  }
  await shot('service-settings');
  await audit('.cafe-options');
  await click('[data-cafe=captains_on]');
  await wait("!!document.querySelector('[name=rate]')");
  await click('[name=required]');
  await click('[data-cafe=submit]');
  await wait("state.settings.captain_required==='1'");
  await click('.cp-back');
  await run("go('inventory')");
  await wait("!!document.querySelector('.stock-actions > #a-count')");
  assert.equal(await run("!!document.querySelector('#a-portions')"), false);
  await run("go('settings')");
  await wait("!!document.querySelector('#svc-card')");
  await click('[data-stab=stock]');
  for (const k of ['variance', 'packaging']) {
    await click('[name=' + k + '_on]');
    await wait('state.settings.' + k + "_on==='1'");
  }
  await click('.cp-back');
  await run(
    `(()=>{const q=document.querySelector('.cp-search input'); q.value='delivery areas'; q.dispatchEvent(new Event('input'));})()`
  );
  assert.equal(await run("document.querySelectorAll('[data-stab]').length"), 1);
  await click('[data-stab=delivery]');
  await click('[data-cafe=add-area]');
  await fill('zone', 'Area');
  await fill('fee', '15');
  await click('[data-cafe=submit]');
  await wait("document.querySelector('#delivery-areas tbody')?.innerText.includes('Area')");
  await click('[data-cafe=edit-0]');
  await fill('fee', '10');
  await click('[data-cafe=submit]');
  await wait("document.querySelector('#delivery-areas tbody')?.innerText.includes('10.00')");
  await click('[data-cafe=add-area]');
  await fill('zone', 'Other');
  await click('[data-cafe=submit]');
  await click('[data-cafe=remove-1]');
  await click('#cb-ok');
  await wait("document.querySelectorAll('#delivery-areas tbody tr').length===1");
  await click('[name=own_delivery_on]');
  await wait('state.settings.delivery_zones?.length===1');
  await click('[name=delivery_zones_only]');
  await wait("state.settings.delivery_zones_only==='1'");
  await click('[data-setting-link=tax]');
  await wait("document.querySelector('.pm-editor')?.getClientRects().length>0");
  await run("go('menu')");
  await click('#mn-offers');
  await click('[data-cafe=add]');
  await audit('.cafe-form');
  await fill('name', 'Friday');
  await fill('value', '20');
  await click('[name=item]');
  await click('[data-cafe=submit]');
  await wait('state.menu.offers.length===1');
  await close();
  await click('#mn-body [data-i]');
  await click('#mn-pack');
  await click('[data-cafe=add]');
  await fill('ing', '1');
  await fill('price', '55');
  await click('[data-cafe=submit]');
  await wait('state.menu.items.some(v=>v.takeaway_price===55)');
  await close();
  await run("go('pos')");
  await click('.tile');
  await click('[data-pack]');
  assert.equal(await run('cartTotals().total'), 44);
  await shot('service-cart');
  await audit('#c-ch');
  await run("document.querySelector('[name=captain]').focus()");
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
  await wait('!!pos.captain');

  await run("api('/api/settings','PUT',{ask_customer_info:'1'}).then(s=>{state.settings=s;})");
  await click('[data-kind=delivery]');
  await audit('.cafe-form');
  assert.ok(await run("$('#delivery-fill').disabled"));
  await fill('phone', '01012345678');
  await click('#delivery-fill');
  await wait("$('.delivery-contact [name=name]').value==='Mona'");
  assert.equal(await run("$('.delivery-contact [name=address]').value"), '');
  await fill('phone', '01188888888');
  await click('#delivery-fill');
  await wait("$('#saved-addresses').textContent.includes('No saved details')");
  assert.equal(await run("$('.delivery-contact [name=name]').value"), '');
  await run("$('.delivery-contact [name=name]').focus()");
  await fill('name', 'Mon');
  await click('#delivery-options [role=option]');
  assert.equal(await run("$('.delivery-contact [name=phone]').value"), '01012345678');
  await click('[name=delivery_only]');
  await fill('name', 'Amal');
  await fill('address', 'Main street');
  assert.equal(await run("!!document.querySelector('[name=driver]')"), false);
  const selectedMethod = "document.querySelector('[name=delivery_method]:checked')?.value";
  const timing = "document.querySelector('[name=delivery_timing]:checked')?.value";
  assert.equal(await run(timing), undefined);
  assert.equal(await run("document.querySelectorAll('[name=delivery_method]').length"), 1);
  await click('[name=delivery_timing][value=now]');
  await click('[data-cafe=add-method]');
  await click('[data-cafe=method-0]');
  await click('.overlay:last-child [data-cafe=submit]');
  await wait(selectedMethod + "==='card'");
  await run("api('/api/settings','PUT',{payment_method:{add:'InstaPay'}})");
  await wait("!!document.querySelector('#delivery-methods input[value=instapay]')");
  assert.equal(await run(selectedMethod), 'card');
  await click('[data-cafe=add-method]');
  await fill('new_method', 'Wallet & Pay');
  await click('.overlay:last-child [data-cafe=submit]');
  await wait(selectedMethod + "?.startsWith('pm_')");
  assert.equal(await run(timing), 'now');
  assert.deepEqual(
    await run("Array.from(document.querySelectorAll('[name=delivery_method]'),i=>i.value)"),
    await run('paymentChoices(false).map(([id])=>id)')
  );
  await shot('service-delivery-methods');
  assert.equal(await run("document.querySelector('.cafe-form [name=address]').value"), 'Main street');
  await run(
    "document.querySelector('[name=zone]').value='Area';document.querySelector('[name=zone]').dispatchEvent(new Event('change'))"
  );
  await click('[data-cafe=submit]');
  assert.ok(
    await run("document.querySelector('.delivery-payment-label').innerText.includes('Wallet & Pay')")
  );
  assert.ok(await run("cafeUI.direct() && !document.querySelector('#c-ch, #c-table')"));
  await shot('service-delivery-locked');
  await click('#c-clear');
  await click('.overlay:last-child .modal-f [data-close]');
  assert.ok(await run("cafeUI.direct() && pos.cart.length && pos.delivery.name==='Amal'"));
  await click('[data-cafe=address]');
  assert.equal(await run(selectedMethod), await run('pos.delivery.method'));
  await click('#delivery-methods input[value=instapay]');
  await click('[data-cafe=submit]');
  assert.ok(await run("document.querySelector('.delivery-payment-label').innerText.includes('InstaPay')"));
  await click('[data-cafe=address]');
  await click('[name=delivery_timing][value=later]');
  assert.equal(await run(selectedMethod), undefined);
  await shot('service-delivery-later');
  await click('[data-cafe=submit]');
  assert.equal(await run('cartTotals().total'), 65);
  await click('#c-pay');
  await wait('!pos.cart.length');
  await wait("!!$('#no-receipt')");
  await click('#no-receipt');
  assert.equal(await run("api('/api/customers').then(r=>r.length)"), 1);
  await run("api('/api/settings','PUT',{ask_customer_info:'0'}).then(s=>{state.settings=s;})");
  await wait("document.querySelector('#pos-collect:not([hidden])')?.textContent.includes('(1)')");
  assert.equal(await run("api('/api/shifts/current').then(c=>c.shift.expected_now)"), 0);
  await click('[data-kind=delivery]');
  await fill('phone', '٠١٠١٢٣٤٥٦٧٨');
  await wait("!!document.querySelector('[data-saved]')");
  assert.equal(await run("$('.delivery-contact [name=address]').value"), '');
  await shot('service-delivery-saved');
  await click('#delivery-fill');
  await wait("$('.delivery-contact [name=address]').value==='Main street'");
  await shot('service-delivery-filled');
  assert.equal(await run(timing), undefined);
  await fill('phone', '01188888888');
  assert.equal(await run("$('.delivery-contact [name=address]').value"), '');
  await fill('phone', '+20 101 234 5678');
  await click('#delivery-fill');
  await wait("$('.delivery-contact [name=address]').value==='Main street'");
  await fill('phone', '01012345678');
  await click('[data-saved]');
  assert.deepEqual(
    await run(
      "['phone','name','zone','fee','address'].map(k=>val(document.querySelector('.delivery-layout'),k))"
    ),
    ['01012345678', 'Amal', 'Area', '10', 'Main street']
  );
  await click('[data-cafe=submit]');
  assert.ok(await run("!!document.querySelector('.delivery-layout') && !pos.delivery"));
  await click('[name=delivery_timing][value=later]');
  await click('[data-cafe=submit]');
  assert.ok(await run("cafeUI.direct() && !pos.cart.length && !document.querySelector('#c-ch, #c-table')"));
  await click('#c-clear');
  await click('#cb-ok');
  await wait("!cafeUI.direct() && !pos.delivery && !!document.querySelector('[data-kind=delivery]')");
  assert.equal(await run("!!document.querySelector('[data-view=dispatch]')"), false);
  await click('[data-view=orders]');
  await click('#o-chan [data-c=delivery]');
  await click('#o-due');
  assert.ok(await run("document.querySelector('#o-period').getClientRects().length===0"));
  await click('#o-list .order-link');
  await shot('service-delivery');
  assert.ok(await run("!!document.querySelector('#m-pay')"));
  await close();
  await run("go('pos')");
  await click('#pos-items .tile');
  const savedCart = await run('JSON.stringify(pos.cart)');
  await click('#pos-collect');
  await shot('service-collect');
  await click('[data-collect]');
  assert.ok(await run("document.querySelector('.modal-b').innerText.includes('Amal')"));
  await click('#confirm');
  await wait("api('/api/shifts/current').then(c=>c.shift.expected_now===65)");
  await wait("document.querySelector('#pos-collect').hidden");
  assert.equal(await run('JSON.stringify(pos.cart)'), savedCart);
  await wait("!!$('#no-receipt')");
  await run(
    'window.kurDesktop = {print: async docs => { window.printed = docs.map(d=>d.title); return [{ok:true}]; }}; true'
  );
  await click('#pc');
  await wait("!$('#no-receipt')");
  assert.ok(await run("printed.length===1 && printed[0].startsWith('receipt-')"));
  await run('delete window.kurDesktop');
  await close();
  await click('#c-clear');

  await run("go('orders')");
  await click('#o-chan [data-c=delivery]');
  await wait("!!document.querySelector('#o-list [data-id]')");
  assert.ok(await run("document.querySelector('#o-list').innerText.includes('Own delivery')"));
  await run("go('inventory')");
  await wait("!!document.querySelector('#a-recv')");
  await shot('stock-toolbar');
  await audit('.stock-toolbar');
  const toolbarHeight = () => run("$('.stock-toolbar').offsetHeight");
  const compactHeight = await toolbarHeight();
  await run(`inv.cats = Array.from({length: 100}, (_, i) => ({ id: i+1, name: 'Stock category ' + (i+1) }));
    inv.cats[99].name = 'عبوات وأكواب للمشروبات الساخنة والباردة';
    drawStockRows()`);
  await click('#stk-picker');
  assert.equal(await toolbarHeight(), compactHeight);
  await wait("$$('#stk-cat-list button').length === 100");
  await run("$('#stk-cat-q').value='أكواب'; $('#stk-cat-q').dispatchEvent(new Event('input'))");
  assert.equal(await run("$$('#stk-cat-list button').length"), 1);
  await click('#stk-cat-list button');
  assert.equal(await run('inv.filter'), 'cat:100');
  assert.equal(await toolbarHeight(), compactHeight);
  await click('#stk-picker');
  await click('#stk-categories [data-f=all]');
  assert.equal(await run('inv.filter'), 'all');
  await run("inv.cats = [{id: 1, name: 'Coffee'}]; drawStockRows()");
  await wait("$('#stk-picker').hidden");
  await click('#stk-chips [data-f="cat:1"]');
  assert.equal(await run('inv.filter'), 'cat:1');
  await run('views.inventory.refresh()');
  await wait("inv.filter === 'all'");
  // Exercise a large restock list without changing the stock used by the sales reports.
  await run(`inv.ings.push(...Array.from({length: 300}, (_, i) => ({
    ...inv.ings[0], id: 100+i, name: 'Empty ' + i, stock: i ? 0 : -1
  })), {...inv.ings[0], id: 400, name: 'Running low', stock: 1, min_stock: 2},
    {...inv.ings[0], id: 401, name: 'Not tracked', stock: 0, stocked: false});
    drawStockTop(); drawStockRows()`);
  const stockRows = () => run("$$('#stk-rows [data-id]').length");
  assert.equal(await stockRows(), 3);
  assert.ok(await run("$('#stk-alerts').hidden"));
  await click('#stk-alert-toggle');
  assert.equal(await run("$('#stk-alerts').children.length"), 301);
  assert.ok(await run("$('#stk-alerts').scrollHeight > $('#stk-alerts').clientHeight"));
  await run("TAB_RENDER.stock($('#inv'), false)");
  assert.ok(await run("!$('#stk-alerts').hidden"));
  await shot('stock-restock');
  await click('#stk-alert-toggle');
  await click('[data-stock-view=out]');
  assert.equal(await stockRows(), 300);
  await run("$('#stk-q').value='Empty 234'; $('#stk-q').dispatchEvent(new Event('input'))");
  assert.equal(await stockRows(), 1);
  await run("$('#stk-q').value=''; $('#stk-q').dispatchEvent(new Event('input'))");
  await click('[data-stock-view=all]');
  assert.equal(await stockRows(), 304);
  await click('[data-stock-view=in]');
  await run('views.inventory.refresh()');
  assert.equal(await stockRows(), 2);
  assert.ok(await run("$('#stk-alert-toggle').hidden"));
  await click('#stk-rows [data-recv="2"]');
  await wait("!!document.querySelector('#p-go')");
  assert.equal(await run("$('#pl [data-f=item_q]').value"), 'Roast beans');
  await run(`for (const [field, value] of [['qty', 4], ['cost', 800]]) {
    const input = $('#pl [data-f=' + field + ']');
    input.value = value;
    input.dispatchEvent(new Event('input', {bubbles: true}));
  }`);
  assert.ok(await run("$('#pb-0').textContent.includes('200.00 per kg')"));
  assert.equal(await run("$('#p-source').value"), 'drawer');
  await shot('stock-receive');
  await audit('.modal');
  await click('#p-mode [data-m=later]');
  assert.ok(await run("$('#p-supplier').offsetWidth && !$('#p-source').offsetWidth"));
  assert.equal(await run("$('#p-total-label').textContent"), 'Total owed');
  await click('#p-mode [data-m=now]');
  assert.equal(await run("$('#p-total-label').textContent"), 'Total paid');
  assert.equal(await run("$('#ptot').textContent"), 'EGP 800.00');
  await close();
  await click('#a-waste');
  await wait("!!document.querySelector('#w-q')");
  await run("$('#w-q').value='roast'; $('#w-q').dispatchEvent(new Event('input'))");
  await click('#w-options [role=option]');
  await fill('qty', 0.5);
  await fill('qty_u', 1000);
  assert.equal(await run("$('#w-cost').textContent"), 'EGP 70.00');
  assert.equal(await run("$('#w-after').textContent"), '9.49 kg');
  await shot('stock-waste');
  await audit('.modal');
  await fill('qty', 12);
  assert.ok(await run("!$('#w-warning').hidden"));
  await fill('cat', 'other');
  await run("$('.waste-form [name=cat]').dispatchEvent(new Event('change'))");
  await click('#w-go');
  assert.ok(await run("$('#w-note').required && $('#w-go').isConnected"));
  await close();
  await click('[popovertarget=stk-more]');
  assert.equal(await run("document.querySelectorAll('#stk-more button').length"), 5);
  await shot('stock-more');
  await click('#a-categories');
  await wait("!!document.querySelector('#mc-list')");
  assert.ok(await run("!document.querySelector('.stock-menu:popover-open')"));
  await close();
  await click('[popovertarget=stk-counts]');
  await shot('stock-counts');
  await audit('.stock-toolbar');
  await click('#a-count');
  await wait("!!document.querySelector('#cnt-rows')");
  await close();
  await click('[popovertarget=stk-counts]');
  await click('#a-portions');
  await wait("!!document.querySelector('#portion-summary')");
  await shot('service-portion');
  await audit('.cafe-form');
  await run("document.querySelector('[data-row] input').value='25'");
  await click('[data-cafe=submit]');
  await click('#cb-ok');
  await wait("!document.querySelector('#portion-summary')");
  assert.equal(await run("api('/api/ingredients').then(g=>g[0].stock)"), 25);

  await close();
  await run(
    `(async()=>{await api('/api/orders','POST',{type:'takeaway',items:[{item_id:1,qty:2}],pay:{method:'cash'}})})()`
  );
  await run("go('reports')");
  await wait("!!$('.rp-main') && !$('#rp-csv').disabled");
  await click('[data-section=profit]');
  await wait("document.body.innerText.includes('Gross profit')");
  await click('[data-section=products]');
  await wait("!!document.querySelector('#rp-lines') && !document.querySelector('#rp-csv').disabled");
  await run(
    "$('#rp-product-search').value='xyz123';$('#rp-product-search').dispatchEvent(new Event('input'))"
  );
  assert.equal(await run("!!$('#rep-body > .card:first-child tbody tr')"), false);
  await run("$('#rp-product-search').value='';$('#rp-product-search').dispatchEvent(new Event('input'))");
  await click('[data-k=profit]');
  assert.ok(await run("!!$('#rep-body > .card:first-child tbody tr') && rep.sort==='profit'"));
  assert.ok(await run("document.querySelector('[data-panel=discounts]').innerText.includes('Friday')"));
  assert.ok(await run("document.querySelector('[data-panel=discounts]').innerText.includes('EGP 22.00')"));
  await audit('.sales-breakdown');
  await run("document.querySelector('.sales-breakdown').scrollIntoView()");
  await shot('service-reports');
  await click('#rp-lines');
  await wait("!!document.querySelector('.sales-drill tbody tr')");
  await run(
    "document.querySelector('.sales-drill select').value='offer';document.querySelector('.sales-drill select').dispatchEvent(new Event('change'))"
  );
  assert.equal(await run("document.querySelectorAll('.sales-drill tbody tr').length"), 1);
  await audit('.sales-drill');
  await shot('service-lines');
  await close();
  await click('[data-section=stock]');
  await click('[data-p=month]');
  await wait(
    "rep.preset==='month' && !document.querySelector('#rp-csv').disabled && !!document.querySelector('[data-panel=purchases]')"
  );
  await click('[data-panel=purchases] summary');
  await wait("!!document.querySelector('[data-stock-id]')");
  assert.ok(await run("document.querySelector('[data-stock-results]').innerText.includes('10 kg')"));
  const searchStock = (q) =>
    run(
      `(()=>{const field=document.querySelector('[data-stock-search]');field.value=${JSON.stringify(q)};field.dispatchEvent(new Event('input'));})()`
    );
  await searchStock('unmatched');
  assert.equal(await run("document.querySelectorAll('[data-stock-id]').length"), 0);
  await searchStock('Roastery');
  await run("document.querySelector('[data-panel=purchases]').scrollIntoView()");
  await audit('.sales-breakdown');
  await shot('service-stock-list');
  await click('[data-stock-id]');
  await wait("!!document.querySelector('.stock-detail tbody tr')");
  assert.ok(
    await run(
      "['Roastery','Latte','10 kg','140.00'].every(s=>document.querySelector('.stock-detail').innerText.includes(s))"
    )
  );
  await audit('.stock-detail');
  await shot('service-stock');
  await close();
  const workbook = await run(`(async()=>{
    const x=await api('/api/reports/export?format=json&details=1');
    return Array.from(new Uint8Array(await xlsxBlob(x.headers,x.rows,CafeReports.sheets(x.overview,x.lines)).arrayBuffer()));
  })()`);
  const file = Buffer.from(workbook);
  assert.ok(file.includes('xl/worksheets/sheet5.xml') && file.includes('Friday'));
  assert.ok(
    ['Stock items', 'Supplier receipts', 'Related sales', 'Roast beans', '<v>10000</v>'].every((v) =>
      file.includes(v)
    )
  );
  if (process.env.CRFT_SCREENSHOTS)
    fs.writeFileSync(path.join(process.env.CRFT_SCREENSHOTS, 'service-report.xlsx'), file);
  assert.ok(await run("CafeReports.draw(rep.data,true).includes('Friday')"));
  const html = await run('buildSalesReport(rep.data).then(x=>a4Html(x.inner))');
  assert.ok(html.includes('Friday') && html.includes('EGP 22.00'));
  assert.ok(html.includes('Roast beans') && html.includes('10 kg'));
  const preview = new BrowserWindow({ show: false, width: 790, height: 1110 });
  await preview.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  const pdf = await preview.webContents.printToPDF({ pageSize: 'A4', preferCSSPageSize: true });
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  if (process.env.CRFT_SCREENSHOTS)
    fs.writeFileSync(path.join(process.env.CRFT_SCREENSHOTS, 'service-report.pdf'), pdf);
  preview.destroy();

  await run("go('board')");
  await wait("!!document.querySelector('#b-cancellations')");
  await run(`(async()=>{const sale=await api('/api/orders','POST',{type:'takeaway',items:[{item_id:1,qty:1}],pay:{method:'cash'}});
    await api('/api/orders/'+sale.id+'/cancel','POST',{mode:'mistake',reason:'Test kitchen alert'});
    await views.board.refresh();})()`);
  await wait("!!document.querySelector('[data-ack]')");
  assert.ok(await run("document.querySelector('#b-cancellations').innerText.includes('Latte')"));
  await audit('#b-cancellations');
  await shot('service-cancel');
  await click('[data-ack]');
  await wait("!document.querySelector('[data-ack]')");

  await run("go('shift')");
  await click('#mv');
  await fill('type', 'out');
  await fill('cash_kind', 'safe');
  await fill('amount', '80');
  await fill('reason', 'Transfer after lunch');
  await click('#save');
  await wait("!document.querySelector('#modal-root .overlay')");
  await run("go('expenses')");
  await wait("!!document.querySelector('#x-list')");
  assert.ok(await run("document.querySelector('#x-list').innerText.includes('Transfer to safe')"));
  await click('#x-add');
  await fill('cat', 'Maintenance');
  await fill('amount', '130');
  await fill('note', 'Espresso machine service');
  await fill('method', 'drawer');
  await audit('.x-form');
  await click('[data-x-save]');
  await wait("document.querySelector('#x-list')?.innerText.includes('Espresso machine service')");
  await click('[data-x-action=new]');
  await fill('title', 'Shop rent');
  await fill('amount', '7500');
  await fill('due_day', '1');
  await click('[name=spread]');
  await audit('.x-form');
  await shot('service-expense-form');
  await click('[data-x-save]');
  await wait("!!document.querySelector('[data-x-action=pay]')");
  await shot('service-expense-bills');
  await click('[data-x-action=pay]');
  await fill('method', 'bank');
  await click('[data-x-save]');
  await wait("document.querySelector('#x-list')?.innerText.includes('Shop rent')");
  await run(
    `(async()=>{await api('/api/expenses/rules','POST',{title:'Internet',category:'Utilities',due_day:1,amount:480,starts:today().slice(0,7)});await views.expenses.refresh()})()`
  );
  await wait("!!document.querySelector('.x-reminder')");
  await run(`(async()=>{
    const staff=await api('/api/users','POST',{name:'Salma',role:'cashier',pin:'2458'});
    await api('/api/permissions','PUT',{roles:{cashier:{expenses:true}}});
    const user=await api('/api/login','POST',{user_id:staff.id,pin:'2458'});
    const result=await fetch('/api/expenses',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+user.token},body:JSON.stringify({category:'Transport',note:'Taxi',amount:20,method:'cash'})});
    if(!result.ok)throw Error('Cashier could not enter payment');
    await views.expenses.refresh();
  })()`);
  await wait("document.querySelector('#x-list')?.innerText.includes('Salma')");
  assert.ok(
    await run("document.querySelector('#x-list thead').innerText.toLowerCase().includes('recorded by')")
  );
  await audit('#x-page');
  await shot('service-expenses');
  assert.equal(await run('views.expenses.data.operating'), 7650);
  const filterBy = async (name) =>
    run(
      `(()=>{const s=document.querySelector('#x-staff');s.selectedIndex=${JSON.stringify(name)}?Array.from(s.options).findIndex(o=>o.textContent===${JSON.stringify(name)}):0;s.dispatchEvent(new Event('change'))})()`
    );
  await filterBy('Salma');
  assert.equal(await run("document.querySelectorAll('#x-list tbody tr').length"), 1);
  await click('#x-list .x-recorder');
  await wait("!!document.querySelector('.x-facts')");
  assert.ok(
    await run(
      "['Salma','Taxi','Recorded at'].every(v=>document.querySelector('.x-facts').innerText.includes(v))"
    )
  );
  await audit('.x-facts');
  await shot('service-who');
  await close();
  await filterBy('');
  await run(
    "document.querySelector('#x-filter').value='drawer';document.querySelector('#x-filter').dispatchEvent(new Event('change'))"
  );
  assert.ok(await run("!document.querySelector('#x-list').innerText.includes('Shop rent')"));
  await click('.x-tabs [data-tab=rules]');
  await wait("!!document.querySelector('[data-x-action=paused]')");
  await audit('#x-page');
  await shot('service-schedules');
  await run("go('reports')");
  await wait("!!$('.rp-main') && !$('#rp-csv').disabled");
  await click('[data-section=payments]');
  await wait("!!$('#rp-count')");
  await run("$('#rp-method').value='cash';$('#rp-method').dispatchEvent(new Event('change'))");
  await wait("rep.data?.method==='cash' && !$('#rp-csv').disabled");
  await click('#rp-export summary');
  await wait("$('#rp-print').getClientRects().length===1");
  await click('#rp-export summary');
  await click('[data-section=profit]');
  await wait("!!$('.pl') && !$('#rp-csv').disabled && !rep.method");
  assert.ok(await run('rep.data.current.monthly_share>0'));
  const expenseExport = await run(`(async()=>{
    const x=await api('/api/reports/export?from='+rep.from+'&to='+rep.to+'&format=json&details=1');
    const bytes=new Uint8Array(await xlsxBlob(x.headers,x.rows,CafeReports.sheets(x.overview,x.lines)).arrayBuffer());
    const html=(await buildSalesReport(rep.data)).inner;
    return {file:Array.from(bytes),verified:['Shop rent','Transfer to safe','Espresso machine service','Monthly expense allocation','Salma','Recorded by'].every(s=>html.includes(s))};
  })()`);
  assert.ok(expenseExport.verified);
  const expenseFile = Buffer.from(expenseExport.file);
  assert.ok(['Salma', 'Recorded by', 'Recorded at', 'Scheduled by'].every((v) => expenseFile.includes(v)));
  assert.ok(
    [
      'Monthly costs',
      'Payments and cash out',
      'Shop rent',
      'Transfer to safe',
      'Espresso machine service',
    ].every((s) => expenseFile.includes(s))
  );
  if (process.env.CRFT_SCREENSHOTS)
    fs.writeFileSync(path.join(process.env.CRFT_SCREENSHOTS, 'service-expenses.xlsx'), expenseFile);
  // Follow an allowance from Staff through POS, the customer receipt, Sales and Reports.
  const choose = async (selector, value) => {
    await run(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  };
  await run("go('staff')");
  await click('#s-drinks');
  await click('#drink-add');
  await choose('#rule-user', 'all');
  await choose('#rule-item', '1');
  await click('[form=drink-rule]');
  await wait("!!document.querySelector('#modal-root [data-edit]')");
  await close();
  await run("go('pos')");
  const cashBeforeDrink = await run("api('/api/shifts/current').then(c => c.shift.expected_now)");
  await click('#pos-drinks');
  const staffId = await run(
    "Array.from(document.querySelector('#drink-person').options).find(o=>o.text==='Salma').value"
  );
  await choose('#drink-person', staffId);
  await click('[name=drink]');
  await click('#drink-save');
  await wait("document.querySelector('.modal-b h2')?.textContent==='Salma'");
  const freeReceipt = await run("document.querySelector('.modal-b').innerText");
  assert.match(freeReceipt, /1 × Latte/);
  assert.match(freeReceipt, /EGP 0\.00/);
  await close();
  assert.equal(await run("api('/api/shifts/current').then(c => c.shift.expected_now)"), cashBeforeDrink);
  await run("go('orders')");
  await click('#o-chan [data-c=staff_drink]');
  await wait("document.querySelector('#o-list')?.innerText.includes('Salma')");
  const drinks = await run("api('/api/reports/overview').then(r=>r.staff_drink_items)");
  assert.ok(drinks.some((row) => row.employee === 'Salma' && row.drink === 'Latte' && row.qty === 1));
  console.log('PASS staff allowance, POS receipt, drawer, sales and per-person drink report');

  await run("go('dashboard')");
  await wait("!!$('.dash-stat')");
  await click('[data-jump=profit]');
  await wait("!!$('#check-goal')");
  await click('[data-scope=menu]');
  assert.ok(await run("$('#profit-check [data-scope=menu]').getAttribute('aria-pressed')==='true'"));
  await close();
  await click('[data-jump=costs]');
  await wait("!!$('.pl') && rep.section==='profit' && rep.preset==='today'");
  console.log('PASS owner dashboard, profit check and customer profile');

  await checkPosOptions({ run, click, fill, shot }, 'en');
  await run("api('/api/settings','PUT',{language:'ar',ask_receipt:'0'}).then(()=>true)");
  win.setSize(840, 760);
  await win.loadURL(url + '/?test=ar#settings');
  await wait("!!document.querySelector('#svc-card')");
  await close();
  await click('[data-stab=sales]');
  await shot('service-arabic');
  await audit('.cafe-options');
  assert.equal(await run("document.querySelectorAll('.cafe-options input:checked').length"), 4);
  await click('.cp-back');
  await click('[data-stab=delivery]');
  await wait("document.querySelector('#delivery-areas tbody')?.innerText.includes('Area')");
  assert.equal(await run("document.querySelector('[name=delivery_zones_only]').checked"), true);
  await run("go('reports')");
  await click('[data-section=products]');
  await wait("!!document.querySelector('#rp-lines') && !document.querySelector('#rp-csv').disabled");
  await audit('.sales-breakdown');
  await run("document.querySelector('.sales-breakdown').scrollIntoView()");
  await shot('service-report-ar');
  await click('[data-section=stock]');
  await click('[data-panel=purchases] summary');
  await click('[data-stock-id]');
  await audit('.stock-detail');
  await shot('service-stock-ar');
  await close();
  await run("go('inventory')");
  await click('[popovertarget=stk-counts]');
  assert.ok(await run("document.querySelector('#a-portions small').textContent.includes('الربح')"));
  await shot('stock-counts-ar');
  await audit('.stock-toolbar');
  await click('#a-waste');
  await wait("!!document.querySelector('#w-q')");
  assert.equal(await run("$('.waste-fields label span').textContent"), 'السبب');
  assert.equal(await run("$('.waste-fields [name=cat] option:checked').textContent"), 'انسكب');
  await shot('stock-waste-ar');
  await close();
  await run("go('expenses')");
  await wait("!!document.querySelector('#x-list')");
  await audit('#x-page');
  await shot('service-expenses-ar');
  await checkPosOptions({ run, click, fill, shot }, 'ar');
  console.log(
    'PASS optional café tools, offers, packaging, POS, delivery payment and stock screens in isolated Electron'
  );
}
app
  .whenReady()
  .then(test)
  .then(
    () => {
      child.kill();
      app.exit(0);
    },
    (err) => {
      console.error(err);
      child?.kill();
      app.exit(1);
    }
  );
