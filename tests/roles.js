'use strict';
// 👑 Roles the owner makes (a name, what it works like, its own ticks), and every tick open to the owner for Cashier and Waiter too.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

test('the owner makes roles and chooses every tick', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cafe-roles-'));
  const port = 41000 + Math.floor(Math.random() * 8000);
  let log = '';
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: { ...process.env, PORT: String(port), KUR_DATA: dir, KUR_LAN: '', KUR_PLAN: 'max', KUR_NO_TG_BOT: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', text => { log += text; });
  t.after(async () => { if (server.exitCode === null) { const stopped = once(server, 'exit'); server.kill(); await stopped; } fs.rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; !log.includes('is running') && i < 80 && server.exitCode === null; i++) await delay(100);
  assert.ok(log.includes('is running'), log);
  const as = token => async (method, endpoint, body, status = 200) => {
    const r = await fetch('http://127.0.0.1:' + port + endpoint, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (token || '') }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await r.json();
    assert.equal(r.status, status, method + ' ' + endpoint + ' ' + JSON.stringify(data));
    return data;
  };
  const signIn = async (user_id, pin) => { const r = await as('')('POST', '/api/login', { user_id, pin }); return { call: as(r.token), user: r.user }; };
  const owner = (await signIn(1, '1234')).call;
  await owner('PUT', '/api/settings', { language: 'en', tables_on: '1', waiters_on: '1' });

  // every manager area can now be ticked for a cashier and a waiter (off until the owner ticks it)
  const p0 = await owner('GET', '/api/permissions');
  for (const k of ['payroll', 'staff', 'settings', 'shifts', 'attendance']) { assert.equal(p0.roles.cashier[k], false); assert.equal(p0.roles.waiter[k], false); }
  assert.equal(p0.roles.waiter.sales, false);
  assert.equal('open_drawer' in p0.roles.waiter, false); // a waiter's tablet has no drawer

  const cashierId = (await owner('POST', '/api/users', { name: 'Dana', role: 'cashier', pin: '1111' })).id;
  const waiterId = (await owner('POST', '/api/users', { name: 'Sami', role: 'waiter', pin: '2222' })).id;
  let dana = (await signIn(cashierId, '1111')).call;
  await dana('GET', '/api/users', undefined, 403);
  let sami = (await signIn(waiterId, '2222')).call;
  await sami('GET', '/api/orders', undefined, 403);
  await owner('PUT', '/api/permissions', { roles: { cashier: { staff: true }, waiter: { sales: true, menu: true } } });
  dana = (await signIn(cashierId, '1111')).call;
  await dana('GET', '/api/users');
  sami = (await signIn(waiterId, '2222')).call;
  await sami('GET', '/api/orders');
  await sami('POST', '/api/categories', { name: 'Hot drinks' });

  // a role of the owner's own: "Supervisor", working like a cashier, who may also change Settings
  const mgrId = (await owner('POST', '/api/users', { name: 'Mona', role: 'admin', pin: '3333' })).id;
  const mona = (await signIn(mgrId, '3333')).call;
  await mona('POST', '/api/roles', { name: 'X', base: 'cashier' }, 403); // only the owner makes roles
  await owner('POST', '/api/roles', { name: '', base: 'cashier' }, 400);
  await owner('POST', '/api/roles', { name: 'Supervisor', base: 'boss' }, 400);
  const made = await owner('POST', '/api/roles', { name: 'Supervisor', base: 'cashier' });
  await owner('POST', '/api/roles', { name: 'supervisor', base: 'admin' }, 400); // the same name twice
  const key = 'c' + made.id;
  assert.equal(made.roles[key].staff, true); // starts as the cashiers are now
  await owner('PUT', '/api/permissions', { roles: { [key]: { settings: true, staff: false, expected_cash: true } } });
  const supId = (await owner('POST', '/api/users', { name: 'Omar', role: key, pin: '4444' })).id;
  await mona('POST', '/api/users', { name: 'Lina', role: key, pin: '5555' }, 403); // only the owner gives it out
  const users = await owner('GET', '/api/users');
  assert.deepEqual(users.filter(u => u.id === supId).map(u => [u.role, u.role_name]), [['cashier', 'Supervisor']]);
  assert.deepEqual((await mona('GET', '/api/roles')).map(r => r.key), [key]);
  const sup = await signIn(supId, '4444');
  assert.equal(sup.user.title, 'Supervisor');
  assert.equal(sup.user.perms.settings, true); assert.equal(sup.user.perms.staff, false); assert.equal(sup.user.perms.expected_cash, true);
  await sup.call('PUT', '/api/settings', { receipt_footer: 'Thanks!' });
  await sup.call('GET', '/api/users', undefined, 403);
  await dana('PUT', '/api/settings', { receipt_footer: 'No' }, 403); // plain cashiers still can't
  // a manager editing Omar keeps his role; renaming the role; deleting it puts Omar back on Cashier
  await mona('PUT', '/api/users/' + supId, { name: 'Omar K', role: key });
  await owner('PUT', '/api/roles/' + made.id, { name: 'Head cashier' });
  assert.equal((await signIn(supId, '4444')).user.title, 'Head cashier');
  const after = await owner('DELETE', '/api/roles/' + made.id);
  assert.deepEqual(after.custom, []);
  const back = await signIn(supId, '4444');
  assert.equal(back.user.title, 'cashier'); assert.equal(back.user.perms.settings, false);
  await owner('POST', '/api/users', { name: 'Ghost', role: key, pin: '6666' }, 400); // that role is gone
});
