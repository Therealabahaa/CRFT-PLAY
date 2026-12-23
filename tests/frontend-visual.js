'use strict';
// Run in a disposable shop. Never use a real profile for screenshot fixtures.
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const cafe = require('./test-cafe');
const output = process.env.CRFT_VISUAL_OUTPUT;
const baseline = process.env.CRFT_VISUAL_REFERENCE;

test('English and Arabic register workflows match the protected screenshots', async (t) => {
  assert(output && path.isAbsolute(output), 'Set CRFT_VISUAL_OUTPUT to a new absolute directory');
  fs.mkdirSync(output);
  const prior = process.env.NODE_OPTIONS;
  let shop;
  try {
    process.env.NODE_OPTIONS =
      '--require "' + path.join(__dirname, 'fixtures/visual-clock.js').replaceAll('\\', '/') + '"';
    shop = await cafe(t);
  } finally {
    if (prior === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = prior;
  }
  const { request } = shop;
  const post = (name, body) => request('POST', '/api/' + name, body);
  await request('PUT', '/api/settings', {
    language: 'en',
    currency: 'EGP',
    auto_print: '0',
    counter_type: 'dine_in',
    tables_on: '1',
    own_delivery_on: '1',
  });
  await post('tables/bulk', { count: 4, prefix: 'Table' });
  await post('shifts/open', { opening_cash: 100 });
  await post('ingredients', { name: 'Coffee', unit: 'g', stock: 2500, cost: 0.25 });
  await post('items', { name: 'Latte', price: 50 });
  await post('items', { name: 'Tea', price: 25 });
  await request('PUT', '/api/items/1/recipe', { mode: 'recipe', lines: [{ ingredient_id: 1, qty: 10 }] });
  await post('orders', { items: [{ item_id: 1, qty: 2 }], pay: { method: 'cash' } });
  await post('orders', { items: [{ item_id: 2, qty: 1 }], table_id: 1 });
  // Anchor historical times in the isolated fixture. Real application timers still run.
  const day = new Date().toLocaleDateString('sv');
  // The server's clock is frozen at 12:30 today (fixtures/visual-clock.js), but the backup it made at startup keeps the
  // real file time. Before 09:30 that backup looks more than 3 hours old and the sign-in shows a backup warning.
  const frozen = new Date(day + 'T12:30:00');
  const backups = path.join(shop.dir, 'backups');
  for (const f of fs.readdirSync(backups))
    if (f.endsWith('.db')) fs.utimesSync(path.join(backups, f), frozen, frozen);
  const db = new DatabaseSync(path.join(shop.dir, 'play.db'));
  try {
    for (const [table, cols] of Object.entries({
      shifts: ['opened_at'],
      orders: ['created_at', 'paid_at'],
      order_payments: ['paid_at'],
      inventory_log: ['created_at'],
      attendance: ['clock_in'],
    })) {
      for (const col of cols)
        db.prepare(
          'UPDATE ' + table + ' SET ' + col + "=datetime(?,'utc') WHERE " + col + ' IS NOT NULL'
        ).run(day + ' 09:00:00');
    }
  } finally {
    db.close();
  }
  const env = {
    ...process.env,
    TEST_SHOP_PORT: String(shop.port),
    TEST_DAY: day,
    TEST_SHOP_TOKEN: shop.token(),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const lang of ['en', 'ar']) {
    if (lang === 'ar') await request('PUT', '/api/settings', { language: lang });
    const run = spawnSync(require('electron'), [path.join(__dirname, 'fixtures/frontend-window.js'), lang], {
      env,
      cwd: path.resolve(__dirname, '..'),
      encoding: 'utf8',
      timeout: 120000,
      windowsHide: true,
    });
    assert.equal(run.status, 0, run.stdout + ' ' + run.stderr);
    t.diagnostic(run.stdout.trim());
  }
  const screenshots = (dir) =>
    fs
      .readdirSync(dir)
      .filter((x) => x.endsWith('.png'))
      .sort();
  const names = screenshots(output);
  assert.equal(names.length, 76);
  if (baseline) assert.deepEqual(names, screenshots(baseline));
  t.diagnostic(names.length + ' screens ' + (baseline ? 'identical' : 'recorded'));
});
