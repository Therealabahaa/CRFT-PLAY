'use strict';

// Preload only in disposable parity-test servers. Compare order and SQL text without
// retaining query contents, customer values, session tokens or bound parameters.
const { DatabaseSync, StatementSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { openSync, writeSync, closeSync } = require('node:fs');
const trace = process.env.CRFT_TEST_SQL_TRACE;
if (!trace) throw new Error('Expected a temporary SQL trace path');

// Keep a single descriptor for the lifetime of this disposable child. Opening the file
// on every call can make the request sequence overlap the background remote-link poll.
const fd = openSync(trace, 'ax');
process.once('exit', () => closeSync(fd));
const statements = new WeakMap();
for (const method of ['prepare', 'exec']) {
  const original = DatabaseSync.prototype[method];
  DatabaseSync.prototype[method] = function (sql, ...args) {
    // Snapshots embed an absolute test directory and a random filename for each launch.
    const text = /^VACUUM INTO '.+\.db\.[0-9a-f-]{36}\.tmp'$/.test(sql) ? "VACUUM INTO '<snapshot>'" : sql;
    const id = createHash('sha256').update(text).digest('hex');
    writeSync(fd, method + ' ' + id + '\n');
    const result = original.call(this, sql, ...args);
    if (method === 'prepare') statements.set(result, id);
    return result;
  };
}
for (const method of ['run', 'get', 'all', 'iterate']) {
  const original = StatementSync.prototype[method];
  StatementSync.prototype[method] = function (...args) {
    writeSync(fd, method + ' ' + statements.get(this) + '\n');
    return original.apply(this, args);
  };
}
