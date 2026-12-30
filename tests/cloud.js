'use strict';
// ☁️ The cloud copy (cloud-vault.js) against a stand-in crft.live: the file that is sent is locked, it opens only with its key, the branch's
// numbers go with it, only the owner reaches any of it, the owner's changes from the phone are made once, and switching it off deletes the copy.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const vault = require('../cloud-vault.js');
const crft = require('./fake-crft')();

const today = () => new Date().toLocaleDateString('sv');
const stops = new Map(); // folder → its servers: the folder goes once they have all stopped, also when a test fails
async function lounge(t, token, again) {
  const dir = again || fs.mkdtempSync(path.join(os.tmpdir(), 'lounge-cloud-')), home = path.join(dir, 'home'), data = path.join(dir, 'data');
  fs.mkdirSync(path.join(home, 'PlayStation Cyber'), { recursive: true });
  fs.writeFileSync(path.join(home, 'PlayStation Cyber', 'license.key'), token); // the crft account's token, as main.js saves it
  const port = 41000 + Math.floor(Math.random() * 8000);
  let log = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env: { ...process.env, PORT: String(port), KUR_DATA: data, KUR_LAN: '', LOCALAPPDATA: home, KUR_NO_TG_BOT: '1',
    CRFT_CLOUD_URL: crft.url(), CRFT_HOST_URL: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [server.stdout, server.stderr]) s.on('data', d => { log += d; });
  const stop = async () => { if (server.exitCode === null && server.signalCode === null) { const s = once(server, 'exit'); server.kill(); await s; } };
  if (again) stops.get(dir).push(stop); else stops.set(dir, [stop]);
  if (!again) t.after(async () => { for (const s of stops.get(dir)) await s(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); });
  for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  const as = token => async (method, endpoint, body, status = 200) => {
    const r = await fetch(`http://127.0.0.1:${port}${endpoint}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json(); assert.equal(r.status, status, `${method} ${endpoint} ${JSON.stringify(j)}`); return j;
  };
  const login = async (user_id, pin) => as((await as('')('POST', '/api/login', { user_id, pin })).token);
  const owner = await login(1, '1234');
  await owner('PUT', '/api/settings', { language: 'en' });
  return { dir, data, home, owner, login, as, stop, log: () => log };
}

test('cloud copy: locked, opens only with its key, brings the numbers, deleted when switched off', async t => {
  crft.server.listen(0, '127.0.0.1'); await once(crft.server, 'listening'); t.after(() => crft.server.close());
  const A = await lounge(t, crft.signIn('PC-A'));
  await A.owner('PUT', '/api/settings', { cafe_name: 'Cloud Lounge' });
  const item = await A.owner('POST', '/api/items', { name: 'Flat white', price: 95 });
  await A.owner('POST', '/api/shifts/open', {});
  await A.owner('POST', '/api/orders', { items: [{ item_id: item.id, qty: 2 }], pay: { method: 'cash' } });

  const off = await A.owner('GET', '/api/cloud');
  assert.equal(off.on, false, 'off until the owner switches it on'); assert.equal(crft.vaults.size, 0);
  assert.equal((await A.owner('GET', '/api/me')).cloud_ask, true, 'the owner is asked once');
  await A.owner('PUT', '/api/cloud', { asked: true });
  assert.equal((await A.owner('GET', '/api/me')).cloud_ask, false);
  const st = await A.owner('PUT', '/api/cloud', { on: true, name: 'Zamalek' });
  assert.equal(st.on, true); assert.ok(st.last && st.last.size > 0, JSON.stringify(st)); assert.equal(st.error, ''); assert.equal(st.branch_name, 'Zamalek');
  assert.equal(crft.vaults.size, 1, 'one copy on crft.live');
  const [id, kept] = [...crft.vaults][0], blob = kept.bytes;
  assert.equal(st.vault, id);
  for (const text of ['Flat white', 'Cloud Lounge', 'SQLite format']) assert.ok(!blob.includes(Buffer.from(text)), 'the copy is locked');
  // the key, the name and the day's numbers go with it, to the account's branches
  const K = Buffer.from(kept.key, 'base64url');
  assert.equal(vault.vaultId(K), id);
  assert.equal(kept.name, 'Zamalek'); assert.equal(kept.currency, 'EGP');
  const day = kept.days.get(today());
  assert.equal(day.sums.orders, 1); assert.equal(day.sums.sales, 190); assert.equal(day.detail.items[0].name, 'Flat white'); assert.equal(day.detail.methods[0].id, 'cash');
  assert.equal(kept.now.shift.orders, 1);
  const { meta, db } = vault.open(K, blob);
  assert.equal(meta.cafe_name, 'Cloud Lounge'); assert.equal(meta.branch_name, 'Zamalek');
  const f = path.join(A.data, 'opened.db'); fs.writeFileSync(f, db);
  const d = new DatabaseSync(f); const n = d.prepare("SELECT COUNT(*) n FROM orders WHERE payment_status = 'paid'").get().n; d.close();
  assert.equal(n, 1, 'the whole database is in the copy');
  assert.throws(() => vault.open(Buffer.alloc(32, 7), blob), /does not open/);
  const flipped = Buffer.from(blob); flipped[flipped.length - 20] ^= 1;
  assert.throws(() => vault.open(K, flipped), /does not open/, 'a changed copy is refused, not read wrong');

  // a day whose numbers did not change is not sent again; a new sale is
  const shares = () => crft.asked.filter(a => a.path.endsWith('/branch')).map(a => JSON.parse(a.body).days.map(x => x.day));
  await A.owner('POST', '/api/cloud/upload');
  assert.deepEqual(shares().at(-1), []);
  await A.owner('POST', '/api/orders', { items: [{ item_id: item.id, qty: 1 }], pay: { method: 'cash' } });
  await A.owner('POST', '/api/cloud/upload');
  assert.deepEqual(shares().at(-1), [today()]);
  assert.equal(crft.vaults.get(id).days.get(today()).sums.sales, 285);
  const report = await A.owner('GET', `/api/branches/report?from=${today()}&to=${today()}`);
  assert.equal(report.branches.length, 1); assert.equal(report.branches[0].sums.sales, 285);
  assert.equal((await A.owner('GET', '/api/branches')).branches[0].this_pc, true);
  await A.owner('GET', '/api/branches/report?from=x&to=y', undefined, 400);

  // only the owner reaches any of it
  await A.owner('POST', '/api/users', { name: 'Mona', role: 'cashier', pin: '5555' });
  const users = await A.owner('GET', '/api/users'), mona = users.find(u => u.name === 'Mona');
  const cashier = await A.login(mona.id, '5555');
  assert.equal((await cashier('GET', '/api/me')).cloud_ask, false);
  for (const [m, p, b] of [['GET', '/api/cloud'], ['PUT', '/api/cloud', { on: false }], ['POST', '/api/cloud/upload'], ['GET', '/api/branches'], ['GET', `/api/branches/report?from=${today()}&to=${today()}`], ['DELETE', '/api/branches/' + id]]) await cashier(m, p, b, 403);
  await A.owner('PUT', '/api/settings', { cloud_on: '0', branch_name: 'x' });
  assert.equal((await A.owner('GET', '/api/cloud')).branch_name, 'Zamalek', 'not through the ordinary settings');
  assert.equal((await A.owner('GET', '/api/cloud')).on, true);

  // 📝 changes the owner made on crft.live/owner while the PC was off: applied as the owner, unless the PC changed the same thing since
  assert.equal(kept.write, vault.writeHash(K), 'the copy came with the write hash');
  const ask = (change, k = K) => { const c = { id: crypto.randomUUID(), vault: id, state: 'pending', data: vault.sealJson(k, change).toString('base64') }; crft.queue.push(c); return c; };
  const qPrice = ask({ op: 'price', id: item.id, name: 'Flat white', from: 95, to: 100 });
  const qStale = ask({ op: 'price', id: item.id, name: 'Flat white', from: 80, to: 70 });
  const qOff = ask({ op: 'item_active', id: item.id, name: 'Flat white', from: 1, to: 0 });
  const qMona = ask({ op: 'staff_active', id: mona.id, name: 'Mona', from: 1, to: 0 });
  const qOwner = ask({ op: 'staff_active', id: 1, name: 'Owner', from: 1, to: 0 });
  const qNew = ask({ op: 'tables_merge', id: 1 });
  const qBad = ask({ op: 'price', id: item.id, from: 100, to: 1 }, Buffer.alloc(32, 5));
  const before = crft.vaults.get(id).at;
  assert.equal((await A.owner('POST', '/api/cloud/upload')).changes, 7, 'each change is answered');
  const answer = c => vault.openJson(K, Buffer.from(c.result, 'base64'));
  assert.equal(answer(qPrice).ok, true, JSON.stringify(answer(qPrice)));
  assert.equal(answer(qStale).ok, false, 'changed on the PC since: refused'); assert.ok(answer(qStale).message_ar && answer(qStale).message_en);
  assert.equal(answer(qOff).ok, true); assert.equal(answer(qMona).ok, true);
  assert.equal(answer(qOwner).ok, false, 'an owner account is not switched off from the phone');
  assert.equal(answer(qNew).ok, false); assert.match(answer(qNew).message_en, /newer/);
  assert.equal(answer(qBad).ok, false, 'a change locked with another key is refused');
  const it = (await A.owner('GET', '/api/menu?all=1')).items.find(x => x.id === item.id);
  assert.equal(it.price, 100); assert.equal(it.active, 0);
  assert.equal((await A.owner('GET', '/api/users')).find(u => u.id === mona.id).active, 0, 'Mona is switched off');
  await A.as('')('POST', '/api/login', { user_id: mona.id, pin: '5555' }, 401);
  assert.ok(crft.vaults.get(id).at > before, 'a fresh copy went up so the phone sees it');
  assert.equal((await A.owner('POST', '/api/cloud/upload')).changes, 0, 'each change is made once');

  // opened on another PC: this one is told, and nothing from here replaces the other one's copy
  crft.vaults.get(id).machine = 'PC-B';
  const at = crft.vaults.get(id).at;
  assert.match((await A.owner('POST', '/api/cloud/upload', undefined, 502)).error, /Another PC/);
  assert.equal(crft.vaults.get(id).at, at);
  assert.match((await A.owner('GET', '/api/cloud')).error, /Another PC/);
  crft.vaults.get(id).machine = 'PC-A';

  // switched off: the copy on crft.live is deleted; with crft.live out of reach it stays on and says so
  await A.owner('PUT', '/api/cloud', { on: false });
  assert.equal(crft.vaults.size, 0, 'deleted from crft.live');
  const back = await A.owner('PUT', '/api/cloud', { on: true });
  assert.equal(back.vault, id, 'switched on again: the same branch'); assert.equal(crft.vaults.get(id).days.get(today()).sums.sales, 285, 'its numbers go up again');
  await A.owner('DELETE', '/api/branches/' + id, undefined, 400);
  crft.server.closeAllConnections(); await new Promise(r => crft.server.close(r));
  await A.owner('PUT', '/api/cloud', { on: false }, 502);
  assert.equal((await A.owner('GET', '/api/cloud')).on, true);
  assert.match((await A.owner('GET', '/api/branches', undefined, 502)).error, /could not be reached/);
});

test('switched on in a build that never asked: nothing is sent, not even the key, until the owner says yes', async t => {
  const site = require('./fake-crft')(), before = process.env.CRFT_CLOUD_URL;
  site.server.listen(0, '127.0.0.1'); await once(site.server, 'listening'); t.after(() => { site.server.closeAllConnections(); site.server.close(); });
  const token = site.signIn('PC-OLD'), key = crypto.randomBytes(32), id = vault.vaultId(key), set = (dir, q) => { const d = new DatabaseSync(path.join(dir, 'data', 'play.db')); try { return d.prepare(q).get(); } finally { d.close(); } };
  const url = crft.url; crft.url = site.url; t.after(() => { crft.url = url; });
  const first = await lounge(t, token); await first.stop();
  // as the old build left it: on, its key in the data folder, its copy on crft.live without the key
  const old = new DatabaseSync(path.join(first.data, 'play.db'));
  old.exec("DELETE FROM settings WHERE key = 'cloud_asked'; INSERT INTO settings (key, value) VALUES ('cloud_on', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"); old.close();
  fs.writeFileSync(path.join(first.data, 'cloud.key'), JSON.stringify({ k: key.toString('base64url') }));
  site.vaults.set(id, { machine: 'PC-OLD', bytes: Buffer.from('the old copy'), at: 1, days: new Map() });
  site.asked.length = 0;

  let B = await lounge(t, token, first.dir);
  assert.equal(set(first.dir, "SELECT value FROM settings WHERE key = 'cloud_on'").value, '0');
  assert.equal((await B.owner('GET', '/api/cloud')).on, false);
  assert.equal((await B.owner('GET', '/api/me')).cloud_ask, true, 'the owner is asked');
  await B.owner('POST', '/api/cloud/upload', undefined, 400);
  await B.owner('PUT', '/api/cloud', { name: 'Zamalek' });
  assert.deepEqual(site.asked.filter(x => x.method !== 'GET'), [], 'nothing was sent');
  assert.equal(site.vaults.get(id).bytes.toString(), 'the old copy', 'and the copy already there is left alone');

  await B.owner('PUT', '/api/cloud', { asked: true }); // “Not now”
  await B.stop(); B = await lounge(t, token, first.dir);
  assert.equal((await B.owner('GET', '/api/cloud')).on, false); assert.equal((await B.owner('GET', '/api/me')).cloud_ask, false, 'asked once');
  assert.deepEqual(site.asked.filter(x => x.method !== 'GET'), []); assert.equal(site.vaults.size, 1);

  const st = await B.owner('PUT', '/api/cloud', { on: true });
  assert.equal(st.error, ''); assert.equal(st.vault, id, 'yes: the same copy carries on, so a phone linked to it keeps working');
  assert.equal(site.vaults.get(id).key, key.toString('base64url'));
  await B.stop(); B = await lounge(t, token, first.dir);
  assert.equal((await B.owner('GET', '/api/cloud')).on, true, 'and it stays on'); await B.stop();
  assert.equal(process.env.CRFT_CLOUD_URL, before);
});

test('a PC opened with an activation key has no account to keep the lounge on', async t => {
  const A = await lounge(t, 'KEY-WITHOUT-DOT');
  assert.equal((await A.owner('GET', '/api/me')).cloud_ask, false);
  assert.equal((await A.owner('GET', '/api/cloud')).signed_in, false);
  assert.match((await A.owner('PUT', '/api/cloud', { on: true }, 400)).error, /crft account/);
});
