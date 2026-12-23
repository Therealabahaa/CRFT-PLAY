'use strict';
const path = require('node:path');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');

module.exports = async (wc, root) => {
  assert.equal(process.env.KUR_PRINT_RAW_DIR, path.join(process.env.APPDATA, 'raw'));
  const { render } = require(path.join(root, 'public/order-slips.js'));
  const hashes = [];
  const order = {
    id: 1,
    number: 17,
    created_at: '2026-01-01 12:00:00',
    items: [{ qty: 1, name: 'Tea · شاي', unit_price: 25, options: [] }],
    total: 28.5,
    paid_total: 28.5,
    tax: 3.5,
    subtotal: 25,
    payment_method: 'cash',
  };
  for (const [language, paper] of [
    ['en', '58'],
    ['ar', '80'],
  ]) {
    for (const copy of ['customer', 'ticket']) {
      const printer = copy === 'customer' ? 'Counter' : 'Kitchen';
      const job = render(order, copy, { paper, cafe_name: 'Cafe', language, currency: 'EGP' });
      if (copy === 'customer') {
        for (const value of ['25.00', '3.50', '28.50']) assert(job.html.includes(value), value);
      }
      const opts = { paper, printer, direct: true };
      const [r] = await wc.executeJavaScript(
        'kurDesktop.print(' + JSON.stringify([job]) + ',' + JSON.stringify(opts) + ')'
      );
      assert(r.ok, r.error);
      assert.equal(r.printer, printer);
      const raw = fs.readFileSync(r.file);
      assert.equal(raw.subarray(0, 6).toString('hex'), '1b401d763000');
      assert.equal(raw.readUInt16LE(6), paper === '58' ? 48 : 72);
      assert.equal(raw.subarray(-7).toString('hex'), '1b64041d564200');
      hashes.push(createHash('sha256').update(raw).digest('hex'));
    }
  }
  assert.equal(new Set(hashes).size, 4);
  return hashes;
};
