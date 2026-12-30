'use strict';
// Run with electron tests/suppliers-ui.js. Inventory → Bills to pay: how much, where the money is from, and what is left.
const assert = require('node:assert/strict');
const { till, run: start, screen } = require('./till-screen');

async function test() {
  const w = await till(),
    { url, boss } = w,
    page = screen(1366, 768, 'suppliers'),
    { win, run, wait, click, type, text, all: texts, toasted, closed } = page,
    shot = (name) => page.shot('suppliers-' + name);
  const post = (endpoint, body, method = 'POST') => boss(method, endpoint.slice(5), body);
  await post('/api/settings', { language: 'ar', currency: 'EGP' }, 'PUT');
  for (const add of ['InstaPay', 'Orange Cash'])
    await post('/api/settings', { payment_method: { add } }, 'PUT');
  const beans = (await post('/api/ingredients', { name: 'بن', unit: 'g', cost: 0, stock: 0 })).id;
  for (const name of ['محمصة النيل', 'ألبان الدلتا']) await post('/api/suppliers', { name });
  const receive = (total_cost, supplier) =>
    post('/api/purchases', {
      supplier,
      on_account: true,
      lines: [{ ingredient_id: beans, purchase_qty: 1, purchase_unit: 'Bag', size: 1000, total_cost }],
    });
  await receive(600, 'محمصة النيل');
  await receive(400, 'محمصة النيل');
  await receive(90, 'ألبان الدلتا');
  await page.open(url, w.token());
  const fits = async () =>
    assert.ok(await run('document.documentElement.scrollWidth<=innerWidth+1'), 'nothing sticks out');
  const bills = async (tag) => {
    await win.loadURL(url + '/?test=' + tag + '#inventory');
    await wait("!!document.querySelector('#stk-rows tr')");
    await click('#i-tabs [data-t=purchases]');
    await wait("!!document.querySelector('#i-pages [data-p=bills]')");
    await click('#i-pages [data-p=bills]');
    await wait("!!document.querySelector('.bill-row')");
  };
  const open = async (supplier) => {
    await run(
      `[...document.querySelectorAll('#inv .card')].find(x=>x.innerText.includes(${JSON.stringify(supplier)})&&x.querySelector('[data-pay]')).querySelector('[data-pay]').click();true`
    );
    await wait("!!document.querySelector('#bp-go')");
  };

  // no shift is open: the drawer can be seen but not chosen; nothing is chosen for you
  await bills('a');
  await open('محمصة النيل');
  assert.deepEqual(await texts('#bp-from .chip'), [
    '🗄 درج الكاشير',
    '👤 المالك',
    'إنستا باي',
    'Orange Cash',
  ]);
  assert.equal(await run("document.querySelector('[data-from=drawer]').disabled"), true);
  assert.equal(await run("document.querySelectorAll('#bp-from .chip.on').length"), 0);
  assert.equal(await run("document.querySelector('#bp-amount').value"), '1000');
  assert.equal(await text('#bp-left'), 'مش هيفضل حاجة');
  await click('#bp-go');
  await toasted('اختار الفلوس طالعة منين');
  await click('#modal-root [data-close]');
  await closed();
  console.log('PASS it asks where the money is from');

  // part of it from the cashier's drawer
  const { shift } = await post('/api/shifts/open', { opening_cash: 0 });
  await bills('b');
  await shot('ar-list');
  await open('محمصة النيل');
  assert.equal((await texts('#bp-from .chip'))[0], `🗄 درج الكاشير (وردية #${shift.id})`);
  await type('#bp-amount', 1200);
  assert.match(await text('#bp-left'), /^ده أكتر من اللي عليك/);
  await click('[data-from=cash]');
  await click('#bp-go');
  await toasted('اكتب المبلغ ده أو أقل');
  await type('#bp-amount', 250);
  assert.match(await text('#bp-left'), /^هيفضل EGP 750\.00 · الفواتير الأقدم بتتدفع الأول$/);
  await click('[data-from=drawer]');
  assert.deepEqual(
    await run("[...document.querySelectorAll('#bp-from .chip')].map(x=>x.getAttribute('aria-pressed'))"),
    ['true', 'false', 'false', 'false']
  );
  await fits();
  await shot('ar-pay');
  await click('#bp-go');
  await toasted('باقي EGP 750.00');
  await closed();
  await wait("document.querySelector('#inv').innerText.includes('350.00')");
  const row = await text('.bill-row:has([data-b="1"])');
  assert.match(row, /اتدفع EGP 250\.00 · درج الكاشير · .* · Owner/);
  assert.match(row, /EGP 350\.00 باقي من EGP 600\.00/);
  await shot('ar-part-paid');
  console.log('PASS part of the money from the drawer, and what is left');

  // only the second bill, all of it, with a method added in Settings
  await run(`document.querySelector('[data-b="1"]').click();true`);
  assert.equal(
    await run(
      `document.querySelector('[data-b="2"]').closest('.card').querySelector('[id^=sel-]').textContent`
    ),
    'المختار: EGP 400.00'
  );
  await open('محمصة النيل');
  await run(
    "[...document.querySelectorAll('#bp-from .chip')].find(x=>x.textContent==='Orange Cash').click();true"
  );
  assert.equal(await text('#bp-hint'), 'المبلغ بيتخصم من رصيد البنك / الأونلاين.');
  await click('#bp-go');
  await toasted('400.00');
  await closed();
  await wait(`!document.querySelector('[data-b="2"]')`);

  // somebody else paid while the window was open: nothing is paid twice, and the page shows what is left now
  await open('محمصة النيل');
  await post('/api/payables/pay', { purchase_ids: [1], amount: 50, owed: 350, method: 'cash' });
  await click('[data-from=cash]');
  await click('#bp-go');
  await toasted('المطلوب في الفواتير دي اتغير');
  await closed();
  await wait("document.querySelector('.bill-row:has([data-b=\"1\"])').innerText.includes('300.00')");

  // where it shows afterwards
  await win.loadURL(url + '/?test=c#expenses');
  await wait("document.querySelectorAll('#x-list tbody tr').length===3");
  const spent = (await texts('#x-list tbody tr')).join('\n');
  assert.match(spent, /Orange Cash/);
  assert.match(spent, /درج الكاشير #1/);
  assert.match(spent, /توريد #1 · محمصة النيل \(مدفوع جزء\)/);
  // what each payment bought, and what it cost
  const bought = (await texts('#x-list .x-items')).map((x) => x.replace(/\s+/g, ' ').trim());
  assert.equal(bought.length, 3);
  for (const line of bought) assert.match(line, /^بن 1 كجم EGP (600|400)\.00$/);
  assert.match(spent, /الدفعة دي EGP 250\.00 من EGP 600\.00/);
  await shot('ar-expenses');
  await run('drawnItems=views.expenses.data.entries[0].items;0');
  await run(
    "views.expenses.data.entries[0].items=['بن','لبن','سكر','شاي','كاكاو','نعناع'].map((name,i)=>({name,unit:'g',qty:1000,cost:10*(i+1)}));views.expenses.draw();0"
  );
  assert.match((await texts('#x-list tbody tr'))[0], /شاي[\s\S]*و2 كمان/);
  await type('#x-search', 'كاكاو'); // also one that the list leaves out
  await wait("document.querySelectorAll('#x-list tbody tr').length===1");
  await shot('ar-expenses-items');
  await run('views.expenses.data.entries[0].items=drawnItems;0');
  await type('#x-search', 'بن');
  await wait("document.querySelectorAll('#x-list tbody tr').length===3");
  await click('#x-list [data-x-action=details].btn');
  await wait("!!document.querySelector('#x-bought')");
  assert.match((await texts('#x-bought'))[0].replace(/\s+/g, ' '), /بن 1 كجم .*\/ كجم/);
  await shot('ar-expense-details');
  await click('#x-delivery');
  await wait("!!document.querySelector('#dw-correct')");
  await click('.modal [data-close]');
  await closed();
  console.log('PASS a method from Settings, two people paying, and the expenses list');

  // a payment typed wrong is taken back
  await bills('undo');
  assert.equal(await run("document.querySelectorAll('.pay-row').length"), 3);
  await shot('ar-payments');
  assert.match(
    (await texts('.pay-row'))[2],
    /^EGP 250\.00 محمصة النيل درج الكاشير · وردية #1 · .* توريد #1 امسح الدفعة$/
  );
  await run("[...document.querySelectorAll('.pay-row')][1].querySelector('[data-undo]').click();true");
  await wait("!!document.querySelector('#cb-ok')");
  assert.match(await text('#modal-root .overlay'), /تمسح دفعة EGP 400\.00 لـ محمصة النيل/);
  await shot('ar-undo');
  await click('#cb-ok');
  await toasted('الدفعة اتمسحت');
  await wait(`!!document.querySelector('[data-b="2"]')`);
  assert.equal(await run("document.querySelectorAll('.pay-row').length"), 2);
  await post('/api/payables/pay', { purchase_ids: [2], amount: 400, owed: 400, method: 'cash' });

  // the lounge's own methods where a delivery is received and where an expense is added
  const options = (sel) => run(`[...document.querySelector(${JSON.stringify(sel)}).options].map(x=>x.value)`);
  const choose = (sel, value) =>
    run(
      `(()=>{const x=document.querySelector(${JSON.stringify(sel)});x.value=${JSON.stringify(value)};x.dispatchEvent(new Event('change',{bubbles:true}));return true})()`
    );
  await run('receiveModal(1);true');
  await wait("!!document.querySelector('#p-source')");
  const from = await options('#p-source');
  assert.deepEqual(from.slice(0, 3), ['drawer', 'cash', 'bank:instapay']);
  assert.match(from[3], /^bank:pm_/);
  await choose('#p-source', from[3]);
  assert.equal(await text('#p-hint'), 'المبلغ بيتخصم من رصيد البنك / الأونلاين.');
  await run(
    "document.querySelector('#p-qty-0').value='1';document.querySelector('#p-qty-0').dispatchEvent(new Event('input',{bubbles:true}));true"
  );
  await run(
    "(()=>{const x=document.querySelector('#pl [data-f=cost]');x.value='150';x.dispatchEvent(new Event('input',{bubbles:true}));return true})()"
  );
  await fits();
  await shot('ar-receive');
  await click('#p-go');
  await closed();
  await win.loadURL(url + '/?test=e#expenses');
  await wait("document.querySelectorAll('#x-list tbody tr').length===4");
  assert.match((await texts('#x-list tbody tr'))[0], /Orange Cash .*150\.00/);
  await run(
    "[...document.querySelectorAll('button')].find(x=>x.textContent.includes('إضافة مصروف')).click();true"
  );
  await wait("!!document.querySelector('.x-form [name=method]')");
  assert.deepEqual(await options('.x-form [name=method]'), [
    'cash',
    'bank',
    'drawer',
    'bank:instapay',
    from[3],
  ]);
  await choose('.x-form [name=cat]', 'Rent');
  await type('.x-form [name=amount]', 75);
  await choose('.x-form [name=method]', 'bank:instapay');
  await shot('ar-add-expense');
  await click('[data-x-save]');
  await closed();
  await wait("document.querySelectorAll('#x-list tbody tr').length===5");
  assert.match((await texts('#x-list tbody tr'))[0], /إنستا باي .*75\.00/);
  console.log('PASS undoing a payment, and the same methods for deliveries and expenses');

  // English on a phone
  win.setContentSize(400, 860);
  await post('/api/settings', { language: 'en' }, 'PUT');
  await bills('d');
  await fits();
  await shot('en-phone-list');
  await open('محمصة النيل');
  assert.deepEqual(await texts('#bp-from .chip'), [
    `🗄 Cashier’s drawer (shift #${shift.id})`,
    '👤 The owner',
    'InstaPay',
    'Orange Cash',
  ]);
  await type('#bp-amount', 100);
  assert.equal(await text('#bp-left'), 'EGP 200.00 will be left');
  await fits();
  await shot('en-phone-pay');
  await click('[data-from=cash]');
  await click('#bp-go');
  await toasted('EGP 200.00 left');
  await closed();
  await open('ألبان الدلتا');
  await click('[data-from=cash]');
  await click('#bp-go');
  await toasted('Paid EGP 90.00');
  await closed();
  await wait('!document.querySelector(\'[data-b="3"]\')'); // paid: it is only among the last payments now
  assert.match((await texts('.pay-row'))[0], /^EGP 90\.00 ألبان الدلتا/);
  await fits();
  await shot('en-phone-payments');
  // another tab in the same place still works after this one
  await click('#i-tabs [data-t=stock]');
  await wait("!document.querySelector('.bill-row')");
  await run("document.querySelector('#inv').dispatchEvent(new Event('change'));true");
  console.log('PASS English, on a phone');

  // the box a supplier is chosen in: the accounts, and making one that is not there yet
  const get = (endpoint) => boss('GET', endpoint.slice(5));
  const NEW = '＋ حساب مورد جديد';
  const options_of = (id) => `#${id}-list:not(.hidden) [role=option]`;
  const pickable = (id) => texts(options_of(id));
  const press = (key) =>
    run(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},bubbles:true,cancelable:true}));true`
    );
  const pick = (id, name) =>
    run(
      `(()=>{const x=[...document.querySelectorAll(${JSON.stringify(options_of(id))})].find(x=>x.innerText.includes(${JSON.stringify(name)}));x.click();return true})()`
    );

  // a new ingredient with stock: what it comes to, and where its money is from
  const cash = async () => (await get('/api/money')).cash;
  const hidden = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).offsetParent===null`);
  const fresh = async (name) => {
    await run('ingModal();true');
    await wait("!!document.querySelector('#ng-money')");
    await type('#modal-root [name=name]', name);
    await click('#kinds [data-u=pcs]');
    assert.equal(await hidden('#ng-money'), true, 'nothing to ask while there is no stock');
    await type('#modal-root [name=stock]', 30);
    await type('#modal-root [name=price]', 10);
    assert.equal(await hidden('#ng-money'), false);
  };
  const start = await cash();
  await fresh('Cups');
  assert.equal(await text('#ng-total'), '30 pcs = EGP 300.00 in total');
  assert.deepEqual(await texts('#ng-from .chip'), [
    `🗄 Cashier’s drawer (shift #${shift.id})`,
    '👤 The owner',
    'InstaPay',
    'Orange Cash',
    '🧾 Not paid yet',
    '📦 It was already here',
  ]);
  await click('#save');
  await toasted('Choose where the money is from');
  await click('[data-from=drawer]');
  assert.equal(await text('#ng-sup label'), 'Supplier (optional)');
  await fits();
  await run("document.querySelector('#ng-money').scrollIntoView();true");
  await shot('en-phone-new-ingredient');
  await click('#save');
  await toasted('EGP 300.00 taken from the cashier’s drawer');
  await closed();
  assert.equal((await cash()) - start, -300);

  win.setContentSize(1366, 768);
  await post('/api/settings', { language: 'ar' }, 'PUT');
  await win.loadURL(url + '/?test=i#inventory');
  await wait("!!document.querySelector('#stk-rows tr')");
  await fresh('أغطية');
  assert.match(await text('#ng-total'), /بإجمالي EGP 300\.00$/);
  await click('[data-from=later]');
  await click('#save');
  await toasted('اختر المورد');
  assert.deepEqual(await pickable('ng-supplier'), ['ألبان الدلتا', 'محمصة النيل عليك EGP 200.00', NEW]);
  await fits();
  await shot('ar-new-ingredient');
  await pick('ng-supplier', 'محمصة النيل');
  await click('#save');
  await toasted('فواتير للدفع');
  await closed();
  await fresh('شفاطات');
  await click('[data-from=had]');
  assert.equal(await hidden('#ng-sup'), true);
  assert.match(await text('#ng-hint'), /^المخزون بس هيتسجل/);
  await click('#save');
  await toasted('شفاطات');
  await closed();
  assert.equal((await cash()) - start, -300, 'owed or there already: no money moves');
  assert.equal((await get('/api/payables')).suppliers[0].owed, 500);
  // the window that changes an ingredient does not ask
  await run('loadIngs().then(()=>ingModal(invById(1)));true');
  await wait("!!document.querySelector('#modal-root #prep')");
  assert.equal(await run("!!document.querySelector('#ng-money')"), false);
  await click('#save');
  await closed();
  console.log('PASS a new ingredient says where its money is from');

  // Pay later in a delivery: an account is chosen or searched for, a name that has none is not taken
  await win.loadURL(url + '/?test=j#inventory');
  await wait("!!document.querySelector('#stk-rows tr')");
  const value = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).value`);
  const fill = async (qty, cost) => {
    await type('#p-qty-0', qty);
    await type('#pl [data-f=cost]', cost);
  };
  await run('receiveModal(1);true');
  await wait("!!document.querySelector('#p-go')");
  await fill(1, 120);
  assert.deepEqual(await pickable('p-supplier'), [], 'paid now: nobody has to be chosen');
  await click('#p-mode [data-m=later]');
  assert.deepEqual(await pickable('p-supplier'), ['ألبان الدلتا', 'محمصة النيل عليك EGP 500.00', NEW]);
  await fits();
  await shot('ar-pick-supplier');
  // it is next to its box, not over it
  await wait(
    "(()=>{const a=document.querySelector('#p-supplier').getBoundingClientRect(),b=document.querySelector('#p-supplier-list').getBoundingClientRect();return b.bottom<=a.top||b.top>=a.bottom})()"
  );
  await type('#p-supplier', 'النيل');
  assert.deepEqual(await pickable('p-supplier'), ['محمصة النيل عليك EGP 500.00', '＋ اعمل حساب لـ «النيل»']);
  await press('Escape');
  assert.equal(await value('#p-supplier'), '', 'a name that was only typed is not kept');
  assert.equal(await run("!!document.querySelector('#p-go')"), true, 'the window stays open');
  await type('#p-supplier', 'مورد مش موجود');
  await click('#p-go');
  await toasted('اختر المورد');
  await type('#p-supplier', 'النيل');
  await press('Enter');
  assert.equal(await value('#p-supplier'), 'محمصة النيل');
  // searched for, not there: its account is made on the spot and chosen
  await run("document.querySelector('#p-supplier').focus();true");
  await type('#p-supplier', 'خضار السوق <b>');
  assert.deepEqual(await pickable('p-supplier'), ['＋ اعمل حساب لـ «خضار السوق <b>»']);
  await press('Enter');
  await wait("!!document.querySelector('#sa-save')");
  assert.equal(await value('#sa-name'), 'خضار السوق <b>');
  await type('#sa-phone', '0100 555 7788');
  await shot('ar-new-supplier');
  await click('#sa-save');
  await toasted('اتضاف');
  await wait("!document.querySelector('#sa-save')");
  assert.equal(await value('#p-supplier'), 'خضار السوق <b>');
  await click('#p-go');
  await toasted('فواتير للدفع');
  await closed();
  const market = (await get('/api/suppliers')).find((x) => x.name === 'خضار السوق <b>');
  assert.deepEqual([market.phone, market.deliveries, market.owed], ['0100 555 7788', 1, 120]);
  console.log('PASS a supplier is chosen from the accounts');

  // the accounts: everyone, then one of them with what came, what was paid and what is left
  await click('#i-tabs [data-t=purchases]');
  await wait("!!document.querySelector('#i-pages [data-p=suppliers]')");
  await click('#i-pages [data-p=suppliers]');
  await wait("!!document.querySelector('#sa-rows tr')");
  const rows = await texts('#sa-rows tr');
  assert.equal(rows.length, 3);
  assert.match(rows[0], /^محمصة النيل EGP 1,300\.00 3 توريد EGP 800\.00 EGP 500\.00 /);
  assert.match(rows[1], /^خضار السوق <b> 0100 555 7788 EGP 120\.00 1 توريد EGP 0\.00 EGP 120\.00 /);
  await fits();
  await shot('ar-suppliers');
  await run("[...document.querySelectorAll('#sa-rows tr')][0].click();true");
  await wait("!!document.querySelector('#sa-entries')");
  assert.equal(await text('#sa-title'), 'محمصة النيل');
  assert.deepEqual(await texts('.stock-page .rp-tile .v').then((x) => x.slice(0, 3)), [
    'EGP 1,300.00',
    'EGP 800.00',
    'EGP 500.00',
  ]);
  assert.equal(await run("document.querySelectorAll('#sa-items tbody tr').length"), 2);
  await fits();
  await shot('ar-account');
  // part of it is paid from the account, and the account follows
  await click('#sa-pay');
  await wait("!!document.querySelector('#bp-go')");
  assert.equal(await value('#bp-amount'), '500');
  await type('#bp-amount', 350);
  await click('[data-from=cash]');
  await click('#bp-go');
  await toasted('باقي EGP 150.00');
  await closed();
  await wait("document.querySelectorAll('.stock-page .rp-tile .v')[2]?.textContent.includes('150.00')");
  assert.match(
    (await texts('#sa-entries tbody tr'))[0],
    /دفعة نقدًا من المالك عن توريدات #1، #\d+ · Owner EGP 350\.00 EGP 150\.00$/
  );
  // a delivery from here is already theirs
  await click('#sa-receive');
  await wait("!!document.querySelector('#p-go')");
  assert.equal(await value('#p-supplier'), 'محمصة النيل');
  await click('#modal-root [data-close]');
  await closed();
  // renamed, and hiding waits until nothing is owed
  await click('#sa-edit');
  await wait("!!document.querySelector('#sa-save')");
  await type('#sa-name', 'محمصة النيل الجديدة');
  await click('#sa-hide');
  await toasted('لسه عليك فلوس');
  await click('#sa-save');
  await closed();
  await wait("document.querySelector('#sa-title')?.innerText==='محمصة النيل الجديدة'");
  await click('#sa-back');
  await wait("!!document.querySelector('#sa-rows tr')");
  assert.equal(await run("document.querySelectorAll('#sa-rows tr').length"), 3);
  // Bills to pay opens the account too
  await click('.rp-tile[data-go=bills]');
  await wait("!!document.querySelector('.bill-row')");
  await run(
    "[...document.querySelectorAll('[data-account]')].find(x=>x.textContent==='محمصة النيل الجديدة').click();true"
  );
  await wait("document.querySelector('#sa-title')?.innerText==='محمصة النيل الجديدة'");
  // one that was a mistake goes away
  await click('#sa-back');
  await wait("!!document.querySelector('#sa-new')");
  await click('#sa-new');
  await wait("!!document.querySelector('#sa-save')");
  await click('#sa-save');
  await toasted('اكتب اسم المورد');
  await type('#sa-name', 'ألبان الدلتا');
  await click('#sa-save');
  await toasted('فيه مورد بالاسم ده');
  await type('#sa-name', 'غلطة');
  await click('#sa-save');
  await closed();
  await wait("document.querySelectorAll('#sa-rows tr').length===4");
  await run(
    "[...document.querySelectorAll('#sa-rows tr')].find(x=>x.innerText.includes('غلطة')).click();true"
  );
  await wait("document.querySelector('#sa-title')?.innerText==='غلطة'");
  assert.equal(await run("!!document.querySelector('#sa-pay')"), false);
  await shot('ar-account-empty');
  await click('#sa-edit');
  await click('#sa-delete');
  await wait("!!document.querySelector('#cb-ok')");
  await click('#cb-ok');
  await wait("document.querySelectorAll('#sa-rows tr').length===3");

  win.setContentSize(400, 860);
  await post('/api/settings', { language: 'en' }, 'PUT');
  await win.loadURL(url + '/?test=k#inventory');
  await wait("!!document.querySelector('#stk-rows tr')");
  await run("StockPages.open('suppliers');true");
  await wait("!!document.querySelector('#sa-rows tr')");
  await fits();
  await shot('en-phone-suppliers');
  await run("[...document.querySelectorAll('#sa-rows tr')][0].click();true");
  await wait("!!document.querySelector('#sa-entries')");
  await fits();
  await shot('en-phone-account');
  await run("document.querySelector('#sa-entries').scrollIntoView();true");
  await shot('en-phone-account-entries');
  await run('receiveModal(1);true');
  await wait("!!document.querySelector('#p-go')");
  await click('#p-mode [data-m=later]');
  assert.equal((await pickable('p-supplier')).length, 4);
  await fits();
  await shot('en-phone-pick-supplier');
  console.log('PASS the suppliers and their accounts');
}

start('suppliers-ui', test);
