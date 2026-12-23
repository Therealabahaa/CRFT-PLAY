'use strict';
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const dir = process.env.KUR_DATA,
  target = process.env.KUR_TEST_EXIT_SQL;
if (!dir || !target || ![dir, path.dirname(dir)].some((f) => path.basename(f).startsWith('cafe-delivery-')))
  throw new Error('Expected an isolated shop');
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql, ...args) {
  const value = exec.call(this, sql, ...args);
  if (sql.trim().startsWith(target)) process.exit(74);
  return value;
};
