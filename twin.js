'use strict';
/* ☁️🖥 The lounge in the cloud (the "twin"): the crft server runs this same app on the lounge's latest cloud copy, so the owner can use crft Play from anywhere — even when the lounge PC is off. The lounge PC stays in charge:

   - in the twin, selling (rooms' clocks, orders, payments, shifts, the drawer) and this-PC-only things (backups, printing, devices, the cloud copy itself) are
     refused: they happen at the lounge;
   - every other change made in the twin (menu, prices, stock, expenses, staff, payroll, settings…) is recorded by SQLite itself, as the exact
     rows it changed (a "changeset"), in the twin's journal. The crft server sends it to the lounge PC through the locked change queue;
   - the lounge PC applies each one only if every row it touches is still as it was in the twin's copy. If anything was changed at the lounge
     meanwhile, the whole change is refused and the owner is told — nobody's work is overwritten. Then the twin starts again from the PC's
     next copy, so it never drifts from the real data;
   - something ADDED in the twin (a delivery, an expense…) would nearly always meet that while the lounge is selling: the stock moved, or the
     lounge used the same number for something of its own. Those also travel as what the owner typed, and the lounge PC then adds them itself,
     like someone standing there (REPLAY). What it adds gets the lounge's own numbers, so a later change from the same copy that points at the
     twin's number is refused rather than landing on another row (depends).

   The twin has no internet of its own (no Telegram bot, online menu, remote link or updates from a second place): the crft server does that. */
const { DatabaseSync, constants } = require('node:sqlite');
const APP_VERSION = require('./package.json').version;

// tables that belong to one PC and never travel: who is signed in where, sign-ins, linked devices, print jobs, recovery codes, Telegram's own log
const LOCAL_TABLES = new Set(['sessions', 'login_log', 'devices', 'order_print_jobs', 'owner_recovery', 'telegram_changes', 'notifications', 'phone_orders',
  'till_notes', 'till_state', 'consoles', 'psn_accounts']);

// what the twin refuses (any method other than GET): selling, and what only makes sense on the lounge PC
const BLOCKED = [
  /^\/api\/orders(\/|$)/, /^\/api\/tables\/\d+\/(pay|move)$/, /^\/api\/accounts\/\d+\/(settle|move)$/, /^\/api\/shifts(\/|$)/, /^\/api\/drawer\//,
  /^\/api\/rooms\/\d+\/(start|pause|resume|change|move|join|stop|reopen|cancel|console|time-up)(\/|$)/, /^\/api\/rooms\/consoles\//, /^\/api\/booking-requests\//,
  /^\/api\/prep\//, /^\/api\/phone-orders\//, /^\/api\/clock$/, /^\/api\/inventory\/waste$/, /^\/api\/purchases\/\d+\/from-drawer$/,
  /^\/api\/backup/, /^\/api\/cloud/, /^\/api\/data\//, /^\/api\/devices/, /^\/api\/online-menu\//, /^\/api\/pdf$/, /^\/api\/reports\/telegram$/,
  /^\/api\/whatsapp\/(test|telegram-chat)$/, /^\/api\/payroll\/tab$/, /^\/api\/staff-drinks$/,
];
// what the lounge PC adds itself, from what was typed, when the exact rows no longer fit. Only things that mean the same a few hours later:
// a stock count or a corrected balance does not (the lounge sold since), so those are refused and made again on fresh data.
const REPLAY = [/^\/api\/(purchases|suppliers|expenses|customers|items|categories|ingredients|ing-categories|rooms|tables|play-packages|reservations|accounts)$/, /^\/api\/payroll\/items$/,
  /^\/api\/customers\/\d+\/points$/, /^\/api\/inventory\/adjust$/, /^\/api\/ingredients\/\d+\/produce$/, /^\/api\/payables\/pay$/];
const replayable = (method, p) => method === 'POST' && REPLAY.some(re => re.test(p));
const NOT_RECORDED = new Set(['/api/login', '/api/logout']); // sign-in only touches this server's own tables
const blocked = (method, p) => method !== 'GET' && BLOCKED.some(re => re.test(p));

// No internet from the twin: everything that would call out (Telegram, the online menu, the remote link, crft.live) just fails quietly.
function noInternet() {
  const local = h => /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(String(h || '').replace(/:\d+$/, ''));
  const refuse = () => { throw new Error('No internet in the cloud copy of the lounge'); };
  globalThis.fetch = async () => refuse();
  for (const mod of [require('node:https'), require('node:http')]) {
    for (const k of ['request', 'get']) {
      const orig = mod[k];
      mod[k] = function (a, ...rest) { const h = typeof a === 'string' || a instanceof URL ? new URL(a).hostname : a?.hostname || a?.host; if (!local(h)) refuse(); return orig.call(this, a, ...rest); };
    }
  }
}

// a short, readable name for a change ("PUT /api/items/12" → menu item #12), for the owner's list and the lounge's Telegram
const LABELS = [[/^\/api\/items/, 'Menu item', 'صنف في المنيو'], [/^\/api\/categories/, 'Menu category', 'قسم في المنيو'], [/^\/api\/settings/, 'Settings', 'الإعدادات'],
  [/^\/api\/users|^\/api\/roles|^\/api\/permissions/, 'Staff & roles', 'الموظفين والصلاحيات'], [/^\/api\/(ingredients|inventory|ing-categories)/, 'Stock', 'المخزون'],
  [/^\/api\/purchases|^\/api\/payables/, 'Stock delivery', 'استلام بضاعة'], [/^\/api\/suppliers/, 'Supplier', 'مورد'], [/^\/api\/expenses/, 'Expense', 'مصروف'], [/^\/api\/payroll/, 'Payroll', 'المرتبات'],
  [/^\/api\/attendance/, 'Attendance', 'الحضور'], [/^\/api\/customers/, 'Customer', 'عميل'], [/^\/api\/accounts/, 'Tab', 'حساب آجل'], [/^\/api\/(rooms|tables)/, 'Room', 'أوضة'],
  [/^\/api\/play-packages/, 'Playtime package', 'باقة وقت'], [/^\/api\/reservations/, 'Booking', 'حجز'], [/^\/api\/money/, 'Your money', 'فلوسك'], [/^\/api\/me\/pin/, 'Own password', 'الباسورد'], [/^\/api\/whatsapp/, 'Telegram', 'تليجرام']];
function label(method, p) {
  const l = LABELS.find(([re]) => re.test(p)) || [null, 'Change', 'تغيير'];
  const verb = method === 'DELETE' ? ['removed', 'اتمسح'] : method === 'POST' ? ['added', 'اتضاف'] : ['changed', 'اتعدل'];
  return { en: `${l[1]} ${verb[0]}`, ar: `${l[2]} ${verb[1]}` };
}

// In the twin: run one change, one at a time, with SQLite recording what it touched; keep it in the journal for the crft server to send.
// base: which of the lounge's copies this twin runs on; body: what was typed, for a change the lounge PC may have to add itself.
function twin({ db, journalFile, base = '' }) {
  const journal = new DatabaseSync(journalFile);
  journal.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS changes (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), user_name TEXT NOT NULL DEFAULT '',
      method TEXT NOT NULL, path TEXT NOT NULL, label_en TEXT NOT NULL DEFAULT '', label_ar TEXT NOT NULL DEFAULT '', app TEXT NOT NULL, data BLOB NOT NULL,
      state TEXT NOT NULL DEFAULT 'new', qid TEXT, result TEXT, body TEXT, base TEXT NOT NULL DEFAULT '')`); // state: new → sent (on crft.live, qid) → done (result: the lounge PC's answer)
  let queue = Promise.resolve();
  function run(method, p, user, fn, body = null) {
    if (method === 'GET' || NOT_RECORDED.has(p)) return fn();
    const next = queue.then(async () => {
      const s = db.createSession();
      try {
        const out = await fn();
        const cs = s.changeset();
        if (cs.length) {
          const l = label(method, p);
          journal.prepare('INSERT INTO changes (user_name, method, path, label_en, label_ar, app, data, body, base) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(user?.name || '', method, p, l.en, l.ar, APP_VERSION, cs, body && replayable(method, p) ? JSON.stringify(body) : null, String(base));
        }
        return out;
      } finally { s.close(); }
    });
    queue = next.catch(() => {});
    return next;
  }
  return { run, blocked, pending: () => journal.prepare("SELECT COUNT(*) n FROM changes WHERE state != 'done'").get().n };
}

// What a changeset touches, read from SQLite's own format (sqlite.org/sessionintro.html): [{ table, op: 'insert' | 'update' | 'delete', pk, values }].
// pk = the row's number (null when the table is not keyed by one); values = what each column becomes, in the table's order.
function readChangeset(buf) {
  let i = 0, table = null;
  const out = [];
  const varint = () => { let n = 0; for (let k = 0; k < 9; k++) { const b = buf[i++]; if (k === 8) return n * 256 + b; n = n * 128 + (b & 127); if (b < 128) return n; } return n; };
  const value = () => {
    const type = buf[i++];
    if (type === 1) { const v = Number(buf.readBigInt64BE(i)); i += 8; return v; }
    if (type === 2) { const v = buf.readDoubleBE(i); i += 8; return v; }
    if (type === 3 || type === 4) { const n = varint(); i += n; return undefined; } // text and pictures are not needed here
    if (type === 0 || type === 5) return undefined;
    throw new Error('unreadable change');
  };
  const record = () => Array.from({ length: table.cols }, value);
  while (i < buf.length) {
    const op = buf[i++];
    if (op === 0x54) { // 'T': the table the next rows belong to
      const cols = varint(), keys = [...buf.subarray(i, i + cols)]; i += cols;
      const end = buf.indexOf(0, i);
      table = { name: buf.toString('utf8', i, end), cols, key: keys.filter(Boolean).length === 1 ? keys.findIndex(Boolean) : -1 }; i = end + 1;
      continue;
    }
    i++; // the "indirect" flag
    const kind = { 18: 'insert', 23: 'update', 9: 'delete' }[op];
    if (!kind || !table) throw new Error('unreadable change');
    const first = record(), values = kind === 'update' ? record() : first;
    out.push({ table: table.name, op: kind, pk: table.key >= 0 && Number.isInteger(first[table.key]) ? first[table.key] : null, values: kind === 'delete' ? [] : values });
  }
  return out;
}
// which table a "…_id" column points at (one that is not listed is checked against every table)
const POINTS = { ingredient_id: 'ingredients', component_id: 'ingredients', prepared_id: 'ingredients', item_id: 'items', product_id: 'items', user_id: 'users', cashier_id: 'users',
  customer_id: 'customers', account_id: 'accounts', purchase_id: 'purchases', expense_id: 'expenses', table_id: 'cafe_tables', session_id: 'play_sessions', package_id: 'play_packages', reservation_id: 'reservations', count_id: 'stock_counts', payroll_item_id: 'payroll_items',
  custom_role_id: 'custom_roles', order_id: 'orders', shift_id: 'shifts' };
// does this change point at something an earlier change from the same copy added, which the lounge numbered differently (or refused)?
function depends(db, ops, made) {
  if (!Object.keys(made).length) return false;
  const has = (table, id) => (made[table] || []).includes(id), anywhere = id => Object.values(made).some(ids => ids.includes(id));
  const names = {};
  return ops.some(o => {
    if (o.op !== 'insert' && o.pk !== null && has(o.table, o.pk)) return true;
    names[o.table] ??= db.prepare(`PRAGMA table_info("${o.table.replace(/"/g, '""')}")`).all().map(c => c.name);
    return o.values.some((v, i) => {
      const col = names[o.table][i] || '';
      if (!Number.isInteger(v) || !col.endsWith('_id')) return false;
      const to = col === 'category_id' ? (o.table === 'ingredients' ? 'ing_categories' : 'categories') : POINTS[col];
      return to ? has(to, v) : anywhere(v);
    });
  });
}

// On the lounge PC: apply one change made in the twin. All of it, or (if anything it touches changed here since) none of it.
// bases: what earlier changes of each copy left behind, { base: { table: [numbers] } } — kept by the caller between calls.
// replay(path, body): adds it here as the owner, through the lounge's own route.
async function applyHere(db, c, { bases = {}, replay = null } = {}) {
  if (c.app !== APP_VERSION) return { ok: false, code: 'version',
    message_en: `This change was made with crft Play ${c.app}, and this PC has ${APP_VERSION}. Update the lounge PC, then make it again.`,
    message_ar: `التغيير ده اتعمل بنسخة ${c.app} والجهاز ده عليه ${APP_VERSION}. حدّث جهاز المحل واعمله تاني.` };
  const en = c.label_en || 'Change', ar = c.label_ar || 'تغيير', done = { ok: true, message_en: `${en} — done on the lounge PC`, message_ar: `${ar} — اتنفّذ على جهاز المحل` };
  const data = Buffer.from(String(c.data || ''), 'base64'), base = String(c.base || '');
  let ops; try { ops = readChangeset(data); } catch { return { ok: false, code: 'unreadable', message_en: `${en} — could not be read`, message_ar: `${ar} — مش مقروء` }; }
  const made = bases[base] || {};
  // the numbers the twin gave to what it added no longer mean the same thing here
  const leave = () => { for (const o of ops) if (o.op === 'insert' && o.pk !== null) (made[o.table] ??= []).push(o.pk); if (Object.keys(made).length) bases[base] = made; for (const old of Object.keys(bases).slice(0, -6)) delete bases[old]; };
  if (depends(db, ops, made)) {
    leave();
    return { ok: false, code: 'depends', message_en: `${en} — not done: it belongs to something added just before it, which the lounge has under another number. Open it again and make the change on the latest data.`,
      message_ar: `${ar} — متنفّذش: مربوط بحاجة لسه مضافة قبله، والمحل سجّلها برقم تاني. افتحها تاني واعمل التغيير على آخر بيانات.` };
  }
  let ok;
  try { ok = db.applyChangeset(data, { filter: t => !LOCAL_TABLES.has(t), onConflict: () => constants.SQLITE_CHANGESET_ABORT }); } catch { ok = false; }
  if (ok) return done;
  leave();
  if (c.body && replay && replayable('POST', String(c.path || ''))) {
    try { await replay(c.path, JSON.parse(c.body)); return done; }
    catch (e) { const why = String(e.message || e).slice(0, 300); return { ok: false, code: 'refused', message_en: `${en} — refused: ${why}`, message_ar: `${ar} — اترفض: ${why}` }; }
  }
  return { ok: false, code: 'conflict',
    message_en: `${en} — refused: the same thing was changed at the lounge meanwhile. Open it again and make the change on the latest data.`,
    message_ar: `${ar} — اترفض: نفس الحاجة اتغيرت في المحل في الوقت ده. افتحها تاني واعمل التغيير على آخر بيانات.` };
}

module.exports = { twin, applyHere, noInternet, blocked, replayable, readChangeset, label, LOCAL_TABLES, APP_VERSION };
