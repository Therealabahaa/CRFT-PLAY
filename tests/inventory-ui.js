'use strict';
// Run with electron tests/inventory-ui.js. The Inventory screen: its tabs and pages, the figures on top, the shopping list turned into a
// delivery, prices, counts and waste. In both languages, on a phone, and for a cashier who may open it.
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { till, run, screen } = require('./till-screen');

async function test() {
  const w = await till(),
    { boss } = w;
  await boss('PUT', 'settings', { language: 'ar', currency: 'EGP' });
  await boss('POST', 'shifts/open', {});
  const item = async (name, unit, min_stock) =>
    (await boss('POST', 'ingredients', { name, unit, cost: 0, stock: 0, min_stock })).id;
  const beans = await item('بن <b>', 'g', 1000),
    milk = await item('لبن', 'ml', 2000),
    cups = await item('كوبايات', 'pcs', 50);
  for (const name of ['محمصة النيل', 'ألبان الدلتا']) await boss('POST', 'suppliers', { name });
  const buy = (supplier, lines, more = {}) =>
    boss('POST', 'purchases', {
      supplier,
      pay_method: 'cash',
      lines: lines.map(([ingredient_id, purchase_qty, total_cost, size = 1000]) => ({
        ingredient_id,
        purchase_qty,
        total_cost,
        size,
      })),
      ...more,
    });
  await buy('محمصة النيل', [[beans, 5, 2500]]);
  await buy('ألبان الدلتا', [[milk, 10, 300]]);
  const db = new DatabaseSync(path.join(w.dir, 'play.db'));
  db.exec(`UPDATE inventory_log SET created_at = datetime(created_at,'-20 days');
    UPDATE purchases SET date = date(date,'-20 days'), created_at = datetime(created_at,'-20 days')`);
  db.close();
  await buy('محمصة النيل', [[beans, 1, 600]], { on_account: true });
  await buy('', [[cups, 40, 80, 1]]);
  const category_id = (await boss('POST', 'categories', { name: 'مشروبات' })).id,
    product = async (name, price, lines) => {
      const { id } = await boss('POST', 'items', { name, price, category_id });
      if (lines) await boss('PUT', `items/${id}/recipe`, { mode: 'recipe', lines });
      return id;
    };
  const latte = await product('لاتيه', 60, [
    { ingredient_id: beans, qty: 100 },
    { ingredient_id: milk, qty: 200 },
  ]);
  await product('شاي', 100, [{ ingredient_id: milk, qty: 100 }]);
  await product('كيك', 40);
  await boss('POST', 'orders', { items: [{ item_id: latte, qty: 42 }], pay: { method: 'cash' } });
  // beans 6000 − 4200 = 1800; milk 10000 − 8400 = 1600, under its level; cups 40, under theirs
  await boss('POST', 'inventory/waste', { ingredient_id: milk, qty: 100, category: 'spillage' });
  await boss('POST', 'inventory/count', {
    category: 'unknown',
    note: 'جرد الليل',
    lines: [
      { ingredient_id: beans, counted: 1700 },
      { ingredient_id: milk, counted: 1500 },
    ],
  });

  async function inventory(width, height, name, token = w.token()) {
    const page = screen(width, height, name),
      { text, all } = page;
    await page.inventory(w.url, token);
    await page.run(
      'window.kurDesktop={print:async(jobs)=>{window.printed=jobs[0];return [{ok:true}]}};navigator.clipboard.writeText=async(x)=>{window.copied=x};0'
    );
    const open = async (key) => {
      await page.click(`#i-pages [data-p=${key}]`);
      await page.wait(`!!document.querySelector('.stock-page[data-page=${key}] > *')`);
    };
    // every page of every tab: the one pressed is open and nothing runs off the side
    async function everyPage(check) {
      const seen = [];
      for (const tab of await all('#i-tabs [data-t]', 'x.dataset.t')) {
        await page.click(`#i-tabs [data-t=${tab}]`);
        await page.wait(`document.querySelector('#i-tabs [aria-pressed=true]').dataset.t==='${tab}'`);
        const pages = await all('#i-pages [data-p]', 'x.dataset.p');
        for (const key of pages.length ? pages : [tab]) {
          if (pages.length) await open(key);
          await page.wait(
            `document.querySelector('.stock-page[data-page=${key}]')?.innerText.trim().length>20&&!document.querySelector('#hb:empty,#tb:empty')`
          );
          if (pages.length) assert.deepEqual(await all('#i-pages [aria-pressed=true]', 'x.dataset.p'), [key]);
          await page.shot(`${name}-${key}`);
          await check(key, await text('.stock-page'));
          seen.push(key);
        }
      }
      return seen;
    }
    return Object.assign(page, { openPage: open, everyPage });
  }
  const PAGES = [
    'stock',
    'buy',
    'deliveries',
    'bills',
    'suppliers',
    'prices',
    'counts',
    'waste',
    'check',
    'recipes',
    'history',
  ];

  const page = await inventory(1366, 768, 'inventory-ar');
  const latin = (s) => s.replace(/EGP|PDF|<b>|Excel|Owner/g, '').match(/[A-Za-z]{2,}/g);
  assert.equal(latin(await page.text('#i-tabs')), null, 'the tabs are in Arabic');
  assert.deepEqual(
    await page.everyPage((key, body) => assert.equal(latin(body), null, key + ': ' + body)),
    PAGES
  );
  console.log('PASS every page of the inventory, in Arabic');

  // the figures on top: what the stock is worth, what runs low, what is owed and what was lost; each opens its page
  const figures = async () => {
    await page.click('#i-tabs [data-t=stock]');
    await page.wait(
      "document.querySelectorAll('#stk-kpi .v').length===4&&!document.querySelector('#stk-kpi').innerText.includes('…')"
    );
  };
  await figures();
  const beansCost = 3100 / 6000,
    worth = Math.round(1700 * beansCost + 1500 * 0.03 + 80),
    lost = Math.round(100 * 0.03 + 100 * beansCost);
  assert.deepEqual(
    (await page.all('#stk-kpi .v')).map((x) => Number(x.replace(/[^\d.]/g, ''))),
    [worth, 2, 600, lost]
  );
  assert.deepEqual(await page.all('#i-pages .stk-waits'), ['2']);
  for (const go of ['check', 'buy', 'bills', 'counts']) {
    await figures();
    await page.click(`#stk-kpi [data-go=${go}]`);
    await page.wait(`document.querySelector('.stock-page').dataset.page==='${go}'`);
  }
  // a sale while the list is open changes it, without closing what is open
  await page.click('#i-tabs [data-t=stock]');
  await page.wait("!!document.querySelector('#stk-rows tr')");
  await page.type('#stk-q', 'لبن');
  await boss('POST', 'orders', { items: [{ item_id: latte, qty: 1 }], pay: { method: 'cash' } });
  await page.wait("document.querySelector('#stk-rows').innerText.includes('1.3')");
  assert.equal(await page.run("document.querySelector('#stk-q').value"), 'لبن');
  await page.type('#stk-q', '');
  console.log('PASS the figures on top');

  // what to buy: the days change the amounts, a typed one stays, and it is printed, copied and received as it is
  await page.openPage('buy');
  await page.wait("!!document.querySelector('.buy-qty')");
  // 14 days sold 4300 g and 8600 ml: a week is 2150 + 1000 − 1600 = 1550 → 1750 g, and 4300 + 2000 − 1300 = 5000 ml
  assert.deepEqual(await page.all('.buy-qty input', 'x.value'), ['5', '1.75', '10']);
  assert.deepEqual(await page.all('[data-group] h3'), ['ألبان الدلتا', 'محمصة النيل', 'من غير مورد مسجل']);
  assert.equal(await page.text('#buy-sum'), '3 صنف · حوالي EGP 1,220 بآخر أسعار');
  await page.click('#buy-days [data-d="30"]');
  await page.wait("document.querySelector('.buy-qty input')?.value!=='5'");
  assert.deepEqual(await page.all('.buy-qty input', 'x.value'), ['19.5', '9', '10']);
  await page.click('#buy-days [data-d="7"]');
  await page.wait("document.querySelector('.buy-qty input')?.value==='5'");
  await page.type(`tr[data-id="${beans}"] input`, 2);
  await page.type(`tr[data-id="${cups}"] input`, '');
  assert.equal(await page.text('#buy-sum'), '2 صنف · حوالي EGP 1,350 بآخر أسعار');
  assert.deepEqual(
    await page.all('[data-receive]', 'x.disabled'),
    ['false', 'false', 'true'],
    'nothing chosen: nothing to receive'
  );
  await page.click('#buy-copy');
  await page.wait('!!window.copied');
  assert.match(
    await page.run('window.copied'),
    /\*ألبان الدلتا\*\n- لبن: 5 لتر\n\n\*محمصة النيل\*\n- بن <b>: 2 كجم$/
  );
  await page.click('#buy-print');
  await page.wait('!!window.printed');
  const slip = await page.run('window.printed.html');
  assert.ok(slip.includes('بن &lt;b&gt;') && slip.includes('محمصة النيل') && !slip.includes('كوبايات'));
  await page.click('[data-group="1"] [data-receive]');
  await page.wait("!!document.querySelector('#p-go')");
  assert.deepEqual(
    await page.run(
      "[document.querySelector('[data-f=item_q]').value,document.querySelector('[data-f=qty]').value,document.querySelector('[data-f=cost]').placeholder,document.querySelector('#p-supplier').value,document.querySelector('#p-sup-label').textContent]"
    ),
    ['بن <b>', '2', '≈ 1200', 'محمصة النيل', 'المورد (اختياري)']
  );
  await page.shot('inventory-ar-receive');
  await page.click('#p-go');
  await page.wait("!!document.querySelector('.toast.err')");
  assert.equal((await boss('GET', 'inventory/deliveries')).count, 4, 'the price is typed, not guessed');
  await page.type('[data-f=cost]', 1300);
  await page.click('#p-go');
  await page.closed();
  await page.wait(`!document.querySelector('.stock-page tr[data-id="${beans}"]')`);
  const [got] = (await boss('GET', 'inventory/deliveries')).rows;
  assert.deepEqual(
    [got.supplier, got.total_cost, got.paid, got.lines[0].qty, got.lines[0].percent],
    ['محمصة النيل', 1300, true, 2000, 8.3]
  );
  console.log('PASS what to buy: days, amounts, copy, print and receive');

  // deliveries of one supplier, one of them opened; then the prices
  await page.click('#i-tabs [data-t=purchases]');
  await page.wait("document.querySelectorAll('[data-delivery]').length===5");
  assert.deepEqual(await page.all('#dl-supplier option', 'x.textContent'), [
    'كل الموردين',
    'محمصة النيل · EGP 4,400',
    'ألبان الدلتا · EGP 300',
    'من غير مورد مسجل · EGP 80',
  ]);
  await page.type('#dl-supplier', '0');
  await page.wait("document.querySelectorAll('[data-delivery]').length===3");
  assert.deepEqual(
    (await page.all('.stk-tiles .v')).map((x) => x.replace('EGP ', '')),
    ['4,400', '600']
  );
  await page.click(`[data-delivery="${got.id}"]`);
  await page.wait("!!document.querySelector('.modal .stk-small')");
  assert.match(await page.text('.modal .stk-small'), /بن <b> 2 كجم EGP 650\.00 \/ كجم ▲ 8\.3% EGP 1,300\.00/);
  await page.click('.modal [data-close]');
  await page.closed();
  await page.type('#dl-supplier', '*');
  await page.wait("document.querySelectorAll('[data-delivery]').length===5");
  await page.openPage('prices');
  await page.wait("!!document.querySelector('[data-price]')");
  assert.deepEqual(
    await page.all('[data-price] b'),
    ['بن <b>', 'كوبايات', 'لبن'],
    'the biggest rise is first'
  );
  await page.type('#pr-q', 'بن');
  assert.equal((await page.all('[data-price]')).length, 2);
  await page.click(`[data-price="${beans}"]`);
  await page.wait("!!document.querySelector('.modal .stk-small')");
  assert.deepEqual(await page.all('.modal tbody td:last-child'), [
    'EGP 650.00 / كجم ▲ 8.3%',
    'EGP 600.00 / كجم ▲ 20%',
    'EGP 500.00 / كجم',
  ]);
  await page.shot('inventory-ar-price');
  await page.click('.modal [data-close]');
  await page.closed();
  console.log('PASS deliveries and prices');

  // counts and waste
  await page.click('#i-tabs [data-t=losses]');
  await page.wait("!!document.querySelector('[data-count]')");
  assert.match(await page.text('[data-count]'), /جرد الليل/);
  assert.deepEqual(await page.all('#ct-late b'), ['كوبايات'], 'what nobody counted');
  await page.click('[data-count]');
  await page.wait("!!document.querySelector('.modal .rp-table')");
  assert.match(await page.text('.modal .rp-table'), /بن <b> 1\.8 كجم 1\.7 كجم −100 جم −EGP 51\.67/);
  await page.click('.modal [data-close]');
  await page.closed();
  await page.click('#ct-new');
  await page.wait("!!document.querySelector('#cnt-go')");
  await page.click('.modal [data-close]');
  await page.closed();
  await page.openPage('waste');
  await page.wait("!!document.querySelector('#ws-list tbody tr')");
  assert.match(await page.text('#ws-list tbody'), /لبن انسكب .*100 مل EGP 3\.00/);
  // the History's old "stock check" is a page of its own now
  await page.run("inv.tab='history';inv.hType='check';views.inventory.refresh(true);0");
  await page.wait(
    "document.querySelector('.stock-page').dataset.page==='check'&&!!document.querySelector('#tb table')"
  );
  // recipes: what has no recipe, and the dearest to make first
  await page.click('#i-tabs [data-t=recipes]');
  await page.wait("!!document.querySelector('#rc-rows [data-id]')");
  assert.deepEqual(await page.all('#rc-show button'), [
    'الكل 3',
    'من غير وصفة أو تكلفة 1',
    'تكلفته فوق 40% 1',
  ]);
  await page.type('#rc-sort', 'share');
  assert.deepEqual(await page.all('#rc-rows td:first-child b'), ['لاتيه', 'شاي', 'كيك']);
  await page.click('#rc-show [data-k=missing]');
  assert.deepEqual(await page.all('#rc-rows td:first-child b'), ['كيك']);
  // the history by days, a part at a time
  for (let n = 0; n < 65; n++)
    await boss('POST', 'inventory/waste', { ingredient_id: cups, qty: 0.01, category: 'other', note: 'x' });
  await page.click('#i-tabs [data-t=history]');
  await page.wait("!!document.querySelector('#hb [data-more]')");
  const entries = "document.querySelectorAll('#hb tbody tr:not(.stk-day)').length";
  assert.equal(await page.run(entries), 60);
  await page.click('#hb [data-more]');
  assert.ok((await page.run(entries)) > 65);
  assert.equal(await page.run("document.querySelectorAll('.stk-day').length"), 2);
  console.log('PASS counts, waste, recipes and history');

  // a cashier who may open the Inventory: the stock without its money, and no other page
  const { id } = await boss('POST', 'users', { name: 'Salma', role: 'cashier', pin: '7788' });
  await boss('PUT', 'permissions', { roles: { cashier: { inventory: true } } });
  const { token } = await boss('POST', 'login', { user_id: id, pin: '7788' });
  const hers = await inventory(1366, 768, 'inventory-cashier', token);
  assert.equal(await hers.run("!!document.querySelector('#i-tabs,#i-pages,#stk-kpi [data-go]')"), false);
  assert.equal((await hers.all('#stk-kpi .v')).length, 3);
  assert.ok(!(await hers.text('#inv')).includes('EGP'), 'no money');
  await hers.shot('inventory-cashier');

  // English on a phone
  await boss('PUT', 'settings', { language: 'en' });
  const phone = await inventory(390, 844, 'inventory-en-phone');
  const arabic = (s) =>
    s
      .replace(/بن <b>|لبن|كوبايات|محمصة النيل|ألبان الدلتا|لاتيه|شاي|كيك|مشروبات|جرد الليل/g, '')
      .match(/[\u0600-\u06ff]+/g);
  assert.deepEqual(
    await phone.everyPage((key, body) => assert.equal(arabic(body), null, key + ': ' + body)),
    PAGES
  );
  // a row is a card: every figure under its name, and nothing to scroll sideways
  await phone.click('#i-tabs [data-t=purchases]');
  await phone.wait("!!document.querySelector('[data-delivery]')");
  assert.deepEqual(
    await phone.run(
      "(()=>{const r=document.querySelector('[data-delivery]');return [getComputedStyle(r).display,r.cells[3].dataset.label,r.closest('.tbl-wrap').scrollWidth<=r.closest('.tbl-wrap').clientWidth+1]})()"
    ),
    ['grid', 'Total', true]
  );
  console.log('PASS a cashier, and English on a phone');
}

run('inventory-ui', test);
