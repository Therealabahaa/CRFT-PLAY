'use strict';
// Child process only. The marker lives in the disposable shop and is created after login.
const fs = require('node:fs');
const path = require('node:path');
const { StatementSync } = require('node:sqlite');
const dir = process.env.KUR_DATA;
if (!dir || !path.basename(dir).startsWith('cafe-delivery-')) throw new Error('Expected an isolated shop');
const marker = path.join(dir, 'stop-after-write.test');
const run = StatementSync.prototype.run;
StatementSync.prototype.run = function (...args) {
  const result = run.apply(this, args);
  if (fs.existsSync(marker) && this.sourceSQL.trim().startsWith(fs.readFileSync(marker, 'utf8'))) {
    fs.renameSync(marker, marker + '.reached');
    process.exit(73);
  }
  return result;
};
