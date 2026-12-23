'use strict';
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs'),
  path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const profile = fs.mkdtempSync(path.join(process.env.LOCALAPPDATA, 'crft-visual-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
// Keep glyph antialiasing identical when an opacity transition changes the compositor layer.
app.commandLine.appendSwitch('disable-lcd-text');
app.commandLine.appendSwitch('disable-partial-raster');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const lang = process.argv[2];
const base = 'http://127.0.0.1:' + Number(process.env.TEST_SHOP_PORT);
const reference = process.env.CRFT_VISUAL_REFERENCE;
const output = process.env.CRFT_VISUAL_OUTPUT;
let win;
async function exercise() {
  const token = process.env.TEST_SHOP_TOKEN;
  const errors = [],
    differences = [];
  win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width: 1340,
    height: 880,
    webPreferences: { backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.on('console-message', (_, e) => {
    if (e.level === 'error') errors.push(e.message);
  });
  await win.loadURL('about:blank');
  wc.debugger.attach('1.3');
  await wc.debugger.sendCommand('Page.enable');
  await wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', {
    source: `
 const RealClock=Date;
 window.Date=class extends RealClock {
   constructor(...args){ if(args.length)super(...args);else super('${process.env.TEST_DAY}T12:30:00') }
   static now(){return new RealClock('${process.env.TEST_DAY}T12:30:00').getTime()}
 };`,
  });
  const run = (s) => wc.executeJavaScript(s);
  async function wait(s) {
    for (let i = 0; i < 100; i++) {
      if (await run(s)) return;
      await delay(50);
    }
    throw Error(s + ' ' + (await run('document.body.innerText.slice(-180)')));
  }
  const close = () => run("document.querySelectorAll('.overlay').forEach(o=>o._close())");
  let count = 0;
  async function capture(name) {
    await run(
      'document.fonts.ready.then(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))'
    );
    await run(
      'Promise.all(document.getAnimations().filter(a=>Number.isFinite(a.effect.getComputedTiming().endTime)).map(a=>a.finished.catch(()=>null))).then(()=>true)'
    );
    await delay(250);
    assert.equal(await run('new Date(Date.now()).toTimeString().slice(0,5)'), '12:30');
    assert.equal(await run('document.documentElement.lang'), lang);
    assert.equal(await run('getComputedStyle(document.body).direction'), lang === 'ar' ? 'rtl' : 'ltr');
    assert.equal(await run("document.querySelectorAll('.toast.err').length"), 0, name + ' error toast');
    const file = lang + '-' + name + '.png';
    const img = await wc.capturePage();
    assert.deepEqual(img.getSize(), { width: 1340, height: 880 });
    fs.writeFileSync(path.join(output, file), img.toPNG(), { flag: 'wx' });
    if (reference) {
      const before = nativeImage.createFromPath(path.join(reference, file));
      assert.deepEqual(img.getSize(), before.getSize());
      const a = before.toBitmap(),
        b = img.toBitmap();
      if (!a.equals(b)) {
        let pixels = 0,
          minX = 1340,
          minY = 880,
          maxX = 0,
          maxY = 0;
        for (let i = 0; i < a.length; i += 4)
          if (a.readUInt32LE(i) !== b.readUInt32LE(i)) {
            const x = (i / 4) % 1340,
              y = Math.floor(i / 4 / 1340);
            pixels++;
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minY = Math.min(minY, y);
            maxY = Math.max(maxY, y);
          }
        differences.push({ name, pixels, minX, minY, maxX, maxY });
      }
    }
    count++;
  }
  async function dialog(name, action) {
    await run('(async()=>{' + action + '})()');
    await wait("!!document.querySelector('#modal-root .overlay')");
    await capture(name);
    await close();
  }
  async function view(name) {
    await run('go(' + JSON.stringify(name) + ')');
    await wait("document.querySelector('#main')?.innerText.trim().length>12");
    // Reports dims its body while the overview loads and fades it back in when the data arrives. Capturing before
    // that fade has started let Chromium keep the body on a composited layer, which anti-aliases card edges differently.
    if (name === 'reports')
      await wait("(b=>b&&b.children.length>0&&b.style.opacity==='')(document.querySelector('#rep-body'))");
    assert(!(await run("/Something went wrong/.test(document.querySelector('#main').innerText)")), name);
    await capture(name);
  }
  await win.loadURL(base);

  await wait("!!document.querySelector('#si-go')");
  await capture('login');
  await run("sessionStorage.setItem('kurToken'," + JSON.stringify(token) + ')');
  await win.loadURL(base + '/?review#pos');
  await wait("!!document.querySelector('.tile') && !!document.querySelector('.conn')");
  await close();
  await capture('pos');
  await run('addToCart(state.menu.items.find(i=>i.id===1))');
  assert.equal(await run('cartTotals().total'), 50);
  await capture('cart');
  await dialog('payment', "payModal(50,{type:'takeaway'},()=>{})");
  await dialog(
    'options',
    "addToCart({id:999,name:'Blend',price:40,sizes:[],options:[{name:'Mint',price:2}]})"
  );
  await dialog('weight', "addToCart({id:1000,name:'Beans',price:200,by_weight:true,sizes:[],options:[]})");
  await run("posReset();drawCart();document.querySelector('[data-kind=delivery]').click()");
  await wait("!!document.querySelector('#delivery-methods')");
  await capture('delivery');
  await run('posReset()');
  await view('tables');
  await dialog('table', 'await tableModal(1)');
  await view('orders');
  await dialog('order', 'await orderModal(1)');
  await dialog('receipt', "receiptModal(await api('/api/orders/1'),true)");
  await dialog('return', "await returnModal(await api('/api/orders/1'))");
  await dialog('cancel', "await returnModal(await api('/api/orders/2'),true)");
  await dialog(
    'split',
    "splitPayModal({title:tr('Split payment'),owed:100,lines:[{name:'Latte',unit:50,qty:2}]})"
  );
  await view('menu');
  await dialog('item', 'await itemModal()');
  await view('inventory');
  await dialog('purchase', 'await receiveModal(1)');
  await dialog('waste', 'await wasteModal(1)');
  await dialog('count', 'countModal()');
  await run("inv.tab='recipes'; views.inventory.refresh(true)");
  await capture('recipe-list');
  await dialog('recipe', "document.querySelector('#rc-rows [data-id]').click()");
  for (const name of ['tabs', 'staff', 'attendance', 'payroll', 'expenses', 'reports', 'settings'])
    await view(name);
  await run("document.querySelector('[data-stab=sales]').click()");
  await capture('settings-sales');
  await run(
    "document.querySelector('.cp-back').click();document.querySelector('[data-stab=delivery]').click()"
  );
  await capture('settings-delivery');
  for (const section of ['tax', 'receipts', 'stock', 'owner']) {
    await run(
      "document.querySelector('.cp-back').click();document.querySelector('[data-stab=" +
        section +
        "]').click()"
    );
    await capture('settings-' + section);
  }
  await view('shift');
  await view('clock');
  await run("go('pos')");
  await wait("!!document.querySelector('.tile')");
  assert.deepEqual(errors, []);
  assert.deepEqual(differences, []);
  console.log(lang + ' ' + count + ' screenshots');
}
app
  .whenReady()
  .then(exercise)
  .then(
    () => finish(0),
    (err) => {
      console.error(err);
      finish(1);
    }
  );
function finish(code) {
  if (win && !win.isDestroyed()) win.destroy();
  app.exit(code);
}
