'use strict';
// Run with electron tests/device-jobs-ui.js. 🔗 What each linked device is for, as people see it: choosing it, the kitchen's screen with nobody signed
// in, a waiter's tablet, the warning about an order that was not sent, and a new device in the place of an old one. In both languages.
const assert = require('node:assert/strict');
const { world } = require('./main-copy-world');
const { run, screen, errors } = require('./main-copy-screen');

const after = [];
const type = (sel, v) =>
  `(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`;

async function test() {
  const w = await world({ after: (fn) => after.push(fn) }, 'jobs-ui'),
    pc = await w.pc('PC-A');
  await pc.login();
  const boss = (m, p, b) => pc.api(m, '/api/' + p, pc.token, b);
  await boss('PUT', 'settings', { language: 'en', cafe_name: 'Beans', currency: 'EGP' });
  const latte = await boss('POST', 'items', { name: 'Latte', price: 80 }),
    mona = (await boss('POST', 'users', { name: 'Mona', role: 'cashier', pin: '1122' })).id;
  await boss('POST', 'shifts/open', {});
  await boss('PUT', 'cloud', { on: true });
  await boss('POST', 'cloud/main', { on: true });

  const owner = screen(1240, 'owner');
  await owner.open(pc.url, pc.token);
  await owner.wait("!!document.querySelector('[data-stab=cloud]')");
  await owner.click('[data-stab=cloud]');
  await owner.wait("!!document.querySelector('#cl-tablet')", 300);
  await owner.click('#cl-tablet');
  await owner.wait("document.querySelectorAll('[data-job]').length === 3");
  assert.equal(await owner.run("document.querySelector('[data-job=waiter]').disabled"), true);
  assert.match(await owner.text('[data-job=waiter]'), /switch on attendants/);
  await owner.shot('job-pick');
  await owner.click('.modal [data-close]');
  await boss('PUT', 'settings', { tables_on: '1', waiters_on: '1' });
  const table = (await boss('POST', 'tables', { name: 'T1', seats: 4 })).id;
  await owner.wait("state.settings.waiters_on === '1'");

  // the owner makes a link for it; the device opens it, and types the PIN and a name
  const link = async (job, name, width, start = null) => {
    if (start) await start();
    else {
      await owner.wait("!!document.querySelector('#cl-tablet') && !document.querySelector('.modal')");
      await owner.click('#cl-tablet');
      await owner.wait(`!!document.querySelector('[data-job="${job}"]:not(:disabled)')`);
      await owner.click(`[data-job="${job}"]`);
    }
    await owner.wait("!!document.querySelector('#cl-pin')");
    const url = await owner.run("document.querySelector('.modal input[readonly]').value"),
      pin = await owner.run("document.querySelector('#cl-pin').textContent"),
      it = screen(width, name + job);
    await it.win.loadURL(url);
    await it.wait("document.querySelector('#b')?.textContent.length > 2");
    if (start) {
      assert.equal(await it.run("document.querySelector('#name').offsetParent === null"), true);
      await it.shot('job-replace-device');
      await owner.shot('job-replace-link');
    } else await it.run(type('#name', name));
    await it.run(type('#pin', pin));
    await it.click('#b');
    await owner.click('.modal [data-close]');
    return it;
  };

  const kitchen = await link('kitchen', 'Kitchen', 1180);
  await kitchen.wait("!!document.querySelector('.kitchen')", 250);
  await kitchen.wait("document.querySelector('.conn')?.classList.contains('on')");
  assert.equal(await kitchen.run("!!document.querySelector('.side, .nav, #b-clear')"), false);
  await kitchen.run('window.beeps = 0; beep = () => { window.beeps++; }; 0');
  await boss('POST', 'orders', {
    type: 'dine_in',
    table_id: table,
    note: 'No sugar',
    items: [{ item_id: latte.id, qty: 2, note: 'Extra hot' }],
  });
  await boss('POST', 'orders', { type: 'takeaway', items: [{ item_id: latte.id, qty: 1 }] });
  await kitchen.wait("document.querySelectorAll('.kcard').length === 2");
  assert.ok((await kitchen.run('window.beeps')) >= 1, 'a new order is heard');
  await kitchen.shot('job-kitchen');
  assert.doesNotMatch(await kitchen.text('#main'), /80|160|Not paid/, 'no money');
  await kitchen.run("[...document.querySelectorAll('[data-step=ready]')].forEach((b) => b.click())");
  await kitchen.wait("document.querySelectorAll('.kcard.ready').length === 2");
  assert.equal(await kitchen.run("document.querySelectorAll('[data-pay]').length"), 0);
  assert.equal(await kitchen.run("document.querySelectorAll('[data-step=done]').length"), 1, 'the table’s');
  await kitchen.shot('job-kitchen-ready');

  const waiter = await link('waiter', 'Terrace', 820);
  await waiter.wait("!!document.querySelector('#si-staff')", 250);
  assert.match(await waiter.text('.si-panel'), /for attendants/);
  await waiter.shot('job-waiter-signin');
  await waiter.run(
    `document.querySelector('#si-staff').value='${mona}';document.querySelector('#si-staff').dispatchEvent(new Event('change'))`
  );
  await waiter.run(type('#si-pw', '1122'));
  await waiter.click('#si-go');
  await waiter.wait("!!document.querySelector('.nav a')", 200);
  assert.deepEqual(
    await waiter.run("[...document.querySelectorAll('.nav a')].map((a) => a.dataset.view).sort()"),
    ['clock', 'pos', 'reservations', 'tables']
  );
  await waiter.wait("document.querySelector('#main').innerText.includes('T1')");
  await waiter.shot('job-waiter');
  // an order that is not sent
  await waiter.run(`loadMenu().then(() => pos.cart.push(cartLine(state.menu.items[0], [], '', 2)));0`);
  await unsent();
  async function unsent() {
    for (let i = 0; i < 100; i++) {
      if ((await boss('GET', 'tablets')).tablets[1].unsent === 2) return;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    throw Error('it did not say so');
  }
  await owner.open(pc.url, pc.token);
  await owner.wait("!!document.querySelector('[data-stab=cloud]')");
  await owner.click('[data-stab=cloud]');
  await owner.wait("document.querySelectorAll('[data-device]').length === 2", 200);
  await owner.run("document.querySelector('#cl-devices').scrollIntoView({ block: 'center' })");
  await owner.shot('job-list');
  await owner.run("document.querySelectorAll('[data-device]')[1].click()");
  await owner.wait("!!document.querySelector('#dv-remove')");
  await owner.shot('job-change');
  await owner.click('#dv-remove');
  await owner.wait("!!document.querySelector('#cb-ok')");
  assert.match(await owner.run("[...document.querySelectorAll('.modal')].at(-1).innerText"), /not sent yet/);
  await owner.shot('job-remove');
  await owner.run("[...document.querySelectorAll('.modal')].at(-1).querySelector('[data-close]').click()");

  // a new tablet in its place: the old one is out by itself
  const fresh = await link('waiter', 'New', 820, async () => {
    await owner.click('#dv-replace');
    await owner.wait("!!document.querySelector('#cb-ok')");
    await owner.click('#cb-ok');
  });
  await fresh.wait("/for attendants/.test(document.querySelector('.si-panel')?.innerText)", 250);
  await waiter.wait("!document.querySelector('.nav')", 250);
  assert.deepEqual(
    (await boss('GET', 'tablets')).tablets.map((x) => [x.name, x.job]),
    [
      ['Kitchen', 'kitchen'],
      ['Terrace', 'waiter'],
    ]
  );

  // Arabic, and another job for the kitchen's screen: it starts again by itself
  await boss('PUT', 'settings', { language: 'ar' });
  owner.win.setSize(820, 900);
  await owner.open(pc.url, pc.token);
  await owner.wait("!!document.querySelector('[data-stab=cloud]')");
  await owner.click('[data-stab=cloud]');
  await owner.wait("document.querySelectorAll('[data-device]').length === 2", 200);
  await owner.run("document.querySelector('#cl-devices').scrollIntoView({ block: 'center' })");
  await owner.shot('job-list-ar');
  await kitchen.wait("document.documentElement.lang === 'ar' && !!document.querySelector('.kcard')", 200);
  await kitchen.shot('job-kitchen-ar');
  await owner.click('#cl-tablet');
  await owner.wait("!!document.querySelector('[data-job]')");
  await owner.shot('job-pick-ar');
  await owner.click('.modal [data-close]');
  await owner.click('[data-device]');
  await owner.wait("!!document.querySelector('#dv-save')");
  await owner.shot('job-change-ar');
  await owner.click('[name=dv-job][value=""]');
  await owner.click('#dv-save');
  await owner.wait("!!document.querySelector('#cb-ok')");
  await owner.click('#cb-ok');
  await kitchen.wait("!!document.querySelector('#si-staff')", 250);

  // the lounge Wi-Fi: Settings → Linked devices, and the code typed on a tablet
  await owner.wait("!document.querySelector('.modal')");
  await owner.open(pc.url, pc.token);
  await owner.wait("!!document.querySelector('[data-stab=devices]')");
  await owner.click('[data-stab=devices]');
  await owner.wait("!!document.querySelector('#dv-new')");
  await owner.click('#dv-new');
  await owner.wait("!!document.querySelector('[data-job=kitchen]')");
  await owner.click('[data-job=kitchen]');
  await owner.wait("!!document.querySelector('#dv-code')");
  const wifi = screen(820, 'wifi');
  wifi.win.webContents.session.webRequest.onBeforeSendHeaders((d, go) =>
    go({ requestHeaders: { ...d.requestHeaders, 'x-test-remote': '1' } })
  );
  await wifi.win.loadURL(pc.url);
  await wifi.wait("!!document.querySelector('#ld-code')");
  await wifi.shot('job-wifi-link');
  await wifi.run(type('#ld-code', await owner.run("document.querySelector('#dv-code').textContent")));
  await wifi.click('#ld-go');
  await wifi.wait("document.activeElement.id === 'ld-name' && !!document.querySelector('.si-status.bad')");
  await wifi.run(type('#ld-name', 'Bar'));
  await wifi.click('#ld-go');
  await wifi.wait("!!document.querySelector('.kitchen .kcard')", 200);
  await owner.click('.modal [data-close]');
  await owner.wait("document.querySelector('#dv-list')?.innerText.includes('Bar')");
  await owner.shot('job-wifi-list-ar');
  await owner.click('[data-device]');
  await owner.wait("!!document.querySelector('#dv-remove')");
  await owner.click('#dv-remove');
  await owner.wait("!!document.querySelector('#cb-ok')");
  await owner.click('#cb-ok');
  await wifi.wait("!!document.querySelector('.link-device')", 200); // locked out at once
  assert.deepEqual(errors, []);
}

run('What each device is for', test, after);
