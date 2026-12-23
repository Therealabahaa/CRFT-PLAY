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

async function withServer(plan, fn) {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'crft-plan-'));
  const PORT = 41000 + Math.floor(Math.random() * 800);
  const env = { ...process.env, KUR_DATA: TMP, PORT: String(PORT), KUR_LAN: '', LOCALAPPDATA: TMP, KUR_PLAN: plan };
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
    check('…and it sells (a sale at the till)', sale.status === 200 && !!sale.data.id, `${sale.status} ${JSON.stringify(sale.data).slice(0, 160)}`);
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
