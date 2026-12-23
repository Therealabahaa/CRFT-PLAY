'use strict';
require('./isolate');
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const cafe = require('./test-cafe');

for (const [reason, event, bank, status] of [
  ['cash offset', "INSERT ON settings WHEN NEW.key='money_cash_offset'", 44.44, 500],
  ['bank offset', "INSERT ON settings WHEN NEW.key='money_bank_offset'", 44.44, 500],
  ['cash log', "INSERT ON money_checks WHEN NEW.kind='cash'", 44.44, 500],
  ['bank log', "INSERT ON money_checks WHEN NEW.kind='bank'", 44.44, 500],
  ['invalid bank count', null, 'invalid', 400],
]) {
  test(
    'Failed reconciliation must leave both balances and the audit trail unchanged: ' + reason,
    async (t) => {
      const { request, dir } = await cafe(t);
      const db = new DatabaseSync(path.join(dir, 'play.db'));
      const state = async () => {
        const { cash, bank } = await request('GET', '/api/money');
        return {
          cash,
          bank,
          offsets: db
            .prepare(
              "SELECT key,value FROM settings WHERE key IN ('money_cash_offset','money_bank_offset') ORDER BY key"
            )
            .all(),
          entries: db.prepare('SELECT * FROM money_checks ORDER BY id').all(),
        };
      };
      try {
        const before = await state();
        if (event)
          db.exec(
            'CREATE TRIGGER stop_count BEFORE ' +
              event +
              " BEGIN SELECT RAISE(ABORT,'injected reconciliation fault'); END"
          );
        try {
          await request('POST', '/api/money/check', { cash: 123.45, bank }, status);
        } finally {
          if (event) db.exec('DROP TRIGGER stop_count');
        }
        const after = await state();
        t.diagnostic(JSON.stringify({ reason, before, after }));
        assert.deepEqual(after, before);
      } finally {
        db.close();
      }
    }
  );
}

async function shopWithCounts(t) {
  let db;
  t.after(() => db?.close());
  const shop = await cafe(t);
  db = new DatabaseSync(path.join(shop.dir, 'play.db'));
  const submit = (body, status = 200, headers) =>
    shop.request('POST', '/api/money/check', body, status, headers);
  const snapshot = () => ({
    entries: db.prepare('SELECT * FROM money_checks ORDER BY id').all(),
    offsets: db
      .prepare(
        "SELECT key,value FROM settings WHERE key IN ('money_cash_offset','money_bank_offset') ORDER BY key"
      )
      .all(),
  });
  return { shop, db, submit, snapshot };
}
test('FIN-003 rejects invalid inputs and unauthorized users before any financial write', async (t) => {
  const { shop, db, submit, snapshot } = await shopWithCounts(t);
  const pin = String(require('node:crypto').randomInt(100000, 1000000));
  const { id } = await shop.request('POST', '/api/users', { name: 'Counter', role: 'cashier', pin });
  const { token } = await shop.request('POST', '/api/login', { user_id: id, pin });
  const before = snapshot();
  const both = { cash: 12.25, bank: 31 };
  await submit(both, 403, { Authorization: 'Bearer ' + token });
  await submit(both, 401, { Authorization: '' });
  db.exec(
    "CREATE TRIGGER reject_write BEFORE INSERT ON settings WHEN NEW.key LIKE 'money_%' BEGIN SELECT RAISE(ABORT,'premature write'); END"
  );
  for (const invalid of [
    { cash: 'oops', bank: 31 },
    { cash: 1e11 },
    { cash: 33, bank: -1e11 },
    { cash: 12.25, bank: 'invalid' },
    { cash: ' ', bank: null },
  ]) {
    await submit(invalid, 400);
    assert.deepEqual(snapshot(), before);
  }
});
test('FIN-003 preserves previous offsets and logs on failed replacements', async (t) => {
  const { db, submit, snapshot } = await shopWithCounts(t);
  await submit({ cash: 120.75, bank: -0.02 });
  const before = snapshot();
  for (const kind of ['cash', 'bank']) {
    for (const event of [
      "UPDATE ON settings WHEN NEW.key='money_" + kind + "_offset'",
      "INSERT ON money_checks WHEN NEW.kind='" + kind + "'",
    ]) {
      db.exec(
        'CREATE TRIGGER stop_replace BEFORE ' + event + " BEGIN SELECT RAISE(ABORT,'injected failure'); END"
      );
      try {
        await submit({ cash: 15.25, bank: 10.05 }, 500);
      } finally {
        db.exec('DROP TRIGGER stop_replace');
      }
      assert.deepEqual(snapshot(), before);
    }
  }
});
test('FIN-003 serializes counts, logs each submission and survives restart', async (t) => {
  const { shop, submit, snapshot } = await shopWithCounts(t);
  const a = { cash: 123.45, bank: 44.44 },
    b = { cash: -2.33, bank: 3.17 };
  const results = await Promise.all([submit(a), submit(b)]);
  assert.deepEqual(
    results.map(({ cash, bank }) => ({ cash, bank })),
    [a, b]
  );
  const first = snapshot().entries[0].counted === a.cash ? a : b;
  const last = first === a ? b : a;
  await submit(last);
  const before = snapshot();
  let prev = { cash: 0, bank: 0 };
  const expected = [];
  for (const pair of [first, last, last]) {
    for (const key of ['cash', 'bank']) expected.push([key, pair[key], prev[key], 1]);
    prev = pair;
  }
  assert.deepEqual(
    before.entries.map((r) => [r.kind, r.counted, r.computed, r.user_id]),
    expected
  );
  assert.deepEqual(
    before.offsets.map((r) => [r.key, r.value]),
    [
      ['money_bank_offset', String(last.bank)],
      ['money_cash_offset', String(last.cash)],
    ]
  );
  await shop.stop();
  await shop.start();
  const { cash, bank, checks } = await shop.request('GET', '/api/money');
  assert.deepEqual({ cash, bank }, last);
  assert.equal(checks.length, 6);
  assert.deepEqual(snapshot(), before);
});
