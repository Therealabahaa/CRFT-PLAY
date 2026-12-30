'use strict';

// How much of an item goes in a day: sold, given as free drinks and used in batches, on average over the last 14 days. An item added
// less than 14 days ago is averaged over the days since then, so its first week is not divided by two. `g` is the ingredient's table.
module.exports = (g) => `COALESCE((SELECT -SUM(l.change) FROM inventory_log l WHERE l.ingredient_id = ${g}.id
    AND l.reason IN ('sale', 'sale_reversal', 'staff_drink', 'production_use') AND l.created_at >= datetime('now', '-14 days'))
    / MIN(14.0, MAX(1.0, julianday('now') - julianday((SELECT MIN(f.created_at) FROM inventory_log f WHERE f.ingredient_id = ${g}.id)))), 0)`;
