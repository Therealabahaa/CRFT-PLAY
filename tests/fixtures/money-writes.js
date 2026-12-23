'use strict';
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const key = (op, sql) => op + ' ' + createHash('sha256').update(sql).digest('hex');
const flow = key(
  'prepare',
  `SELECT COALESCE(SUM(CASE WHEN p.method IN ('cash', 'talabat_cash') THEN p.amount + p.tip ELSE 0 END), 0) cash,
      COALESCE(SUM(CASE WHEN p.method IN ('card', 'other', 'instapay', 'vodafone', 'talabat_online') OR p.method GLOB 'pm_*' THEN p.amount + p.tip ELSE 0 END), 0) bank FROM order_payments p JOIN orders o ON o.id = p.order_id
      WHERE o.payment_status IN ('paid', 'unpaid') AND o.status != 'cancelled' `
);
const offset = key('get', 'SELECT value FROM settings WHERE key = ?');
module.exports = async function compareMoney(call, file, trace, legacy) {
  const db = new DatabaseSync(file, { readOnly: true });
  const cases = [],
    markers = [];
  try {
    for (const input of [
      { cash: 123.45, bank: -44.44 },
      { cash: 123.45, bank: -44.44 },
      { bank: '12.34' },
      { cash: '0.01' },
    ]) {
      const start = trace().length;
      const response = await call('POST', 'money/check', input);
      if (legacy) {
        // FIN-003 adds exactly one transaction from the initial totals read to the last balance read.
        const slice = trace().slice(start);
        const i = slice.indexOf(flow),
          j = slice.lastIndexOf(offset);
        assert(i >= 0 && j > i && slice.filter((x) => x === flow).length === 2);
        markers.push([start + i, key('exec', 'BEGIN')], [start + j + 1, key('exec', 'COMMIT')]);
      }
      assert.deepEqual(response, await call('GET', 'money'));
      for (const [kind, amount] of Object.entries(input)) assert.equal(response[kind], Number(amount));
      const rows = db.prepare('SELECT * FROM money_checks ORDER BY id DESC').all();
      assert.deepEqual(
        response.checks.map((c) => c.created_at),
        rows.map((r) => r.created_at)
      );
      for (const record of [...rows, ...response.checks]) {
        assert.match(record.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
        delete record.created_at;
      }
      cases.push({
        response,
        rows,
        offsets: db
          .prepare(
            "SELECT key,value FROM settings WHERE key IN ('money_cash_offset','money_bank_offset') ORDER BY key"
          )
          .all(),
      });
    }
    assert.equal(cases.at(-1).rows.length, 6);
    const sql = trace();
    assert.equal(markers.length, legacy ? 8 : 0);
    for (const [index, statement] of markers.reverse()) sql.splice(index, 0, statement);
    return { managed: { cases }, sql };
  } finally {
    db.close();
  }
};
