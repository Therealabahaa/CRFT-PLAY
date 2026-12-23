'use strict';

// Synthetic equal-byte classic scripts. Only the number of resources varies.
// No POS code, relay, browser profile or customer data is reused.
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const total = 1530000; // combined script body size in bytes
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');
if (!process.versions.electron) {
  require('./isolate');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), [__filename], {
    env,
    windowsHide: true,
    timeout: 120000,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  console.log(result.stdout);
} else {
  const { app, BrowserWindow } = require('electron');
  assert(path.basename(path.dirname(process.env.LOCALAPPDATA)).startsWith('crft-test-home-'));
  app.setPath('userData', process.env.LOCALAPPDATA);
  app.disableHardwareAcceleration();
  const server = http.createServer((req, res) => {
    const [, n, index] = req.url.split('/');
    const count = Number(n);
    if (![32, 85].includes(count)) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (index) {
      res.setHeader('Content-Type', 'application/javascript');
      const size = Math.floor(total / count) + (Number(index) <= total % count ? 1 : 0);
      res.end('/*' + ' '.repeat(size - 4) + '*/');
    } else {
      res.setHeader('Content-Type', 'text/html');
      res.end(
        '<!doctype html><title>Test</title>' +
          Array.from({ length: count }, (_, i) => '<script src="/' + count + '/' + (i + 1) + '"></script>')
            .join('')
            .padEnd(3200, ' ')
      );
    }
  });
  async function experiment() {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    for (const latency of [0, 80]) {
      for (let i = 0; i < 6; i++) {
        for (const count of i % 2 ? [85, 32] : [32, 85]) {
          const win = new BrowserWindow({
            show: false,
            webPreferences: {
              partition: 'run-' + latency + '-' + i + '-' + count,
              backgroundThrottling: false,
            },
          });
          await win.loadURL('about:blank');
          const wc = win.webContents;
          wc.debugger.attach('1.3');
          await wc.debugger.sendCommand('Network.enable');
          if (latency)
            await wc.debugger.sendCommand('Network.emulateNetworkConditions', {
              offline: false,
              latency,
              downloadThroughput: 1250000,
              uploadThroughput: 250000,
            });
          await win.loadURL('http://127.0.0.1:' + server.address().port + '/' + count);
          const [requests, bytes, ms] = await wc.executeJavaScript(`(()=>{
           const scripts=performance.getEntriesByType('resource').filter(r=>r.initiatorType==='script');
           return [scripts.length,scripts.reduce((n,r)=>n+r.decodedBodySize,0),performance.getEntriesByType('navigation')[0].loadEventEnd];
        })()`);
          assert.equal(requests, count);
          assert.equal(bytes, total);
          assert(ms > 0);
          console.log(JSON.stringify({ latency, round: i + 1, count, bytes, ms }));
          win.destroy();
        }
      }
    }
  }
  app.on('window-all-closed', () => {});
  app
    .whenReady()
    .then(experiment)
    .then(() => {
      server.close();
      app.quit();
    })
    .catch((e) => {
      console.error(e);
      app.exit(1);
    });
}
