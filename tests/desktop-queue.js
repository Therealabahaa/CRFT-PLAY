'use strict';
require('./isolate');
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');

test('restart marks interrupted output uncertain, emits queued jobs once and preserves failed jobs', async (t) => {
  const shop = await require('./test-cafe')(t, 'printer');
  await shop.request('PUT', '/api/settings', {
    printer: 'Front',
    ticket_printer: 'Kitchen',
    auto_print: '0',
  });
  await shop.request('POST', '/api/shifts/open', { opening_cash: 0 });
  await shop.request('POST', '/api/items', { name: 'Tea', price: 25 });
  await shop.request('POST', '/api/orders', { items: [{ item_id: 1, qty: 1 }], pay: { method: 'cash' } });
  await shop.stop();
  const file = path.join(shop.dir, 'play.db');
  const db = new DatabaseSync(file);
  try {
    const insert = db.prepare(
      "INSERT INTO order_print_jobs(order_id,copy,title,html,paper,status) VALUES(1,?,?,'<p>Tea</p>','80',?)"
    );
    insert.run('customer', 'previous', 'sending');
    insert.run('ticket', 'barista-1', 'queued');
    insert.run('customer', 'receipt-1', 'queued');
  } finally {
    db.close();
  }
  await shop.start();
  await shop.recovery({ startPrinting: true });
  let jobs = [];
  for (let i = 0; i < 60; i++) {
    jobs = await shop.recovery({ jobs: true });
    if (jobs.length >= 2) break;
    await delay(25);
  }
  assert.deepEqual(
    jobs.map((j) => [j.title, j.opts.printer]),
    [
      ['barista-1', 'Kitchen'],
      ['receipt-1', 'Front'],
    ]
  );
  await shop.stop();
  await shop.start();
  await shop.recovery({ startPrinting: true });
  await delay(80);
  assert.deepEqual(await shop.recovery({ jobs: true }), []);
  await shop.stop();
  const read = new DatabaseSync(file, { readOnly: true });
  try {
    assert.deepEqual(
      read
        .prepare('SELECT status,html,error FROM order_print_jobs ORDER BY id')
        .all()
        .map((r) => [r.status, r.html, r.error]),
      [
        ['uncertain', null, ''],
        ['failed', null, 'Printer out of paper'],
        ['sent', null, ''],
      ]
    );
    assert.equal(read.prepare('SELECT sum(total) AS total FROM orders').get().total, 25);
    assert.equal(read.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    read.close();
  }
});
