'use strict';
// Run with electron tests/count-ui.js. What a stock count is worth in money: each item's average price, what is missing and what was found, while
// counting and for one item, and the difference in the profit when it is chosen. In both languages, and on a phone.
const assert = require('node:assert/strict');
const { till, run, screen } = require('./till-screen');

async function test() {
  const w = await till(),
    { boss } = w;
  await boss('PUT', 'settings', { language: 'ar', currency: 'EGP' });
  await boss('POST', 'shifts/open', {});
  const add = async (name, unit, ...bought) => {
    const { id } = await boss('POST', 'ingredients', { name, unit, cost: 0, stock: 0 });
    for (const total_cost of bought)
      await boss('POST', 'purchases', {
        pay_method: 'cash',
        lines: [{ ingredient_id: id, purchase_qty: 1, size: 1000, total_cost }],
      });
    return id;
  };
  const coffee = await add('بن', 'g', 100, 150), // 1 kg for 100, then 1 kg for 150: 125 a kilo
    milk = await add('لبن', 'ml', 40),
    cups = (await boss('POST', 'ingredients', { name: 'أكواب', unit: 'pcs', cost: 0, stock: 50 })).id;
  const today = new Date().toLocaleDateString('sv'),
    profit = async () => (await boss('GET', `reports/overview?from=${today}&to=${today}`)).current.net,
    before = await profit();

  const page = screen(1366, 768, 'count');
  const typed = page.type,
    text = page.text;
  const row = (id) => text(`#cnt-rows tr:has([data-id="${id}"])`);
  const closed = page.closed;
  await page.inventory(w.url, w.token());

  // the whole shelf
  await page.run('countModal();0');
  await page.wait("!!document.querySelector('#cnt-rows tr')");
  assert.match(await row(coffee), /متوسط السعر EGP 125\.00 \/ كجم/);
  assert.match(await row(cups), /لسه مفيش سعر مسجل/);
  assert.match(await text('#cnt-sum'), /مفيش فرق في الفلوس/);
  await typed(`[data-cf="${coffee}"]`, 1);
  await typed(`#cnt-rows [data-id="${coffee}"]`, 1800);
  assert.match(await text('#cd-' + coffee), /200 جم −EGP 25\.00$/);
  assert.equal(await text('#cnt-sum'), 'الخسارة −EGP 25.00');
  await typed(`[data-cf="${milk}"]`, 1);
  await typed(`#cnt-rows [data-id="${milk}"]`, 1100);
  await typed(`#cnt-rows [data-id="${cups}"]`, 40);
  assert.doesNotMatch(await text('#cd-' + cups), /EGP/, 'nothing is made up for an item with no cost');
  assert.equal(await text('#cnt-sum'), 'الخسارة −EGP 25.00 · زيادة +EGP 4.00 · الصافي −EGP 21.00');
  await page.shot('count-ar');
  await page.click('#cnt-go');
  await page.wait("!!document.querySelector('#cb-ok')");
  assert.match(await text('#modal-root .overlay:last-child'), /الخسارة −EGP 25\.00/);
  await page.click('#cb-ok');
  await page.wait(
    "/EGP 21\\.00/.test(document.querySelector('.modal')?.innerText)&&!document.querySelector('#cb-ok')"
  );
  assert.match(await text('.modal'), /200 جم −EGP 25\.00/);
  await page.shot('count-ar-result');
  const [first] = (await boss('GET', `inventory/counted?from=${today}&to=${today}`)).counts;
  assert.deepEqual(
    [first.missing, first.found, first.profit],
    [25, 4, false],
    'the same money as Counts and waste'
  );
  assert.equal(await profit(), before, 'the reported profit stays as it was');
  await page.run("document.querySelector('.modal [data-close]').click()");
  await closed();

  // one item, once the list behind the result has the counted amount
  await page.wait(`invById(${coffee})?.stock===1800`);
  await page.run(`fixModal(invById(${coffee}));0`);
  await page.wait("!!document.querySelector('#fx')");
  await typed('.modal [name=amt]', 1);
  await page.wait("/EGP/.test(document.querySelector('#fx-diff').textContent)");
  assert.match(await text('#fx-diff'), /الخسارة −EGP 224\.88$/);
  await page.shot('count-ar-one');
  // this one goes into the profit: 1799 g at 125 a kilo, and the next count starts with the same answer
  await page.run("document.querySelector('.modal [name=profit]').click();0");
  await page.click('#fx');
  await closed();
  assert.equal(await profit(), Math.round((before - 224.88) * 100) / 100, 'the profit goes down by it');
  await page.wait(`invById(${coffee})?.stock===1`);
  await page.run(`fixModal(invById(${milk}));0`);
  await page.wait("!!document.querySelector('#fx')");
  assert.equal(await page.run("document.querySelector('.modal [name=profit]').checked"), true);
  await page.run("document.querySelector('.modal [data-m=entry]').click();0");
  assert.equal(await page.run("!!document.querySelector('#fx-diff')"), false, 'a typing mistake is no loss');
  await page.run("document.querySelector('.modal [data-close]').click()");
  await closed();

  // the difference has a line of its own in the reports, the shift and what is printed
  const difference = /فرق الجرد −EGP 224\.88/,
    { shift } = await boss('GET', 'shifts/current');
  await page.go(w.url, 'reports');
  await page.wait("!!document.querySelector('.rp-sections [data-section=profit]')");
  await page.click('.rp-sections [data-section=profit]');
  await page.wait("!!document.querySelector('#rep-body .pl.net')");
  assert.match(await text('#rep-body'), difference);
  await page.shot('count-ar-report');
  await page.go(w.url, 'shift');
  await page.wait("!!document.querySelector('.card.kpi')");
  assert.match(await text('#main'), difference);
  await page.shot('count-ar-shift');
  assert.equal(shift.totals.variance, -224.88);
  // leaving the Shift before it has loaded says nothing
  await page.run("go('settings');go('shift');go('settings');new Promise(r=>setTimeout(r,600))");
  assert.deepEqual(await page.all('#toasts .toast.err'), []);

  // English on a phone
  await boss('PUT', 'settings', { language: 'en' });
  await boss('POST', 'inventory/count', {
    lines: [{ ingredient_id: coffee, counted: 1800 }],
    category: 'unknown',
    note: 'found',
  });
  const phone = screen(390, 844, 'count-phone');
  await phone.inventory(w.url, w.token());
  await phone.run('countModal();0');
  await phone.wait("!!document.querySelector('#cnt-rows tr')");
  await phone.run(
    `(()=>{document.querySelector('[data-cf="${coffee}"]').value='1';const x=document.querySelector('#cnt-rows [data-id="${coffee}"]');x.value='1700';x.dispatchEvent(new Event('input',{bubbles:true}));return true})()`
  );
  assert.equal(await phone.text('#cnt-sum'), 'Loss −EGP 12.50');
  await phone.shot('count-en-phone');
  assert.ok(
    await phone.run(
      "[...document.querySelectorAll('#cnt-rows input')].every(x=>x.offsetWidth>150)&&(x=>x.scrollWidth<=x.clientWidth+1)(document.querySelector('.cnt-table').parentElement)"
    ),
    'the number typed can be read, and nothing is cut off'
  );
}

run('count-ui', test);
