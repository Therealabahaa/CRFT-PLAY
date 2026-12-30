'use strict';
// 🏪 Signing in on a PC (desktop/branch-setup.js) against a stand-in crft.live: the first PC signs in as always, a new PC gets the lounge back as it
// was, a second branch starts empty or from the first one's menu, what was on a PC is never lost, and a failure changes nothing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const vault = require('../cloud-vault.js');
const crft = require('./fake-crft')({ pcs: 2 });

const today = () => new Date().toLocaleDateString('sv');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lounge-branches-'));
const pcs = [];

// a PC: its data folder, its saved licence, the sign-in screen's module, and the lounge itself when it is opened
function PC(machine) {
  const dir = path.join(root, machine), data = path.join(dir, 'data'), key = path.join(dir, 'home', 'PlayStation Cyber', 'license.key');
  fs.mkdirSync(path.dirname(key), { recursive: true });
  const port = 41000 + Math.floor(Math.random() * 8000), saved = [];
  let server = null, log = '';
  const pc = {
    data, machine, saved,
    setup: require('../desktop/branch-setup')({ dataDir: data, machine: () => machine, account: crft.account, log: () => {},
      licence: { valid: tk => tk.startsWith('acct.' + machine + '.'), save: tk => { saved.push(tk); fs.writeFileSync(key, tk); } } }),
    async open() {
      log = '';
      server = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env: { ...process.env, PORT: String(port), KUR_DATA: data, KUR_LAN: '', LOCALAPPDATA: path.join(dir, 'home'), KUR_NO_TG_BOT: '1',
        CRFT_CLOUD_URL: crft.url(), CRFT_HOST_URL: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
      for (const s of [server.stdout, server.stderr]) s.on('data', d => { log += d; });
      for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
      assert.ok(log.includes('is running'), log);
      return pc;
    },
    async close() { if (server && server.exitCode === null && server.signalCode === null) { const s = once(server, 'exit'); server.kill(); await s; } },
    async call(method, endpoint, body, status = 200) {
      const r = await fetch(`http://127.0.0.1:${port}${endpoint}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (pc.token || '') }, body: body === undefined ? undefined : JSON.stringify(body) });
      const j = await r.json(); assert.equal(r.status, status, `${method} ${endpoint} ${JSON.stringify(j)}\n${log}`); return j;
    },
    async login(pin = '1234') { pc.token = ''; pc.token = (await pc.call('POST', '/api/login', { user_id: 1, pin })).token; return pc; },
  };
  pcs.push(pc);
  return pc;
}
const backups = pc => { try { return fs.readdirSync(path.join(pc.data, 'backups')).filter(f => f.startsWith('before-import-')); } catch { return []; } };
const signIn = pc => pc.setup.signIn('beans', 'right', 'PC ' + pc.machine);

test.before(async () => {
  crft.server.listen(0, '127.0.0.1'); await once(crft.server, 'listening');
  process.env.CRFT_CLOUD_URL = crft.url();
});
test.after(async () => {
  for (const p of pcs) await p.close();
  crft.server.closeAllConnections(); crft.server.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('branches: a new PC brings the lounge back; a second branch starts from its menu', async () => {

  // the first PC of the account: an ordinary sign-in
  const a = PC('A');
  assert.equal((await a.setup.signIn('beans', 'wrong')).ok, false); assert.equal(a.saved.length, 0);
  assert.deepEqual(await signIn(a), { ok: true }); assert.equal(a.saved.length, 1);
  await a.open(); await a.login();
  await a.call('PUT', '/api/settings', { language: 'en', cafe_name: 'Beans', address: '26 July St' });
  const milk = await a.call('POST', '/api/ingredients', { name: 'Milk', unit: 'ml', stock: 5000, cost: 0.05 });
  const latte = await a.call('POST', '/api/items', { name: 'Latte', price: 80 });
  await a.call('PUT', `/api/items/${latte.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: milk.id, qty: 200 }] });
  await a.call('POST', '/api/rooms', { name: 'Room 1', kind: 'PS5', rate: 60, status: 'maintenance', notes: 'the TV' });
  await a.call('POST', '/api/play-packages', { name: 'Three hours', kind: 'PS5', minutes: 180, price: 150 });
  await a.call('POST', '/api/users', { name: 'Mona', role: 'cashier', pin: '5555' });
  await a.call('POST', '/api/users', { name: 'Karim', role: 'admin', pin: '6666' });
  await a.call('POST', '/api/me/pin', { current_pin: '1234', new_pin: 'owner-pass' });
  await a.login('owner-pass');
  await a.call('POST', '/api/shifts/open', {});
  await a.call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 2 }], pay: { method: 'cash' } });
  await a.call('POST', '/api/expenses', { category: 'Rent', amount: 100, method: 'cash' });
  const one = (await a.call('PUT', '/api/cloud', { on: true, name: 'Zamalek' })).vault;
  assert.ok(crft.vaults.get(one).key);

  // the same PC signs in again: nothing to choose, nothing touched
  await a.close();
  assert.deepEqual(await signIn(a), { ok: true });
  assert.ok(!fs.existsSync(path.join(a.data, 'import-pending.db')));

  // a new PC: the branch is offered; opening it brings everything back, signed in with the same password
  const b = PC('B'), offer = await signIn(b);
  assert.equal(offer.choose.branches.length, 1); assert.equal(offer.choose.branches[0].name, 'Zamalek'); assert.equal(offer.choose.local, null);
  assert.equal(b.saved.length, 0, 'not signed in until something is chosen');
  assert.ok(!JSON.stringify(offer).includes(crft.vaults.get(one).key));
  assert.deepEqual(await b.setup.choose({ kind: 'open', id: one }), { ok: true });
  assert.equal(b.saved.length, 1);
  assert.equal((await b.setup.choose({ kind: 'open', id: one })).ok, false, 'a sign-in is used once');
  await b.open(); await b.login('owner-pass');
  assert.equal((await b.call('GET', '/api/orders?scope=range&from=2000-01-01&to=2100-01-01')).filter(o => o.payment_status === 'paid').length, 1, 'the sale is there');
  assert.equal((await b.call('GET', '/api/ingredients')).find(i => i.name === 'Milk').stock, 4600);
  const st = await b.call('GET', '/api/cloud');
  assert.equal(st.on, true); assert.equal(st.vault, one, 'it carries on the same branch'); assert.equal(st.branch_name, 'Zamalek');
  await b.call('POST', '/api/cloud/upload');
  assert.equal(crft.vaults.get(one).machine, 'B');
  // the old PC cannot overwrite it
  await a.open(); await a.login('owner-pass');
  await a.call('POST', '/api/cloud/upload', undefined, 502);
  assert.equal(crft.vaults.get(one).machine, 'B');
  await a.close();

  // the old PC becomes another branch with the same menu: no sales, no stock, no cashiers, its own name; what it had is kept
  const again = await signIn(a);
  assert.equal(again.choose.branches[0].id, one); assert.equal(again.choose.local.orders, 1); assert.equal(again.choose.places, 1);
  assert.equal((await a.setup.choose({ kind: 'new', id: one, name: ' ' })).ok, false, 'a branch needs a name');
  assert.deepEqual(await a.setup.choose({ kind: 'new', id: one, name: 'Maadi' }), { ok: true });
  assert.equal(backups(a).length, 1, 'the data that was here is kept');
  await a.open(); await a.login('owner-pass');
  const menu = (await a.call('GET', '/api/menu?all=1')).items;
  assert.ok(menu.some(i => i.name === 'Latte' && i.price === 80));
  assert.equal((await a.call('GET', '/api/ingredients')).find(i => i.name === 'Milk').stock, 0);
  const play = await a.call('GET', '/api/rooms');
  assert.deepEqual(play.rooms.map(r => [r.name, r.kind, r.rate, r.status, r.session]), [['Room 1', 'PS5', 60, 'active', null]], 'its rooms, free and not under maintenance');
  assert.deepEqual((await a.call('GET', '/api/play-packages')).map(p => [p.name, p.price]), [['Three hours', 150]]);
  assert.equal((await a.call('GET', '/api/orders?scope=range&from=2000-01-01&to=2100-01-01')).length, 0);
  assert.deepEqual((await a.call('GET', '/api/users')).map(u => u.name).sort(), ['Karim', (await b.call('GET', '/api/users')).find(u => u.id === 1).name].sort());
  const as = (await a.call('GET', '/api/me')).settings;
  assert.equal(as.cafe_name, 'Beans'); assert.notEqual(as.address, '26 July St');
  await a.call('POST', '/api/shifts/open', {});
  await a.call('POST', '/api/orders', { items: [{ item_id: latte.id, qty: 1 }], pay: { method: 'cash' } });
  await a.call('POST', '/api/cloud/upload');
  assert.equal((await a.call('GET', '/api/ingredients')).find(i => i.name === 'Milk').stock, -200, 'the recipes came too');
  assert.equal(crft.vaults.size, 2); const two = [...crft.vaults.keys()].find(v => v !== one);
  assert.equal(crft.vaults.get(two).name, 'Maadi');

  // each branch sees the other in the owner's report
  await b.call('POST', '/api/cloud/upload');
  const rep = await a.call('GET', `/api/branches/report?from=${today()}&to=${today()}`);
  assert.deepEqual(rep.branches.map(x => [x.name, x.sums.sales]).sort(), [['Maadi', 80], ['Zamalek', 160]]);

  // a PC with a lounge of its own that was never on the account keeps it, as a branch of its own
  await b.close();
  const c = PC('C');
  c.saved.push(''); await c.open(); await c.login(); await c.call('POST', '/api/items', { name: 'Own item', price: 10 }); await c.close();
  crft.devices.delete([...crft.devices].find(([, m]) => m === 'B')[0]); // a place is free
  const own = await signIn(c);
  assert.equal(own.choose.branches.length, 2); assert.ok(own.choose.local);
  assert.deepEqual(await c.setup.choose({ kind: 'keep' }), { ok: true });
  await c.open(); await c.login();
  assert.ok((await c.call('GET', '/api/menu?all=1')).items.some(i => i.name === 'Own item'));
  await c.close();

  // an empty new branch
  const d = PC('D');
  crft.devices.delete([...crft.devices].find(([, m]) => m === 'C')[0]);
  await signIn(d);
  assert.deepEqual(await d.setup.choose({ kind: 'new', name: 'Alex' }), { ok: true });
  await d.open(); await d.login();
  assert.equal((await d.call('GET', '/api/cloud')).branch_name, 'Alex'); assert.equal((await d.call('GET', '/api/me')).settings.cafe_name, 'Alex');
  await d.close();
});

test('branches: a failure leaves this PC, and the branch, as they were', async () => {
  const id = [...crft.vaults.keys()][0], v = crft.vaults.get(id), owner = v.machine, places = crft.devices.size;
  // no free place for one more branch
  const e = PC('E'), offer = await signIn(e);
  assert.equal(offer.choose.places, 0);
  const full = await e.setup.choose({ kind: 'new', name: 'Fifth' });
  assert.equal(full.ok, false); assert.ok(full.error_ar);
  assert.equal(e.saved.length, 0); assert.ok(!fs.existsSync(path.join(e.data, 'import-pending.db')));
  // the copy cannot be reached: nothing moves
  const bytes = v.bytes;
  const url = process.env.CRFT_CLOUD_URL; process.env.CRFT_CLOUD_URL = 'http://127.0.0.1:9';
  const lost = await e.setup.choose({ kind: 'open', id });
  assert.equal(lost.ok, false); assert.match(lost.error, /nothing was changed/); assert.equal(v.machine, owner); assert.equal(crft.devices.size, places);
  process.env.CRFT_CLOUD_URL = url;
  // a copy that does not open, or is not a lounge: refused, and no half-made file is left
  for (const broken of [Buffer.concat([bytes.subarray(0, 200), Buffer.alloc(50)]), vault.seal(Buffer.from(v.key, 'base64url'), {}, Buffer.from('not a database'))]) {
    v.bytes = broken; v.machine = owner;
    await signIn(e);
    const r = await e.setup.choose({ kind: 'open', id });
    assert.equal(r.ok, false); assert.ok(r.error_ar); assert.equal(e.saved.length, 0);
    assert.ok(!fs.existsSync(path.join(e.data, 'import-pending.db')) && !fs.existsSync(path.join(e.data, 'import-cloud.db')));
    assert.equal(v.machine, owner, 'the branch stays with the PC that runs it');
  }
  v.bytes = bytes;
});
