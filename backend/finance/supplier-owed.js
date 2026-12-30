'use strict';

// What is still owed to the supplier on a delivery (purchases p). A delivery received on account can be paid in parts: each payment is an
// expense linked to it, so what is left is its total less those payments. purchases.paid = 1 once nothing is left.
const LEFT = `CASE WHEN p.paid = 1 THEN 0 ELSE MAX(0, ROUND(p.total_cost - COALESCE((SELECT SUM(x.amount) FROM expenses x WHERE x.purchase_id = p.id), 0), 4)) END`;
// the deliveries that wait to be paid (one that cost nothing waits too, until it is marked paid)
const WAITING = `p.paid = 0 AND (p.total_cost <= 0 OR ${LEFT} > 0)`;

// the deliveries that were received on account, paid by now or not (one paid when it arrived never gets a paid_at)
const ON_ACCOUNT = '(p.paid = 0 OR p.paid_at IS NOT NULL)';

module.exports = { LEFT, WAITING, ON_ACCOUNT };
