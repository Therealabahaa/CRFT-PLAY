'use strict';
// Run with electron tests/main-copy-ui.js. ☁️ "Always on" as people see it: the owner switches it on and adds a tablet, the tablet connects and
// sells, the bar when the internet goes, and what the owner should check afterwards. In both languages.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { world } = require('./main-copy-world');
const { run, screen, errors } = require('./main-copy-screen');

const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const after = [];

async function test() {
  const w = await world({ after: (fn) => after.push(fn) }, 'ui'),
    pc = await w.pc('PC-A');
  await pc.login();
  await pc.api('PUT', '/api/settings', pc.token, { language: 'en', cafe_name: 'Beans', currency: 'EGP' });
  const latte = await pc.api('POST', '/api/items', pc.token, { name: 'Latte', price: 80 });
  await pc.api('POST', '/api/shifts/open', pc.token, {});
  const { vault } = await pc.api('PUT', '/api/cloud', pc.token, { on: true });
  const owner = screen(1240, 'owner');
  await owner.open(pc.url, pc.token);
  await owner.run("document.querySelector('.modal [data-close]')?.click()");
  await owner.wait("!!document.querySelector('[data-stab=cloud]')");
  await owner.click('[data-stab=cloud]');
  await owner.wait("!!document.querySelector('#cl-main')");
  await owner.shot('always-off');
  await owner.click('#cl-main');
  await owner.wait("!!document.querySelector('#cl-tablet')", 400);
  assert.equal(await owner.run("!!document.querySelector('#till-bar')"), false, 'nothing is wrong');
  await owner.click('#cl-tablet');
  await owner.wait("!!document.querySelector('[data-job]')");
  await owner.click('[data-job=""]');
  await owner.wait("!!document.querySelector('#cl-copy')");
  await owner.shot('always-link');
  const link = await owner.run("document.querySelector('.modal input[readonly]').value"),
    pin = await owner.run("document.querySelector('#cl-pin').textContent");

  // the tablet: opens the link, connects, signs in, and has the till
  const tablet = screen(820, 'tablet');
  await tablet.win.loadURL(link);
  await tablet.wait("document.querySelector('#b')?.textContent.length > 2");
  await tablet.run(
    "document.querySelector('#name').value='Tablet 1';document.querySelector('#pin').value='000000'"
  );
  await tablet.click('#b');
  await tablet.wait("/PIN|السري/.test(document.querySelector('#e').textContent)");
  await tablet.shot('tablet-connect');
  await tablet.run(`document.querySelector('#pin').value='${pin}'`);
  await tablet.click('#b');
  await tablet.wait("typeof api === 'function' && /Sign in|دخول/.test(document.body.innerText)", 200);
  const inside = await tablet.run(
    "api('/api/login','POST',{user_id:1,pin:'1234'}).then(r=>{sessionStorage.setItem('kurToken',r.token);return r.token})"
  );
  await tablet.win.loadURL(w.H + '/?x#pos');
  await tablet.wait("document.body.innerText.includes('Latte')");
  await tablet.shot('tablet-sell');
  await owner.click('.modal [data-close]');
  await owner.wait("document.querySelector('.cx-list')?.innerText.includes('Tablet 1')");
  await owner.shot('always-on');

  // the internet goes at the lounge: a bar there, and the tablet is told nothing prints; then both come back
  const c = await w.call(w.H, {
    Cookie: (await tablet.win.webContents.session.cookies.get({ name: 'crft_host' })).map(
      (x) => `crft_host=${x.value}`
    )[0],
  });
  const order = await pc.api('POST', '/api/orders', pc.token, {
    type: 'takeaway',
    items: [{ item_id: latte.id, qty: 1 }],
  });
  w.line.cut();
  await owner.wait("!!document.querySelector('#till-bar')", 200);
  assert.match(await owner.text('#till-bar'), /No internet/);
  await owner.shot('always-offline');
  await pc.api('POST', `/api/orders/${order.id}/pay`, pc.token, { method: 'cash' });
  await c('POST', `/api/orders/${order.id}/pay`, inside, { method: 'cash' });
  w.line.back();
  await owner.wait("!document.querySelector('#till-bar')", 200);
  await owner.wait("document.querySelector('.modal')?.innerText.includes('paid twice')");
  await owner.shot('always-check');
  await owner.click('.modal [data-close]');
  await delay(400);
  assert.deepEqual((await pc.api('GET', '/api/me', pc.token)).till_notes, []);

  await pc.api('PUT', '/api/settings', pc.token, { language: 'ar' });
  owner.win.setSize(820, 900);
  await owner.open(pc.url, pc.token);
  await owner.wait("!!document.querySelector('[data-stab=cloud]')");
  await owner.click('[data-stab=cloud]');
  await owner.wait("document.querySelector('.cx-list')?.innerText.includes('Tablet 1')");
  await owner.shot('always-on-ar');
  await owner.click('[data-device]');
  await owner.wait("!!document.querySelector('#dv-remove')");
  await owner.click('#dv-remove');
  await owner.wait("!!document.querySelector('#cb-ok')");
  await owner.run("[...document.querySelectorAll('.modal .btn')].at(-1).click()");
  await owner.wait("!document.querySelector('[data-device]')");
  await c('GET', '/api/me', inside, undefined, 401);

  // and back to this PC
  await owner.click('#cl-main-off');
  await owner.wait("!!document.querySelector('.modal .btn')");
  await owner.run("[...document.querySelectorAll('.modal .btn')].at(-1).click()");
  await owner.wait("!!document.querySelector('#cl-main')", 200);
  await owner.shot('always-off-ar');
  assert.equal(fs.existsSync(w.mainDb(vault)), false);
  assert.deepEqual(errors, []);
}

run('Always on', test, after);
