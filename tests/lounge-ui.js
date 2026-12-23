'use strict';
// A new lounge in a real window: starting a room for a saved customer, stopping and paying, the reports, and
// every screen in English and Arabic at a small laptop and a phone size. Run with electron tests/lounge-ui.js.
const { app, BrowserWindow } = require('electron');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'play-lounge-'));
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
app.setPath('userData', temp);
app.disableHardwareAcceleration();
let child;

// words of other kinds of shops, never shown in a lounge
const FOREIGN =
  /🍽|food cost|\bdish(?:es)?\b|caf[eé](?!\s*\w*@)|barista|waiter|kitchen|talabat|deliver(?:y|ies) (?:area|driver|fee)|supermarket|restaurant|dine in|takeaway|كافيه|مقهى|باريستا|ويتر|مطبخ|طلبات توصيل|سوبر ?ماركت|مطعم|سفري|\btables?\b|طاول|ترابيز/i;

async function test() {
  const probe = net.createServer();
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const port = probe.address().port;
  await new Promise((done) => probe.close(done));
  const url = 'http://127.0.0.1:' + port;
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    LOCALAPPDATA: temp,
    APPDATA: temp,
    KUR_DATA: temp,
  };
  Object.assign(env, { PORT: String(port), KUR_LAN: '', KUR_REMOTE_LINK: '' });
  delete env.KUR_PLAIN;
  child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let n = 0; n < 150; n++) {
    if (child.exitCode !== null) throw Error('Test server exited');
    const up = await fetch(url + '/api/login-info').then((r) => r.ok).catch(() => false); // prettier-ignore
    if (up) break;
    await delay(100);
  }

  const win = new BrowserWindow({
    show: false,
    width: 1366,
    height: 768,
    webPreferences: { backgroundThrottling: false },
  });
  const errors = [];
  win.webContents.on('console-message', (d) => {
    if (d.level === 'error') errors.push(d.message);
  });
  const run = (s) =>
    win.webContents.executeJavaScript(s).catch((err) => {
      throw Error(err.message + ' in ' + s.slice(0, 200));
    });
  const text = () => run('document.body.innerText');
  async function wait(s) {
    for (let n = 0; n < 80; n++) {
      if (await run(s)) return;
      await delay(80);
    }
    throw Error(s + ' … ' + (await text()).slice(-400));
  }
  const click = async (sel) => {
    await wait(`document.querySelector(${JSON.stringify(sel)})?.getClientRects().length>0`);
    await run(`document.querySelector(${JSON.stringify(sel)}).click()`);
    await delay(80);
  };
  const type = (sel, value) =>
    run(
      `(()=>{const i=document.querySelector(${JSON.stringify(sel)});i.focus();i.value=${JSON.stringify(value)};i.dispatchEvent(new Event('input',{bubbles:true}))})()`
    );
  const shot = async (name) => {
    if (!process.env.CRFT_SCREENSHOTS) return;
    await delay(250);
    fs.writeFileSync(
      path.join(process.env.CRFT_SCREENSHOTS, name + '.png'),
      (await win.webContents.capturePage()).toPNG()
    );
  };
  const closeAll = () =>
    run("document.querySelectorAll('.overlay').forEach(o=>o._close?o._close():o.remove())");
  const api = (p, method, body) =>
    run(`api(${JSON.stringify(p)},${JSON.stringify(method || 'GET')},${JSON.stringify(body)})`);

  await win.loadURL(url);
  await run(
    `api('/api/login','POST',{user_id:1,pin:'1234'}).then(r=>{sessionStorage.setItem('kurToken',r.token);state.token=r.token})`
  );
  assert.equal((await api('/api/me')).settings.business_type, 'lounge');
  await api('/api/settings', 'PUT', { language: 'en', currency: 'EGP', auto_print: '0' });
  await api('/api/shifts/open', 'POST', {});
  for (const [name, rate] of [['Room 1', 60], ['Room 2', 80]]) await api('/api/rooms', 'POST', { name, kind: 'PS5', rate }); // prettier-ignore
  const cola = await api('/api/items', 'POST', { name: 'Cola', price: 15 });
  const [one, two] = (await api('/api/rooms')).rooms.map((r) => r.id);

  // ---- starting a room: a new customer is saved, then found again by name or number
  await win.loadURL(url + '/?test=en#tables');
  await click(`[data-room="${one}"]`);
  await click('#lg-start');
  await wait("document.body.innerText.includes('Start without details')");
  assert.equal((await api('/api/rooms')).rooms.find((r) => r.id === one).session ?? null, null, 'asks first');
  await type('#lg-name', 'Mona');
  await type('#lg-phone', '٠١٠١٢٣٤٥٦٧٨');
  assert.equal(await run("document.querySelector('#lg-phone').value"), '01012345678');
  await shot('start-en');
  await click('#lg-start');
  await wait(`document.querySelector('[data-room="${one}"] .lg-clock')`);
  await wait("!document.querySelector('.overlay')");
  assert.deepEqual((await api('/api/customers')).map((c) => [c.name, c.phone]), [['Mona', '01012345678']]); // prettier-ignore

  await click(`[data-room="${two}"]`);
  await type('#lg-name', 'mo');
  await wait("!!document.querySelector('#lg-found [role=option]')");
  await shot('start-found-en');
  await click('#lg-found [role=option]');
  assert.equal(await run("document.querySelector('#lg-phone').value"), '01012345678');
  await wait("document.querySelector('#lg-known').textContent.includes('Saved customer')");
  await closeAll();
  // someone who gives no details
  await click(`[data-room="${two}"]`);
  await click('#lg-anon');
  await wait(`document.querySelector('[data-room="${two}"] .lg-clock')`);
  assert.equal((await api('/api/customers')).length, 1, 'nobody was saved');
  console.log('PASS starting a room: saved customer, search, no details');

  // ---- forgotten clock and a discount: when the room starts, then put right while it plays
  const three = (await api('/api/rooms', 'POST', { name: 'Room 3', kind: 'PS5', rate: 60 })).id;
  const playing = async () => (await api('/api/tables/' + three)).room.session;
  await run("go('tables')");
  await click(`[data-room="${three}"]`);
  await click('[data-m=fixed]');
  await click('[data-min="60"]');
  await click('[data-fold=came]');
  await click('[data-ago="15"]');
  await click('[data-fold=off]');
  assert.equal(await run("document.querySelector('#lg-came').hidden"), true, 'one section open at a time');
  await click('[data-off="25"]');
  assert.match(await run("document.querySelector('#lg-sum-money').textContent"), /60\.00.*45\.00/);
  const seen = await run(
    "(b=>b.top>=0&&b.bottom<=innerHeight)(document.querySelector('#lg-start').getBoundingClientRect())"
  );
  assert.ok(seen, 'Start stays in sight');
  await shot('start-forgotten-en');
  await click('#lg-anon');
  await wait(`document.querySelector('[data-room="${three}"] .lg-clock')`);
  let s = await playing();
  assert.ok(Math.abs(s.minutes - 15) < 0.5 && s.discount_value === 25 && s.planned_minutes === 60);
  await click(`[data-room="${three}"]`);
  await click('#lc-time');
  await click('[data-fold=came]');
  await click('[data-ago="30"]');
  await click('[data-fold=off]');
  await click('[data-unit=amount]');
  await type('[name=off]', '10');
  await shot('edit-en');
  await click('#lt-ok');
  await wait("document.querySelectorAll('.overlay').length === 1 && !document.querySelector('.lg-form')");
  s = await playing();
  assert.ok(Math.abs(s.minutes - 45) < 0.5, 'half an hour earlier');
  assert.deepEqual([s.discount_type, s.discount_value, s.planned_minutes], ['amount', 10, 60]);
  await click('#lc-stop');
  await wait("!!document.querySelector('#ls-total')");
  assert.equal(await run("document.querySelector('[name=off]').value"), '10', 'the agreed discount is there');
  await closeAll();
  await api(`/api/rooms/${three}/cancel`, 'POST', { reason: 'test' });
  await api('/api/rooms/' + three, 'DELETE');
  await run("go('tables')");
  console.log('PASS a forgotten start and a discount');

  // ---- a drink on the room, then stop and pay it all
  await api('/api/orders', 'POST', { type: 'dine_in', table_id: one, items: [{ item_id: cola.id, qty: 2 }] });
  await run("go('tables')");
  await click(`[data-room="${one}"]`);
  await click('#lc-stop');
  await wait("!!document.querySelector('#ls-total')");
  await shot('stop-en');
  await click('#ls-pay');
  await wait("!!document.querySelector('#confirm, #tp-go, .overlay:last-child .modal-f .primary')");
  await run("[...document.querySelectorAll('.overlay')].pop().querySelector('.modal-f .primary').click()");
  await wait(`!document.querySelector('[data-room="${one}"] .lg-clock')`);
  await closeAll();
  const paid = await api('/api/reports/overview');
  assert.ok(paid.current.sales >= 30, 'the drinks were paid with the time');
  assert.equal(paid.current.drinks, 30);
  assert.equal(paid.play.sessions, 1);
  console.log('PASS drinks on a room, stop and pay');

  // ---- a quick sale needs no room, even after a room's "Add order" was opened and left
  const cart = () =>
    run(
      "({table:pos.table, items:pos.cart.length, choice:document.querySelector('#c-table').value, button:document.querySelector('#c-pay').textContent})"
    );
  await run("go('tables')");
  await click(`[data-room="${two}"]`);
  await click('#tm-add');
  await click('#pos-items .tile');
  assert.match((await cart()).button, /Send to Room 2/);
  await run("document.querySelector('.nav a[data-view=tables]').click()");
  await wait("!!document.querySelector('.lg-card')");
  await run("document.querySelector('.nav a[data-view=pos]').click()");
  await wait("!!document.querySelector('#pos-items .tile') && !!document.querySelector('#c-table')");
  assert.deepEqual(await cart(), { table: null, items: 0, choice: '', button: 'Charge' });
  await click('#pos-items .tile');
  assert.match((await cart()).button, /^Charge .*15/);
  await shot('quick-sale-en');
  await click('#c-pay');
  await wait("!!document.querySelector('.overlay .modal-f .primary')");
  await run("[...document.querySelectorAll('.overlay')].pop().querySelector('.modal-f .primary').click()");
  await wait('!pos.cart.length');
  await closeAll();
  const sold = (await api('/api/reports/overview')).current;
  assert.equal(sold.drinks, 45, 'the quick sale was paid with no room');
  // what was rung up for the room is still there
  await run("go('tables')");
  await click(`[data-room="${two}"]`);
  await click('#tm-add');
  await wait("!!document.querySelector('#c-table')");
  assert.equal((await cart()).items, 1);
  await run('posReset()');
  console.log('PASS a quick sale with no room');

  // ---- every screen, in both languages and two sizes
  for (const lang of process.env.CRFT_LANG ? [process.env.CRFT_LANG] : ['en', 'ar']) {
    await api('/api/settings', 'PUT', { language: lang });
    for (const [size, width, height] of [
      ['pc', 1366, 768],
      ['phone', 400, 800],
    ]) {
      // prettier-ignore
      win.setSize(width, height);
      await win.loadURL(url + '/?test=' + lang + size + '#tables');
      await wait("!!document.querySelector('.lg-card')");
      const views = await run(
        "[...new Set([...document.querySelectorAll('.nav a[data-view]')].map(a=>a.dataset.view))]"
      );
      assert.ok(!views.includes('board'), 'no buffet screen until it is switched on');
      const check = async (name) => {
        await delay(150);
        if (lang === 'ar') {
          // a heading written inside another template can slip past the translation
          const english = await run(
            "[...document.querySelectorAll('th')].map(h=>h.textContent.trim()).filter(h=>/[a-z]{3}/i.test(h)&&!/[\\u0600-\\u06ff]/.test(h))"
          );
          assert.deepEqual(english, [], name + ': table headings still in English');
        }
        const found = FOREIGN.exec((await text()).replace(/crft Café/g, ''));
        assert.equal(
          found?.[0],
          undefined,
          `${name} (${lang}, ${size}): “${found?.input.slice(Math.max(0, found.index - 60), found.index + 60)}”`
        );
        const wide = await run('document.documentElement.scrollWidth - innerWidth');
        assert.ok(wide <= 1, `${name} (${lang}, ${size}) is ${wide}px too wide`);
        await shot([size, lang, name].join('-'));
      };
      for (const view of views) {
        await run(`go(${JSON.stringify(view)})`);
        await check(view);
      }
      await run("go('reports')");
      await wait("!!document.querySelector('.rp-sections') && !document.querySelector('#rp-csv').disabled");
      for (const section of await run(
        "[...document.querySelectorAll('[data-section]')].map(b=>b.dataset.section)"
      )) {
        await click(`[data-section=${section}]`);
        await wait("document.querySelector('#rep-body').getAttribute('aria-busy')!=='true'");
        await check('reports-' + section);
      }
      await run("go('settings')");
      await wait("!!document.querySelector('[data-stab]')");
      for (const key of await run("[...document.querySelectorAll('[data-stab]')].map(b=>b.dataset.stab)")) {
        await click(`[data-stab=${key}]`);
        await check('settings-' + key);
        await click('.cp-back');
      }
    }
    console.log('PASS every screen at both sizes in ' + lang);
  }

  // ---- the report on paper and in Excel
  const out = await run(`(async()=>{
    const x = await api('/api/reports/export?format=json&details=1');
    const bytes = new Uint8Array(await xlsxBlob(x.headers, x.rows, SalesBreakdown.sheets(x.overview, x.lines)).arrayBuffer());
    return { file: Array.from(bytes), html: a4Html((await buildSalesReport(x.overview)).inner) };
  })()`).catch((e) => { throw Error('report files: ' + e.message); }); // prettier-ignore
  const book = Buffer.from(out.file);
  assert.ok(book.includes('Room 1') && book.includes('Cola'));
  assert.ok(out.html.includes('Room 1') && /وقت اللعب|Playtime/.test(out.html));
  assert.doesNotMatch(out.html.replace(/<style[\s\S]*?<\/style>|<[^>]*>/g, ' '), FOREIGN);
  const paper = new BrowserWindow({ show: false, width: 790, height: 1110 });
  const file = path.join(temp, 'report.html');
  fs.writeFileSync(file, out.html);
  await paper.loadFile(file);
  const pdf = await paper.webContents.printToPDF({ pageSize: 'A4', preferCSSPageSize: true });
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  if (process.env.CRFT_SCREENSHOTS) {
    fs.writeFileSync(
      path.join(process.env.CRFT_SCREENSHOTS, 'report-' + process.env.CRFT_LANG + '.pdf'),
      pdf
    );
    fs.writeFileSync(
      path.join(process.env.CRFT_SCREENSHOTS, 'report-' + process.env.CRFT_LANG + '.xlsx'),
      book
    );
  }
  paper.destroy();
  assert.deepEqual(errors, []);
  console.log('PASS the printed report and the Excel file');
}

app
  .whenReady()
  .then(test)
  .then(
    () => {
      child.kill();
      app.exit(0);
    },
    (err) => {
      console.error(err);
      child?.kill();
      app.exit(1);
    }
  );
