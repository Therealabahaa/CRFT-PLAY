'use strict';

// The owner counted the money ("Your money" → count): that count stays true whatever is corrected from before it. A correction of something
// older therefore moves the starting figure, not what there is now.
module.exports = function countedMoney({ db, roundMoney, moneyPosition }) {
  // before = moneyPosition() from before the correction, at = when the corrected thing had happened
  return function keepCounted(before, at) {
    const after = moneyPosition();
    for (const kind of ['cash', 'bank']) {
      const check = db
        .prepare('SELECT 1 FROM money_checks WHERE kind = ? AND created_at >= ? LIMIT 1')
        .get(kind, at);
      const by = roundMoney(before[kind] - after[kind]);
      if (check && by)
        db.prepare(
          'INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        ).run('money_' + kind + '_offset', String(roundMoney(after.adjusted[kind] + by)));
    }
  };
};
