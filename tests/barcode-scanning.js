'use strict';

// Barcode scanners on the till and in Receive stock, including scanners that pause in the middle of a code.
// Run with node -r ./tests/isolate.js tests/barcode-scanning.js (it opens the app in the repository's Electron).
const assert = require('node:assert/strict');

// Sends keys with controlled event timestamps, independently of OS scheduling and machine load.
// keys: [key, gap before it in ms]; a field receives the typed characters as a person or scanner would.
function press(target, keys, start) {
  let t = start;
  const field = target.matches?.('input') ? target : null;
  for (const [key, gap] of keys) {
    t += gap;
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'timeStamp', { value: t });
    target.dispatchEvent(event);
    if (field && key.length === 1 && !event.defaultPrevented) {
      field.value += key;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }
  return t;
}
// A scan of code: 8 ms between keys, with the listed pauses (index → ms) where a slow or wireless scanner hesitates.
const scanKeys = (code, pauses = {}, first = 400, enter = true) => [
  ...[...code].map((key, i) => [key, i ? (pauses[i] ?? 8) : first]),
  ...(enter ? [['Enter', 8]] : []),
];
const typeKeys = (text, gap) => [...text].map((key) => [key, gap]);

async function receiving(run, cases) {
  const out = [];
  for (const c of cases) {
    await run('document.querySelectorAll("#modal-root .overlay").forEach(o=>o.remove())');
    await run('loadIngs().then(()=>receiveModal(activeIngs().find(g=>g.name==="Water").id))');
    out.push(
      await run(`(async () => {
        const press = ${press.toString()};
        for (let n = 0; n < 40 && !document.querySelector('#pl [data-f=cost]'); n++) await new Promise(r => setTimeout(r, 25));
        const field = document.querySelector('#pl [data-f=cost]');
        field.value = ${JSON.stringify(c.cost)};
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.focus();
        press(field, ${JSON.stringify(c.keys)}, 1000);
        await new Promise(r => setTimeout(r, 450)); // past the wait for a scanner that sends no Enter
        const names = [...document.querySelectorAll('#pl [data-f=item_q]')].map(i => i.value);
        return {
          cost: document.querySelector('#pl tr[data-i="0"] [data-f=cost]').value,
          chooser: !!document.querySelector('[data-g]'),
          lines: names,
        };
      })()`)
    );
  }
  return out;
}

async function till(run, cases) {
  const out = [];
  for (const c of cases) {
    out.push(
      await run(`(async () => {
        const press = ${press.toString()};
        document.querySelectorAll('#modal-root .overlay').forEach(o => o.remove());
        pos.cart = []; drawCart();
        const box = document.querySelector('#pos-q');
        box.value = ${JSON.stringify(c.box ?? '')};
        let target = box;
        if (${JSON.stringify(c.where)} === 'page') { box.blur(); target = document.body; } else box.focus();
        press(target, ${JSON.stringify(c.keys)}, 1000);
        await new Promise(r => setTimeout(r, 450));
        return { cart: pos.cart.map(l => l.name + ' × ' + l.qty), dialog: !!document.querySelector('#modal-root .overlay') };
      })()`)
    );
  }
  return out;
}

async function observe(app) {
  const { BrowserWindow } = require('electron');
  const { setTimeout: delay } = require('node:timers/promises');
  const { TEST_PORT, TEST_TOKEN } = process.env;
  assert.match(TEST_PORT, /^\d+$/);
  app.setPath('userData', process.env.LOCALAPPDATA);
  app.disableHardwareAcceleration();
  await app.whenReady();
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  const run = (script) => win.webContents.executeJavaScript(script);
  const url = 'http://127.0.0.1:' + TEST_PORT;
  await win.loadURL(url);
  await run("sessionStorage.setItem('kurToken'," + JSON.stringify(TEST_TOKEN) + ')');
  await win.loadURL(url + '/?test=en#pos');
  for (let n = 0; n < 100 && !(await run("!!document.querySelector('#pos-items .tile')")); n++) await delay(50);
  assert.ok(
    await run("!!document.querySelector('#pos-items .tile')"),
    await run('document.body.innerText.slice(-180)')
  );

  const shared = '21001',
    juice = '6221000000011';
  const received = await receiving(run, [
    { cost: '300', keys: scanKeys(shared) },
    { cost: '300', keys: scanKeys(shared, { 2: 60 }) },
    { cost: '300', keys: scanKeys(shared, { 2: 61 }) },
    { cost: '300', keys: scanKeys(shared, { 2: 84 }) },
    { cost: '300', keys: scanKeys(shared, { 2: 150 }) },
    { cost: '300', keys: scanKeys(juice, { 1: 70, 5: 95, 9: 140 }) },
    { cost: '300', keys: scanKeys(juice, { 4: 90 }, 400, false) }, // a scanner that sends no Enter
    { cost: '', keys: [...typeKeys('1500', 130), ['Enter', 200]] }, // a price typed by a person stays
    { cost: '', keys: [...typeKeys('45', 150), ...scanKeys(juice, { 6: 80 }, 250)] }, // typed, then a scan
    { cost: '', keys: [...typeKeys('21001', 110), ['Enter', 150]] }, // a person typing a code-like price
  ]);
  const tilled = await till(run, [
    { where: 'page', keys: scanKeys(juice) },
    { where: 'page', keys: scanKeys(juice, { 2: 84, 7: 120 }) },
    { where: 'page', keys: scanKeys(juice, { 3: 90 }, 400, false) },
    { where: 'box', keys: scanKeys(juice, { 2: 84 }) },
    { where: 'box', box: 'ju', keys: scanKeys(juice, { 2: 84, 8: 100 }) },
    { where: 'page', keys: [...typeKeys('6221000000011', 140), ['Enter', 150]] }, // typed slowly on the page: not a scan
  ]);
  // A barcode given to an item whose stock is not set up: the editor goes straight on to setting up its stock.
  await run("go('menu')");
  for (let n = 0; n < 100 && !(await run('!!views.menu.data?.items')); n++) await delay(50);
  const editor = await run(`(async () => {
    const wait = async (ok) => { for (let n = 0; n < 120 && !ok(); n++) await new Promise(r => setTimeout(r, 25)); };
    itemModal(views.menu.data.items.find(i => i.name === 'Rice'));
    await wait(() => document.querySelector('#modal-root [name=barcode]'));
    const box = document.querySelector('#modal-root [name=barcode]');
    box.value = '6221000000035';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#modal-root #save').click();
    const stock = () => [...document.querySelectorAll('#modal-root .overlay')].some(o => o.textContent.includes('Stock — Rice') || o.textContent.includes('المخزون — Rice'));
    await wait(stock);
    return { stockDialog: stock() };
  })()`);
  // Only key items are tracked here: a delivery of an untracked item says that its stock does not change.
  await run('document.querySelectorAll("#modal-root .overlay").forEach(o=>o.remove())');
  await run('loadIngs().then(()=>receiveModal(activeIngs().find(g=>g.name==="Sugar").id))');
  const untracked = await run(`(async () => {
    for (let n = 0; n < 40 && !document.querySelector('#pl [data-f=qty]'); n++) await new Promise(r => setTimeout(r, 25));
    for (const [f, v] of [['qty', '2'], ['cost', '50']]) {
      const box = document.querySelector('#pl [data-f=' + f + ']');
      box.value = v;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return document.querySelector('#pb-0').textContent;
  })()`);
  console.log(JSON.stringify({ received, tilled, editor, untracked }));
}

if (process.versions.electron) {
  const { app } = require('electron');
  observe(app).then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    }
  );
} else {
  const test = require('node:test');
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  require('./isolate');
  // Phase 8 runs the same checks with the Arabic interface: scanning must not depend on the language.
  for (const language of ['en', 'ar'])
    test(
      'Scanners that pause mid-code still add the product, and a new barcode leads to stock setup (' +
        language +
        ')',
      async (t) => {
        const { request, token, port } = await require('./test-cafe')(t);
        await request('PUT', '/api/settings', { barcode_sales: '1', language });
        await request('POST', '/api/shifts/open', {});
        for (const name of ['Water', 'Soda'])
          await request('POST', '/api/items', {
            name,
            barcode: '21001',
            price: 10,
            unit_cost: 3,
            opening_qty: 50,
          });
        await request('POST', '/api/items', {
          name: 'Juice',
          barcode: '6221000000011',
          price: 12,
          unit_cost: 6,
          opening_qty: 50,
        });
        await request('POST', '/api/items', { name: 'Rice', price: 20 });
        await request('POST', '/api/ingredients', { name: 'Sugar', unit: 'g', cost: 0.02 });
        await request('PUT', '/api/inventory/tracking', { mode: 'key' });
        const purchases = await request('GET', '/api/purchases');
        const env = { ...process.env, TEST_PORT: String(port), TEST_TOKEN: token() };
        delete env.ELECTRON_RUN_AS_NODE;
        const { stdout } = await promisify(execFile)(require('electron'), [__filename], {
          env,
          timeout: 90000,
          windowsHide: true,
        });
        const { received, tilled, editor, untracked } = JSON.parse(stdout.trim().split('\n').pop());
        t.diagnostic(JSON.stringify({ received, tilled, editor, untracked }));
        const chooser = { cost: '300', chooser: true, lines: ['Water'] };
        assert.deepEqual(
          received.slice(0, 5),
          [chooser, chooser, chooser, chooser, chooser],
          'shared code, any pause'
        );
        assert.deepEqual(
          received[5],
          { cost: '300', chooser: false, lines: ['Water', 'Juice'] },
          'three pauses'
        );
        assert.deepEqual(received[6], { cost: '300', chooser: false, lines: ['Water', 'Juice'] }, 'no Enter');
        assert.deepEqual(
          received[7],
          { cost: '1500', chooser: false, lines: ['Water'] },
          'a typed price stays'
        );
        assert.deepEqual(
          received[8],
          { cost: '45', chooser: false, lines: ['Water', 'Juice'] },
          'typed, then scanned'
        );
        assert.deepEqual(
          received[9],
          { cost: '21001', chooser: false, lines: ['Water'] },
          'typed at a person’s pace'
        );
        const one = { cart: ['Juice × 1'], dialog: false };
        assert.deepEqual(tilled.slice(0, 5), [one, one, one, one, one], 'till scans');
        assert.deepEqual(
          tilled[5],
          { cart: [], dialog: false },
          'slow typing on the till page is not a scan'
        );
        assert.deepEqual(
          editor,
          { stockDialog: true },
          'a new barcode on an item without stock opens its stock setup'
        );
        assert.equal(
          untracked,
          language === 'ar'
            ? 'غير متتبَّع — بتتسجل التكلفة والمخزون مش بيتغير'
            : 'Not tracked — the cost is recorded, the stock stays as it is'
        );
        assert.equal(
          (await request('GET', '/api/menu?all=1')).items.find((i) => i.name === 'Rice').barcode,
          '6221000000035'
        );
        assert.deepEqual(await request('GET', '/api/purchases'), purchases, 'nothing was received');
      }
    );
}
