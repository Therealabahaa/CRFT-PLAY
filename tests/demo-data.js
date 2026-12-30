'use strict';
// Two months of made-up business for trying crft Play out: node tests/demo-data.js [--new] [--days=61] [folder]
// It runs the real server against an empty database while its clock is moved from the first day to now, and works the till
// the way staff do. So every bill, shift, stock movement and report comes from the app's own code, not from invented rows.
// The data goes in its own folder (%APPDATA%\PlayStation Cyber\demo-data). "Start demo.bat" opens the app on it.
// The app's own data is never opened. All names and phone numbers are invented.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite = require('node:sqlite');

const args = process.argv.slice(2);
const DAYS = Number(args.find((a) => a.startsWith('--days='))?.slice(7)) || 61;
const target = path.resolve(
  args.find((a) => !a.startsWith('--')) ||
    path.join(process.env.APPDATA || os.homedir(), 'PlayStation Cyber', 'demo-data')
);
const MARK = path.join(target, 'demo-data.txt');
const finished = path.join(target, 'play.db');
if (fs.existsSync(finished)) {
  if (!args.includes('--new')) stop('There is demo data already. Use --new to replace it: ' + target);
  if (!fs.existsSync(MARK))
    stop('This folder holds data that is not demo data, so it was left alone: ' + target);
}
function stop(message) {
  console.error(message);
  process.exit(1);
}

// ---- a clock that can be moved: for JavaScript, and for SQLite's 'now'
const RealDate = Date;
let clock = RealDate.now();
globalThis.Date = class extends RealDate {
  constructor(...a) {
    if (a.length) super(...a);
    else super(clock);
  }
  static now() {
    return clock;
  }
};
const helper = new sqlite.DatabaseSync(':memory:');
const opened = [];
const RealDatabase = sqlite.DatabaseSync;
sqlite.DatabaseSync = class extends RealDatabase {
  constructor(...a) {
    super(...a);
    opened.push(this);
    for (const name of ['date', 'datetime']) {
      const ready = [];
      this.function(name, { varargs: true, deterministic: true }, (...v) => {
        if (v[0] === 'now') v[0] = new RealDate(clock).toISOString().slice(0, 19).replace('T', ' ');
        ready[v.length] ??= helper.prepare(`SELECT ${name}(${v.map(() => '?').join(',')}) x`);
        return ready[v.length].get(...v).x;
      });
    }
  }
};

// ---- the real server, on an empty folder of its own
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'crft-demo-'));
const PORT = 41000 + Math.floor(Math.random() * 2000);
Object.assign(process.env, { KUR_DATA: temp, LOCALAPPDATA: temp, APPDATA: temp, PORT: String(PORT) });
Object.assign(process.env, { KUR_LAN: '', KUR_REMOTE_LINK: '' });
delete process.env.KUR_PLAIN;

const MIN = 60000,
  HOUR = 60 * MIN;
const end = RealDate.now();
const midnight = (back) => {
  const d = new RealDate(end);
  return new RealDate(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime();
};
const dayText = (t) => new RealDate(t).toLocaleDateString('sv');

// the same "random" business every time
let seed = 20261;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a, b) => a + rnd() * (b - a);
const whole = (a, b) => Math.floor(between(a, b + 1));
const chance = (p) => rnd() < p;
const pick = (list) => list[Math.floor(rnd() * list.length)];
function weighted(list, weight) {
  let left = rnd() * list.reduce((sum, x) => sum + weight(x), 0);
  return list.find((x) => (left -= weight(x)) < 0) || list.at(-1);
}

const refused = new Map();
const base = 'http://127.0.0.1:' + PORT;
async function api(token, method, url, body, soft = false) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (res.ok) return data;
  const why = `${method} ${url.replace(/\d+/g, ':id')}: ${data?.error || res.status}`;
  if (!soft) throw Error(why + ' ' + JSON.stringify(body || {}).slice(0, 200));
  refused.set(why, (refused.get(why) || 0) + 1);
  return null;
}
const signIn = async (id) => (await api('', 'POST', '/api/login', { user_id: id, pin: '1234' })).token;

// ---- who and what
const FIRST = ['Ahmed', 'Mohamed', 'Omar', 'Ziad', 'Karim', 'Yassin', 'Hazem', 'Mostafa', 'Seif', 'Adham', 'Marwan', 'Tarek', 'Laila', 'Farida', 'Malak', 'Jana']; // prettier-ignore
const LAST = [
  'Samir',
  'Nabil',
  'Fathy',
  'Gamal',
  'Hany',
  'Adel',
  'Sherif',
  'Ashraf',
  'Reda',
  'Magdy',
  'Khaled',
];
const customers = Array.from({ length: 90 }, (_, n) => ({
  name: `${FIRST[(n * 7) % FIRST.length]} ${LAST[(n * 5) % LAST.length]}`,
  phone: '0100000' + String(1001 + n * 13), // not real numbers
  weight: 1 / (n + 4), // the first ones are the regulars
}));
const ROOMS = [
  ['Room 1', 'PS5', 60, 4], ['Room 2', 'PS5', 60, 4], ['Room 3', 'PS5', 60, 4], ['Room 4', 'PS5', 60, 4],
  ['VIP 1', 'PS5', 100, 8], ['VIP 2', 'PS5', 100, 8], ['Room 5', 'PS4', 40, 4], ['Room 6', 'PS4', 40, 4],
  ['Billiards', 'billiards', 80, 4], ['Ping pong', 'pingpong', 50, 4],
]; // prettier-ignore
const PACKAGES = [['2 hours PS5', 'PS5', 120, 105], ['3 hours PS5', 'PS5', 180, 150], ['3 hours PS4', 'PS4', 180, 100]]; // prettier-ignore
// name, category, price, unit cost, pieces in a carton, how often it is ordered
const READY = [
  ['Pepsi', 'Cold drinks', 20, 11.5, 24, 10], ['7Up', 'Cold drinks', 20, 11.5, 24, 5], ['Water', 'Cold drinks', 10, 4.5, 20, 9],
  ['Red Bull', 'Cold drinks', 65, 46, 24, 3], ['Juice', 'Cold drinks', 18, 10, 27, 4],
  ['Chipsy', 'Snacks', 15, 9.5, 24, 8], ['Molto', 'Snacks', 15, 10, 12, 4], ['Chocolate bar', 'Snacks', 25, 16, 24, 4], ['Biscuits', 'Snacks', 10, 6, 24, 3],
]; // prettier-ignore
// name, unit, cost of one, bought as, size
const STOCK = [
  ['Tea bags', 'pcs', 0.9, 'Box', 100], ['Coffee', 'g', 0.6, 'Bag', 1000], ['Sugar', 'g', 0.035, 'Bag', 1000], ['Milk', 'ml', 0.042, 'Carton', 1000],
  ['Paper cups', 'pcs', 1.1, 'Pack', 100], ['Indomie packs', 'pcs', 8, 'Carton', 40], ['Popcorn corn', 'g', 0.07, 'Bag', 1000], ['Toast bread', 'pcs', 1.6, 'Loaf', 20], ['Cheese', 'g', 0.24, 'Pack', 1000],
]; // prettier-ignore
const MADE = [
  ['Tea', 'Hot drinks', 12, 8, { 'Tea bags': 1, Sugar: 10, 'Paper cups': 1 }],
  ['Turkish coffee', 'Hot drinks', 20, 6, { Coffee: 9, Sugar: 5, 'Paper cups': 1 }],
  ['Coffee with milk', 'Hot drinks', 30, 4, { Coffee: 8, Milk: 150, Sugar: 8, 'Paper cups': 1 }],
  ['Indomie', 'Snacks', 30, 7, { 'Indomie packs': 1, 'Paper cups': 1 }],
  ['Popcorn', 'Snacks', 25, 5, { 'Popcorn corn': 60, 'Paper cups': 1 }],
  ['Cheese toast', 'Snacks', 35, 4, { 'Toast bread': 2, Cheese: 50 }],
];

async function main() {
  // ---- what happens, in order of time
  const queue = [];
  let order = 0;
  const at = (time, run) => {
    queue.push({ time, order: order++, run });
  };
  const first = midnight(DAYS);
  clock = first + 9 * HOUR;
  const quiet = console.log;
  console.log = () => {}; // the server's own messages
  require('../server.js');
  for (let n = 0; ; n++) {
    if (await fetch(base + '/api/login-info').then((r) => r.ok).catch(() => false)) break; // prettier-ignore
    if (n > 100) throw Error('The server did not start');
    await new Promise((done) => setTimeout(done, 100));
  }
  console.log = quiet;
  for (const db of opened) db.exec('PRAGMA synchronous = OFF'); // a throwaway copy: no need to wait for the disk

  // ---- setting the place up
  let owner = await signIn(1);
  const boss = (method, url, body, soft) => api(owner, method, url, body, soft);
  await boss('PUT', '/api/settings', { cafe_name: 'DEMO Lounge', language: 'en', currency: 'EGP', auto_print: '0', offers_on: '1', shift_naming: 'period', monthly_expenses_on: '1', shift_list: [{ name: 'Day', from: '11:30', to: '19:00' }, { name: 'Night', from: '19:00', to: '02:00' }], play_grace_minutes: '3' }); // prettier-ignore
  for (const add of ['Card', 'InstaPay', 'Vodafone Cash']) await boss('PUT', '/api/settings', { payment_method: { add } }, true); // prettier-ignore
  const methods = (await boss('GET', '/api/me')).settings.payment_methods;
  const methodId = (name) => methods.find((m) => m.name === name || m.id === name.toLowerCase())?.id;
  const card = methodId('Card'),
    insta = methodId('InstaPay'),
    voda = methodId('Vodafone Cash');
  await boss('PUT', '/api/settings', { [card + '_fee']: '1.5' });
  const howPaid = () => weighted([['cash', 58], [voda, 16], [insta, 14], [card, 12]], (m) => m[1])[0]; // prettier-ignore

  const people = {};
  for (const [key, name, role, pay_type, rate] of [
    ['karim', 'Karim', 'admin', 'monthly', 11000],
    ['youssef', 'Youssef', 'cashier', 'hourly', 45],
    ['salma', 'Salma', 'cashier', 'hourly', 45],
    ['nour', 'Nour', 'cashier', 'hourly', 45],
    ['omar', 'Omar', 'waiter', 'hourly', 35],
    ['hana', 'Hana', 'waiter', 'hourly', 35],
    ['mahmoud', 'Mahmoud', 'staff', 'hourly', 30],
  ]) {
    const { id } = await boss('POST', '/api/users', { name, role, pin: '1234' });
    people[key] = id;
    await boss('PUT', '/api/payroll/profile/' + id, { pay_type, rate });
  }
  for (const [name, kind, rate, seats] of ROOMS)
    await boss('POST', '/api/rooms', { name, kind, rate, seats });
  for (const [name, kind, minutes, price] of PACKAGES)
    await boss('POST', '/api/play-packages', { name, kind, minutes, price });
  const floor = await boss('GET', '/api/rooms');
  const rooms = floor.rooms.filter((r) => r.kind).map((r) => ({ id: r.id, name: r.name, kind: r.kind, busy: null, held: [] })); // prettier-ignore

  await boss('PUT', '/api/inventory/tracking', { mode: 'all' });
  const cats = {};
  for (const name of ['Cold drinks', 'Hot drinks', 'Snacks'])
    cats[name] = (await boss('POST', '/api/categories', { name })).id;
  for (const name of ['Delta Beverages', 'El Nour Wholesale']) await boss('POST', '/api/suppliers', { name });
  const menu = [],
    supplies = []; // supplies: { ingredient, unit, size, cost, supplier, full }
  for (const [name, cat, price, cost, size, weight] of READY) {
    const { id } = await boss('POST', '/api/items', { name, price, category_id: cats[cat] });
    const full = Math.ceil((weight * 26) / size) * size;
    const { ingredient_id } = await boss('PUT', `/api/items/${id}/ready`, { bought: full, total_paid: Math.round(full * cost), min_stock: Math.round(size / 2) }); // prettier-ignore
    menu.push({ id, name, cat, weight, price });
    supplies.push({ id: ingredient_id, unit: 'Carton', size, cost, full, supplier: cat === 'Snacks' ? 'El Nour Wholesale' : 'Delta Beverages' }); // prettier-ignore
  }
  const need = {}; // what a busy week uses of each ingredient
  for (const [, , , weight, recipe] of MADE)
    for (const [name, qty] of Object.entries(recipe)) need[name] = (need[name] || 0) + qty * weight * 24;
  const stockId = {};
  for (const [name, unit, cost, purchase_unit, size] of STOCK) {
    const full = Math.ceil(need[name] / size) * size;
    const { id } = await boss('POST', '/api/ingredients', { name, unit, cost, purchase_unit, purchase_size: size, min_stock: Math.round(full / 6), key_item: true }); // prettier-ignore
    stockId[name] = id;
    supplies.push({ id, unit: purchase_unit, size, cost, full, supplier: 'El Nour Wholesale' });
  }
  for (const [name, cat, price, weight, recipe] of MADE) {
    const { id } = await boss('POST', '/api/items', { name, price, category_id: cats[cat] });
    await boss('PUT', `/api/items/${id}/recipe`, { mode: 'recipe', lines: Object.entries(recipe).map(([n, qty]) => ({ ingredient_id: stockId[n], qty })) }); // prettier-ignore
    menu.push({ id, name, cat, weight, price });
  }
  const byName = (name) => menu.find((i) => i.name === name).id;
  await boss('POST', '/api/items/offers', { name: 'Weekday snacks -15%', kind: 'percent', value: 15, items: [byName('Popcorn'), byName('Indomie')], types: ['dine_in', 'takeaway'], days: [0, 1, 2, 3], start: '12:00', end: '17:00' }); // prettier-ignore
  const nextMonth = (() => {
    const d = new RealDate(first);
    return dayText(new RealDate(d.getFullYear(), d.getMonth() + 1, 1)).slice(0, 7);
  })();
  for (const [title, category, amount, due_day, spread] of [
    ['Rent', 'Rent', 18000, 1, true], ['Electricity', 'Utilities', 7400, 10, true], ['Internet', 'Utilities', 1150, 20, false], ['PlayStation Plus', 'Other', 1900, 5, false],
  ]) await boss('POST', '/api/expenses/rules', { title, category, amount, due_day, spread, starts: nextMonth }); // prettier-ignore
  const tabs = [];
  for (const name of ['Phone shop next door', 'Hossam (regular)']) tabs.push((await boss('POST', '/api/accounts', { name })).id); // prettier-ignore

  // ---- the till
  let till = null; // { token, user, shift }
  const paidOrders = [];
  const basket = (hot) => {
    const lines = new Map();
    for (let n = whole(1, 3); n > 0; n--) {
      const item = weighted(menu, (i) => i.weight * (i.cat === 'Hot drinks' ? hot : 1));
      lines.set(item.id, (lines.get(item.id) || 0) + whole(1, 2));
    }
    return [...lines].map(([item_id, qty]) => ({ item_id, qty }));
  };
  const winter = () => 0.8 + ((clock - first) / (end - first)) * 0.8; // more tea and coffee as it gets colder

  async function openTill(user) {
    const token = await signIn(user);
    const { shift } = await api(token, 'GET', '/api/shifts/current');
    till = { token, user, shift: shift.id };
    await api(token, 'POST', `/api/shifts/${shift.id}/movement`, { type: 'in', amount: 500, reason: 'Change for the drawer' }); // prettier-ignore
  }
  async function closeTill() {
    const { shift } = await api(till.token, 'GET', '/api/shifts/current');
    const full = await boss('GET', '/api/shifts/' + shift.id);
    const sum = full.shift || full;
    const expected = sum.expected_now ?? sum.expected_cash ?? 0;
    const off = chance(0.7) ? 0 : pick([-50, -20, -10, -5, 5, 10, 20]);
    const transfer_counts = Object.fromEntries((sum.totals?.transfers || []).map((m) => [m.id, m.amount]));
    await api(till.token, 'POST', `/api/shifts/${shift.id}/close`, { counted_cash: Math.max(0, expected + off), counted_card: sum.totals?.card ?? 0, transfer_counts, move_tables: true, note: off < -10 ? 'Counted twice' : '' }); // prettier-ignore
    await boss('POST', '/api/clock', { user_id: till.user, action: 'out' }, true);
    till = null;
  }

  async function startRoom(room, { customer, minutes, reservation_id, until }) {
    const kindPackages = floor.packages.filter((p) => p.kind === room.kind);
    const offer = kindPackages.find((p) => Math.abs(p.minutes - minutes) < 25);
    const mode = offer && chance(0.55) ? 'package' : chance(0.3) ? 'set' : 'open';
    const body = customer ? { customer_name: customer.name, customer_phone: customer.phone } : { customer_declined: true }; // prettier-ignore
    if (reservation_id) body.reservation_id = reservation_id;
    body.players = whole(1, 4);
    if (mode === 'package') body.package_id = offer.id;
    if (mode === 'set') body.planned_minutes = Math.max(60, Math.round(minutes / 30) * 30);
    if (!(await api(till.token, 'POST', `/api/rooms/${room.id}/start`, body, true))) return;
    let leave = clock + minutes * MIN;
    if (mode === 'package')
      leave = clock + (offer.minutes + (chance(0.25) ? whole(5, 30) : -whole(0, 4))) * MIN;
    if (mode === 'set') leave = clock + body.planned_minutes * MIN;
    leave = Math.min(leave, until);
    const visit = { leave, room };
    room.busy = visit;
    const length = leave - clock;
    for (let n = chance(0.78) ? whole(1, length > 100 * MIN ? 3 : 2) : 0; n > 0; n--)
      at(clock + between(0.05, 0.85) * length, () => roomDrinks(visit));
    if (chance(0.06) && length > 50 * MIN) {
      const from = clock + length * 0.4;
      at(from, () => till && visit.room.busy === visit && api(till.token, 'POST', `/api/rooms/${visit.room.id}/pause`, {}, true)); // prettier-ignore
      at(from + whole(5, 15) * MIN, () => till && visit.room.busy === visit && api(till.token, 'POST', `/api/rooms/${visit.room.id}/resume`, {}, true)); // prettier-ignore
    }
    if (chance(0.03)) at(clock + length * 0.5, () => moveRoom(visit));
    if (chance(0.012)) visit.mistake = true;
    at(visit.mistake ? clock + 3 * MIN : leave, () => stopRoom(visit));
  }
  const freeRooms = (kind, until) => rooms.filter((r) => !r.busy && (!kind || r.kind === kind) && !r.held.some((h) => h.start < until && h.end > clock)); // prettier-ignore
  async function roomDrinks(visit) {
    if (!till || visit.room.busy !== visit) return;
    const made = await api(till.token, 'POST', '/api/orders', { type: 'dine_in', table_id: visit.room.id, items: basket(winter()) }, true); // prettier-ignore
    if (made) visit.drinks = true;
  }
  async function moveRoom(visit) {
    if (!till || visit.room.busy !== visit) return;
    const to = pick(freeRooms(null, visit.leave));
    if (!to || !(await api(till.token, 'POST', `/api/rooms/${visit.room.id}/move`, { to: to.id }, true)))
      return;
    visit.room.busy = null;
    visit.room = to;
    to.busy = visit;
  }
  async function stopRoom(visit) {
    const room = visit.room;
    if (room.busy !== visit) return;
    if (!till) return at(clock + 2 * MIN, () => stopRoom(visit));
    if (visit.mistake && !visit.drinks) {
      room.busy = null;
      await boss('POST', `/api/rooms/${room.id}/cancel`, { reason: 'Started the wrong room' }, true);
      return;
    }
    const discount = chance(0.05) ? pick([5, 10]) : 0;
    await api(till.token, 'POST', `/api/rooms/${room.id}/stop`, { discount });
    room.busy = null;
    clock += whole(1, 3) * MIN;
    const seenUnpaid = (await api(till.token, 'GET', '/api/rooms')).rooms.find((r) => r.id === room.id);
    if (!seenUnpaid.total) return;
    const half = Math.floor(seenUnpaid.total / 2);
    const body =
      chance(0.07) && half > 20
        ? { parts: [{ method: 'cash', amount: half }, { method: pick([card, insta, voda]), amount: seenUnpaid.total - half }] } // prettier-ignore
        : { method: howPaid() };
    const paid = await api(till.token, 'POST', `/api/tables/${room.id}/pay`, body, true);
    for (const o of paid?.orders || [])
      paidOrders.push({ id: o.id, play: /—/.test(o.items?.[0]?.name || '') });
  }
  async function quickSale() {
    if (!till) return;
    const body = { type: 'takeaway', items: basket(winter()), pay: { method: howPaid() } };
    if (chance(0.04)) Object.assign(body, { discount_type: 'percent', discount_value: 10 });
    const made = await api(till.token, 'POST', '/api/orders', body, true);
    if (made) paidOrders.push({ id: made.id ?? made.order?.id });
  }
  async function returnOne() {
    const old = paidOrders.filter((o) => !o.play && o.id).at(-whole(1, 4));
    if (!till || !old) return;
    const id = old.id;
    old.id = 0;
    await boss('POST', `/api/orders/${id}/cancel`, { mode: 'return', reason: pick(['Wrong item', 'Too cold', 'Changed their mind']) }, true); // prettier-ignore
  }

  // ---- the owner's side
  async function deliveries() {
    const now = new Map((await boss('GET', '/api/ingredients')).map((g) => [g.id, g.stock]));
    for (const supplier of new Set(supplies.map((s) => s.supplier))) {
      const lines = supplies
        .filter((s) => s.supplier === supplier && now.get(s.id) < s.full * 0.6)
        .map((s) => {
          const packs = Math.max(1, Math.ceil((s.full - now.get(s.id)) / s.size));
          return { ingredient_id: s.id, purchase_unit: s.unit, purchase_qty: packs, size: s.size, total_cost: Math.round(packs * s.size * s.cost * between(0.97, 1.05)) }; // prettier-ignore
        });
      if (!lines.length) continue;
      const later = supplier === 'Delta Beverages' && chance(0.5);
      await boss('POST', '/api/purchases', later ? { supplier, on_account: true, lines } : { supplier, pay_method: pick(['cash', 'bank']), lines }); // prettier-ignore
    }
  }
  const payables = async () => {
    const list = JSON.stringify(await boss('GET', '/api/payables'));
    const owed = [];
    JSON.parse(list, (key, value) => {
      if (value && typeof value === 'object' && value.total_cost !== undefined && value.id)
        owed.push(value.id);
      return value;
    });
    if (owed.length)
      await boss('POST', '/api/payables/pay', { purchase_ids: owed, method: 'transfer' }, true);
  };
  async function bills() {
    const today = dayText(clock);
    const { bills: due } = await boss('GET', '/api/expenses/month?month=' + today.slice(0, 7));
    for (const b of due) {
      const late = b.title === 'Internet' && today.slice(0, 7) === dayText(end).slice(0, 7); // one left to pay
      if (!b.expense_id && b.due <= today && !late)
        await boss('POST', '/api/expenses', { bill_id: b.id, category: b.category, amount: b.amount, method: 'bank' }); // prettier-ignore
    }
  }
  async function salaries(month) {
    if (month === dayText(first).slice(0, 7) && !dayText(first).endsWith('-01'))
      await boss('POST', '/api/payroll/items', { user_id: people.karim, month, kind: 'absence', amount: Math.round((11000 * (new RealDate(first).getDate() - 1)) / 31), label: 'Started during the month' }); // prettier-ignore
    for (const user_id of Object.values(people)) await boss('POST', '/api/payroll/pay', { user_id, month, method: chance(0.5) ? 'cash' : 'transfer' }, true); // prettier-ignore
  }

  // ---- the days
  const DEMAND = [0.85, 0.8, 0.85, 0.95, 1.35, 1.55, 1.2]; // Sunday to Saturday
  const HOURS = [2, 2.5, 3, 4, 5, 6, 7, 9, 11, 12, 11, 8, 3]; // from 12 noon to 1 at night
  const startTime = (day) => day + (12 + weighted(HOURS.map((w, h) => [h, w]), (x) => x[1])[0] + rnd()) * HOUR; // prettier-ignore
  for (let back = DAYS; back >= 0; back--) {
    const day = midnight(back),
      weekday = new RealDate(day).getDay(),
      date = new RealDate(day).getDate();
    const open = day + 12 * HOUR,
      change = day + 19 * HOUR,
      close = day + 26 * HOUR;
    const busy = DEMAND[weekday] * (0.9 + 0.25 * (1 - back / DAYS)) * between(0.85, 1.15);
    const dayCashier = weekday === 0 ? people.nour : people.youssef,
      nightCashier = weekday === 1 ? people.nour : people.salma;

    at(day + 11 * HOUR + 30 * MIN, async () => {
      owner = await signIn(1);
    });
    const clocks = [[people.karim, 12, 21, 5], [people.omar, 12, 20, 2], [people.hana, 18, 26, 3], [people.mahmoud, 11.5, 18, 5]]; // prettier-ignore
    for (const [user_id, from, to, off] of clocks) {
      if (weekday === off) continue;
      at(day + from * HOUR + whole(-8, 18) * MIN, () => boss('POST', '/api/clock', { user_id, action: 'in', pin: '1234' }, true)); // prettier-ignore
      at(day + to * HOUR + whole(-5, 15) * MIN, () =>
        boss('POST', '/api/clock', { user_id, action: 'out' }, true)
      );
    }
    at(open - whole(3, 12) * MIN, () => openTill(dayCashier));
    at(change - 3 * MIN, closeTill);
    at(change, () => openTill(nightCashier));
    at(close, closeTill);

    for (let n = Math.round(27 * busy); n > 0; n--)
      at(startTime(day), async () => {
        if (!till || clock > close - 45 * MIN) return;
        const minutes = Math.round(weighted([[45, 2], [60, 6], [90, 6], [120, 7], [180, 4], [240, 1]], (x) => x[1])[0] * between(0.85, 1.15)); // prettier-ignore
        const kind = weighted([['PS5', 60], ['PS4', 20], ['billiards', 12], ['pingpong', 8]], (x) => x[1])[0]; // prettier-ignore
        const room =
          pick(freeRooms(kind, clock + minutes * MIN)) || pick(freeRooms(null, clock + minutes * MIN));
        const playing = new Set(rooms.map((r) => r.busy?.customer));
        const customer = chance(0.72) ? weighted(customers, (c) => (playing.has(c) ? 0 : c.weight)) : null;
        if (!room) return; // full: they went somewhere else
        await startRoom(room, { customer, minutes, until: close - whole(6, 20) * MIN });
        if (room.busy) room.busy.customer = customer;
      });
    for (let n = Math.round(13 * busy); n > 0; n--) at(startTime(day), quickSale);

    // bookings, made a day or so before
    for (let n = whole(1, weekday >= 4 ? 4 : 2); n > 0; n--) {
      const start = day + whole(15, 22) * HOUR + pick([0, 30]) * MIN,
        stopAt = start + whole(2, 4) * 30 * MIN,
        room = pick(rooms.filter((r) => r.kind === 'PS5')),
        customer = weighted(customers, (c) => c.weight);
      at(Math.max(start - between(4, 40) * HOUR, first + 13 * HOUR), async () => {
        const saved = await boss('POST', '/api/reservations', { table_id: room.id, customer_name: customer.name, phone: customer.phone, start_at: start, end_at: stopAt, notes: chance(0.2) ? 'Birthday' : '' }, true); // prettier-ignore
        if (!saved) return;
        const hold = { start: start - 5 * MIN, end: stopAt };
        room.held.push(hold);
        const free = () => room.held.splice(room.held.indexOf(hold), 1);
        const outcome = rnd();
        if (outcome < 0.1)
          at(start - 3 * HOUR, async () => { free(); await boss('POST', `/api/reservations/${saved.id}/status`, { status: 'cancelled' }, true); }); // prettier-ignore
        else if (outcome < 0.18)
          at(start + 30 * MIN, async () => { free(); await boss('POST', `/api/reservations/${saved.id}/status`, { status: 'no_show' }, true); }); // prettier-ignore
        else
          at(start + whole(0, 8) * MIN, async () => {
            if (room.busy) {
              room.busy.leave = clock;
              await stopRoom(room.busy);
            }
            free();
            if (till && !room.busy) await startRoom(room, { customer, minutes: (stopAt - clock) / MIN, reservation_id: saved.id, until: close - 5 * MIN }); // prettier-ignore
          });
      });
    }

    // the owner and the small things
    if (weekday === 0 || weekday === 3) at(day + 12.4 * HOUR, deliveries);
    if (date === 14 || date === 28) at(day + 13 * HOUR, payables);
    at(day + 12.8 * HOUR, bills);
    if (date === 1 && back < DAYS) at(day + 13.5 * HOUR, () => salaries(dayText(day - 5 * HOUR).slice(0, 7)));
    if (chance(0.3)) at(day + between(14, 23) * HOUR, () => till && api(till.token, 'POST', `/api/shifts/${till.shift}/movement`, { type: 'out', amount: whole(2, 12) * 10, reason: pick(['Cleaning supplies', 'Batteries', 'Ice', 'Tissues']), cash_kind: 'expense', cash_category: 'Other' }, true)); // prettier-ignore
    if (chance(0.08)) at(day + 15 * HOUR, () => boss('POST', '/api/expenses', { category: 'Maintenance', amount: whole(3, 14) * 50, method: pick(['cash', 'bank']), note: pick(['Controller repair', 'New HDMI cable', 'Billiards cues', 'Air conditioner service']) })); // prettier-ignore
    if (chance(0.35)) at(day + between(13, 25) * HOUR, () => till && api(till.token, 'POST', '/api/inventory/waste', { ingredient_id: pick(supplies.slice(0, READY.length)).id, qty: 1, category: pick(['damaged', 'expired', 'spillage']) }, true)); // prettier-ignore
    if (chance(0.22)) at(day + between(14, 25) * HOUR, returnOne);
    if (chance(0.45)) at(day + between(13, 24) * HOUR, () => till && api(till.token, 'POST', '/api/orders', { type: 'takeaway', items: basket(1), account_id: pick(tabs) }, true)); // prettier-ignore
    if (date === 7 || date === 21) at(day + 16 * HOUR, async () => { for (const id of tabs) if (till) await api(till.token, 'POST', `/api/accounts/${id}/settle`, { amount: whole(1, 3) * 50, method: 'cash' }, true); }); // prettier-ignore
    if (date === 18) at(day + 14 * HOUR, () => boss('POST', '/api/payroll/items', { user_id: people.omar, kind: 'advance', amount: 800, date: dayText(day), label: 'Advance' }, true)); // prettier-ignore
  }

  // ---- let it run
  let shown = '';
  const run = async (until) => {
    while (queue.length) {
      queue.sort((a, b) => a.time - b.time || a.order - b.order);
      if (queue[0].time > until) return;
      const next = queue.shift();
      clock = Math.max(clock, next.time);
      const month = dayText(clock).slice(0, 7);
      if (month !== shown) console.log('  ' + (shown = month));
      await next.run();
    }
  };
  await run(end - 2 * HOUR);
  // Whatever the time is now, a shift is open and a few rooms are being played, so there is something to try.
  if (new RealDate(end).getHours() >= 2 && new RealDate(end).getHours() < 14) {
    queue.length = 0;
    clock = Math.max(clock, end - 2 * HOUR);
    if (till) for (const r of rooms) if (r.busy) await stopRoom(r.busy); // prettier-ignore
    if (till) await closeTill();
    await openTill(people.youssef);
    for (const [n, minutes] of [
      [0, 95],
      [4, 70],
      [6, 40],
      [8, 20],
    ]) {
      // prettier-ignore
      clock = Math.max(clock, end - minutes * MIN);
      if (!rooms[n].busy)
        await startRoom(rooms[n], { customer: customers[n], minutes: 180, until: end + 5 * HOUR });
    }
  }
  await run(end);
  clock = end;
  for (const [n, days] of [
    [1, 1],
    [4, 1],
    [2, 2],
  ]) {
    // prettier-ignore
    const start = midnight(-days) + (18 + n) * HOUR;
    await boss('POST', '/api/reservations', { table_id: rooms[n].id, customer_name: customers[n + 9].name, phone: customers[n + 9].phone, start_at: start, end_at: start + 2 * HOUR }, true); // prettier-ignore
  }

  // ---- one tidy file in the demo folder
  const db = new RealDatabase(path.join(temp, 'play.db'));
  const problem = db.prepare('PRAGMA integrity_check').get().integrity_check;
  if (problem !== 'ok') throw Error(problem);
  const count = (sql) => db.prepare(sql).get().n;
  const made = {
    orders: count('SELECT COUNT(*) n FROM orders'),
    'times a room was played': count('SELECT COUNT(*) n FROM play_sessions'),
    shifts: count('SELECT COUNT(*) n FROM shifts'),
    customers: count('SELECT COUNT(*) n FROM customers'),
    reservations: count('SELECT COUNT(*) n FROM reservations'),
  };
  db.exec('DELETE FROM sessions');
  fs.mkdirSync(target, { recursive: true });
  for (const file of ['play.db', 'play.db-wal', 'play.db-shm'])
    fs.rmSync(path.join(target, file), { force: true });
  db.prepare('VACUUM INTO ?').run(finished);
  db.close();
  fs.writeFileSync(MARK, 'Made-up data for trying crft Play. "node tests/demo-data.js --new" replaces it.\n');
  console.log('Demo data is ready in ' + target);
  for (const [what, n] of Object.entries(made)) console.log(`  ${n} ${what}`);
  if (process.env.DEMO_DEBUG) for (const [why, n] of refused) console.log(`  refused ${n}: ${why}`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('The demo data could not be made: ' + err.stack);
    process.exit(1);
  }
);
