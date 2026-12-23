'use strict';

// PERF-003 investigation (Phase 8C). Opt-in and read-only towards the application: builds a disposable synthetic shop,
// then restarts the unchanged server on it several times, timing every SQLite call until it reports that it is running,
// sampling its memory, and measuring the large reads afterwards.
// node -r ./tests/isolate.js tests/startup-profile.js
// CRFT_PROFILE_SCALE=small|medium|full (1k/10k, 10k/100k or 50k/1M), CRFT_PROFILE_RESTARTS (3),
// CRFT_CPU_PROFILE=1 for a JavaScript CPU profile of the first startup, CRFT_PROFILE_OUT to keep the JSON result.
require('./isolate');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const test = require('node:test');
const { seed, populate } = require('./query-profile');

const scales = { small: [1000, 10000], medium: [10000, 100000], full: [50000, 1000000] };
const scale = process.env.CRFT_PROFILE_SCALE || 'small';
const [products, orders] = scales[scale] || assert.fail('Unknown scale ' + scale);
const restarts = Number(process.env.CRFT_PROFILE_RESTARTS || 3);

function cpuSummary(file) {
  if (!fs.existsSync(file)) return null;
  const profile = JSON.parse(fs.readFileSync(file, 'utf8'));
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  profile.samples.forEach((id, i) => {
    const f = byId.get(id).callFrame;
    const key =
      (f.functionName || '(anonymous)') + ' ' + path.basename(f.url || '') + ':' + (f.lineNumber + 1);
    self.set(key, (self.get(key) || 0) + (profile.timeDeltas[i] || 0) / 1000);
  });
  return [...self.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([fn, ms]) => ({ fn, ms: Math.round(ms) }));
}

function memoryBetween(file, from, to) {
  let peak = 0,
    heap = 0;
  for (const line of fs.readFileSync(file, 'utf8').trim().split('\n')) {
    const [t, rss, used] = line.split(' ').map(Number);
    if (t >= from && t <= to) {
      peak = Math.max(peak, rss);
      heap = Math.max(heap, used);
    }
  }
  return { peakMiB: Math.round(peak / 1048576), heapMiB: Math.round(heap / 1048576) };
}

async function startServer(dir, port, timing, cpu) {
  const started = Date.now();
  const child = spawn(
    process.execPath,
    ['-r', path.join(__dirname, 'fixtures/sql-timing.js'), path.join(__dirname, '../server.js')],
    {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CRFT_SQL_TIMING: timing,
        CRFT_CPU_PROFILE: cpu ? '1' : '',
        PORT: String(port),
        KUR_DATA: dir,
        KUR_LAN: '',
        KUR_PLAN: 'max',
        KUR_NO_TG_BOT: '1',
        KUR_REMOTE_LINK: '',
      },
    }
  );
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (c) => (log += c));
  for (let n = 0; n < 6000 && child.exitCode === null && !log.includes('is running'); n++) await delay(100);
  assert.ok(log.includes('is running'), log);
  const wall = Date.now() - started;
  for (let n = 0; n < 100 && !fs.existsSync(timing); n++) await delay(50);
  if (cpu) for (let n = 0; n < 200 && !fs.existsSync(timing + '.cpuprofile'); n++) await delay(50);
  return { child, wall };
}

test('PERF-003 startup and large-read profile at scale ' + scale, async (t) => {
  const shop = await seed(t);
  const file = path.join(shop.dir, 'play.db');
  const built = Date.now();
  const db = new DatabaseSync(file);
  try {
    populate(db, products, orders);
    db.exec(
      'UPDATE ingredients SET is_prepared=1 WHERE id%5=0; INSERT INTO batch_components SELECT id,id-1,1 FROM ingredients WHERE is_prepared=1'
    );
    // Read-only query plans for the statements Phase 7 suspected, before any profiled start.
  } finally {
    db.close();
  }
  const result = {
    scale,
    products,
    orders,
    buildMs: Date.now() - built,
    bytes: fs.statSync(file).size,
    runs: [],
  };
  for (let run = 1; run <= restarts; run++) {
    const timing = path.join(shop.dir, 'timing-' + run + '.json');
    const { child, wall } = await startServer(
      shop.dir,
      shop.port,
      timing,
      run === 1 && process.env.CRFT_CPU_PROFILE === '1'
    );
    const closed = once(child, 'close');
    try {
      const startup = JSON.parse(fs.readFileSync(timing, 'utf8'));
      const entry = { run, wallMs: wall, ...startup, top: startup.top.slice(0, run === 1 ? 15 : 5) };
      if (run === 1) entry.cpu = cpuSummary(timing + '.cpuprofile');
      const base = 'http://127.0.0.1:' + shop.port + '/api/';
      const login = await (
        await fetch(base + 'login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_id: 1, pin: '1234' }),
        })
      ).json();
      entry.reads = {};
      for (const [key, url] of Object.entries({
        menu: 'menu',
        inventory: 'ingredients',
        overview: 'reports/overview?from=2022-01-01&to=2026-12-31',
        details: 'reports/details?from=2023-01-01&to=2023-01-31',
      })) {
        await delay(200);
        const from = Date.now();
        const response = await fetch(base + url, {
          headers: { Authorization: 'Bearer ' + login.token },
          signal: AbortSignal.timeout(600000),
        });
        const bytes = (await response.arrayBuffer()).byteLength;
        const to = Date.now();
        await delay(200);
        entry.reads[key] = {
          status: response.status,
          ms: to - from,
          bytes,
          ...memoryBetween(timing + '.memory', from, to + 150),
        };
      }
      entry.peakMiB = memoryBetween(timing + '.memory', 0, Date.now()).peakMiB;
      result.runs.push(entry);
    } finally {
      child.kill();
      await closed;
    }
  }
  // Query plans of the costliest startup statements, read-only.
  const plans = new DatabaseSync(file, { readOnly: true });
  try {
    result.plans = result.runs[0].top.slice(0, 6).map(({ sql }) => {
      const text = sql.replace(/^(exec|prepare|run|get|all) /, '');
      try {
        return {
          sql: text.slice(0, 120),
          plan: plans
            .prepare('EXPLAIN QUERY PLAN ' + text)
            .all()
            .map((p) => p.detail),
        };
      } catch (e) {
        return { sql: text.slice(0, 120), plan: ['(not explainable alone: ' + e.message.slice(0, 60) + ')'] };
      }
    });
  } finally {
    plans.close();
  }
  if (process.env.CRFT_PROFILE_OUT)
    fs.writeFileSync(process.env.CRFT_PROFILE_OUT, JSON.stringify(result, null, 1));
  t.diagnostic(JSON.stringify(result));
});
