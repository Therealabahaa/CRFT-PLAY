'use strict';

// Preload only in disposable profiling servers. Times every SQLite call until the server reports that it is running,
// samples the process memory throughout, and can take a JavaScript CPU profile of startup. Keeps SQL text, never values.
const { DatabaseSync, StatementSync } = require('node:sqlite');
const { performance } = require('node:perf_hooks');
const fs = require('node:fs');
const out = process.env.CRFT_SQL_TIMING;
if (!out) throw new Error('Expected a temporary timing path');

const stats = new Map();
const texts = new WeakMap();
let sqlMs = 0,
  first = null,
  ready = null;
const short = (sql) => String(sql).replace(/\s+/g, ' ').trim().slice(0, 240);
function record(kind, sql, ms) {
  if (ready !== null) return;
  if (first === null) first = performance.now() - ms;
  sqlMs += ms;
  const key = kind + ' ' + short(sql);
  const s = stats.get(key) || { count: 0, ms: 0, max: 0 };
  s.count++;
  s.ms += ms;
  s.max = Math.max(s.max, ms);
  stats.set(key, s);
}
for (const method of ['exec', 'prepare']) {
  const original = DatabaseSync.prototype[method];
  DatabaseSync.prototype[method] = function (sql, ...args) {
    const start = performance.now();
    const result = original.call(this, sql, ...args);
    record(method, sql, performance.now() - start);
    if (method === 'prepare') texts.set(result, sql);
    return result;
  };
}
for (const method of ['run', 'get', 'all']) {
  const original = StatementSync.prototype[method];
  StatementSync.prototype[method] = function (...args) {
    const start = performance.now();
    const result = original.apply(this, args);
    record(method, texts.get(this), performance.now() - start);
    return result;
  };
}

// Memory: one line per sample, epoch milliseconds and bytes, so a driver can attribute peaks to its requests.
const memory = fs.openSync(out + '.memory', 'a');
let peak = 0;
const sample = () => {
  const { rss, heapUsed, external } = process.memoryUsage();
  peak = Math.max(peak, rss);
  fs.writeSync(memory, Date.now() + ' ' + rss + ' ' + heapUsed + ' ' + external + '\n');
};
setInterval(sample, 50).unref();

let session = null;
if (process.env.CRFT_CPU_PROFILE === '1') {
  const inspector = require('node:inspector');
  session = new inspector.Session();
  session.connect();
  session.post('Profiler.enable', () =>
    session.post('Profiler.setSamplingInterval', { interval: 1000 }, () => session.post('Profiler.start'))
  );
}

const log = console.log;
console.log = (...args) => {
  if (ready === null && args.some((a) => String(a).includes('is running'))) {
    ready = performance.now();
    sample();
    const top = [...stats.entries()]
      .map(([sql, s]) => ({
        sql,
        ...s,
        ms: Math.round(s.ms * 1000) / 1000,
        max: Math.round(s.max * 1000) / 1000,
      }))
      .sort((a, b) => b.ms - a.ms);
    const result = {
      readyMs: Math.round(ready),
      firstSqlMs: Math.round(first ?? 0),
      sqlMs: Math.round(sqlMs),
      statements: top.length,
      calls: top.reduce((n, s) => n + s.count, 0),
      peakRss: peak,
      top: top.slice(0, 40),
    };
    fs.writeFileSync(out, JSON.stringify(result));
    if (session)
      session.post('Profiler.stop', (error, data) => {
        if (!error) fs.writeFileSync(out + '.cpuprofile', JSON.stringify(data.profile));
      });
  }
  return log(...args);
};
