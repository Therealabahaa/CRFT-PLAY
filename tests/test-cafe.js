'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

async function cafe(t, fixture = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-delivery-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  let server, token;
  async function stop() {
    if (!server || server.exitCode !== null) return;
    const stopped = once(server, 'exit');
    server.kill(); await stopped; server = null;
  }
  t.after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  async function request(method, endpoint, body, status = 200, headers = {}) {
    const response = await fetch('http://127.0.0.1:' + port + endpoint, {
      method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || ''), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const result = await response.json();
    assert.equal(response.status, status, endpoint + ' ' + JSON.stringify(result));
    return result;
  }
  async function start({ startupPolls = 80 } = {}) {
    let log = '';
    const entry = fixture === 'printer' ? 'fixtures/printer.js' : fixture ? 'fixtures/owner-recovery.js' : '../server.js';
    server = spawn(process.execPath, [path.join(__dirname, entry)], {
      env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: fixture === 'printer' ? '1' : '', KUR_PLAN: 'max' },
      stdio: ['ignore', 'pipe', 'pipe', ...(fixture ? ['ipc'] : [])]
    });
    for (const stream of [server.stdout, server.stderr]) stream.on('data', text => { log += text; });
    for (let i = 0; !log.includes('is running') && i < startupPolls && server.exitCode === null; i++) await delay(100);
    assert.ok(log.includes('is running'), log);
    token = (await request('POST', '/api/login', { user_id: 1, pin: '1234' })).token;
  }
  await start();
  async function recovery(message) {
    const result = once(server, 'message');
    server.send(message);
    return (await result)[0];
  }
  return { request, start, stop, dir, port, recovery, token: () => token, waitForExit: () => once(server, 'exit') };
}

module.exports=cafe;
