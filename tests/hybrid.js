'use strict';
// ☁️🖥 The hybrid: the lounge's cloud copy runs on the crft server (cloud-host/host.js) as the full app (the "twin", twin.js), so the owner can
// work with the lounge PC off. Here, against a stand-in crft.live: the PC hands its key to the host; the owner's link opens the twin; selling is
// refused there; a price change made there reaches the PC through the locked change queue and is applied; a change to something the lounge
// changed meanwhile is refused (nobody's work is overwritten); and the twin then starts again from the PC's newer copy (the PC always wins).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const vault = require('../cloud-vault.js');

const crft = require('./fake-crft')(), { vaults: store, queue } = crft;

const port = () => 41000 + Math.floor(Math.random() * 8000);
const procs = [];
async function run(t, args, env, ready) {
  const p = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; for (const s of [p.stdout, p.stderr]) s.on('data', d => { log += d; });
  procs.push(p);
  for (let i = 0; !log.includes(ready) && i < 100 && p.exitCode === null; i++) await delay(100);
  assert.ok(log.includes(ready), log);
  return { p, log: () => log };
}
const until = async (what, fn, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await delay(150)) { const v = await fn(); if (v) return v; } assert.fail('timed out: ' + what); };

test('hybrid: the full app in the cloud with the lounge PC off; its changes reach the PC; the PC always wins', async t => {
  crft.server.listen(0, '127.0.0.1'); await once(crft.server, 'listening'); t.after(() => crft.server.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lounge-hybrid-'));
  t.after(async () => { // the lounge PC and the host (its twin stops with it), then their files
    for (const p of procs) if (p.exitCode === null) { const s = once(p, 'exit'); p.kill(); await s; }
    for (let i = 0; i < 20; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await delay(250); } }
  });

  // the crft server
  const hostPort = port(), hostData = path.join(dir, 'host');
  const host = await run(t, [path.join(__dirname, '../cloud-host/host.js')], { HOST_PORT: String(hostPort), HOST_DATA: hostData, CRFT_CLOUD_URL: crft.url(), HOST_LOOP_MS: '300', HOST_CLEAN_MS: '1000' }, 'crft host');
  const H = `http://127.0.0.1:${hostPort}`;

  // the lounge PC
  const home = path.join(dir, 'home'), data = path.join(dir, 'data'), pcPort = port();
  fs.mkdirSync(path.join(home, 'PlayStation Cyber'), { recursive: true });
  fs.writeFileSync(path.join(home, 'PlayStation Cyber', 'license.key'), crft.signIn('PC-A'));
  await run(t, [path.join(__dirname, '../server.js')], { PORT: String(pcPort), KUR_DATA: data, KUR_LAN: '', LOCALAPPDATA: home, CRFT_CLOUD_URL: crft.url(), CRFT_HOST_URL: H, KUR_NO_TG_BOT: '1' }, 'is running');
  const call = (base, cookie) => async (method, endpoint, token, body, status = 200) => {
    const r = await fetch(base + endpoint, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || ''), ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json(); assert.equal(r.status, status, `${method} ${endpoint} ${JSON.stringify(j)}`); return j;
  };
  const PC = call(`http://127.0.0.1:${pcPort}`);
  const pt = (await PC('POST', '/api/login', '', { user_id: 1, pin: '1234' })).token;
  await PC('PUT', '/api/settings', pt, { language: 'en', cafe_name: 'Hybrid Lounge' });
  const latte = await PC('POST', '/api/items', pt, { name: 'Latte', price: 50 });
  const tea = await PC('POST', '/api/items', pt, { name: 'Tea', price: 20 });

  // switched on: the copy goes up and the key goes to the crft server (crft.live confirms this PC owns the copy)
  const st = await PC('PUT', '/api/cloud', pt, { on: true });
  assert.equal(st.full, true, 'the crft server took the key: ' + JSON.stringify(st));
  const sec = { vault: st.vault }, w = vault.writeToken(Buffer.from(store.get(st.vault).key, 'base64url')); // the link crft.live/owner makes: /open/<copy>#w=<write token>
  assert.equal(store.get(st.vault).full, true, 'crft.live is told this branch opens in full');
  // someone without the key gets nowhere
  const bad = await fetch(`${H}/host/api/register`, { method: 'POST', headers: { Authorization: 'Bearer someone.else' }, body: JSON.stringify({ vault: sec.vault, key: Buffer.alloc(32, 1).toString('base64url') }) });
  assert.equal(bad.status, 400);
  assert.equal((await fetch(`${H}/host/api/session`, { method: 'POST', body: JSON.stringify({ vault: sec.vault, w: 'a'.repeat(64) }) })).status, 403, 'a wrong link opens nothing');
  assert.equal((await fetch(`${H}/api/me`)).status, 401, 'nothing without the link');
  assert.match(await (await fetch(`${H}/`)).text(), /crft\.live\/owner/);

  // the owner's link → the twin starts from the copy → they sign in with their own password, as at the lounge
  const s = await fetch(`${H}/host/api/session`, { method: 'POST', body: JSON.stringify({ vault: sec.vault, w }) });
  assert.equal(s.status, 200, await s.clone().text());
  const cookie = s.headers.get('set-cookie').split(';')[0];
  assert.match(s.headers.get('set-cookie'), /HttpOnly/);
  const TW = call(H, cookie);
  const tt = (await TW('POST', '/api/login', '', { user_id: 1, pin: '1234' })).token;
  const me = await TW('GET', '/api/me', tt);
  assert.equal(me.twin, true, 'this is the cloud copy');
  assert.ok((await TW('GET', '/api/menu?all=1', tt)).items.some(i => i.name === 'Latte'), 'the lounge’s data is there');
  assert.match(await (await fetch(`${H}/`, { headers: { Cookie: cookie } })).text(), /<html/i, 'the app itself is served');

  // selling and this-PC-only things are refused in the cloud
  const sale = await TW('POST', '/api/orders', tt, { items: [{ item_id: latte.id, qty: 1 }], pay: { method: 'cash' } }, 403);
  assert.ok(sale.error);
  await TW('POST', '/api/shifts/open', tt, {}, 403);
  await TW('POST', '/api/backup', tt, {}, 403);

  // a price change and a new item in the cloud, with the lounge PC "off" (it only looks at the queue when asked here)
  await TW('PUT', `/api/items/${latte.id}`, tt, { price: 55 });
  await TW('POST', '/api/items', tt, { name: 'Mocha', price: 60 });
  const sent = await until('the host sends both changes', async () => { const x = await TW('GET', '/host/api/status', tt); return x.recent.length === 2 && x.recent.every(r => r.state === 'sent') && x; });
  assert.equal(sent.waiting, 2);
  assert.equal(queue.length, 2, 'both are on crft.live, locked');
  assert.ok(!queue.some(c => Buffer.from(c.data, 'base64').includes(Buffer.from('Mocha'))), 'crft.live cannot read them');
  assert.equal((await PC('GET', '/api/menu?all=1', pt)).items.find(i => i.id === latte.id).price, 50, 'not on the PC yet');

  // the lounge PC comes on: applies them, answers, sends a newer copy; the twin starts again from it
  const copyBefore = store.get(sec.vault).at;
  assert.equal((await PC('POST', '/api/cloud/upload', pt)).changes, 2);
  const pcMenu = (await PC('GET', '/api/menu?all=1', pt)).items;
  assert.equal(pcMenu.find(i => i.id === latte.id).price, 55, 'the cloud price is on the PC');
  assert.ok(pcMenu.some(i => i.name === 'Mocha'), 'the cloud item is on the PC');
  assert.ok(store.get(sec.vault).at > copyBefore, 'a newer copy went up');
  const done = await until('the answers come back', async () => { const x = await TW('GET', '/host/api/status', tt); return x.waiting === 0 && x.recent.length === 2 && x; });
  assert.ok(done.recent.every(r => r.result?.ok === true), JSON.stringify(done.recent));
  assert.ok(done.pc_seen_at, 'the banner knows when the lounge PC last looked');
  await until('the twin reloads from the newer copy', () => host.log().includes('twin reloads'));

  // a clash: the cloud and the lounge change the same price; the lounge's stands, the cloud's is refused and the owner is told
  const tt2 = await until('signed in again after the reload', async () => { try { const r = await fetch(`${H}/api/me`, { headers: { Cookie: cookie, Authorization: 'Bearer ' + tt } }); return r.status === 200 && tt; } catch { return false; } });
  await TW('PUT', `/api/items/${tea.id}`, tt2, { price: 25 });
  await PC('PUT', `/api/items/${tea.id}`, pt, { price: 22 });
  await until('the host sends it', async () => queue.filter(c => c.state === 'pending').length === 1);
  const reloads = host.log().split('twin reloads').length;
  await PC('POST', '/api/cloud/upload', pt);
  assert.equal((await PC('GET', '/api/menu?all=1', pt)).items.find(i => i.id === tea.id).price, 22, 'the lounge’s own change is kept');
  const refused = await until('the refusal comes back', async () => { const x = await TW('GET', '/host/api/status', tt2); return x.waiting === 0 && x.recent[0].result && x; });
  assert.equal(refused.recent[0].result.ok, false); assert.equal(refused.recent[0].result.code, 'conflict');
  assert.ok(refused.recent[0].result.message_ar && refused.recent[0].result.message_en);
  await until('the twin starts again from the lounge’s data', () => host.log().split('twin reloads').length > reloads);
  const teaNow = await until('the twin is back', async () => { try { const r = await fetch(`${H}/api/menu?all=1`, { headers: { Cookie: cookie, Authorization: 'Bearer ' + tt2 } }); return r.status === 200 && (await r.json()).items.find(i => i.id === tea.id).price; } catch { return false; } });
  assert.equal(teaNow, 22, 'the cloud copy shows the lounge’s price again');
  assert.equal(queue.length, 3);

  // a delivery and an expense typed in the cloud while the lounge is selling: the rows moved, so the lounge PC adds them itself — once each
  const beans = await PC('POST', '/api/ingredients', pt, { name: 'Beans', unit: 'g', stock: 1000, cost: 1 });
  await PC('POST', '/api/suppliers', pt, { name: 'Roaster' });
  await PC('POST', '/api/cloud/upload', pt);
  await until('the twin has the beans', async () => { try { return (await TW('GET', '/api/ingredients', tt2)).some(x => x.id === beans.id); } catch { return false; } });
  await TW('POST', '/api/purchases', tt2, { supplier: 'Roaster', lines: [{ ingredient_id: beans.id, purchase_unit: 'g', purchase_qty: 500, size: 1, total_cost: 600 }] });
  await TW('POST', '/api/expenses', tt2, { category: 'Supplies', amount: 75, note: 'From the cloud', method: 'cash' });
  await PC('POST', '/api/inventory/adjust', pt, { ingredient_id: beans.id, change: -100, category: 'counting' });
  await PC('POST', '/api/expenses', pt, { category: 'Supplies', amount: 40, note: 'At the lounge', method: 'cash' });
  await until('the host sends both', () => queue.filter(c => c.state === 'pending').length === 2);
  await PC('POST', '/api/cloud/upload', pt);
  const both = await until('both are answered', async () => { try { const x = await TW('GET', '/host/api/status', tt2); return x.waiting === 0 && x.recent.length === 5 && x.recent.slice(0, 2); } catch { return false; } });
  assert.ok(both.every(r => r.result.ok), JSON.stringify(both));
  const stock = (await PC('GET', '/api/ingredients', pt)).find(x => x.id === beans.id);
  assert.equal(stock.stock, 1400, 'the lounge’s own correction and the cloud’s delivery both count');
  const spent = await PC('GET', '/api/expenses?from=2000-01-01&to=2100-01-01', pt), notes = JSON.stringify(spent);
  assert.equal(notes.split('From the cloud').length, 2, 'added once'); assert.ok(notes.includes('At the lounge'));

  // switched off at the lounge: the crft server forgets the key and the copy
  await PC('PUT', '/api/cloud', pt, { on: false });
  await until('the crft server forgets it', async () => (await fetch(`${H}/host/api/session`, { method: 'POST', body: JSON.stringify({ vault: sec.vault, w }) })).status === 403);
  await until('its files are gone', () => !fs.existsSync(path.join(hostData, 'lounges', sec.vault)));
});
