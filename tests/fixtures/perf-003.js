'use strict';

// PERF-003, approved 22 December 2026: the single-item compatibility step in backend/database/startup.js now finds the
// ingredients used by exactly one recipe in one grouped pass instead of three correlated subqueries per ingredient.
// It links the same rows (tests/startup-plan.js). SQL traces record the new statement as the one it replaced, so
// every other startup statement and its order are still compared exactly. Both texts are pinned here: any other
// change to this step still fails the trace comparisons.
const { createHash } = require('node:crypto');

const legacy = `UPDATE ingredients SET product_id = (SELECT item_id FROM recipes WHERE ingredient_id = ingredients.id)
  WHERE product_id IS NULL AND is_prepared = 0 AND (SELECT COUNT(*) FROM recipes WHERE ingredient_id = ingredients.id) = 1
  AND (SELECT i.inventory_mode FROM recipes r JOIN items i ON i.id = r.item_id WHERE r.ingredient_id = ingredients.id) = 'simple'`;
const shipped = `UPDATE ingredients SET product_id = s.item_id
  FROM (SELECT ingredient_id, MIN(item_id) AS item_id FROM recipes GROUP BY ingredient_id HAVING COUNT(*) = 1) AS s
  JOIN items i ON i.id = s.item_id
  WHERE ingredients.id = s.ingredient_id AND ingredients.product_id IS NULL AND ingredients.is_prepared = 0
  AND i.inventory_mode = 'simple'`;
const sha = (text) => createHash('sha256').update(text).digest('hex');
// A trace line of the new statement becomes the line of the statement it replaced.
const asLegacy = (line) => (line === 'exec ' + sha(shipped) ? 'exec ' + sha(legacy) : line);

module.exports = { legacy, shipped, sha, asLegacy };
