'use strict';
const { app } = require('electron');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const refs = new Set(),
  seen = new WeakSet();
// getActiveResourcesInfo omits unref'ed timers. Count both kinds without retaining the timer.
const timers = new Map();
require('node:async_hooks')
  .createHook({
    init(id, type, trigger, resource) {
      if (type === 'Timeout') timers.set(id, new WeakRef(resource));
    },
    destroy(id) {
      timers.delete(id);
    },
  })
  .enable();
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (...args) {
  if (!seen.has(this)) {
    refs.add(new WeakRef(this));
    seen.add(this);
  }
  return prepare.apply(this, args);
};
function snapshot() {
  const dbs = Array.from(refs, (r) => r.deref()).filter((db) => db?.isOpen);
  const main = dbs.find((db) =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='order_print_jobs'").get()
  );
  const resources = process.getActiveResourcesInfo();
  return {
    open: dbs.length,
    queue: main?.prepare("SELECT count(*) n FROM order_print_jobs WHERE status IN ('sending','queued')").get()
      .n,
    liveTimers: [...timers.values()].filter((r) => r.deref()?._destroyed === false).length,
    timers: resources.filter((x) => x === 'Timeout').length,
    handles: resources.length,
    tcp: resources.filter((x) => x.includes('TCP')).length,
    sockets: process._getActiveHandles().filter((h) => h.remotePort).length,
    pending: process._getActiveRequests().length,
    listeners: app.eventNames().reduce((n, k) => n + app.listenerCount(k), 0),
    processes: app.getAppMetrics().length,
  };
}
async function exercise(wc, n) {
  const run = (s) => wc.executeJavaScript(s);
  const dbg = wc.debugger;
  dbg.attach('1.3');
  await dbg.sendCommand('Performance.enable');
  const samples = [];
  async function measure(i) {
    await delay(180);
    await dbg.sendCommand('HeapProfiler.collectGarbage');
    const metrics = Object.fromEntries(
      (await dbg.sendCommand('Performance.getMetrics')).metrics.map((m) => [m.name, m.value])
    );
    const { result } = await dbg.sendCommand('Runtime.evaluate', { expression: 'document' });
    const { listeners } = await dbg.sendCommand('DOMDebugger.getEventListeners', {
      objectId: result.objectId,
    });
    await dbg.sendCommand('Runtime.releaseObject', { objectId: result.objectId });
    samples.push({
      i,
      ...snapshot(),
      keys: listeners.filter((l) => l.type === 'keydown').length,
      dom: metrics.Nodes,
      events: metrics.JSEventListeners,
      heap: Math.round(metrics.JSHeapUsedSize / 1024),
      rss: Math.round(app.getAppMetrics().reduce((s, p) => s + p.memory.workingSetSize, 0) / 1024),
    });
  }
  await run("document.querySelectorAll('.overlay').forEach(o=>o._close())");
  await measure(0);
  const start = performance.now(),
    times = [];
  const cpus = new Map(app.getAppMetrics().map((p) => [p.pid, p.cpu.cumulativeCPUUsage]));
  for (let i = 1; i <= n; i++) {
    const begin = performance.now();
    await run("api('/api/orders','POST',{items:[{item_id:1,qty:1}],pay:{method:'cash'}}).then(()=>true)");
    times.push(performance.now() - begin);
    if (i % 5 === 0) {
      await run(
        "(async()=>{await go('reports');await go('inventory');await receiveModal();document.querySelector('#modal-root .overlay')._close();await go('pos');return true})()"
      );
    }
    if (process.env.CRFT_STRESS_PRINT === '1' && i % 50 === 0) {
      const [reply] = await run("kurDesktop.print([{title:'Stress',html:'<p>Tea · شاي</p>'}],{paper:'80'})");
      assert(reply.ok);
    }
    if (i % (n / 4) === 0) await measure(i);
  }
  const ms = performance.now() - start;
  const cpu =
    (app
      .getAppMetrics()
      .reduce(
        (acc, p) => acc + (p.cpu.cumulativeCPUUsage - (cpus.get(p.pid) ?? p.cpu.cumulativeCPUUsage)),
        0
      ) *
      100000) /
    ms;
  await run("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Shift',bubbles:true}))");
  await measure(-1);
  if (process.env.CRFT_STRESS_DRAIN === '1') {
    await delay(47000);
    await measure(-2);
    assert(samples.at(-1).timers <= samples[0].timers);
  }
  dbg.detach();
  assert.equal(samples.at(-1).keys, samples[0].keys);
  if (process.env.CRFT_PROFILE_BASE !== '1') {
    for (const sample of samples) {
      assert.equal(sample.keys, samples[0].keys);
      assert.equal(sample.open, 1);
      assert.equal(sample.queue, 0);
      assert.equal(sample.listeners, samples[0].listeners);
    }
  }
  return { samples, cpu, ms, mean: times.reduce((s, x) => s + x, 0) / n };
}
module.exports = { exercise, snapshot };
