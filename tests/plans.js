'use strict';
// Bundles (server.js currentPlan): a Starter or Pro crft Play refuses what its bundle doesn't include — on the server, so
// no screen can get round it — and keeps everything already saved. KUR_PLAN lowers the bundle for this test only
// (it can never raise one: a copy with no licence, like this one, is Max).
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : '  → ' + extra}`); };

async function withServer(plan, fn, type) {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'crft-plan-'));
  const PORT = 41000 + Math.floor(Math.random() * 800);
  const env = { ...process.env, KUR_DATA: TMP, PORT: String(PORT), KUR_LAN: '', LOCALAPPDATA: TMP, KUR_PLAN: plan, ...(type ? { KUR_PLAN_TYPE: type } : {}) };
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const API = `http://127.0.0.1:${PORT}`;
  try {
    for (let i = 0; i < 80; i++) { try { await fetch(API + '/api/public/info'); break; } catch { await new Promise((r) => setTimeout(r, 150)); } }
    const call = async (method, p, body, token) => {
      const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, data: await r.json().catch(() => ({})) };
    };
    const { token } = (await call('POST', '/api/login', { user_id: 1, pin: '1234' })).data;
    await fn(call, token);
  } finally { server.kill(); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* still in use */ } }
}

(async () => {
  console.log('\nA Café plan (KUR_PLAN_TYPE=cafe): tables and waiters, no restaurant extras');
  await withServer('max', async (call, t) => {
    check('the app is told it is a Café plan', (await call('GET', '/api/me', null, t)).data.plan_type === 'cafe');
    const ok = await call('PUT', '/api/settings', { tables_on: '1', waiters_on: '1' }, t);
    check('tables and waiters can be turned on', ok.status === 200, `${ok.status} ${JSON.stringify(ok.data)}`);
    const bt = await call('PUT', '/api/settings', { business_type: 'restaurant' }, t);
    check('the shop type cannot be set to restaurant', bt.status === 403 && /not in your plan/.test(bt.data.error || ''), `${bt.status} ${JSON.stringify(bt.data)}`);
    const st = await call('PUT', '/api/settings', { stations: [{ name: 'Kitchen', printer: 'X' }] }, t);
    check('kitchen & bar printers are refused', st.status === 403 && /Restaurant and Café & Restaurant plans/.test(st.data.error || ''), `${st.status} ${JSON.stringify(st.data)}`);
    const sc = await call('PUT', '/api/settings', { service_charge: 10 }, t);
    check('cafés can set a dine-in service charge', sc.status === 200 && sc.data.service_charge === '10', `${sc.status} ${JSON.stringify(sc.data)}`);
    await call('POST', '/api/shifts/open', { opening_cash: 0 }, t);
    const item = (await call('POST', '/api/items', { name: 'Tea', price: 30 }, t)).data;
    await call('POST', '/api/tables/bulk', { count: 2, prefix: 'Table' }, t);
    const T = (await call('GET', '/api/tables', null, t)).data;
    const o = await call('POST', '/api/orders', { items: [{ item_id: item.id, qty: 2 }], table_id: T[0].id, guests: 3 }, t);
    check('a café table gets dine-in service (guests ignored)', o.status === 200 && o.data.guests === 0 && o.data.service === 6, `${o.status} ${JSON.stringify(o.data).slice(0, 200)}`);
    const h = await call('POST', '/api/orders', { items: [{ item_id: item.id, qty: 1 }], table_id: T[0].id, hold: true }, t);
    check('holding a course is refused', h.status === 403, `${h.status} ${JSON.stringify(h.data).slice(0, 200)}`);
    const sp = await call('POST', `/api/orders/${o.data.id}/split`, { lines: [{ id: o.data.items[0].id, qty: 1 }] }, t);
    check('splitting a bill by item works on a Café plan too', sp.status === 200 && sp.data.split.items[0].qty === 1, `${sp.status} ${JSON.stringify(sp.data).slice(0, 200)}`);
  }, 'cafe');

  console.log('\nA Restaurant plan');
  await withServer('max', async (call, t) => {
    check('it reads as a restaurant', (await call('GET', '/api/me', null, t)).data.settings.business_type === 'restaurant');
    check('the shop type cannot be set to café', (await call('PUT', '/api/settings', { business_type: 'cafe' }, t)).status === 403);
    const st = await call('PUT', '/api/settings', { stations: [{ name: 'Kitchen', printer: 'X' }] }, t);
    check('kitchen & bar printers are allowed', st.status === 200, `${st.status} ${JSON.stringify(st.data)}`);
  }, 'restaurant');

  console.log('\nA Café & Restaurant plan');
  await withServer('max', async (call, t) => {
    for (const k of ['cafe', 'restaurant', 'both'])
      check(`the shop type can be ${k}`, (await call('PUT', '/api/settings', { business_type: k }, t)).status === 200);
  }, 'both');

  console.log('\nStarter');
  await withServer('starter', async (call, t) => {
    check('the app is told it is on Starter', (await call('GET', '/api/me', null, t)).data.plan === 'starter');
    for (const p of ['/api/ingredients', '/api/inventory/dashboard', '/api/expenses', '/api/attendance', '/api/payroll', '/api/customers']) {
      const r = await call('GET', p, null, t);
      check(`${p} is refused (Pro)`, r.status === 403 && /Pro bundle/.test(r.data.error || ''), `${r.status} ${JSON.stringify(r.data)}`);
    }
    const om = await call('GET', '/api/online-menu', null, t);
    check('the online menu is refused (Max)', om.status === 403 && /Max bundle/.test(om.data.error || ''), JSON.stringify(om.data));
    check('the till itself works: the menu loads', (await call('GET', '/api/menu', null, t)).status === 200);
    await call('POST', '/api/shifts/open', { opening_cash: 0 }, t);
    const cat = (await call('POST', '/api/categories', { name: 'Drinks' }, t)).data;
    const item = (await call('POST', '/api/items', { category_id: cat.id, name: 'Tea', price: 30, recipe: [{ ingredient_id: 1, qty: 1 }] }, t)).data;
    const sale = await call('POST', '/api/orders', { items: [{ item_id: item.id, qty: 2 }], pay: { method: 'cash' } }, t);
    check('…and it sells (an in-café order)', sale.status === 200 && !!sale.data.id, `${sale.status} ${JSON.stringify(sale.data).slice(0, 160)}`);
    const tal = await call('POST', '/api/orders', { channel: 'talabat', items: [{ item_id: item.id, qty: 1 }] }, t);
    check('a Talabat order is refused (Pro)', tal.status === 403 && /Pro bundle/.test(tal.data.error || ''), `${tal.status} ${JSON.stringify(tal.data)}`);
    await call('PUT', '/api/settings', { online_menu: '1', qr_tracking: '1' }, t);
    const s = (await call('GET', '/api/me', null, t)).data.settings;
    check('Max settings read as off below Max (kept for an upgrade)', s.online_menu === '0' && s.qr_tracking === '0', JSON.stringify({ online_menu: s.online_menu, qr_tracking: s.qr_tracking }));
  });

  console.log('\nPro');
  await withServer('pro', async (call, t) => {
    check('the app is told it is on Pro', (await call('GET', '/api/me', null, t)).data.plan === 'pro');
    for (const p of ['/api/ingredients', '/api/inventory/dashboard', '/api/expenses', '/api/attendance', '/api/payroll', '/api/customers'])
      check(`${p} opens`, (await call('GET', p, null, t)).status === 200);
    const om = await call('GET', '/api/online-menu', null, t);
    check('the online menu is still refused (Max)', om.status === 403 && /Max bundle/.test(om.data.error || ''), JSON.stringify(om.data));
  });

  console.log('\nA copy with no crft account (an old activation key, or run from source)');
  await withServer('', async (call, t) => {
    check('…has everything (Max)', (await call('GET', '/api/me', null, t)).data.plan === 'max');
    check('…the online menu opens', (await call('GET', '/api/online-menu', null, t)).status === 200);
  });

  console.log(`\n${fail ? '✗' : '✓'} ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
