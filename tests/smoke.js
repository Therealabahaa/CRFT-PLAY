'use strict';
/* Smoke test: `npm test` (also runs by itself before `npm run dist`, so a broken build is never packaged).
   Starts crft Play on a brand-new EMPTY database in tests/tmp (never your real data), with a FAKE Telegram, and walks through a real day:
   sign in, menu + recipe, shift, a sale (stock and money), settings, QR tracking, the phone menu and phone orders, the port's protections,
   and the Telegram bot's buttons. Prints ✓ / ✗ for each check and exits with 1 if anything failed. Takes about 20 seconds. */
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(require('node:os').tmpdir(), 'crft-play-tests', 'run-' + crypto.randomBytes(4).toString('hex'));
const PORT = 39000 + Math.floor(Math.random() * 400), TRACK = PORT + 500, TG = PORT + 900;
const API = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0, passed = 0, server;

function check(name, ok, detail = '') {
  if (ok) { passed++; console.log('  ✓ ' + name); } else { failed++; console.log('  ✗ ' + name + (detail ? '  →  ' + detail : '')); }
}
async function api(method, p, body, token) {
  const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null; try { data = await r.json(); } catch { /* empty */ }
  return { status: r.status, data };
}
// this PC's lounge-network address (the phone pages listen only there); null = no network → those checks are skipped
function lanIp() {
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const a of list || [])
    if (!a.internal && a.family === 'IPv4' && !/tailscale|vEthernet|VirtualBox|VMware|WSL|Hyper-V/i.test(name) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) return a.address;
  return null;
}

async function main() {
  fs.mkdirSync(TMP, { recursive: true });
  server = spawn(process.execPath, ['--require', path.join(__dirname, 'fake-telegram.js'), path.join(ROOT, 'server.js')], {
    cwd: ROOT, env: { ...process.env, KUR_DATA: TMP, PORT: String(PORT), FAKE_TG_PORT: String(TG), KUR_LAN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; server.stdout.on('data', d => { log += d; }); server.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 160 && !/is running/.test(log); i++) await sleep(250); // a busy disk can take 20 seconds
  check('crft Play starts on an empty database', /is running/.test(log), log.slice(-400));
  if (!/is running/.test(log)) return;

  console.log('\nSign in, menu, shift');
  const login = await api('POST', '/api/login', { user_id: 1, pin: '1234' });
  check('the owner signs in with the first-run password', login.status === 200 && login.data?.token, JSON.stringify(login.data));
  const T = login.data?.token;
  await api('PUT', '/api/settings', { payment_method: { add: 'Card' } }, T);
  const wrong = await api('POST', '/api/login', { user_id: 1, pin: '0000' });
  check('a wrong password is refused', wrong.status === 401);
  const cat = await api('POST', '/api/categories', { name: 'Coffee' }, T);
  const milk = await api('POST', '/api/ingredients', { name: 'Milk', unit: 'ml', stock: 1000, cost: 0.05 }, T);
  const latte = await api('POST', '/api/items', { name: 'Latte', price: 50, category_id: cat.data?.id, options: [{ name: 'Extra shot', price: 10 }] }, T);
  const rec = await api('PUT', `/api/items/${latte.data?.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: milk.data?.id, qty: 200 }] }, T);
  check('a category, an ingredient, an item with an add-on and its recipe are created', cat.data?.id && milk.data?.id && latte.data?.id && rec.status === 200, JSON.stringify([cat, milk, latte, rec].map(x => x.status)));
  const shift = await api('POST', '/api/shifts/open', {}, T);
  check('a shift opens', shift.status === 200 && shift.data?.shift, JSON.stringify(shift.data));

  console.log('\nA sale');
  const ref = 'smoke-' + Date.now();
  const sale = await api('POST', '/api/orders', { items: [{ item_id: latte.data.id, qty: 2, options: ['Extra shot'] }], client_ref: ref, pay: { method: 'cash', tendered: 200 } }, T);
  check('a cash sale goes through with the right total (2 × (50 + 10) = 120)', sale.status === 200 && sale.data?.paid_total === 120, JSON.stringify(sale.data).slice(0, 200));
  const again = await api('POST', '/api/orders', { items: [{ item_id: latte.data.id, qty: 2 }], client_ref: ref, pay: { method: 'cash', tendered: 200 } }, T);
  check('the same sale sent twice (double-click) is not charged twice', again.data?.id === sale.data?.id);
  const ings = await api('GET', '/api/ingredients', undefined, T);
  const m = (Array.isArray(ings.data) ? ings.data : ings.data?.items || []).find(g => g.id === milk.data.id);
  check('the recipe takes the stock off (1000 − 2 × 200 = 600 ml)', m && Math.abs(m.stock - 600) < 0.001, JSON.stringify(m));

  console.log('\nSizes');
  const milkNow = async () => { const r = await api('GET', '/api/ingredients', undefined, T); return (Array.isArray(r.data) ? r.data : r.data?.items || []).find(g => g.id === milk.data.id)?.stock; };
  const one = await api('POST', '/api/items', { name: 'Flat white', price: 40, sizes: [{ name: 'Small', price: 40 }] }, T);
  check('a single size is refused (sizes need at least two)', one.status === 400, JSON.stringify(one.data));
  const dup = await api('POST', '/api/items', { name: 'Flat white', price: 40, sizes: [{ name: 'Small', price: 40 }, { name: 'small', price: 50 }] }, T);
  check('two sizes with the same name are refused', dup.status === 400, JSON.stringify(dup.data));
  const cap = await api('POST', '/api/items', { name: 'Cappuccino', price: 999, category_id: cat.data?.id, options: [{ name: 'Extra shot', price: 10 }],
    sizes: [{ name: 'Small', price: 45, factor: 1 }, { name: 'Large', price: 65, factor: 1.5 }] }, T);
  await api('PUT', `/api/items/${cap.data?.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: milk.data.id, qty: 100 }] }, T);
  const capMenu = (await api('GET', '/api/menu', undefined, T)).data?.items?.find(i => i.id === cap.data?.id);
  check('an item with sizes is saved; its price is the first size’s', capMenu?.price === 45 && capMenu?.sizes?.length === 2 && capMenu.sizes[1].factor === 1.5, JSON.stringify(capMenu));
  await api('PUT', `/api/items/${cap.data?.id}`, { price: 50 }, T); // what the Telegram bot's price change sends
  const shifted = (await api('GET', '/api/menu', undefined, T)).data?.items?.find(i => i.id === cap.data?.id);
  check('a new price alone moves every size by the same amount (45/65 → 50/70)', shifted?.price === 50 && shifted?.sizes?.map(z => z.price).join() === '50,70', JSON.stringify(shifted?.sizes));
  await api('PUT', `/api/items/${cap.data?.id}`, { price: 45 }, T);
  const noSize = await api('POST', '/api/orders', { items: [{ item_id: cap.data?.id, qty: 1 }], pay: { method: 'cash', tendered: 100 } }, T);
  check('a sale without choosing a size is refused', noSize.status === 400, JSON.stringify(noSize.data));
  const before = await milkNow();
  const big = await api('POST', '/api/orders', { items: [{ item_id: cap.data?.id, qty: 2, size: 'Large', options: ['Extra shot'] }], pay: { method: 'cash', tendered: 200 } }, T);
  check('a Large sells at its own price (2 × (65 + 10) = 150)', big.status === 200 && big.data?.paid_total === 150, JSON.stringify(big.data).slice(0, 200));
  check('the receipt line says the size', big.data?.items?.[0]?.name === 'Cappuccino (Large)' && big.data?.items?.[0]?.size === 'Large', JSON.stringify(big.data?.items?.[0]));
  const after = await milkNow();
  check('a Large takes 1.5× the recipe off stock (2 × 150 = 300 ml)', Math.abs(before - after - 300) < 0.001, `${before} → ${after}`);
  const rm = await api('POST', `/api/orders/${big.data?.id}/remake`, { reason: 'spilled', lines: [{ order_item_id: big.data?.items?.[0]?.id, qty: 1 }] }, T);
  const afterRemake = await milkNow();
  check('a remake of the Large uses the Large amounts (150 ml)', rm.status === 200 && Math.abs(after - afterRemake - 150) < 0.001, `${after} → ${afterRemake} ${JSON.stringify(rm.data).slice(0, 120)}`);
  const ed = await api('PUT', `/api/orders/${big.data?.id}/items`, { items: [{ item_id: cap.data?.id, qty: 2, size: 'Small', options: ['Extra shot'] }], approver_id: 1, approver_pin: '1234' }, T);
  const afterEdit = await milkNow(), edOrder = (await api('GET', `/api/orders/${big.data?.id}`, undefined, T)).data;
  check('editing the order to Small reprices it and gives the extra milk back', ed.status === 200 && Math.abs(afterEdit - afterRemake - 100) < 0.001 && (edOrder?.paid_total ?? edOrder?.order?.paid_total) === 110,
    `${afterRemake} → ${afterEdit} ${JSON.stringify(ed.data).slice(0, 150)}`);
  // each size its own amounts (the recipe screen): milk Small 100 / Large 220, caramel in the Large only
  const caramel = await api('POST', '/api/ingredients', { name: 'Caramel', unit: 'g', stock: 100, cost: 0.2 }, T);
  const perSize = await api('PUT', `/api/items/${cap.data?.id}/recipe`, { mode: 'recipe', lines: [{ ingredient_id: milk.data.id, qty: 100, sizes: { Large: 220 } }, { ingredient_id: caramel.data?.id, qty: 0, sizes: { Large: 15 } }] }, T);
  await api('PUT', `/api/items/${cap.data?.id}`, { name: 'Cappuccino', sizes: [{ name: 'Small', price: 45 }, { name: 'Large', price: 65 }] }, T); // the item editor: names and prices only
  const caramelNow = async () => { const r = await api('GET', '/api/ingredients', undefined, T); return (Array.isArray(r.data) ? r.data : r.data?.items || []).find(g => g.id === caramel.data?.id)?.stock; };
  const [m0, c0] = [await milkNow(), await caramelNow()];
  const ps = await api('POST', '/api/orders', { items: [{ item_id: cap.data?.id, qty: 1, size: 'Large' }, { item_id: cap.data?.id, qty: 1, size: 'Small' }], pay: { method: 'cash', tendered: 200 } }, T);
  const [m1, c1] = [await milkNow(), await caramelNow()];
  check('each size uses its own amounts (Large 220 + Small 100 milk; caramel only in the Large)', perSize.status === 200 && ps.status === 200 && Math.abs(m0 - m1 - 320) < 0.001 && Math.abs(c0 - c1 - 15) < 0.001,
    `milk ${m0} → ${m1}, caramel ${c0} → ${c1} ${JSON.stringify(perSize.data)} ${JSON.stringify(ps.data).slice(0, 120)}`);
  const book = (await api('GET', '/api/recipe-book', undefined, T)).data?.items?.find(i => i.id === cap.data?.id);
  check('the recipe card shows each size’s amounts', book?.recipe?.map(r => r.sizes?.join('/')).join() === '100/220,0/15', JSON.stringify(book?.recipe));

  console.log('\nReturns and cancels');
  const r0 = await milkNow();
  const bad = await api('POST', '/api/orders', { items: [{ item_id: latte.data.id, qty: 1 }], pay: { method: 'cash', tendered: 50 } }, T);
  const ret = await api('POST', `/api/orders/${bad.data?.id}/cancel`, { mode: 'return', reason: 'tasted burnt' }, T);
  const r1 = await milkNow();
  check('a return refunds the order', ret.status === 200 && ret.data?.payment_status === 'refunded', JSON.stringify(ret.data).slice(0, 150));
  check('a returned drink’s milk does not come back to stock (it was made: 200 ml gone)', Math.abs(r0 - r1 - 200) < 0.001, `${r0} → ${r1}`);
  const wasted = (await api('GET', `/api/inventory/movements?type=waste&ingredient_id=${milk.data.id}`, undefined, T)).data?.find(l => l.order_id === bad.data?.id);
  check('…it is recorded as waste "return" of that order', wasted?.category === 'return' && Math.abs(wasted.change + 200) < 0.001 && wasted.note === 'tasted burnt', JSON.stringify(wasted));
  const again2 = await api('POST', `/api/orders/${bad.data?.id}/cancel`, { mode: 'return' }, T);
  check('the same order cannot be returned twice', again2.status === 400 && Math.abs(await milkNow() - r1) < 0.001, JSON.stringify(again2.data));
  const oops = await api('POST', '/api/orders', { items: [{ item_id: latte.data.id, qty: 1 }], pay: { method: 'cash', tendered: 50 } }, T);
  const can = await api('POST', `/api/orders/${oops.data?.id}/cancel`, { mode: 'mistake' }, T);
  check('a cancel (made by mistake) puts the milk back', can.status === 200 && can.data?.payment_status === 'voided' && Math.abs(await milkNow() - r1) < 0.001, JSON.stringify(can.data).slice(0, 150));

  console.log('\nSettings');
  const set = await api('PUT', '/api/settings', { receipt_footer: 'Thanks from the smoke test' }, T);
  check('a setting is saved and read back', set.data?.receipt_footer === 'Thanks from the smoke test', JSON.stringify(set.data).slice(0, 150));
  const me = await api('GET', '/api/me', undefined, T);
  check('the signed-in screen loads (user + settings)', me.status === 200 && me.data?.user && me.data?.settings);

  {
    // Customers' phones reach these pages on crft.live/m/<lounge>; crft.live passes them down this PC's line to it (remote-link.js), which marks
    // each as a guest's (x-crft-guest: the phone's address) and lets it reach /guest/… only. Here the test plays remote-link.js.
    const G = `http://127.0.0.1:${PORT}/guest`, J = { 'Content-Type': 'application/json' };
    const guest = (p, init = {}) => fetch(G + p, { ...init, headers: { 'x-crft-guest': '203.0.113.7', ...(init.headers || {}) } });
    console.log('\nQR order tracking (through crft.live)');
    check('with the online menu off, the phone pages are closed', (await guest('/menu.json')).status === 404);
    const on = await api('PUT', '/api/settings', { online_menu: '1', online_slug: 'smoke-cafe', qr_tracking: '1' }, T);
    check('QR tracking switches on', on.data?.qr_tracking === '1', JSON.stringify(on.data).slice(0, 150));
    const s2 = await api('POST', '/api/orders', { items: [{ item_id: latte.data.id, qty: 1 }], pay: { method: 'card', tendered: 50 } }, T);
    const code = /^https:\/\/crft\.live\/m\/smoke-cafe\/t\/([0-9a-f]{16})$/.exec(s2.data?.track_url || '')?.[1];
    check('the receipt QR opens crft.live/m/<lounge>/t/<code>', !!(code && s2.data?.track_qr), JSON.stringify(s2.data?.track_url));
    const tj = code ? await (await guest(`/t/${code}.json`)).json().catch(() => null) : null;
    check('the customer page shows "waiting"', tj?.step === 'waiting', JSON.stringify(tj));
    await api('POST', `/api/orders/${s2.data?.id}/prep`, { prep: 'ready' }, T);
    const tj2 = code ? await (await guest(`/t/${code}.json`)).json().catch(() => null) : null;
    check('the buffet taps Ready → the customer page shows "ready"', tj2?.step === 'ready', JSON.stringify(tj2));

    console.log('\nPhone menu & phone orders (through crft.live)');
    const menu = await (await guest('/menu.json')).json().catch(() => null);
    check('the phone menu shows the item at its price', menu?.items?.some(i => i.name === 'Latte' && i.price === 50), JSON.stringify(menu).slice(0, 200));
    check('ordering is off until it is switched on', menu?.ordering === false);
    await api('PUT', '/api/settings', { phone_orders: '1' }, T);
    await api('PUT', `/api/items/${latte.data.id}`, { price: 55 }, T);
    const menu2 = await (await guest('/menu.json')).json().catch(() => null);
    check('a new price shows on the phone menu at once', menu2?.items?.some(i => i.name === 'Latte' && i.price === 55) && menu2?.ordering === true);
    const ord = await guest('/order', { method: 'POST', headers: J, body: JSON.stringify({ device: 'a'.repeat(32), phone: '010 1234 5678', name: 'Sara', items: [{ item_id: latte.data.id, qty: 1, options: ['Extra shot'], unit: 0.01 }] }) });
    const oj = await ord.json().catch(() => ({}));
    check('a customer sends a phone order', ord.status === 200 && oj.token, JSON.stringify(oj));
    const waiting = await api('GET', '/api/phone-orders', undefined, T);
    const po = waiting.data?.find?.(p => p.name === 'Sara');
    check('the cashier sees it, priced by crft Play not the phone (55 + 10 = 65), with the customer’s number', po && po.total === 65 && po.phone === '01012345678', JSON.stringify(po));
    const sent = await api('POST', '/api/orders', { items: [{ item_id: latte.data.id, qty: 1, options: ['Extra shot'] }], guest_name: 'Sara', phone_order_id: po?.id }, T);
    check('the cashier sends it to the buffet unpaid, marked online, with the number', sent.status === 200 && sent.data?.payment_status === 'unpaid' && sent.data?.online === 1 && sent.data?.total === 65 && sent.data?.guest_phone === '01012345678', JSON.stringify(sent.data).slice(0, 200));
    const slips = require('../public/order-slips.js'), ss = { ...me.data.settings, language: 'en' };
    check('its buffet ticket and receipt say it was ordered online (ticket: not paid yet)', slips.render(sent.data, 'ticket', ss).html.includes('📱 ONLINE ORDER — NOT PAID') && slips.render(sent.data, 'customer', ss).html.includes('📱 ONLINE ORDER'));
    const twice = await api('POST', '/api/orders', { items: [{ item_id: latte.data.id, qty: 1 }], phone_order_id: po?.id }, T);
    check('the same phone order can’t be sent twice', twice.status === 400);
    await api('POST', `/api/orders/${sent.data?.id}/prep`, { prep: 'ready' }, T);
    const early = await api('POST', `/api/orders/${sent.data?.id}/prep`, { prep: 'done' }, T);
    await api('POST', '/api/prep/clear', { which: 'ready' }, T);
    const onBoard = (await api('GET', '/api/prep', undefined, T)).data?.some?.(o => o.id === sent.data?.id);
    check('it can’t be handed over (or cleared off the board) before it is paid', early.status === 400 && onBoard, JSON.stringify(early.data));
    const notYet = await api('POST', `/api/shifts/${(await api('GET', '/api/shifts/current', undefined, T)).data?.shift?.id}/close`, { counted_cash: '' }, T);
    check('the shift can’t close while an online order is unpaid', notYet.status === 409 && /not paid yet/.test(notYet.data?.error || ''), JSON.stringify(notYet.data));
    const charge = await api('POST', `/api/orders/${sent.data?.id}/pay`, { method: 'cash' }, T);
    check('the customer pays when they collect it (cash 65)', charge.status === 200 && charge.data?.payment_status === 'paid' && charge.data?.paid_total === 65, JSON.stringify(charge.data).slice(0, 150));
    const handed = await api('POST', `/api/orders/${sent.data?.id}/prep`, { prep: 'done' }, T);
    check('…then it is handed over', handed.status === 200);
    const sizedMenu = (await (await guest('/menu.json')).json().catch(() => null))?.items?.find(i => i.name === 'Cappuccino');
    check('the phone menu lists the sizes with their prices', sizedMenu?.sizes?.map(z => z.price).join() === '45,65', JSON.stringify(sizedMenu));
    const noSz = await guest('/order', { method: 'POST', headers: J, body: JSON.stringify({ device: 'b'.repeat(32), phone: '+201100000002', name: 'Omar', items: [{ item_id: cap.data.id, qty: 1 }] }) });
    check('a phone order without a size is refused', noSz.status === 400);
    const szOrd = await guest('/order', { method: 'POST', headers: J, body: JSON.stringify({ device: 'b'.repeat(32), phone: '+201100000002', name: 'Omar', items: [{ item_id: cap.data.id, qty: 1, size: 'Large' }] }) });
    const szWait = (await api('GET', '/api/phone-orders', undefined, T)).data?.find?.(p => p.name === 'Omar');
    check('a phone order for a Large is priced at the Large (65) and keeps the size', szOrd.status === 200 && szWait?.total === 65 && szWait?.items?.[0]?.size === 'Large', JSON.stringify(szWait));
    const pj = oj.token ? await (await guest(`/p/${oj.token}.json`)).json().catch(() => null) : null;
    check('the customer’s phone now follows the real order', pj?.step === 'done' && pj?.number > 0, JSON.stringify(pj));
    console.log('\nHow much one phone may order');
    const send = (device, name, ip = '203.0.113.7') => fetch(G + '/order', { method: 'POST', headers: { ...J, 'x-crft-guest': ip }, body: JSON.stringify({ device, name, phone: device === 'b'.repeat(32) ? '+201100000002' : '010' + String((device || '0').charCodeAt(0)).padStart(8, '0'), items: [{ item_id: latte.data.id, qty: 1 }] }) });
    check('an order without the page’s phone ID is refused', (await send('', 'Bot')).status === 400);
    const noNum = await fetch(G + '/order', { method: 'POST', headers: { ...J, 'x-crft-guest': '203.0.113.50' }, body: JSON.stringify({ device: 'f'.repeat(32), name: 'Nada', phone: '123', items: [{ item_id: latte.data.id, qty: 1 }] }) });
    check('an order without a real phone number is refused', noNum.status === 400 && /phone number/.test((await noNum.json()).error || ''));
    check('a phone with an order waiting can’t send another', (await send('b'.repeat(32), 'Omar')).status === 429);
    const big = await guest('/order', { method: 'POST', headers: J, body: JSON.stringify({ device: 'c'.repeat(32), phone: '01500000000', name: 'Big', items: [1, 2].map(() => ({ item_id: latte.data.id, qty: 20 })) }) });
    check('one order can’t hold more than 30 items', big.status === 400);
    const shared = []; for (const d of ['1', '2', '3', '4', '5']) shared.push((await send(d.repeat(32), 'Guest ' + d, '198.51.100.20')).status);
    check('phones sharing one address (mobile data): 4 orders may wait, the 5th is refused', shared.join() === '200,200,200,200,429', shared.join());
    for (const p of (await api('GET', '/api/phone-orders', undefined, T)).data || []) await api('POST', `/api/phone-orders/${p.id}/reject`, undefined, T);
    const mp = await guest('/?t=4'), mh = await mp.text();
    check('the menu page itself opens (HTML, with its script and its crft.live links)', mp.status === 200 && mh.includes('<html lang="en" dir="ltr">') && mh.includes('Menu') && /<script nonce="[^"]+">/.test(mh) && mh.includes('Latte')
      && mh.includes('BASE="/m/smoke-cafe"') && mh.includes('TABLE="4"') && /script-src 'nonce-/.test(mp.headers.get('content-security-policy') || ''));
    await api('PUT', '/api/settings', { language: 'ar' }, T);
    const arabicPage = await (await guest('/')).text();
    check('the guest menu follows Arabic with RTL and keeps the original item name', arabicPage.includes('<html lang="ar" dir="rtl">') && arabicPage.includes('المنيو') && arabicPage.includes('Latte'));
    await api('PUT', '/api/settings', { language: 'en' }, T);
    const op = oj.token ? await guest(`/p/${oj.token}`) : null, oh = op ? await op.text() : '';
    check('the order page itself opens (HTML, with its script)', op?.status === 200 && oh.includes('var CAFE=') && /<script nonce="[^"]+">/.test(oh));
    // a script the browser can't read leaves the page stuck on its loading dots: both customer pages' scripts must compile
    const compiles = html => { try { new (require('node:vm').Script)(/<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1]); return true; } catch (e) { return e.message; } };
    const arMenu = await (await guest('/')).text();
    check('the menu page’s and the order page’s scripts are valid JavaScript (English and Arabic)', compiles(mh) === true && compiles(oh) === true && compiles(arMenu) === true, `${compiles(mh)} / ${compiles(oh)}`);

    console.log('\nThe phone pages’ protections');
    check('without the guest mark (only remote-link.js sets it) the phone pages don’t answer', (await fetch(G + '/menu.json')).status === 404);
    const many = []; for (let i = 0; i < 125; i++) many.push(fetch(G + '/menu.json', { headers: { 'x-crft-guest': '198.51.100.9' } }).then(r => r.status));
    const codes = await Promise.all(many);
    check('one phone gets 120 requests a minute, then waits', codes.filter(c => c === 429).length === 5 && (await guest('/menu.json')).status === 200, String(codes.filter(c => c === 429).length));
    const ip = lanIp();
    const pos = ip ? await fetch(`http://${ip}:${PORT}/api/me`).then(r => r.status).catch(() => 0) : 0;
    check('crft Play itself is not reachable from the network', pos === 0 || pos === 403, String(pos));
    await api('PUT', '/api/settings', { online_menu: '0' }, T);
    const s3 = await api('POST', '/api/orders', { items: [{ item_id: latte.data.id, qty: 1 }], pay: { method: 'card', tendered: 60 } }, T);
    check('with the online menu off, receipts carry no tracking QR and the pages close', !s3.data?.track_url && (await guest('/menu.json')).status === 404, JSON.stringify(s3.data?.track_url));
  }

  console.log('\nTelegram bot (fake Telegram — no real bot is contacted)');
  const tg = await api('PUT', '/api/whatsapp', { telegram_token: '123:FAKE', telegram_chat: '111', low_stock: false, important: false, commands: true, changes: true }, T);
  check('the bot is set up', tg.status === 200, JSON.stringify(tg.data).slice(0, 150));
  const C = `http://127.0.0.1:${TG}`, chat = { id: 111, type: 'private' }, from = { id: 111, first_name: 'Owner' };
  let since = 0;
  const push = u => fetch(C, { method: 'POST', body: JSON.stringify(u) });
  const sent = async () => { await sleep(1500); const j = await (await fetch(C + '/calls?since=' + since)).json(); since = j.n; return j.calls.filter(c => ['sendMessage', 'editMessageText'].includes(c.method)); };
  const btn = (calls, re) => { for (const c of calls) for (const r of c.body.reply_markup?.inline_keyboard || []) for (const b of r) if (re.test(b.callback_data)) return b.callback_data; return null; };
  // with no bot set up, crft Play looks for one every 20 s: wait until it is actually listening (it asks Telegram for messages)
  for (let i = 0; i < 60; i++) { const j = await (await fetch(C + '/calls?since=0')).json(); if (j.calls.some(c => c.method === 'getUpdates' && c.body.offset !== -1)) break; await sleep(500); }
  await sent();
  await push({ message: { message_id: 1, chat, from, text: '/start' } });
  const start = await sent();
  check('/start shows the menu of buttons', !!btn(start, /^m:edit$/), JSON.stringify(start.map(c => c.body.text)).slice(0, 200));
  await push({ callback_query: { id: 'a', from, data: `it:price:${latte.data.id}`, message: { message_id: 501, chat } } });
  await sent();
  await push({ message: { message_id: 2, chat, from, text: '60' } });
  const ask = await sent(), ok = btn(ask, /^ok:/);
  check('picking the item and typing a price asks to confirm', !!ok, JSON.stringify(ask.map(c => c.body.text)).slice(0, 200));
  await push({ callback_query: { id: 'b', from, data: ok, message: { message_id: 502, chat } } });
  await sent();
  const items = await api('GET', '/api/menu', undefined, T);
  check('✅ changes the price in crft Play', items.data?.items?.find(i => i.id === latte.data.id)?.price === 60);

  console.log('\nOwners’ alerts (fake Telegram)');
  await api('PUT', '/api/whatsapp', { telegram_chat: '111', low_stock: true, important: true, commands: true, changes: true, shift_pdf: true }, T);
  await sent();
  const exp = await api('POST', '/api/expenses', { category: 'Rent', amount: 1234, method: 'cash', note: 'smoke test' }, T);
  const alert1 = (await sent()).find(c => /1234\.00 ج\.م/.test(c.body.text || ''));
  check('an expense sends the owners an alert', exp.status === 200 && !!alert1, JSON.stringify(exp.data).slice(0, 120));
  const cur = await api('GET', '/api/shifts/current', undefined, T);
  const close = await api('POST', `/api/shifts/${cur.data?.shift?.id}/close`, { counted_cash: '' }, T);
  await sleep(4000); // the shift report PDF follows the message after 3 s
  const j = await (await fetch(C + '/calls?since=' + since)).json(); since = j.n;
  check('ending the shift sends the owners a message', close.status === 200 && j.calls.some(c => c.method === 'sendMessage' && /الوردية/.test(c.body.text || '')), JSON.stringify(close.data).slice(0, 120));
  check('…followed by the shift report as a PDF', j.calls.some(c => c.method === 'sendDocument'));
}

main().catch(e => { failed++; console.log('  ✗ the test itself crashed: ' + (e.stack || e)); }).finally(async () => {
  server?.kill(); await sleep(300);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* still in use — it is in tests/tmp, ignored by git */ }
  console.log(`\n${failed ? '✗' : '✓'} ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
