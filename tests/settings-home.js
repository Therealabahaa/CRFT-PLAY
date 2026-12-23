'use strict';
// Run with electron tests/settings-home.js. All writes stay in a disposable test profile.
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
  const shot = async (name) => {
    if (!process.env.CRFT_SCREENSHOTS) return;
    await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    await delay(550);
    fs.writeFileSync(
      path.join(process.env.CRFT_SCREENSHOTS, name + '.png'),
      (await win.webContents.capturePage()).toPNG()
    );
  };
  await win.loadURL(url);
  await run(
    `(async()=>{const r=await api('/api/login','POST',{user_id:1,pin:'1234'});sessionStorage.setItem('kurToken',r.token)})()`
  );
  for (const lang of ['en', 'ar']) {
    await win.loadURL(url + '/?test=' + lang + '#settings');
    await wait("!!document.querySelector('#main')");
    if (lang === 'en') {
      await wait("!!document.querySelector('#save-currency')");
      await run("document.querySelector('#save-currency').click()");
      await wait("!document.querySelector('#save-currency')");
    }
    await run("go('settings')");
    const sections = [
      'general',
      'rooms',
      'sales',
      'delivery',
      'staff',
      'stock',
      'expenses',
      'tax',
      'receipts',
      'online',
      'alerts',
      'data',
      'devices',
      'account',
      'owner',
    ];
    await wait("!!document.querySelector('[data-stab=general]')");
    assert.deepEqual(
      await run("Array.from(document.querySelectorAll('[data-stab]'), b => b.dataset.stab).sort()"),
      [...sections].sort()
    );
    if (lang === 'ar') win.setSize(810, 765);
    assert.equal(await run("!!document.querySelector('[data-stab=remote],#remote-card,#rl-on')"), false);
    await shot('cafe-settings-' + lang);
    const visible = (sel) =>
      wait(`document.querySelector(${JSON.stringify(sel)})?.getClientRects().length > 0`);
    for (const key of sections) {
      const selector = '[data-stab=' + key + ']';
      assert.ok(
        await run(`document.querySelector('${selector}').getClientRects().length`),
        selector + ' is hidden'
      );
      await run(`document.querySelector('${selector}').click()`);
      assert.equal(await run("document.querySelector('[data-spage]:not([hidden])').dataset.spage"), key);
      if (key === 'account')
        assert.equal(
          await run("document.querySelector('#crft-account a').href"),
          'https://crft.live/account/'
        );
      const card = { alerts: '#wa-card', data: '#bk', devices: '#devices-card' }[key];
      if (card) await wait(`document.querySelector('${card}')?.getClientRects().length > 0`);
      if (key === 'general' || key === 'alerts') await shot('cafe-' + key + '-' + lang);
      if (key === 'stock' && lang === 'en') {
        await visible('[name=block_when_out]');
        const before = await run('state.settings.block_when_out');
        await run("document.querySelector('[name=block_when_out]').click()");
        await wait('state.settings.block_when_out!==' + JSON.stringify(before));
        assert.equal(
          await run("api('/api/me').then(r=>r.settings.block_when_out)"),
          before === '1' ? '0' : '1'
        );
      }
      if (key === 'sales' && lang === 'en') {
        await visible('[name=tabs_on]');
        const tabsLink = "[...document.querySelectorAll('.nav a')].some(a=>a.dataset.view==='tabs')";
        assert.equal(await run(tabsLink), true);
        await run("document.querySelector('[name=tabs_on]').scrollIntoView({block:'center'})");
        await run("document.querySelectorAll('.overlay').forEach(x=>x.remove())");
        await shot('cafe-tabs-setting');
        await run("document.querySelector('[name=tabs_on]').click()");
        await wait('!' + tabsLink);
        await run("document.querySelector('[name=tabs_on]').click()");
        await wait(tabsLink);
      }
      await run("document.querySelector('.cp-back').click()");
      assert.equal(await run("document.querySelectorAll('[data-spage]:not([hidden])').length"), 0);
    }
    await run(
      `const filter${lang}=document.querySelector('.cp-search input');filter${lang}.value='${lang === 'ar' ? 'تيليجرام' : 'Telegram'}';filter${lang}.dispatchEvent(new Event('input'))`
    );
    assert.equal(await run("document.querySelectorAll('[data-stab]').length"), 1);
    await run(`filter${lang}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
    assert.ok(await run("document.querySelector('#wa-card').getClientRects().length"));
    await run("document.querySelector('.cp-back').click()");
    assert.equal(await run('document.activeElement.dataset.stab'), 'alerts');
    assert.equal(await run("document.querySelectorAll('[data-stab]').length"), 1);
    if (lang === 'en') await run("api('/api/settings','PUT',{language:'ar'}).then(()=>true)");
    else {
      assert.equal(await run('document.documentElement.dir'), 'rtl');
      win.setSize(410, 820);
      await run("filterar.value='';filterar.dispatchEvent(new Event('input'))");
      await shot('cafe-phone');
      assert.ok(
        await run(
          "document.querySelector('.cp-home').scrollWidth<=document.querySelector('.cp-home').clientWidth+1"
        )
      );
      await run(`window.kurDesktop={licenseState:async()=>({packaged:true,ok:true,version:'1.8.0',endsOn:'2099-01-01'}),checkUpdates:async()=>window.checked=true};
        cafeSettingsHome(document.querySelector('.cafe-settings-view'),'account');true`);
      await wait("!!document.querySelector('#cp-update')");
      assert.equal(
        await run("document.querySelector('#crft-account').textContent.includes('2099-01-01')"),
        true
      );
      await run("document.querySelector('#cp-update').click()");
      await wait('!!window.checked');
      await run(
        "linkScreen();document.querySelector('#ld-code').value='١٢٣٤٥٦';document.querySelector('#ld-code').dispatchEvent(new Event('input'))"
      );
      assert.equal(await run("document.querySelector('#ld-code').value"), '123456');
      assert.equal(await run("document.body.innerText.includes('الأجهزة المرتبطة')"), true);
    }
  }
  console.log('PASS Café Settings navigation, all sections, English and Arabic search and RTL');
  win.setSize(1280, 800);
  await run(`(async()=>{
    await api('/api/settings','PUT',{business_type:'supermarket',scale_prefix:'22'});
    await api('/api/shifts/open','POST',{});
    const add=body=>api('/api/items','POST',{price:10,unit_cost:3,opening_qty:50,...body});
    await add({barcode:'21001',name:'Water'});
    await add({barcode:'21001',name:'Soda',sizes:[{name:'Piece',price:10},{name:'Carton',price:210,factor:24}]});
    await add({barcode:'20101',name:'Juice',sizes:[{name:'Small',price:9}]});
    await add({barcode:'12345',by_weight:true,name:'Apples'});
  })()`);
  await win.loadURL(url + '/#pos');
  await wait("!!document.querySelector('#mk-hold')");
  const scan = (code) =>
    run(
      `(()=>{const q=document.querySelector('#pos-q');q.value='${code}';q.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`
    );
  await scan('20101');
  await scan('20101');
  assert.equal(await run('pos.cart[0].qty'), 2);
  await scan('21001');
  assert.equal(await run("document.querySelectorAll('[data-match]').length"), 3);
  await run(
    "Array.from(document.querySelectorAll('[data-match]')).find(b=>b.textContent.includes('Carton')).click()"
  );
  assert.equal(await run('pos.cart[1].unit'), 210);
  const scale = '221234500250';
  await scan(
    scale + ((10 - ([...scale].reduce((sum, c, i) => sum + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10)
  );
  assert.equal(await run('pos.cart[2].grams'), 250);
  await run("document.querySelector('#mk-hold').click()");
  assert.equal(await run('pos.cart.length'), 0);
  await run("document.querySelector('#mk-resume').click();document.querySelector('[data-resume]').click()");
  await wait('pos.cart.length===3');
  assert.equal(await run('cartTotals().total'), 230.5);
  // scanning straight after a scan: with text left in the box, without Enter from the scanner, and after tapping a product
  await run('posReset();drawCart();clearSearch()');
  const keys = (text, enter) =>
    run(`(()=>{const q=document.querySelector('#pos-q');q.focus();for(const key of ${JSON.stringify(text)}){q.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));q.value+=key;q.dispatchEvent(new Event('input',{bubbles:true}));}
    if(${!!enter})q.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));})()`);
  const box = () =>
    run("document.querySelector('#pos-q').value+'|'+pos.q+'|'+(document.activeElement.id==='pos-q')");
  await run("document.querySelector('#pos-q').value='old text'");
  await keys('20101', true);
  assert.equal(await run('pos.cart[0].qty'), 1);
  assert.equal(await box(), '||true');
  await keys('20101', false);
  await wait('pos.cart[0].qty===2');
  assert.equal(await box(), '||true');
  await delay(250);
  assert.equal(await run('pos.cart[0].qty'), 2);
  await run(
    "(()=>{const q=document.querySelector('#pos-q');q.value='Juice';q.dispatchEvent(new Event('input'))})()"
  );
  await wait("document.querySelectorAll('#pos-items .tile').length===1");
  await run("document.querySelector('#pos-items .tile').click()");
  await wait(
    "document.querySelector('#pos-q').value===''&&document.querySelectorAll('#pos-items .tile').length===4"
  );
  await run("document.querySelector('.overlay [data-close]')?.click()");
  // table service in a supermarket: off until it is switched on in Settings, then off again
  assert.equal(await run("!!document.querySelector('#c-table')"), false);
  await run("posReset();go('settings')");
  await wait("!!document.querySelector('[name=service][value=tables]')");
  await run("document.querySelector('[data-stab=sales]').click()");
  assert.ok(await run("document.querySelector('#svc-card').getClientRects().length"));
  assert.equal(
    await run(
      "document.querySelector('#svc-counter').hidden&&document.querySelector('#service-rate').closest('.field').hidden"
    ),
    true
  );
  await run("api('/api/tables','POST',{name:'T1',seats:2})");
  await run("document.querySelector('[name=service][value=tables]').click()");
  await wait("state.settings.tables_on==='1'&&!!document.querySelector('.nav [data-view=tables]')");
  await delay(300);
  await shot('market-tables-settings');
  await run("go('pos')");
  await wait("!!document.querySelector('#c-table')");
  await run(
    "(()=>{const s=document.querySelector('#c-table');s.value=s.options[1].value;s.dispatchEvent(new Event('change'))})()"
  );
  await keys('20101', true);
  await delay(300);
  await shot('market-tables-pos');
  assert.equal(await run('counterType()'), 'dine_in');
  await run("document.querySelector('#c-pay').click()");
  await wait('state.tables[0]?.open_orders===1&&pos.cart.length===0');
  console.log('PASS supermarket back-to-back scanning and table service');
  // one product = one barcode, with a customer price and a staff price; a product that already had more keeps them
  await run(
    "api('/api/menu').then(m=>api('/api/items/'+m.items.find(i=>i.name==='Water').id,'PUT',{more_barcodes:['55501','55502']})).then(()=>{state.menu=null;posReset();go('menu')})"
  );
  await wait("views.menu.data?.items.find(i=>i.name==='Water')?.more_barcodes.length===2");
  await run("barcodeItemModal('77701')");
  await wait("!!document.querySelector('[name=bs]')");
  await delay(200);
  await shot('new-item-prices');
  assert.equal(
    await run("!!document.querySelector('[data-more-add]')||!!document.querySelector('#bn-link')"),
    false
  );
  await run(
    "(()=>{for(const [k,v] of Object.entries({bn:'Cola can',bp:30,bs:20,bk:14,bq:5}))document.querySelector('[name='+k+']').value=v;document.querySelector('#bn-save').click()})()"
  );
  await wait(
    "state.menu?.items.some(i=>i.name==='Cola can'&&i.price===30&&i.staff_price===20&&i.barcode==='77701')"
  );
  // 👤 staff price: typed on the product, used only while Staff sale is on
  await run("posReset();go('menu')");
  await wait("!!document.querySelector('#mn-scan')&&!!views.menu.data");
  await run("itemModal(views.menu.data.items.find(i=>i.name==='Water'))");
  await wait("!!document.querySelector('[name=staff_price]')");
  await run("document.querySelector('[name=staff_price]').value='7'");
  await shot('staff-price');
  await run("document.querySelector('#save').click()");
  await wait("views.menu.data.items.find(i=>i.name==='Water').staff_price===7");
  await run("go('pos')");
  await wait("!!document.querySelector('#pos-staff')&&!document.querySelector('#pos-staff').hidden");
  await scan('55501');
  assert.equal(await run('pos.cart[0].unit'), 10);
  await run("document.querySelector('#pos-staff').click()");
  assert.equal(await run('pos.cart[0].unit'), 10); // what was added before keeps the customer price
  await scan('55502');
  assert.equal(await run("pos.cart.map(l=>l.qty+'x'+l.unit).join()+'|'+cartTotals().total"), '1x10,1x7|17');
  await run("document.querySelector('#pos-staff').click()");
  await scan('55501');
  assert.equal(await run("pos.cart.map(l=>l.qty+'x'+l.unit).join()"), '2x10,1x7'); // off again: back to the customer price, and the staff line stays
  await run("document.querySelector('#pos-staff').click()");
  await delay(300);
  await shot('staff-sale');
  await run("document.querySelector('#c-clear').click()");
  assert.equal(
    await run("pos.staff||document.querySelector('#pos-staff').classList.contains('primary')"),
    false
  ); // the next customer is back to normal prices
  await scan('55501');
  assert.equal(await run('pos.cart[0].unit'), 10);
  // ↩ return: one of two bottles, back on the shelf
  await scan('55501');
  await run(
    "api('/api/orders','POST',{items:[{item_id:pos.cart[0].item_id,qty:2}],pay:{method:'cash'}}).then(o=>{window.sold=o;posReset();drawCart();orderModal(o.id)})"
  );
  await wait("!!document.querySelector('#m-return')");
  assert.equal(
    await run("!!document.querySelector('#m-remake')||!!document.querySelector('#m-ticket')"),
    false
  ); // nothing to make again
  await shot('order-market');
  await run("document.querySelector('#m-return').click()");
  await wait("!!document.querySelector('[data-rq]')");
  await run(
    "(()=>{const x=document.querySelector('[data-rq]');x.value='1';x.dispatchEvent(new Event('input'))})()"
  );
  await wait("document.querySelector('#rt-money').textContent.includes('10')");
  await delay(300);
  assert.equal(await run("document.querySelector('#rt-go').disabled"), true);
  await shot('return-asks'); // supermarket item or coffee? it has to be answered
  await run(
    "document.querySelector('[data-fate=waste]').click();document.querySelector('[data-fate=shelf]').click()"
  );
  assert.equal(
    await run(
      "document.querySelector('#rt-go').disabled+'|'+document.querySelector('.rt-line').dataset.fate"
    ),
    'false|shelf'
  );
  await shot('return-market');
  await run("document.querySelector('#rt-go').click()");
  await wait("!document.querySelector('#rt-go')");
  assert.equal(
    await run(
      "api('/api/orders/'+window.sold.id).then(o=>o.payment_status+'|'+o.paid_total+'|'+o.items[0].qty)"
    ),
    'paid|10|1'
  );
  // a can and a coffee in one sale: each is asked about, and only the can goes back to the stock
  await run(
    "(async()=>{const c=await api('/api/items','POST',{name:'Latte',price:50,sizes:[]}),m=await api('/api/menu'),w=m.items.find(i=>i.name==='Water');window.before=w.barcode_stock;const o=await api('/api/orders','POST',{items:[{item_id:w.id,qty:1},{item_id:c.id,qty:1}],pay:{method:'cash'}});window.sold=o;orderModal(o.id)})()"
  );
  await wait("!!document.querySelector('#m-return')&&document.body.textContent.includes('Latte')");
  await run("document.querySelector('#m-return').click()");
  await wait("document.querySelectorAll('.rt-line').length===2");
  await run("document.querySelectorAll('.rt-line')[0].querySelector('[data-fate=shelf]').click()");
  assert.equal(await run("document.querySelector('#rt-go').disabled"), true); // the coffee is still not answered
  await run("document.querySelectorAll('.rt-line')[1].querySelector('[data-fate=waste]').click()");
  await delay(400);
  await shot('return-both');
  await run("document.querySelector('#rt-go').click()");
  await wait("!document.querySelector('#rt-go')");
  assert.equal(
    await run("api('/api/menu').then(m=>m.items.find(i=>i.name==='Water').barcode_stock===window.before)"),
    true
  );
  // 👤 how much the staff took: Reports and Sales
  await run(
    "api('/api/orders','POST',{items:[{item_id:state.menu.items.find(i=>i.name==='Water').id,qty:3,staff:true}],pay:{method:'cash'}}).then(()=>{document.querySelectorAll('.overlay').forEach(x=>x.remove());go('reports')})"
  );
  await wait("!!document.querySelector('.rp-main')");
  await run("document.querySelector('[data-section=staff]').click()");
  await wait("!!document.querySelector('#rp-taken .staff-taken')");
  assert.equal(
    await run(
      "[...document.querySelectorAll('#rp-taken tbody tr:first-child td')].map(x=>x.textContent.replace(/[^0-9A-Za-z.]/g,'').replace(/EGP|USD/g,'')).join()"
    ).then((x) => x.startsWith('Water,3')),
    true
  );
  await run("document.querySelector('#rp-taken').scrollIntoView({block:'center'})");
  await shot('staff-report');
  await run("go('orders')");
  await wait("!!document.querySelector('#o-staff')");
  await run("document.querySelector('#o-staff').open=true");
  await shot('staff-sales-screen');
  await run("go('pos')");
  await delay(400);
  console.log('PASS staff sale and returning part of a sale');
  // 📥 receiving a delivery with the scanner
  const gun = (code) =>
    run(
      `(()=>{for(const key of [...'${code}','Enter']){const q=document.activeElement;q.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));if(key!=='Enter'&&q.tagName==='INPUT'){q.value+=key;q.dispatchEvent(new Event('input',{bubbles:true}));}}})()`
    );
  const rows = () =>
    run(
      "[...document.querySelectorAll('#pl tr')].map(r=>[r.querySelector('[data-f=item_q]').value,r.querySelector('[data-f=qty]').value,r.querySelector('[data-f=cost]').value].join(':')).join('|')"
    );
  const stockOf =
    "api('/api/menu').then(m=>['Water','Cola can'].map(n=>m.items.find(i=>i.name===n).barcode_stock).join())";
  const had = (await run(stockOf)).split(',').map(Number);
  await run('loadIngs().then(()=>receiveModal())');
  await wait("document.activeElement?.dataset.f==='item_q'");
  await gun('55501');
  assert.equal(await rows(), 'Water:1:');
  await delay(150);
  await gun('77701');
  assert.equal(await rows(), 'Water:1:|Cola can:1:'); // scanned while the cursor was in Water's quantity
  await delay(150);
  await run(
    "(()=>{const q=document.activeElement;q.value='24';q.dispatchEvent(new Event('input',{bubbles:true}));const c=document.querySelectorAll('[data-f=cost]');c[0].value='5';c[0].dispatchEvent(new Event('input',{bubbles:true}));c[1].value='300';c[1].dispatchEvent(new Event('input',{bubbles:true}));c[1].focus()})()"
  );
  await gun('21001');
  await wait("!!document.querySelector('[data-g]')");
  await run("[...document.querySelectorAll('[data-g]')].find(b=>b.textContent.includes('Water')).click()"); // Water and Soda share this one: it asks
  assert.equal(await rows(), 'Water:2:5|Cola can:24:300'); // the same product by its other barcode, from a price box: one more
  await delay(150);
  await gun('99988877766');
  assert.equal(await rows(), 'Water:2:5|Cola can:24:300'); // not a product: nothing changes
  await shot('receive-scan');
  await run("document.querySelector('#p-go').click()");
  await wait("!document.querySelector('#p-go')");
  assert.equal(await run(stockOf), had[0] + 2 + ',' + (had[1] + 24));
  console.log('PASS receiving a delivery by barcode');
  // ⚠ a new item with a barcode that is already in use
  await run("go('menu')");
  await wait("!!document.querySelector('#mn-scan')&&!!views.menu.data?.items.some(i=>i.name==='Cola can')");
  const type = (name, v) =>
    run(
      `(()=>{const x=document.querySelector('[name=${name}]');x.value='${v}';x.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
  await run('itemModal()');
  await wait("!!document.querySelector('[name=barcode]')");
  assert.equal(await run("document.querySelector('#code-taken').hidden"), true);
  await type('barcode', '77701');
  await type('name', 'Cola again');
  await type('price', '30');
  await type('bk', '14');
  await type('bq', '0');
  assert.equal(
    await run(
      "!document.querySelector('#code-taken').hidden&&document.querySelector('#code-taken').textContent.includes('Cola can')"
    ),
    true
  );
  await delay(200);
  await shot('barcode-exists');
  await run("document.querySelector('#save').click()");
  await wait("document.querySelectorAll('#modal-root .overlay').length===2");
  await delay(200);
  await shot('barcode-exists-confirm');
  await run(
    "[...document.querySelectorAll('#modal-root .overlay')].pop().querySelector('[data-close],.btn:not(.primary)').click()"
  );
  await delay(300);
  assert.equal(await run("api('/api/menu?all=1').then(m=>m.items.some(i=>i.name==='Cola again'))"), false); // not saved
  await run("document.querySelector('[data-taken]').click()");
  await wait("document.querySelector('[name=name]')?.value==='Cola can'"); // opens the one that is there
  assert.equal(await run("document.querySelector('#code-taken').hidden"), true);
  await run("document.querySelector('#modal-root .overlay [data-close]').click()");
  console.log('PASS warning for a barcode already in use');
  await run("go('pos')");
  await wait("!!document.querySelector('#mk-hold')");
  console.log('PASS supermarket scanning, carton pricing, scale labels and held baskets');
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
