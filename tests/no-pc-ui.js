'use strict';
// Run with electron tests/no-pc-ui.js. 📱 A lounge started and used on a tablet with no PC, as its owner sees it, in both languages.
const assert = require('node:assert/strict');
const { world } = require('./main-copy-world');
const { run, screen, errors } = require('./main-copy-screen');

const after = [];
const type = (sel, value) =>
  `(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}))})()`;

async function test() {
  const w = await world({ after: (fn) => after.push(fn) }, 'nopc-ui'),
    tab = screen(820, 'nopc');
  await tab.win.loadURL(w.H + '/');
  await tab.wait("!!document.querySelector('[name=username]')");
  if ((await tab.run('document.documentElement.lang')) === 'ar') await tab.click('#lang');
  await tab.shot('start-login');
  await tab.run(type('[name=username]', 'beans'));
  await tab.run(type('[name=password]', 'wrong'));
  await tab.click('button.main');
  await tab.wait("/Wrong/.test(document.querySelector('.err')?.textContent)");
  assert.equal(
    await tab.run("document.querySelector('[name=username]').value"),
    'beans',
    'what was typed stays'
  );
  await tab.run(type('[name=password]', 'right'));
  await tab.click('button.main');
  await tab.wait("!!document.querySelector('[name=lounge]')");
  await tab.shot('start-new');
  await tab.click('#lang');
  await tab.wait("document.documentElement.dir === 'rtl' && !!document.querySelector('[name=lounge]')");
  await tab.shot('start-new-ar');
  await tab.click('#lang');
  await tab.run(type('[name=lounge]', 'Corner Kiosk'));
  await tab.run(type('[name=pin]', 'secret1'));
  await tab.click('button.main');
  await tab.wait("!!document.querySelector('.wait')", 20);

  // the lounge's own sign-in, then the till
  await tab.wait("!!document.querySelector('#si-pw')", 300);
  assert.doesNotMatch(await tab.run('document.body.innerText'), /crft account|another lounge/);
  await tab.shot('nopc-signin');
  await tab.run(type('#si-pw', 'secret1'));
  await tab.click('#si-go');
  await tab.wait("!!document.querySelector('#save-currency')");
  await tab.click('#save-currency');
  await tab.wait("!document.querySelector('.modal')");
  assert.equal(await tab.run("!!document.querySelector('#till-bar')"), false, 'nobody is told about a PC');
  const latte = await tab.run("api('/api/items','POST',{name:'Latte',price:80})");
  await tab.run("api('/api/shifts/open','POST',{})");
  const sold = await tab.run(
    `api('/api/orders','POST',{type:'takeaway',items:[{item_id:${latte.id},qty:1}],pay:{method:'cash'}})`
  );
  await tab.run("location.hash='#pos';location.reload()");
  await tab.wait("document.body.innerText.includes('Latte')");
  await tab.shot('nopc-sell');

  // printing goes to the tablet's own print window: receipts, and reports as well
  await tab.run(
    'window.printed=[];window.print=()=>printed.push(document.querySelector("#print-area").textContent);0'
  );
  await tab.run(`api('/api/orders/${sold.id}').then(o=>printSale(o,'customer')).then(()=>0)`);
  await tab.wait('printed.length === 1');
  assert.match(await tab.run('printed[0]'), /Latte/);
  await tab.run("printHere=(h)=>printed.push(h);printA4('<h1>Day</h1>','day').then(()=>0)");
  await tab.wait('printed.length === 2');

  // Settings → Cloud & branches
  await tab.run("go('settings');0");
  await tab.wait("!!document.querySelector('[data-stab=cloud]')");
  await tab.click('[data-stab=cloud]');
  await tab.wait("!!document.querySelector('[data-device]') && !!document.querySelector('#cl-now')");
  const said = await tab.run('document.body.innerText');
  assert.match(said, /No PC needed/);
  assert.doesNotMatch(said, /This PC\b/);
  await tab.shot('nopc-cloud');
  await tab.run("document.querySelectorAll('details').forEach(d=>d.open=true)");
  await tab.shot('nopc-cloud-more');
  // another lounge on this tablet: in the owner's Settings
  await tab.click('.cp-back');
  await tab.click('[data-stab=account]');
  await tab.wait("!!document.querySelector('#crft-account-here:not([hidden]) #acc-other')");
  await tab.shot('nopc-account');

  // another tablet, and the forgotten password, from the sign-in screen
  await tab.run("api('/api/settings','PUT',{language:'ar'})");
  await tab.run("sessionStorage.clear();location.href='/'");
  await tab.wait("!!document.querySelector('#si-recover') && !document.querySelector('#si-recover').hidden");
  await tab.shot('nopc-signin-ar');
  await tab.click('#si-recover');
  await tab.wait("location.pathname === '/start' && !!document.querySelector('[name=username]')");
  if ((await tab.run('document.documentElement.lang')) !== 'ar') await tab.click('#lang');
  await tab.run(type('[name=username]', 'beans'));
  await tab.run(type('[name=password]', 'right'));
  await tab.click('button.main');
  await tab.wait("!!document.querySelector('.lounge')");
  await tab.click('.lounge .link');
  await tab.wait("!!document.querySelector('.lounge [name=pin]')");
  await tab.shot('start-lounges-ar');
  await tab.run(type('.lounge [name=device]', 'Counter'));
  await tab.run(type('.lounge [name=pin]', 'fresh22'));
  await tab.click('.lounge button.main');
  await tab.wait("!!document.querySelector('#si-pw')", 200);
  await tab.run(type('#si-pw', 'fresh22'));
  await tab.click('#si-go');
  await tab.wait("document.body.innerText.includes('Latte') || !!document.querySelector('.nav')");
  tab.win.setSize(390, 800);
  await tab.win.loadURL(w.H + '/start');
  await tab.wait("!!document.querySelector('[name=username]')");
  await tab.shot('start-phone');
  // signed in on crft.live in this browser: straight to the lounges, in both languages, and out to another account
  w.crft.browser = { username: 'beans', password: 'right' };
  await tab.win.loadURL(w.H + '/start');
  await tab.wait("!!document.querySelector('.lounge')");
  assert.equal(await tab.run('location.pathname+location.search'), '/start');
  await tab.shot('start-known');
  await tab.click('.lounge .link');
  await tab.wait(
    "!!document.querySelector('.lounge [name=password]') && !!document.querySelector('.lounge [name=pin]')"
  );
  await tab.shot('start-known-forgot');
  await tab.run("[...document.querySelectorAll('button.link')].at(-1).click()");
  await tab.wait("!!document.querySelector('[name=username]')");
  await tab.win.loadURL(w.H + '/start');
  await tab.wait("!!document.querySelector('.lounge')");
  await tab.click('.lounge .row button');
  await tab.wait("!!document.querySelector('.lounge [name=owner]')");
  await tab.shot('start-link');
  await tab.run(type('.lounge [name=device]', 'Counter'));
  await tab.run(type('.lounge [name=owner]', 'wrong'));
  await tab.click('.lounge button.main');
  await tab.wait("document.querySelector('.lounge .err')?.textContent.length > 3", 200);
  await tab.run(type('.lounge [name=owner]', 'fresh22'));
  await tab.click('.lounge button.main');
  await tab.wait("location.pathname === '/' && !!document.querySelector('#si-pw,.nav')", 200);
  assert.deepEqual(errors, []);
}

run('No PC', test, after);
