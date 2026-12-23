'use strict';

// PERF-003 evidence. Opt-in. Does not change the application: on disposable copies of one synthetic shop it runs the
// single-item compatibility statement as it shipped up to Phase 8 and the grouped statement now in
// backend/database/startup.js, then compares every ingredient row and the time each took.
// node -r ./tests/isolate.js tests/startup-migration-compare.js   (CRFT_PROFILE_SCALE=small|medium|full)
require('./isolate');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const test = require('node:test');
const { seed, populate } = require('./query-profile');

const scales = { small: [1000, 10000], medium: [10000, 100000], full: [50000, 1000000] };
const [products, orders] = scales[process.env.CRFT_PROFILE_SCALE || 'small'];
const source = fs.readFileSync(path.resolve(__dirname, '../backend/database/startup.js'), 'utf8');
// The statement as it shipped up to Phase 8, kept as the reference in tests/fixtures/perf-003.js.
const { legacy: current } = require('./fixtures/perf-003');
// Shipped: find the ingredients used by exactly one recipe once, then update those rows. Same conditions.
const proposed = source.match(/UPDATE ingredients SET product_id = [^\x60]+/)[0];

function state(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare('SELECT * FROM ingredients ORDER BY id').all();
    return {
      rows: rows.length,
      linked: rows.filter((r) => r.product_id !== null).length,
      hash: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
    };
  } finally {
    db.close();
  }
}
function apply(file, sql) {
  const db = new DatabaseSync(file);
  try {
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + sql)
      .all()
      .map((p) => p.detail);
    const start = performance.now();
    const changes = db.prepare(sql).run().changes;
    return { ms: Math.round(performance.now() - start), changes, plan };
  } finally {
    db.close();
  }
}

test(
  'PERF-003 shipped single-item statement gives the original ingredients at scale ' + products,
  async (t) => {
    const shop = await seed(t);
    const file = path.join(shop.dir, 'play.db');
    const db = new DatabaseSync(file);
    try {
      populate(db, products, orders);
      // Every case the conditions distinguish: simple and recipe products, a shared ingredient, a prepared one,
      // a recipe whose product is missing, an ingredient already linked and one used by no recipe.
      db.exec(`PRAGMA foreign_keys = OFF;
      UPDATE items SET inventory_mode = CASE WHEN id % 3 = 0 THEN 'recipe' ELSE 'simple' END;
      UPDATE ingredients SET is_prepared = 1 WHERE id % 7 = 0;
      UPDATE ingredients SET product_id = id WHERE id % 11 = 0;
      INSERT INTO recipes(item_id, ingredient_id, qty) SELECT id + 1, id, 1 FROM ingredients WHERE id % 13 = 0 AND id < ${products};
      DELETE FROM recipes WHERE ingredient_id % 17 = 0;
      DELETE FROM items WHERE id % 19 = 0 AND id > 1;
      UPDATE ingredients SET product_id = NULL WHERE id % 11 = 0 AND id % 2 = 0;`);
    } finally {
      db.close();
    }
    const a = file + '.current.db',
      b = file + '.proposed.db';
    fs.copyFileSync(file, a);
    fs.copyFileSync(file, b);
    const before = state(a);
    const now = apply(a, current);
    const next = apply(b, proposed);
    const left = state(a),
      right = state(b);
    t.diagnostic(JSON.stringify({ products, before, current: now, proposed: next, after: left }));
    assert.equal(now.changes, next.changes);
    assert.deepEqual(right, left);
    assert.ok(left.linked > before.linked, 'the fixture links some ingredients');
    // A second start finds nothing left to link with either statement.
    assert.equal(apply(a, current).changes, 0);
    assert.equal(apply(b, proposed).changes, 0);
  }
);
