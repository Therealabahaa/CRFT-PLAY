// The Telegram bot's files and changes (src/telegram-tools.js) against a throwaway database: node test/telegram.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psm-tg-'));
process.env.PSM_DATA_DIR = dir;
process.env.PSM_NO_BACKUP = '1';
process.env.PSM_NO_TG = '1';

const { start: startServer } = require('../server');
const { db, settings } = require('../src/db');
const tools = require('../src/telegram-tools');

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { failed++; console.log('  ✗ ' + name + '\n    ' + (e.stack || e)); }
}

(async () => {
  const { server } = await startServer(0);
  const port = server.address().port;
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin' }) })).json();
  await fetch(`http://127.0.0.1:${port}/api/me/password`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + login.token }, body: JSON.stringify({ current: 'admin', password: 'owner-pass' }) });
  tools.setPort(port);
  const room = () => db.prepare("SELECT * FROM consoles WHERE name = 'PS5 - 1'").get();

  await check('"سعر PS5 - 1" tells the price; "سعر PS5 - 1 60" asks first, then changes it through the app', async () => {
    assert.match(tools.change('سعر PS5 - 1'), /سعر PS5 - 1: 40/);
    const ch = tools.change('سعر ps5 - 1 ٦٠');
    assert.match(ch.ask, /من 40 ج.م إلى 60 ج.م/);
    assert.strictEqual(room().rate_single, 40);   // nothing changes before ✅
    assert.match(await ch.run(), /✅/);
    assert.strictEqual(room().rate_single, 60);
  });
  await check('a product price changes the same way', async () => {
    const ch = tools.change('سعر بيبسي 25');
    await ch.run();
    assert.strictEqual(db.prepare("SELECT sell_price FROM products WHERE name = 'بيبسي'").get().sell_price, 25);
  });
  await check('"صيانة VIP" takes a room out; "شغل VIP" brings it back', async () => {
    await tools.change('صيانة VIP').run();
    assert.strictEqual(db.prepare("SELECT status FROM consoles WHERE name = 'VIP'").get().status, 'maintenance');
    assert.match(tools.change('صيانة VIP'), /أصلًا/);
    await tools.change('شغل VIP').run();
    assert.strictEqual(db.prepare("SELECT status FROM consoles WHERE name = 'VIP'").get().status, 'active');
  });
  await check('"مصروف كهربا 500" asks where it was paid from (no drawer without a shift) and records it', async () => {
    const ch = tools.change('مصروف كهربا 500 فاتورة الشهر');
    assert.deepStrictEqual(ch.choices.map(([k]) => k), ['owner']);
    await ch.run('owner');
    const e = db.prepare('SELECT * FROM expenses ORDER BY id DESC LIMIT 1').get();
    assert.strictEqual(e.category, 'electricity'); assert.strictEqual(e.amount, 500); assert.strictEqual(e.note, 'فاتورة الشهر'); assert.strictEqual(e.from_drawer, 0);
  });
  await check('"خصم 15" sets the cashier discount limit', async () => {
    await tools.change('خصم 15').run();
    assert.strictEqual(settings().max_discount_pct, '15');
  });
  await check('unknown names and plain questions are not changes', async () => {
    assert.match(tools.change('سعر حاجة مش موجودة 5'), /مفيش/);
    assert.strictEqual(tools.change('تقرير'), null);
  });
  await check('PDF files: report, stock and shift pages are built (HTML here, PDF in the desktop app)', async () => {
    const period = () => [Date.now() - 86400000, Date.now(), 'النهارده'];
    const r = tools.fileFor('تقرير pdf', period);
    assert.match(r.html, /تقرير النهارده/); assert.match(r.name, /^report-/);
    assert.match(tools.fileFor('مخزون pdf', period).html, /بيبسي/);
    assert.match(tools.fileFor('وردية pdf', period), /مفيش وردية/);   // no shift yet
    assert.strictEqual(tools.fileFor('تقرير', period), null);
    const f = await tools.render(r);
    assert.strictEqual(f.type, 'text/html');   // no desktop app in tests
  });

  console.log(`\n${failed ? '✗' : '✓'} ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
  server.close(); db.close();
  fs.rmSync(dir, { recursive: true, force: true });
})();
