'use strict';
// The crft account on the lounge's sign-in screen (desktop/crft-account.js), against a stand-in crft.live: one PC goes from branch to branch and back
// and every sale is there each time; logging out keeps the lounge on the PC; and another account never gets the lounge that is on it without asking.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const crft = require('./fake-crft')({ pcs: 2 }),
  other = require('./fake-crft')({ pcs: 2 });

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lounge-account-')),
  data = path.join(root, 'data'),
  file = path.join(root, 'home', 'PlayStation Cyber', 'license.key'),
  PENDING = path.join(data, 'import-pending.db');
fs.mkdirSync(path.dirname(file), { recursive: true });
let plan = 'max',
  server = null,
  port = 0,
  token = '',
  log = '';
const reopened = [],
  owners = new Map(); // token → account
const lounge = { name: '', on: false, always: false, save: () => call('POST', '/api/cloud/upload') };
const mine = require('../desktop/crft-account')({
  file,
  machine: () => 'PC-1',
  readToken: (t) => (owners.has(t) ? { account: owners.get(t), plan } : null),
  account: crft.account,
  lounge: () => lounge,
  reopen: (why) => reopened.push(why),
});
const setupFor = (site, number) =>
  require('../desktop/branch-setup')({
    dataDir: data,
    machine: () => 'PC-1',
    account: {
      ...site.account,
      activate: async (...a) => {
        const r = await site.account.activate(...a);
        if (r.token) owners.set(r.token, number);
        return r;
      },
    },
    licence: {
      valid: () => true,
      save: (t) => (fs.writeFileSync(file, t), mine.signedIn()),
      account: (t) => owners.get(t) || 0,
      before: mine.owner,
    },
  });
const setup = setupFor(crft, 7),
  signIn = (switching) => setup.signIn('beans', 'right', 'PC', { switching });

async function open() {
  port = 41000 + Math.floor(Math.random() * 8000);
  log = '';
  server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      KUR_DATA: data,
      KUR_LAN: '',
      LOCALAPPDATA: path.join(root, 'home'),
      KUR_NO_TG_BOT: '1',
      CRFT_CLOUD_URL: process.env.CRFT_CLOUD_URL,
      CRFT_HOST_URL: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const s of [server.stdout, server.stderr]) s.on('data', (d) => (log += d));
  for (let i = 0; !log.includes('is running') && i < 150 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  token = '';
  token = (await call('POST', '/api/login', { user_id: 1, pin: '1234' })).token;
}
async function close() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const gone = once(server, 'exit');
  server.kill();
  await gone;
}
async function call(method, url, body) {
  const r = await fetch(`http://127.0.0.1:${port}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: body && JSON.stringify(body),
  });
  const j = await r.json();
  if (r.status !== 200) throw new Error(`${method} ${url} ${JSON.stringify(j)}`);
  return j;
}
const sales = async () =>
  (await call('GET', '/api/orders?scope=range&from=2000-01-01&to=2100-01-01')).map((o) => o.total).sort();
async function start(price) {
  const { id } = await call('POST', '/api/items', { name: 'Tea ' + price, price });
  await call('POST', '/api/shifts/open', {});
  return () => call('POST', '/api/orders', { items: [{ item_id: id, qty: 1 }], pay: { method: 'cash' } });
}

test.before(async () => {
  for (const c of [crft, other]) {
    c.server.listen(0, '127.0.0.1');
    await once(c.server, 'listening');
  }
  process.env.CRFT_CLOUD_URL = crft.url();
});
test.after(async () => {
  await close();
  for (const c of [crft, other]) {
    c.server.closeAllConnections();
    c.server.close();
  }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('one PC goes from branch to branch and back, and nothing is lost', async () => {
  assert.equal(mine.info().kind, 'none');
  assert.deepEqual(await signIn(), { ok: true });
  await open();
  const tea = await start(10);
  await tea();
  assert.equal(mine.info().no_switch, 'cloud');
  assert.equal(
    (await mine.switchBranch()).ok,
    false,
    'a lounge that is not on the account does not leave this PC'
  );
  await call('PUT', '/api/cloud', { on: true, name: 'Zamalek' });
  lounge.on = true;
  await tea(); // sold after the last copy

  // the account cannot be reached: it stays here
  const save = lounge.save;
  lounge.save = () => Promise.reject(new Error('no internet'));
  const no = await mine.switchBranch();
  assert.equal(no.ok, false);
  assert.match(no.error, /nothing was changed/);
  assert.ok(no.error_ar);
  assert.deepEqual(reopened, []);
  lounge.save = save;

  assert.deepEqual(await mine.switchBranch(), { ok: true });
  assert.deepEqual(reopened.splice(0), ['switch']);
  await close();
  let { choose } = await signIn(true);
  assert.equal(choose.local, null, 'it is on the account, so there is nothing to keep apart');
  assert.deepEqual(
    choose.branches.map((b) => [b.name, b.here]),
    [['Zamalek', true]]
  );
  // back to where it was: nothing is brought down over it
  assert.deepEqual(await setup.choose({ kind: 'open', id: choose.branches[0].id }), { ok: true });
  assert.ok(!fs.existsSync(PENDING));

  await signIn(true);
  assert.deepEqual(await setup.choose({ kind: 'new', name: 'Maadi' }), { ok: true });
  await open();
  assert.deepEqual(await sales(), []);
  await (
    await start(35)
  )();
  assert.deepEqual(await mine.switchBranch(), { ok: true });
  await close();

  const go = async (name) => {
    const list = (await signIn(true)).choose.branches,
      to = list.find((b) => b.name === name);
    assert.equal(list.length, 2);
    assert.equal(to.here, false);
    assert.deepEqual(await setup.choose({ kind: 'open', id: to.id }), { ok: true });
    await open();
  };
  await go('Zamalek');
  assert.deepEqual(await sales(), [10, 10]);
  assert.deepEqual(await mine.switchBranch(), { ok: true });
  await close();
  // no room for the backup: nothing moves
  const maadi = (await signIn(true)).choose.branches.find((b) => b.name === 'Maadi').id,
    backups = path.join(data, 'backups'),
    kept = fs.readdirSync(backups).filter((f) => f.startsWith('before-import-'));
  assert.equal(kept.length, 2, 'each lounge that left this PC is kept here too');
  fs.renameSync(backups, backups + '-away');
  fs.writeFileSync(backups, '');
  assert.equal((await setup.choose({ kind: 'open', id: maadi })).ok, false);
  assert.equal(crft.vaults.get(maadi).machine, '');
  assert.ok(!fs.existsSync(PENDING));
  fs.rmSync(backups);
  fs.renameSync(backups + '-away', backups);
  // twice within a second
  const real = Date.prototype.getSeconds;
  Date.prototype.getSeconds = () => 7;
  await go('Maadi');
  assert.deepEqual(await sales(), [35]);
  assert.deepEqual(await mine.switchBranch(), { ok: true });
  await close();
  await go('Zamalek');
  assert.deepEqual(await mine.switchBranch(), { ok: true });
  await close();
  await go('Maadi');
  Date.prototype.getSeconds = real;
  assert.deepEqual(await sales(), [35]);
  reopened.length = 0;
});

test('logging out: only with the account’s password, and the lounge stays on the PC', async () => {
  assert.match((await mine.logOut('beans', 'wrong')).error, /Wrong/);
  assert.ok(fs.existsSync(file));
  assert.deepEqual(reopened, []);
  assert.deepEqual(await mine.logOut('beans', 'right'), { ok: true });
  assert.deepEqual(reopened.splice(0), ['out']);
  assert.ok(!fs.existsSync(file));
  assert.equal(mine.owner(), 7);
  await close();
  assert.deepEqual(await signIn(), { ok: true }, 'the same account: straight back, with nothing to choose');
  assert.ok(!fs.existsSync(PENDING));
  await open();
  assert.deepEqual(await sales(), [35]);

  // an always-on branch, a smaller plan and an activation key do not switch; the smaller plan can still log out
  lounge.always = true;
  assert.equal(mine.info().no_switch, 'always');
  assert.equal((await mine.switchBranch()).ok, false);
  lounge.always = false;
  plan = 'pro';
  assert.equal(mine.info().no_switch, 'plan');
  assert.equal((await mine.switchBranch()).ok, false);
  assert.deepEqual(await mine.logOut('beans', 'right'), { ok: true });
  await close();
  fs.writeFileSync(file, 'ABCDEFGHIJ');
  assert.equal(mine.info().kind, 'key');
  assert.equal((await mine.switchBranch()).ok, false);
  assert.equal((await mine.logOut('beans', 'right')).ok, false);
  fs.rmSync(file);
});

test('another account signs in on this PC: it is asked about the lounge that is here', async () => {
  process.env.CRFT_CLOUD_URL = other.url();
  const theirs = setupFor(other, 8),
    first = await theirs.signIn('else', 'right', 'PC');
  assert.equal(first.choose.local.name, 'Maadi');
  assert.deepEqual(first.choose.branches, []);
  assert.ok(first.choose.places > 0);
  assert.ok(!fs.existsSync(file), 'not signed in until something is chosen');
  assert.deepEqual(await theirs.choose({ kind: 'new', name: 'Mine' }), { ok: true });
  await open();
  assert.deepEqual(await sales(), []);
  assert.equal(other.vaults.size <= 1, true);
  await close();
  assert.ok(
    fs.readdirSync(path.join(data, 'backups')).some((f) => f.startsWith('before-import-')),
    'the lounge that was here is kept'
  );
  assert.deepEqual(await theirs.signIn('else', 'right', 'PC'), { ok: true }, 'asked once');
});
