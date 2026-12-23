'use strict';

const assert = require('node:assert/strict');

// Exercise actual dialogs on a disposable POS page. Capture both outbound payloads
// at their normal boundaries so the synthetic menu items never reach the database.
module.exports = async function checkPosOptions({ run, click, fill, shot }, language) {
  const product = {
    id: 901,
    name: 'Test blend',
    price: 40,
    sizes: [{ name: 'Large', price: 60 }],
    options: [
      { name: 'Plain', pick: true, price: 0 },
      { name: 'Mint & "lime"', pick: true, price: 3 },
      { name: '<Extra>', price: 2 },
    ],
  };
  const weighted = { ...product, id: 902, by_weight: true, sizes: [] };
  await run("go('pos')");
  await run("posReset();pos.channel='store';pos.type='takeaway';drawCart()");
  await run('addToCart(' + JSON.stringify(product) + ')');
  assert.equal(await run('document.documentElement.lang'), language);
  assert.equal(await run("document.querySelector('#oadd').disabled"), true);
  assert.equal(await run("document.querySelector('#opts .chip').dataset.n"), '<Extra>');
  assert.equal(await run("document.querySelector('#opts extra')"), null);
  await click('#opick .chip');
  await click('#opick .chip:last-child');
  await click('#opts .chip');
  assert.equal(await run("document.querySelectorAll('#opick .on').length"), 1);
  assert.equal(await run("document.querySelector('#oadd').disabled"), false);
  await shot('pos-options-' + language);
  await fill('note', 'No ice');
  await click('#oadd');
  await run('addToCart(' + JSON.stringify(weighted) + ')');
  await click('#wquick [data-g="250"]');
  assert.equal(await run("document.querySelector('#oadd').disabled"), true);
  await click('#opick .chip');
  await click('#opts .chip');
  await shot('pos-weight-' + language);
  await click('#oadd');
  assert.deepEqual(await run('pos.cart.map(line=>line.unit)'), [65, 12]);

  const payloads = await run(`(async () => {
    const originalPay = payModal, originalApi = api;
    const captured = {}, stop = new Error('Captured edit');
    try {
      pos.cart[0].to_go = true;
      pos.cart[1].qty = 2;
      pos.cart[1].staff = true;
      payModal = (_total, payload) => { captured.create = payload.items; };
      await submitCart();
      pos.edit = { id: 903, started: false, paid: false };
      api = async (path, method, body) => {
        if (path !== '/api/orders/903/items' || method !== 'PUT') return originalApi(path, method, body);
        captured.edit = body.items;
        throw stop;
      };
      try { await submitCart(); } catch (err) { if (err !== stop) throw err; }
      return captured;
    } finally {
      payModal = originalPay;
      api = originalApi;
      posReset();
      drawCart();
    }
  })()`);
  const expected = [
    {
      item_id: 901,
      to_go: true,
      qty: 1,
      size: 'Large',
      grams: 0,
      options: ['Mint & "lime"', '<Extra>'],
      note: 'No ice',
    },
    {
      item_id: 902,
      to_go: false,
      qty: 2,
      size: '',
      grams: 250,
      options: ['Plain', '<Extra>'],
      note: '',
      staff: true,
    },
  ];
  assert.deepEqual(payloads.create, expected);
  assert.deepEqual(payloads.edit, expected);
  console.log('PASS regular and weighted options, create and edit item payloads in ' + language);
};
