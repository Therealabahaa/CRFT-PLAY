'use strict';
// Run with electron tests/delivery-fixes-ui.js. A delivery entered by mistake: opened from Purchases, Bills to pay and History, corrected in
// the window it was received in, and removed. In both languages and on a phone.
const assert = require('node:assert/strict');
const { till, run, screen } = require('./till-screen');

async function test() {
  const w = await till(),
    { boss } = w;
  await boss('PUT', 'settings', { language: 'ar', currency: 'EGP' });
  await boss('PUT', 'settings', { payment_method: { add: 'InstaPay' } });
  const { shift } = await boss('POST', 'shifts/open', {});
  const item = async (name, unit) =>
    (await boss('POST', 'ingredients', { name, unit, cost: 0, stock: 0 })).id;
  const beans = await item('بن', 'g'),
    milk = await item('لبن', 'ml');
  for (const name of ['محمصة النيل', 'ألبان الدلتا']) await boss('POST', 'suppliers', { name });
  const buy = async (lines, more = {}) =>
    (
      await boss('POST', 'purchases', {
        supplier: 'محمصة النيل',
        pay_method: 'drawer',
        lines: lines.map(([ingredient_id, purchase_qty, total_cost]) => ({
          ingredient_id,
          purchase_qty,
          total_cost,
          size: 1000,
        })),
        ...more,
      })
    ).id;
  await buy([[beans, 1, 500]]);
  const wrong = await buy([
      [beans, 50, 1200],
      [milk, 10, 300],
    ]),
    owed = await buy([[milk, 5, 200]], { on_account: true, supplier: 'ألبان الدلتا' });
  const stock = async (id) => (await boss('GET', 'ingredients')).find((g) => g.id === id);

  const inventory = async (width, height, name) => {
    const page = screen(width, height, name);
    await page.inventory(w.url, w.token());
    page.purchases = async (tab) => {
      await page.click('#i-tabs [data-t=purchases]');
      await page.wait(`!!document.querySelector('#i-pages [data-p=${tab}]')`);
      await page.click(`#i-pages [data-p=${tab}]`);
    };
    return page;
  };

  // the list → the delivery → correct it: 5 kg, not 50
  const page = await inventory(1366, 768, 'fix-ar');
  await page.purchases('deliveries');
  await page.wait("document.querySelectorAll('tr[data-delivery]').length===3");
  await page.click(`tr[data-delivery="${wrong}"]`);
  await page.wait("!!document.querySelector('#dw-correct')");
  await page.shot('delivery-ar-window');
  await page.click('#dw-correct');
  await page.wait("!!document.querySelector('#p-go')");
  assert.equal(await page.text('.modal-h h3'), 'تعديل التوريد #' + wrong);
  assert.deepEqual(await page.all('#pl [data-f=item_q]', 'x.value'), ['بن', 'لبن']);
  assert.deepEqual(await page.all('#pl [data-f=qty]', 'x.value'), ['50', '10']);
  assert.deepEqual(await page.all('#pl [data-f=cost]', 'x.value'), ['1200', '300']);
  assert.deepEqual(await page.all('#p-source, #p-supplier', 'x.value'), ['drawer', 'محمصة النيل']);
  await page.shot('delivery-ar-correct');
  await page.click('#p-go'); // nothing was changed: it says so and stays open
  await page.wait("!!document.querySelector('.toast.err')");
  await page.type('[data-i="0"] [data-f=qty]', 5);
  await page.type('#p-source', 'bank:instapay');
  await page.click('#p-go');
  await page.closed();
  assert.deepEqual([(await stock(beans)).stock, (await stock(milk)).stock], [6000, 15000]);
  assert.equal((await boss('GET', 'shifts/current')).shift.expected_now, -500);
  await page.wait(`document.querySelector('tr[data-delivery="${wrong}"]')?.innerText.includes('إنستا باي')`);
  await page.click(`tr[data-delivery="${wrong}"]`);
  await page.wait("!!document.querySelector('.dw-was')");
  assert.match(await page.text('.dw-was'), /عدّله .+ كان: محمصة النيل · بن 50 كجم، لبن 10 لتر · EGP 1,500/);

  // remove it: what comes out and where the money goes, then it is gone, with who removed it
  await page.click('#dw-remove');
  await page.wait("!!document.querySelector('#dw-go')");
  assert.deepEqual(await page.all('#dw-stock tbody tr'), [
    'بن 5 كجم 6 كجم ← 1 كجم',
    'لبن 10 لتر 15 لتر ← 5 لتر',
  ]);
  assert.deepEqual(await page.all('#dw-money li'), ['EGP 1,500.00 هترجع لـ إنستا باي.']);
  await page.shot('delivery-ar-remove');
  await page.type('#dw-why', 'موصلش');
  await page.click('#dw-go');
  await page.closed();
  await page.wait("document.querySelectorAll('tr[data-delivery]').length===2");
  assert.deepEqual([(await stock(beans)).stock, (await stock(beans)).cost], [1000, 0.5]);
  assert.match(await page.text('#dl-removed summary'), /توريدات اتمسحت \(1\)/);
  await page.click('#dl-removed summary');
  assert.match(await page.text('#dl-removed'), new RegExp(`#${wrong} محمصة النيل .+ موصلش EGP 1,500`));
  await page.shot('delivery-ar-removed');
  console.log('PASS corrected and removed from Purchases');

  // from Bills to pay: part of it is paid, so how it was paid is not asked again
  await boss('POST', 'payables/pay', { purchase_ids: [owed], amount: 50, owed: 200, method: 'cash' });
  await page.purchases('bills');
  await page.wait(`!!document.querySelector('.bill-open[data-delivery="${owed}"]')`);
  const ticked = () => page.run(`document.querySelector('[data-b="${owed}"]').checked`);
  await page.click(`.bill-open[data-delivery="${owed}"]`);
  await page.wait("!!document.querySelector('#dw-correct')");
  assert.equal(await ticked(), true, 'opening a bill does not untick it');
  await page.click('#dw-correct');
  await page.wait("!!document.querySelector('#p-settled')");
  assert.match(await page.text('#p-settled'), /اتدفع EGP 50/);
  assert.equal(await page.run("document.querySelector('#p-mode').offsetParent"), null);
  await page.shot('delivery-ar-part-paid');
  await page.type('[data-i="0"] [data-f=cost]', 120);
  await page.click('#p-go');
  await page.closed();
  assert.equal((await boss('GET', 'payables')).total, 70);
  console.log('PASS a bill that is partly paid');

  // from History, in English on a phone, after the drawer was closed and some of it was used
  await boss('POST', `shifts/${shift.id}/close`, { counted_cash: 0 });
  await boss('PUT', 'settings', { language: 'en' });
  await boss('POST', 'inventory/adjust', {
    ingredient_id: beans,
    change: -400,
    category: 'other',
    note: 'used',
  });
  const phone = await inventory(390, 844, 'fix-en-phone');
  await phone.click('#i-tabs [data-t=history]');
  await phone.wait("!!document.querySelector('#hb [data-delivery]')");
  await phone.click('#hb tr:last-child [data-delivery]');
  await phone.wait("!!document.querySelector('#dw-remove')");
  await phone.shot('delivery-en-phone');
  await phone.click('#dw-remove');
  await phone.wait("!!document.querySelector('#dw-go')");
  assert.deepEqual(await phone.all('#dw-stock tbody tr'), [
    'بن 1 kg 600 g → -400 g Some of it was already used or sold. Count it after this.',
  ]);
  assert.match(
    await phone.text('#dw-money'),
    new RegExp(`paid from the drawer of shift #${shift.id}, which is counted and closed`)
  );
  await phone.shot('delivery-en-phone-remove');
  await phone.click('.modal [data-close]');
  await phone.closed();
  await phone.click('#hb tr:last-child [data-delivery]');
  await phone.wait("!!document.querySelector('#dw-correct')");
  await phone.click('#dw-correct');
  await phone.wait("!!document.querySelector('#p-settled')");
  assert.match(await phone.text('#p-settled'), /total has to stay EGP 500/);
  assert.doesNotMatch((await phone.text('.modal')).replace(/بن/g, ''), /[\u0600-\u06ff]/);
  await phone.shot('delivery-en-phone-correct');
  console.log('PASS from History on a phone');
}

run('delivery-fixes-ui', test);
