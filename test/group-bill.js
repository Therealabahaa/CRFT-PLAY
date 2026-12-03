// One bill per group, against a throwaway database: node test/group-bill.js
// A group plays PlayStation, moves to a billiards table, and pays once for both.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

process.env.PSM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'psm-group-'));
process.env.PSM_NO_BACKUP = '1';
process.env.PSM_NO_TG = '1';
process.env.PORT = '0';

const { start: startServer } = require('../server');
const { db } = require('../src/db');

let base, token;
let passed = 0;
async function api(method, url, body, expectStatus = 200) {
  const res = await fetch(base + '/api' + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  assert.strictEqual(res.status, expectStatus, `${method} ${url} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}
function rewind(sessionId, minutes) {
  db.prepare('UPDATE session_segments SET start_at = start_at - ? WHERE session_id = ?').run(minutes * 60000, sessionId);
  db.prepare('UPDATE sessions SET started_at = started_at - ? WHERE id = ?').run(minutes * 60000, sessionId);
}
const ok = (name) => { passed++; console.log('  ✓ ' + name); };

async function main() {
  const { server } = await startServer(0);
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await api('POST', '/login', { username: 'admin', password: 'admin' })).token;
  await api('POST', '/me/password', { current: 'admin', password: 'owner-pass' }); // nothing opens on the factory password
  await api('PUT', '/settings', { round_to: '0', min_minutes: '0', grace_minutes: '0' }); // exact money, easy to check
  await api('POST', '/shifts/open', { opening_cash: 0 });

  const table = await api('POST', '/consoles', { name: 'Table 1', type: 'billiards', rate_single: 60 });
  assert.strictEqual(table.type, 'billiards');
  const odd = await api('POST', '/consoles', { name: 'Odd', type: 'spaceship', rate_single: 10 });
  assert.strictEqual(odd.type, 'other');
  ok('a room can be a billiards table; an unknown type is saved as "other"');

  const floor = await api('GET', '/floor');
  const ps5 = floor.consoles.find((c) => c.name === 'PS5 - 1'); // 40 EGP / hour
  const pepsi = (await api('GET', '/products')).find((p) => p.name === 'بيبسي');

  // PS5: an hour, 10% off, and a Pepsi
  const a = await api('POST', '/sessions', { console_id: ps5.id, players: 2 });
  rewind(a.id, 60);
  await api('POST', `/sessions/${a.id}/discount`, { pct: 10 });
  await api('POST', `/sessions/${a.id}/items`, { product_id: pepsi.id, qty: 1 });
  // billiards: half an hour so far
  const b = await api('POST', '/sessions', { console_id: table.id, players: 2 });
  rewind(b.id, 30);

  await api('POST', `/sessions/${a.id}/join`, { session_id: a.id }, 400);
  const joined = await api('POST', `/sessions/${a.id}/join`, { session_id: b.id });
  assert.strictEqual(joined.id, b.id);
  assert.strictEqual(joined.merged.length, 1);
  assert.strictEqual(joined.merged_amount, 36); // 40 - 10%
  assert.strictEqual(joined.items_amount, pepsi.sell_price);
  assert.ok(Math.abs(joined.total - (30 + 36 + pepsi.sell_price)) < 0.6, `total ${joined.total}`);
  await api('POST', `/sessions/${a.id}/join`, { session_id: b.id }, 400); // already ended
  ok('PS5 joins the billiards bill: its playtime (after its own 10% off) and its Pepsi move over');

  const f2 = await api('GET', '/floor');
  assert.strictEqual(f2.consoles.find((c) => c.id === ps5.id).session, null);
  const live = f2.consoles.find((c) => c.id === table.id).session;
  assert.strictEqual(live.merged_amount, 36);
  assert.strictEqual(live.items.length, 1);
  ok('the PS5 is free at once; the table shows the joined room and its drink');

  // pay once, for everything
  const full = await api('GET', `/sessions/${b.id}`);
  const inv = await api('POST', `/sessions/${b.id}/checkout`, { at: full.priced_at, expected_gross: full.total, discount: 0, payments: [{ method: 'cash', amount: full.total }] });
  assert.strictEqual(inv.status, 'closed');
  assert.strictEqual(inv.total, full.total);
  assert.strictEqual(inv.paid, full.total);
  assert.strictEqual(inv.discount, 4);
  assert.strictEqual(inv.sessions.length, 2);
  assert.strictEqual(inv.sessions[0].console_name, 'Table 1'); // the bill's own table first
  assert.strictEqual(inv.items.length, 1);
  ok(`one payment of ${inv.total} EGP closes the group's bill, with both playtimes on it`);

  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM invoices').get().n, 1);
  const rep = await api('GET', '/reports/summary');
  const row = (name) => rep.consoles.find((c) => c.name === name);
  assert.strictEqual(row('PS5 - 1').revenue, 40);
  assert.strictEqual(row('Table 1').revenue, inv.sessions[0].time_amount);
  assert.ok(rep.kinds.some((k) => k.type === 'billiards'));
  assert.strictEqual(rep.kpis.discounts, 4);
  assert.strictEqual(rep.kpis.time_revenue, Math.round((40 + inv.sessions[0].time_amount) * 100) / 100);
  ok('reports still credit the PS5 and the table each with their own playtime');

  // name + phone at Start: saved as a customer, found again by the same number however it is typed
  const free = (await api('GET', '/floor')).consoles.filter((c) => !c.session && c.status === 'active');
  const s1 = await api('POST', '/sessions', { console_id: free[0].id, customer_phone: '010 1234 5678', customer_name: 'Ali' });
  const ali = db.prepare('SELECT * FROM customers WHERE id = ?').get(s1.customer_id);
  assert.strictEqual(ali.name, 'Ali');
  const s2 = await api('POST', '/sessions', { console_id: free[1].id, customer_phone: '+20 10 1234 5678', customer_name: 'someone else' });
  assert.strictEqual(s2.customer_id, ali.id);
  const s3 = await api('POST', '/sessions', { console_id: free[2].id }); // "doesn't want to give details"
  assert.strictEqual(s3.customer_id, null);
  await api('POST', '/sessions', { console_id: free[3].id, customer_phone: '01199998888' }, 400); // a new number needs a name
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM customers').get().n, 1);
  ok('a new phone at Start saves the customer; the same number later finds them; no details = no customer');

  // check-in suggestions (like crft Workspace): part of a name or a number, Arabic spellings forgiven, recent first
  await api('POST', '/customers', { name: 'أحمد سمير', phone: '01011112222' });
  await api('POST', '/customers', { name: 'مصطفى أحمد', phone: '01033334444' });
  const find = (q) => api('GET', '/customers/find?q=' + encodeURIComponent(q));
  const byName = await find('احمد');                       // typed without the hamza
  assert.deepStrictEqual(byName.map((c) => c.name), ['أحمد سمير', 'مصطفى أحمد']); // the one that starts with it first
  assert.deepStrictEqual((await find('1111')).map((c) => c.name), ['أحمد سمير']);
  assert.strictEqual((await find('ali'))[0].visits, 2);   // Ali started two rooms above
  assert.deepStrictEqual(await find(''), []);
  ok('suggestions match part of a name or a number, forgive Arabic spellings and show the visits');

  // credit: nobody may owe money unless the owner or a manager allowed that customer
  const sami = await api('POST', '/customers', { name: 'Sami', phone: '01055556666' });
  assert.strictEqual(sami.credit_ok, 0);
  const pepsi2 = (await api('GET', '/products')).find((p) => p.name === 'بيبسي');
  const half = { items: [{ product_id: pepsi2.id, qty: 1 }], customer_id: sami.id, payments: [{ method: 'cash', amount: 5 }] };
  const refused = await api('POST', '/sales', half, 400);
  assert.strictEqual(refused.error, 'credit_not_allowed');
  await api('POST', '/sales', { ...half, payments: [{ method: 'cash', amount: pepsi2.sell_price }] }); // paid in full: fine
  // a cashier can't switch credit on (neither when editing nor when adding a customer)
  await api('POST', '/users', { username: 'nour', name: 'Nour', password: '1234', role: 'cashier', perms: [] });
  const ownerToken = token;
  token = (await api('POST', '/login', { username: 'nour', password: '1234' })).token;
  await api('PUT', `/customers/${sami.id}`, { name: 'Sami', phone: '01055556666', credit_ok: true }, 403);
  assert.strictEqual((await api('POST', '/customers', { name: 'Cheeky', credit_ok: true })).credit_ok, 0);
  await api('PUT', `/customers/${sami.id}`, { name: 'Sami H', phone: '01055556666' }); // editing other details is still fine
  token = ownerToken;
  // the owner allows it: now the same half-paid sale goes on Sami's account
  await api('PUT', `/customers/${sami.id}`, { name: 'Sami H', phone: '01055556666', credit_ok: true });
  const onCredit = await api('POST', '/sales', half);
  assert.strictEqual(onCredit.total - onCredit.paid, pepsi2.sell_price - 5);
  assert.ok((await api('GET', '/audit')).some((a) => a.action === 'customer.credit'));
  ok('only customers the owner or a manager allowed can owe money; cashiers cannot allow it');

  // 🗄 Open drawer without a sale: recorded every time, counted per shift
  assert.strictEqual((await api('POST', '/drawer/open')).in_shift, 1);
  assert.strictEqual((await api('POST', '/drawer/open')).in_shift, 2);
  const log = await api('GET', '/audit');
  assert.strictEqual(log.filter((a) => a.action === 'drawer.open').length, 2);
  assert.strictEqual((await api('GET', '/shifts/current')).drawer_opens, 2);
  ok('opening the drawer without a sale is recorded, counted for the shift and on the shift report');

  console.log(`\n✓ ${passed} passed, 0 failed`);
  server.close();
  process.exit(0);
}
main().catch((e) => { console.error('✗', e.message); process.exit(1); });
