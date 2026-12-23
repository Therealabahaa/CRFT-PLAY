'use strict';
// PERF-003: the single-item compatibility step in backend/database/startup.js runs on every start. Before the fix it
// looked up recipes by ingredient in three correlated subqueries, scanning the whole recipes table for every unlinked
// ingredient (about 104 s of a 114 s restart at 50,000 products). The shipped statement must link exactly the rows the
// original linked, leave nothing for a second start and look up recipes once instead of once per ingredient.
require('./isolate');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const test = require('node:test');
const { seed, populate, measure } = require('./query-profile');

// The statement as it shipped up to Phase 8, kept as the reference in tests/fixtures/perf-003.js.
const { legacy } = require('./fixtures/perf-003');
const source = fs.readFileSync(path.resolve(__dirname, '../backend/database/startup.js'), 'utf8');
const shipped = source.match(/UPDATE ingredients SET product_id = [^\x60]+/)[0];

const plan = (db, sql) =>
  db
    .prepare('EXPLAIN QUERY PLAN ' + sql)
    .all()
    .map((x) => x.detail);
const ingredients = (db) =>
  createHash('sha256')
    .update(JSON.stringify(db.prepare('SELECT * FROM ingredients ORDER BY id').all()))
    .digest('hex');

test('single-item compatibility step links what the original linked without a scan per ingredient', async (t) => {
  const shop = await seed(t);
  const file = path.join(shop.dir, 'play.db');
  const db = new DatabaseSync(file);
  try {
    populate(db, 1000, 10000);
    // Include single, shared, prepared and missing recipes.
    db.exec(
      "UPDATE items SET inventory_mode='simple' WHERE id%2=0; INSERT INTO recipes VALUES(1,2,1);UPDATE ingredients SET is_prepared=1 WHERE id=4;DELETE FROM recipes WHERE item_id=6"
    );
  } finally {
    db.close();
  }
  const run = async (sql, name) => {
    const copy = file + '.' + name + '.db';
    fs.copyFileSync(file, copy);
    const db = new DatabaseSync(copy);
    try {
      const steps = plan(db, sql);
      let changes;
      const ms = await measure(1, () => (changes = db.prepare(sql).run().changes));
      return { steps, changes, ms, again: db.prepare(sql).run().changes, hash: ingredients(db) };
    } finally {
      db.close();
    }
  };
  const before = await run(legacy, 'legacy');
  const after = await run(shipped, 'shipped');
  t.diagnostic(JSON.stringify({ legacy: before, shipped: after }));
  assert.equal(before.changes, 497);
  assert.equal(after.changes, before.changes);
  assert.equal(after.hash, before.hash, 'the same ingredient rows are linked to the same products');
  assert.equal(before.again, 0);
  assert.equal(after.again, 0, 'a second start finds nothing left to link');
  assert.ok(
    before.steps.some((s) => /CORRELATED/.test(s)),
    'the reference statement uses correlated subqueries'
  );
  assert.ok(!after.steps.some((s) => /CORRELATED/.test(s)), after.steps.join('\n'));
  assert.equal(after.steps.filter((s) => /\bSCAN recipes\b/.test(s)).length, 1, after.steps.join('\n'));
});
