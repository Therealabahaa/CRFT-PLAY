'use strict';
// ✈️ The Telegram bot's files and changes, as in crft Café's bot:
//   • PDF files: a report (today / yesterday / week / month), a shift, the stock — drawn by Chromium in the desktop app
//     (global.psmPdf in electron/main.js) so the Arabic letters join; an HTML file when run without the desktop app.
//   • Changes typed in the chat ("سعر PS5 - 1 60", "صيانة VIP", "مصروف كهربا 500", "خصم 15"): the bot asks ✅ / ❌ first,
//     then makes the change through crft Play's own API as the owner, so the same checks and the activity log apply.
const { db, money, settings } = require('./db');

const egp = (n) => `${money(n).toLocaleString('en-US')} ج.م`;
const hx = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const norm = (s) => String(s || '').toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
const digits = (s) => String(s || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/٫/g, '.');
const isNum = (t) => /^\d+(\.\d+)?$/.test(t);
const pad = (n) => String(n).padStart(2, '0');
const day = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const hm = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dur = (min) => { min = Math.round(min); const h = Math.floor(min / 60); return h ? `${h} س ${min % 60} د` : `${min} د`; };

/* ---------- PDF files ---------- */
function page(title, sub, body) {
  const shop = settings().shop_name || 'crft Play';
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${hx(title)}</title><style>
    @page { size: A4; margin: 14mm; }
    body { font: 13px/1.5 "Segoe UI", Tahoma, Arial, sans-serif; color: #111; }
    header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #111; padding-bottom: 6px; margin-bottom: 12px; }
    h1 { font-size: 20px; margin: 0; } h2 { font-size: 15px; margin: 18px 0 6px; } .muted { color: #666; }
    .kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .kpi { border: 1px solid #ddd; border-radius: 8px; padding: 8px 10px; } .kpi span { display: block; color: #666; font-size: 12px; } .kpi b { font-size: 16px; }
    table { width: 100%; border-collapse: collapse; } th, td { padding: 5px 8px; border-bottom: 1px solid #e5e5e5; text-align: right; }
    th { background: #f3f3f3; font-size: 12px; } td.n, th.n { text-align: left; direction: ltr; } tfoot td { font-weight: 700; border-top: 2px solid #111; }
    .bad { color: #b00020; } .good { color: #087443; }
  </style></head><body><header><div><h1>${hx(title)}</h1><div class="muted">${hx(sub)}</div></div><b>${hx(shop)}</b></header>${body}
  <p class="muted" style="margin-top:20px;font-size:11px">crft Play · ${hx(day(Date.now()))} ${hm(Date.now())}</p></body></html>`;
}
const table = (head, rows, foot) => `<table><thead><tr>${head.map((h) => `<th${h.n ? ' class="n"' : ''}>${hx(h.t ?? h)}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${head.length}" class="muted">—</td></tr>`}</tbody>${foot ? `<tfoot>${foot}</tfoot>` : ''}</table>`;
const kpi = (label, v, cls = '') => `<div class="kpi"><span>${hx(label)}</span><b class="${cls}">${hx(v)}</b></div>`;

function pdfReport(period) {
  const { buildReport } = require('./routes/reports');
  const [from, to, label] = period;
  const r = buildReport(from, to), k = r.kpis;
  const body = `<div class="kpis">${kpi('الإيراد', egp(k.revenue))}${kpi('البلايستيشن', egp(k.time_revenue))}${kpi('المنتجات', egp(k.items_revenue))}
      ${kpi('المصروفات', egp(k.expenses))}${kpi('الخصومات', egp(k.discounts))}${kpi('صافي الربح', egp(k.net_profit), k.net_profit < 0 ? 'bad' : 'good')}</div>
    <h2>الأجهزة</h2>${table(['الجهاز', { t: 'الجلسات', n: 1 }, { t: 'الوقت', n: 1 }, { t: 'الإيراد', n: 1 }],
      r.consoles.map((c) => `<tr><td>${hx(c.name)}</td><td class="n">${c.sessions}</td><td class="n">${hx(dur(c.minutes))}</td><td class="n">${hx(egp(c.revenue))}</td></tr>`))}
    <h2>المنتجات اللي اتباعت</h2>${table(['المنتج', { t: 'العدد', n: 1 }, { t: 'الإيراد', n: 1 }],
      r.products.map((p) => `<tr><td>${hx(p.name)}</td><td class="n">${p.qty}</td><td class="n">${hx(egp(p.revenue))}</td></tr>`))}
    ${r.expenses.length ? `<h2>المصروفات</h2>${table(['البند', 'ملاحظة', { t: 'المبلغ', n: 1 }], r.expenses.map((e) => `<tr><td>${hx(CAT_AR[e.category] || e.category)}</td><td>${hx(e.note || '')}</td><td class="n">${hx(egp(e.amount))}</td></tr>`))}` : ''}`;
  return { name: `report-${day(from)}${day(from) === day(to) ? '' : '_' + day(to)}.pdf`, html: page(`📊 تقرير ${label}`, day(from) === day(to) ? day(from) : `${day(from)} ← ${day(to)}`, body),
    caption: `📊 تقرير ${label} — الإيراد ${egp(k.revenue)} · صافي الربح ${egp(k.net_profit)}` };
}

function pdfShift(id) {
  const s0 = id ? db.prepare('SELECT * FROM shifts WHERE id = ?').get(id)
    : db.prepare('SELECT * FROM shifts WHERE closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT 1').get() || db.prepare('SELECT * FROM shifts ORDER BY id DESC LIMIT 1').get();
  if (!s0) return null;
  const s = require('./routes/cashier').shiftSummary(s0);
  const diff = (d) => (d == null ? '—' : `${d > 0 ? '+' : ''}${egp(d)}`);
  const body = `<div class="kpis">${kpi('الإيراد', egp(s.revenue))}${kpi('البلايستيشن', egp(s.time_revenue))}${kpi('المنتجات', egp(s.items_revenue))}
      ${kpi('الكاش المتوقع', egp(s.expected_cash))}${kpi('الكاش المعدود', s.counted_cash == null ? '—' : egp(s.counted_cash))}${kpi('الفرق', diff(s.difference), s.difference < 0 ? 'bad' : '')}</div>
    <h2>المحصّل بطريقة الدفع</h2>${table(['الطريقة', { t: 'المبلغ', n: 1 }], Object.entries(s.by_method).map(([m, v]) => `<tr><td>${hx(METHOD_AR[m] || m)}</td><td class="n">${hx(egp(v))}</td></tr>`))}
    <h2>تفاصيل</h2>${table(['', { t: '', n: 1 }], [['الجلسات', s.sessions_count], ['المبيعات', s.sales_count], ['الخصومات', egp(s.discounts)], ['المرتجعات', egp(s.refunds)],
      ['مصروفات من الدرج', egp(s.drawer_expenses)], ['إضافة للدرج', egp(s.moves_in)], ['سحب من الدرج', egp(s.moves_out)], ['فتح الدرج من غير بيع', s.drawer_opens || 0]]
      .map(([a, b]) => `<tr><td>${hx(a)}</td><td class="n">${hx(b)}</td></tr>`))}
    ${s.notes ? `<h2>ملاحظات</h2><p>${hx(s.notes)}</p>` : ''}`;
  return { name: `shift-${s.id}.pdf`, html: page(`💰 وردية #${s.id}`, `${s.user_name} · ${day(s.opened_at)} ${hm(s.opened_at)}${s.closed_at ? ` ← ${hm(s.closed_at)}` : ' (مفتوحة)'}`, body),
    caption: `💰 وردية #${s.id} — ${s.user_name} — الإيراد ${egp(s.revenue)}` };
}

function pdfStock() {
  const stock = require('./stock');
  const all = stock.listItems();
  const value = all.reduce((t, i) => t + i.value, 0);
  const rows = all.map((i) => `<tr><td>${hx(i.name)}${i.level !== 'ok' ? (i.on_hand <= 0 ? ' 🚫' : ' ⚠️') : ''}</td><td class="n">${hx(stock.fmtQty(i.on_hand, i.unit))}</td><td class="n">${hx(egp(i.value))}</td></tr>`);
  return { name: `stock-${day(Date.now())}.pdf`, html: page('📦 المخزون', day(Date.now()), table(['الصنف', { t: 'الكمية', n: 1 }, { t: 'القيمة (بالتكلفة)', n: 1 }], rows,
    `<tr><td>الإجمالي</td><td></td><td class="n">${hx(egp(value))}</td></tr>`)), caption: `📦 المخزون — القيمة ${egp(value)}` };
}

// "تقرير pdf", "تقرير اسبوع pdf", "وردية pdf", "وردية 12 pdf", "مخزون pdf" → the file; null when it isn't a file request
function fileFor(w, period) {
  if (!/(pdf|بي ?دي ?اف|ملف)/.test(w)) return null;
  if (/(مخزن|مخزون|stock)/.test(w)) return pdfStock();
  if (/(وردي|shift)/.test(w)) { const n = (digits(w).match(/\d+/) || [])[0]; return pdfShift(n ? Number(n) : null) || 'مفيش وردية بالرقم ده.'; }
  if (/(تقرير|report)/.test(w)) return pdfReport(period(w));
  return 'قولي عايز ملف إيه: تقرير pdf (أو تقرير اسبوع pdf / تقرير شهر pdf) · وردية pdf · مخزون pdf';
}
async function render(file) {
  if (global.psmPdf) { try { return { buf: await global.psmPdf(file.html), name: file.name, type: 'application/pdf' }; } catch (e) { console.error('PDF:', e); } }
  return { buf: Buffer.from(file.html, 'utf8'), name: file.name.replace(/\.pdf$/, '.html'), type: 'text/html' };
}

/* ---------- changes from the chat ---------- */
const METHOD_AR = { cash: 'كاش', card: 'فيزا', online: 'أونلاين', wallet: 'محفظة', instapay: 'إنستاباي' };
const CAT_AR = { rent: 'إيجار', electricity: 'كهرباء', internet: 'إنترنت', maintenance: 'صيانة', controllers: 'دراعات', salaries: 'مرتبات', stock: 'بضاعة', other: 'أخرى' };
const CAT_WORDS = [[/^(ايجار|rent)/, 'rent'], [/^(كهربا|كهرباء|كهربه|electric)/, 'electricity'], [/^(نت|انترنت|internet|wifi)/, 'internet'],
  [/^(صيانه|تصليح|maint)/, 'maintenance'], [/^(دراع|دراعات|ذراع|controller)/, 'controllers'], [/^(مرتب|مرتبات|رواتب|salar)/, 'salaries'], [/^(بضاعه|stock)/, 'stock']];

let port = 0;
const setPort = (p) => { port = p; };
// one request to crft Play's own API as the owner (a short-lived sign-in, removed straight after)
async function run(method, path, body) {
  const { createToken } = require('./auth');
  const owner = db.prepare("SELECT id FROM users WHERE role = 'owner' AND active = 1 ORDER BY id LIMIT 1").get();
  if (!owner || !port) throw new Error('crft Play is not ready yet — try again in a minute.');
  const token = createToken(owner.id);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error === 'must_change_password' ? 'غيّر كلمة المرور الافتراضية في crft Play الأول.' : (j.message || j.error || `HTTP ${r.status}`));
    return j;
  } finally { db.prepare('DELETE FROM auth_tokens WHERE token = ?').run(token); }
}

function find(rows, name, what) {
  const n = norm(digits(name));
  if (!n) return { err: `اكتب اسم ال${what}.` };
  const exact = rows.filter((r) => norm(r.name) === n);
  if (exact.length === 1) return { row: exact[0] };
  const part = rows.filter((r) => norm(r.name).includes(n));
  if (part.length === 1) return { row: part[0] };
  if (!part.length) return { err: `مفيش ${what} اسمه "${name}".` };
  return { err: `فيه أكتر من ${what} بالاسم ده: ${part.slice(0, 6).map((r) => r.name).join('، ')} — اكتب الاسم كامل.` };
}
const splitPrice = (rest, names) => { // the price is the LAST number, unless the whole text is a name ("PS5 - 1")
  const toks = digits(rest).split(/\s+/).filter(Boolean);
  if (toks.length > 1 && isNum(toks.at(-1)) && !names.some((x) => norm(x) === norm(toks.join(' ')))) return { name: toks.slice(0, -1).join(' '), value: Number(toks.at(-1)) };
  return { name: toks.join(' '), value: null };
};

// → null (not a change), a text answer, or { ask, run } / { ask, choices: [[key, label]], run(key) }
function change(text) {
  const raw = String(text).trim(), w = norm(raw);
  const cmd = w.split(' ')[0], rest = raw.replace(/^\/?\S+\s*/, '');
  if (/^(سعر|price)$/.test(cmd)) {
    const rooms = db.prepare('SELECT * FROM consoles WHERE deleted = 0').all();
    const products = db.prepare('SELECT id, name, sell_price FROM products WHERE active = 1').all();
    const all = [...rooms.map((r) => ({ ...r, isRoom: true })), ...products];
    const a = splitPrice(rest, all.map((x) => x.name));
    const f = find(all, a.name, 'جهاز أو منتج');
    if (f.err) return f.err;
    const it = f.row, now = it.isRoom ? it.rate_single : it.sell_price;
    if (a.value == null) return `💰 سعر ${it.name}: ${egp(now)}${it.isRoom ? ' في الساعة' : ''}\nعلشان تغيّره اكتب: سعر ${it.name} ${Math.round(now) || 50}`;
    const p = money(a.value);
    if (!(p >= 0 && p <= 1e6)) return 'اكتب سعر صحيح.';
    if (p === money(now)) return `سعر ${it.name} أصلًا ${egp(p)}.`;
    return { ask: `💰 تغيير سعر ${it.name}${it.isRoom ? ' (في الساعة)' : ''}\nمن ${egp(now)} إلى ${egp(p)}`,
      run: async () => {
        if (it.isRoom) await run('POST', '/consoles', { ...it, rate_single: p });
        else await run('POST', `/stock/products/${it.id}/price`, { price: p });
        return `✅ سعر ${it.name} بقى ${egp(p)}${it.isRoom ? ' في الساعة — للجلسات الجاية' : ''}.`;
      } };
  }
  if (/^(صيانه|عطلان|وقف|اوقف)$/.test(cmd) || /^(شغل|رجع|تشغيل)$/.test(cmd)) {
    const on = /^(شغل|رجع|تشغيل)$/.test(cmd);
    const f = find(db.prepare('SELECT * FROM consoles WHERE deleted = 0').all(), rest, 'جهاز');
    if (f.err) return f.err;
    const c = f.row;
    if ((c.status === 'active') === on) return on ? `${c.name} شغال أصلًا.` : `${c.name} في الصيانة أصلًا.`;
    if (!on && db.prepare("SELECT 1 FROM sessions WHERE console_id = ? AND status = 'active'").get(c.id)) return `${c.name} عليه جلسة دلوقتي — اقفلها الأول.`;
    return { ask: on ? `▶️ رجوع ${c.name} للشغل (الكاشير هيقدر يبدأ عليه جلسات)` : `🔧 ${c.name} يدخل الصيانة (مش هيظهر للكاشير لحد ما تكتب: شغل ${c.name})`,
      run: async () => { await run('POST', '/consoles', { ...c, status: on ? 'active' : 'maintenance' }); return on ? `✅ ${c.name} رجع للشغل.` : `✅ ${c.name} دخل الصيانة.`; } };
  }
  if (/^(مصروف|expense)$/.test(cmd)) {
    const toks = digits(rest).split(/\s+/).filter(Boolean);
    const i = toks.findIndex(isNum);
    if (i < 0) return 'اكتب المصروف والمبلغ، مثلًا: مصروف كهربا 500';
    const amount = money(Number(toks[i]));
    if (!(amount > 0)) return 'اكتب مبلغ صحيح.';
    const words = toks.filter((_, j) => j !== i);
    const cat = (CAT_WORDS.find(([re]) => re.test(norm(words[0] || ''))) || [null, 'other'])[1];
    const note = (cat === 'other' ? words : words.slice(1)).join(' ').slice(0, 200);
    const open = db.prepare('SELECT id FROM shifts WHERE closed_at IS NULL LIMIT 1').get();
    return { ask: `🧾 مصروف ${CAT_AR[cat]} — ${egp(amount)}${note ? `\n${note}` : ''}\nاتدفع منين؟`,
      choices: [...(open ? [['drawer', '💵 من درج الوردية']] : []), ['owner', '👑 من برّه الدرج']],
      run: async (key) => {
        await run('POST', '/expenses', { category: cat, amount, note, from_drawer: key === 'drawer' });
        return `✅ اتسجّل مصروف ${CAT_AR[cat]} ${egp(amount)}${key === 'drawer' ? ' من درج الوردية' : ''}.`;
      } };
  }
  if (/^(خصم|discount)$/.test(cmd)) {
    const n = Number(digits(rest).match(/\d+(\.\d+)?/)?.[0]);
    const cur = settings().max_discount_pct;
    if (!rest.trim()) return `🏷 أقصى خصم للكاشير دلوقتي: ${cur}٪\nعلشان تغيّره اكتب: خصم 15`;
    if (!(n >= 0 && n <= 100)) return 'اكتب نسبة من 0 لـ 100.';
    return { ask: `🏷 أقصى خصم للكاشير من ${cur}٪ إلى ${n}٪`, run: async () => { await run('PUT', '/settings', { max_discount_pct: String(n) }); return `✅ أقصى خصم للكاشير بقى ${n}٪.`; } };
  }
  return null;
}

const EDIT_HELP = '✏️ تعديلات من هنا (هسألك تأكيد قبل أي حاجة):\n'
  + '• سعر PS5 - 1 60 — سعر الساعة لجهاز (سعر PS5 - 1 — يقولك السعر الحالي)\n'
  + '• سعر بيبسي 20 — سعر منتج\n'
  + '• صيانة VIP — الجهاز يدخل الصيانة · شغل VIP — يرجع للشغل\n'
  + '• مصروف كهربا 500 — مصروف جديد (هسألك اتدفع من الدرج ولا من برّه)\n'
  + '• خصم 15 — أقصى خصم للكاشير ٪';

module.exports = { fileFor, render, change, setPort, EDIT_HELP, pdfReport, pdfShift, pdfStock };
