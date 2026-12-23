'use strict';
require('./isolate');
const assert = require('node:assert/strict');
const test = require('node:test');
const recipeQueries = require('../backend/menu/recipe-queries');
const { measure } = require('./query-profile');
function fixture(count, components) {
  const rows = Array.from({ length: count }, (_, i) => ({ id: i + 1, cost: 1 }));
  const db = {
    prepare(sql) {
      return {
        all() {
          if (sql.includes('batch_components')) return components;
          if (sql.includes('FROM ingredients g ORDER BY')) return rows.map((r) => ({ ...r }));
          if (sql.includes('more_barcodes')) return [];
          throw Error(sql);
        },
      };
    },
  };
  return recipeQueries({ db, isTracked: () => true, isStocked: () => true, useCost: () => 1 })
    .listIngredients;
}
test('batch component membership, order, visibility and request isolation', async (t) => {
  const parts = [5, 3, 5, 5, 1].map((prepared_id, i) => ({ prepared_id, component_id: 10 + i, qty: i + 1 }));
  const query = fixture(7, parts);
  const admin = { user: { role: 'admin' } };
  const rows = query(admin);
  for (const g of rows)
    assert.deepEqual(
      g.components,
      parts.filter((c) => c.prepared_id === g.id)
    );
  rows[1].components.push({});
  assert.deepEqual(rows[3].components, []);
  for (const g of query({ user: { role: 'cashier' } })) {
    assert.deepEqual(g.components, []);
    assert(!('cost' in g));
    assert(!('use_cost' in g));
  }
  parts.pop();
  assert.deepEqual(query(admin)[0].components, []);
  const many = fixture(
    10000,
    Array.from({ length: 2000 }, (_, i) => ({ prepared_id: (i + 1) * 5, component_id: i + 1, qty: 1 }))
  );
  t.diagnostic(JSON.stringify(await measure(7, () => assert.equal(many(admin)[9999].components.length, 1))));
});
