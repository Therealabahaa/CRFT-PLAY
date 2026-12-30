'use strict';
// ✈️ crft Play's Telegram bot and the owners' alerts: sending alerts (waNotify), stock alerts, the bot's answers, PDFs, changes confirmed with ✅,
// the button menus, and the Telegram settings requests. Moved out of server.js as is (the names still say "wa" from when these were WhatsApp alerts).
// server.js calls this once at start-up, handing over the shared pieces it needs, and gets back the four things the rest of crft Play uses.
// The Arabic formatting helpers (arMoney, waWhen, arQ…) and reading the bot's settings (waConfig) stay in server.js — the whole app uses them.

module.exports = function telegramBot({ playing, playtime, expenseBook, reporting, arabicCurrency, currencyDigits, db, route, routes, getSettings, HttpError, str, roundMoney, q4, logError, currentShift, ing, shiftSummary, reportTotals, todayMinutes, inDays, utcMs, REMAKE_REASONS, waConfig, waReady, arMoney, waWhen, arQ, AR_UNIT, AR_WASTE, AR_REMAKE, AR_EXPENSE, AR_METHOD, away }) {
async function waSend(cfg, text) {
  if (!waReady(cfg)) throw new Error('Telegram bot token and chat id are not set');
  const send = chat => fetch(`https://api.telegram.org/bot${cfg.telegram_token}/sendMessage`, { method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text }) });
  let r = await send(cfg.telegram_chat), j = await r.json().catch(() => ({}));
  if (!j.ok && j.parameters?.migrate_to_chat_id) { // the group became a supergroup (new id): follow it and send again
    tgFollowChat(j.parameters.migrate_to_chat_id); r = await send(j.parameters.migrate_to_chat_id); j = await r.json().catch(() => ({}));
  }
  if (!r.ok || !j.ok) throw new Error(j.description || 'Telegram error ' + r.status);
}
// sends the message and records the result (Settings shows the last ones)
async function waDeliver(cfg, text, kind) {
  const log = db.prepare('INSERT INTO notifications(kind, recipient, text, ok, error) VALUES (?,?,?,?,?)');
  let result;
  try { await waSend(cfg, text); result = { owner: 'Telegram', ok: true }; log.run(kind, 'Telegram', text, 1, null); }
  catch (e) { const msg = String(e.message || e); result = { owner: 'Telegram', ok: false, error: msg }; log.run(kind, 'Telegram', text, 0, msg); logError('Telegram send failed:', msg); }
  await new Promise(r => setTimeout(r, 1000)); // a gentle pace when several alerts come at once
  try { db.prepare('DELETE FROM notifications WHERE id <= (SELECT MAX(id) FROM notifications) - 60').run(); } catch { /* keep going */ }
  return [result];
}
let waChain = Promise.resolve();
const waLastSent = new Map();
var waMute = false; // true while the Telegram bot makes a change: it answers in the chat itself, so the usual alert would only repeat it
// what a stock item is bought in (saved in English by default: Pack, Bag…), said in Arabic; the shop's own words stay as typed
const PU_AR = { Bag: 'كيس', Box: 'علبة', Carton: 'كرتونة', Bottle: 'زجاجة', Can: 'كانز', Pack: 'باكو', Tray: 'صينية', Sack: 'شوال', Jar: 'مرطبان', Piece: 'قطعة' };
const puAr = s => (s && PU_AR[s]) || s;

function waNotify(kind, text, minGapMs = 0, key = '') { // kind: 'low_stock' | 'important' | 'discounts' | 'price_up'
  if (waMute && kind === 'important') return;
  try {
    const cfg = waConfig();
    if (!waReady(cfg) || !cfg[kind]) return;
    if (minGapMs) { const k = key || text, last = waLastSent.get(k) || 0; if (Date.now() - last < minGapMs) return; waLastSent.set(k, Date.now()); }
    waChain = waChain.then(() => waDeliver(cfg, '🎮 ' + (getSettings().cafe_name || 'crft Play') + '\n' + text, kind)).catch(e => logError('alert queue', e));
  } catch (e) { logError('waNotify', e); }
}
// for a message that must not be lost (the daily summary): true once Telegram has taken it, so the caller can try again later
async function waSendSure(kind, text) {
  let sent = false;
  waChain = waChain.then(async () => {
    const cfg = waConfig();
    if (!waReady(cfg) || !cfg[kind]) return;
    const full = '🎮 ' + (getSettings().cafe_name || 'crft Play') + '\n' + text;
    await waSend(cfg, full);
    sent = true;
    db.prepare('INSERT INTO notifications(kind, recipient, text, ok, error) VALUES (?,?,?,1,NULL)').run(kind, 'Telegram', full);
  }).catch(e => logError('Telegram send failed:', e.message || e));
  await waChain;
  return sent;
}
// Stock alerts: announce each drop once (ok → low → out) and stay quiet until the item is restocked and drops again.
const stockPending = new Set();
function stockAlert(id) {
  const g = db.prepare(`SELECT name, stock, min_stock, active, alert_state, kur_stocked(key_item, is_prepared, on_demand, product_id) AS stocked FROM ingredients WHERE id = ?`).get(id);
  if (!g || !g.active || !g.stocked) return; // 📦 not tracked (Inventory → What to track): no alerts
  const now = g.stock <= 0 ? 'out' : g.min_stock > 0 && g.stock <= g.min_stock ? 'low' : '';
  if (now === g.alert_state) return;
  db.prepare('UPDATE ingredients SET alert_state = ? WHERE id = ?').run(now, id);
  const rank = { '': 0, low: 1, out: 2 };
  if (rank[now] <= rank[g.alert_state]) return;
  stockPending.add(id);
  if (stockPending.size === 1) setTimeout(flushStockAlerts, 2000).unref(); // wait until the sale has been saved, then send one message for everything that ran short
}
function flushStockAlerts() {
  const ids = [...stockPending]; stockPending.clear();
  const lines = [];
  for (const id of ids) { // re-check: a rolled-back sale must not leave an alert behind
    const g = db.prepare('SELECT name, unit, stock, min_stock, alert_state FROM ingredients WHERE id = ?').get(id);
    if (!g || !g.alert_state) continue;
    lines.push(g.alert_state === 'out' ? `🚫 ${g.name} — خلص من المخزون` : `⚠️ ${g.name} — قرب يخلص: باقي ${arQ(g.stock, g.unit)} (التنبيه عند ${arQ(g.min_stock, g.unit)})`);
  }
  if (lines.length) waNotify('low_stock', 'تنبيه مخزون:\n' + lines.join('\n'));
}
const waPublic = cfg => ({ telegram_token_set: !!cfg.telegram_token, telegram_chat: cfg.telegram_chat, low_stock: !!cfg.low_stock, important: !!cfg.important, discounts: !!cfg.discounts, daily: !!cfg.daily,
  commands: cfg.commands !== false, changes: cfg.changes !== false, shift_pdf: cfg.shift_pdf !== false, price_up: cfg.price_up !== false });
route('GET', '/api/whatsapp', [], () => ({ ...waPublic(waConfig()), recent: db.prepare('SELECT created_at, kind, recipient, text, ok, error FROM notifications ORDER BY id DESC LIMIT 12').all() }));
route('PUT', '/api/whatsapp', [], ({ body }) => {
  const old = waConfig(), flag = (k, was) => body[k] === undefined ? was !== false : body[k] !== false;
  const cfg = { provider: 'telegram', telegram_token: str(body.telegram_token, 120) || old.telegram_token, telegram_chat: str(body.telegram_chat, 40).replace(/[^\d-]/g, ''),
    low_stock: flag('low_stock', old.low_stock), important: flag('important', old.important), discounts: flag('discounts', old.discounts), daily: flag('daily', old.daily), commands: flag('commands', old.commands), changes: flag('changes', old.changes), shift_pdf: flag('shift_pdf', old.shift_pdf), price_up: flag('price_up', old.price_up) };
  db.prepare(`INSERT INTO settings(key, value) VALUES ('wa_config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(cfg));
  return waPublic(cfg);
});
/* ---------- the owner asks the Telegram bot ----------
   With alerts going to Telegram, the owner can also ASK the bot from their phone: "مخزون" (what is low / out), "وردية" (the last shift's money and the
   one open now), "تقرير" (today's report; "تقرير امبارح / اسبوع / شهر"). It only answers the owner's own chat (the one set up in Settings).
   The owner can also make small CHANGES (a price, an item sold out / back, a delivery, a stock number typed wrong, an expense, the cashier's
   discount limit). Each one is first repeated back with ✅ / ❌ buttons and only done on ✅, through the same code the crft Play screens use (same checks,
   same stock history), recorded under the confirming person's Telegram name + "(تليجرام)". The chat can be the owner's private chat or the owners'
   GROUP: in a group anyone there may ask, but only the group's admins may change, and only whoever asked can press ✅. Changes can be switched off
   in Settings. Answers are in Arabic, like the alerts. It works while crft Play is open (it asks Telegram for new messages every few seconds); messages
   sent while crft Play was closed are skipped when it starts, so old questions never get a late answer. */
const tgApi = (cfg, method, body, ms = 15000) => fetch(`https://api.telegram.org/bot${cfg.telegram_token}/${method}`, { method: 'POST', signal: AbortSignal.timeout(ms), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json());
async function tgReply(cfg, text, markup) { // Telegram allows 4096 characters per message: long answers go in parts, split at line ends
  const parts = []; let cur = '';
  for (const line of text.split('\n')) { if ((cur + '\n' + line).length > 3800) { parts.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line; }
  if (cur) parts.push(cur);
  for (let i = 0; i < parts.length; i++) await tgApi(cfg, 'sendMessage', { chat_id: cfg.telegram_chat, text: parts[i], ...(markup && i === parts.length - 1 ? { reply_markup: markup } : {}) });
}
const TG_HELP = '⌨️ الأوامر اللي ممكن تكتبها بدل الزراير:\n• الأوض — مين بيلعب دلوقتي وحسابه كام\n• مخزون — ملف PDF باللي خلص واللي قرب يخلص\n• مخزون كله — ملف PDF بكل الأصناف والكميات\n• وردية — فلوس آخر وردية والوردية المفتوحة\n• تقرير — تقرير النهارده\n• تقرير امبارح / تقرير اسبوع / تقرير شهر\n• حضور — مين موجود وساعات النهارده\n• وصفة لاتيه — وصفة صنف وتكلفته\n• وصفات — ملف PDF بكل الوصفات\n• مساعدة — الرسالة دي' +
  '\n\n📄 ملفات PDF:\n• مخزون pdf — كل المخزون بالكميات والقيمة\n• وردية pdf — آخر وردية بالتفصيل (وردية 12 pdf لوردية معيّنة)\n• تقرير pdf — تقرير النهارده (تقرير اسبوع pdf / تقرير شهر pdf)' +
  '\n\n✏️ تعديلات (هسألك تأكيد قبل أي حاجة):\n• سعر لاتيه 95 — يغيّر السعر (سعر لاتيه — يقولك السعر الحالي)\n• خلص موهيتو — يوقف الصنف من المنيو\n• رجع موهيتو — يرجّعه' +
  '\n• استلام لبن 2 — استلام بضاعة (بوحدة الشراء: كرتونة، شكارة…) أو استلام سكر 5 كيلو 150 (الكمية والوحدة والمبلغ المدفوع). هسألك اتدفع منين: فلوس المالك، درج الوردية، بنك — أو آجل لو كتبت المورد: استلام لبن 2 300 من ناطور\n• وصفة لاتيه لبن 250 — يغيّر كمية مكوّن في الوصفة (أو يضيفه، و0 يشيله) — للمبيعات الجاية بس\n• تصحيح لبن 12 لتر — الرقم كان مكتوب غلط (مش عجز ولا زيادة)' +
  '\n• مصروف كهربا 500 — مصروف جديد (هسألك اتدفع منين)\n• خصم 15 — أقصى خصم للكاشير ٪';
// 🔢 a stock count that goes into the profit is part of the cost of goods: how much of it
const countNote = c => c.variance ? ` (منها ${c.variance < 0 ? 'عجز' : 'زيادة'} الجرد ${arMoney(Math.abs(c.variance))})` : '';
function tgShift() {
  const fmtShift = (s, title) => {
    const t = s.totals, closed = !!s.closed_at;
    const count = (label, exp, got, d) => got === null || got === undefined ? `${label}: المتوقع ${arMoney(exp)} — لم يتم العد` : `${label}: المتوقع ${arMoney(exp)}، المعدود ${arMoney(got)} — ${!d ? 'مظبوط ✓' : (d < 0 ? 'عجز ' : 'زيادة ') + arMoney(Math.abs(d))}`;
    return `${title} #${s.id} — ${s.name_ar || s.user_name}\n${waWhen(new Date(utcMs(s.opened_at)))} ← ${closed ? waWhen(new Date(utcMs(s.closed_at))) : 'لسه مفتوحة'}\n` +
      `المبيعات: ${arMoney(t.revenue)} (${t.orders} طلب)\nصافي المبيعات: ${arMoney(t.sales)}\nتكلفة البضاعة: ${arMoney(t.cogs)}${countNote(t)}\nإجمالي الربح: ${arMoney(t.gross)}${t.missing_costs ? ' (تكلفة بعض الأصناف غير مسجلة)' : ''}\n• كاش: ${arMoney(t.cash)}\n• فيزا: ${arMoney(t.card)}\n• التحويلات والمحافظ: ${arMoney(t.other)}` +
      (s.needs_tenders ? '\nلم تتوزع بعد: '+arMoney(t.deferred) : s.tenders.length ? '\n'+s.tenders.map(m=>(m.method==='cash'?'كاش':getSettings().payment_methods.find(x=>x.id===m.method)?.name || m.method)+' '+arMoney(m.amount)).join(' · ')+'\nفرق المدفوعات: '+arMoney(s.payment_difference) : '') +
      (t.refunds ? `\nمرتجعات: ${t.refunds} (${arMoney(t.refunds_amount)})` : '') + (s.cash_out ? `\nكاش اتسحب من الدرج: ${arMoney(s.cash_out)}` : '') + (s.cash_in ? `\nكاش اتحط في الدرج: ${arMoney(s.cash_in)}` : '') +
      (s.opening_cash ? `\nكاش البداية: ${arMoney(s.opening_cash)}` : '') + '\n' + (closed ? `${count('الدرج', s.expected_cash, s.counted_cash, s.difference)}\n${s.expected_card !== null && s.expected_card !== undefined ? `${count('الفيزا', s.expected_card, s.counted_card, s.card_difference)}\n${count('الأونلاين', s.expected_other, s.counted_other, s.other_difference)}` : count('البطاقات والتحويلات', s.expected_online ?? s.expected_online_now, s.counted_online, s.online_difference)}` : `المفروض في الدرج دلوقتي: ${arMoney(s.expected_now)}`);
  };
  const last = db.prepare('SELECT id FROM shifts WHERE closed_at IS NOT NULL ORDER BY closed_at DESC, id DESC LIMIT 1').get(), open = currentShift();
  const parts = [];
  if (last) parts.push(fmtShift(shiftSummary(last.id, true), '🧾 آخر وردية'));
  if (open) parts.push(fmtShift(shiftSummary(open.id, true), '▶️ الوردية المفتوحة'));
  return parts.length ? parts.join('\n\n') : 'مفيش ورديات لسه.';
}
// a length of time the way the owners read it: "2 س 15 د"
const mins = m => (m >= 60 ? `${Math.floor(m / 60)} س ${Math.floor(m % 60)} د` : `${Math.floor(m)} د`);
// 🎮 "الأوض": who is playing right now, how long, and how much is on the clock
function tgRooms() {
  const p = playing();
  return `🎮 الأوض — ${waWhen()}\n\n` + (p.live.length ? p.live.map(r => `• ${r.name}${r.status === 'paused' ? ' (متوقفة)' : ''} — ${mins(r.minutes)} · ${arMoney(r.amount)}${r.owed ? ` + مشروبات ${arMoney(r.owed)}` : ''}${r.left === null || r.left === undefined ? '' : r.left > 0 ? ` · باقي ${mins(r.left)}` : ' · ⏰ الوقت خلص'}`).join('\n') : 'مفيش حد بيلعب دلوقتي.') +
    `\n\nشغالة ${p.live.length} من ${p.rooms} · فاضية ${p.free}`;
}
function tgAttendance() {
  const here = db.prepare('SELECT a.clock_in, u.name FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.clock_out IS NULL ORDER BY a.clock_in').all();
  const today = db.prepare(`SELECT DISTINCT u.id, u.name FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.clock_out IS NULL OR a.clock_out >= kur_day_start(?) ORDER BY u.name`).all(new Date().toLocaleDateString('sv'));
  const t = d => new Date(utcMs(d)).toLocaleTimeString('ar-u-nu-latn', { hour: '2-digit', minute: '2-digit', hour12: true });
  return `⏰ الحضور — ${waWhen()}\n\n${here.length ? `موجود دلوقتي (${here.length}):\n${here.map(h => `• ${h.name} — من ${t(h.clock_in)}`).join('\n')}` : 'مفيش حد مسجل حضور دلوقتي.'}` +
    (today.length ? `\n\nساعات النهارده:\n${today.map(u => `• ${u.name}: ${mins(todayMinutes(u.id))}`).join('\n')}` : '');
}
function tgPeriod(word) { // "امبارح / اسبوع / شهر" → [from, to, label]; today otherwise
  const t = new Date().toLocaleDateString('sv'), d = new Date(), back = n => { const x = new Date(); x.setDate(x.getDate() - n); return x.toLocaleDateString('sv'); };
  return /امبارح|إمبارح|أمس|yesterday/i.test(word) ? [back(1), back(1), 'امبارح'] : /اسبوع|أسبوع|week/i.test(word) ? [back(6), t, 'آخر ٧ أيام']
    : /شهر|month/i.test(word) ? [new Date(d.getFullYear(), d.getMonth(), 1).toLocaleDateString('sv'), t, 'الشهر ده'] : [t, t, 'النهارده'];
}
function tgReport(word) {
  const [from, to, label] = tgPeriod(word);
  const c = reportTotals(from, to), play = playtime.totals(from, to);
  const sales=reporting.paid(from,to);
  const top=sales.products.slice(0,5).map(p=>({name:p.name,q:p.qty,s:p.sales}));
  return `📊 تقرير ${label}${from === to ? '' : ` (${from} ← ${to})`}\n\nالإيراد: ${arMoney(c.sales)}\n🎮 وقت اللعب: ${arMoney(play.revenue)} — ${mins(play.minutes)} · ${play.sessions} مرة${play.owed ? ` (لسه مدفعش ${arMoney(play.owed)})` : ''}\n🥤 المشروبات والسناكس: ${arMoney(play.drinks)}${play.cancelled ? `\n❌ وقت اتلغى: ${play.cancelled}` : ''}\nتكلفة البضاعة: ${arMoney(c.cogs)}${countNote(c)}` +
    `\nالمكسب الإجمالي: ${arMoney(c.gross)}${c.missing_costs ? ' (تكلفة بعض الأصناف غير مسجلة)' : ''}\nالمصاريف: ${arMoney(c.op_expenses)} · السحب اليدوي: ${arMoney(c.manual_cash_out)}\nإجمالي السحب من الدرج: ${arMoney(c.cash_out)} (يدوي ومصروفات ومشتريات ومرتجعات)\nإجمالي المصاريف والسحب اليدوي: ${arMoney(c.total_expenses)} · الهدر: ${arMoney(c.waste)}` +
    (c.payment_fees ? `\nرسوم الدفع: ${arMoney(c.payment_fees)}` : '') +
    (c.staff_drinks ? `\nمشروبات مجانية للموظفين ${c.staff_drinks} · التكلفة ${arMoney(c.staff_drink_cost)}` : '') +
    `\n${c.net < 0 ? '🔻' : '✅'} صافي الربح: ${arMoney(c.net)}` + (c.discounts ? `\nخصومات: ${arMoney(c.discounts)}` : '') + (c.refunds ? `\nمرتجعات: ${c.refunds} (${arMoney(c.refunds_amount)})` : '') +
    (c.manual_saving ? '\nخصومات يدوية '+arMoney(c.manual_saving) : '') +
    (c.points_saving ? '\nخصم النقاط '+arMoney(c.points_saving) : '') +
    (c.offer_saving ? '\nعروض المنيو '+arMoney(c.offer_saving)+' · '+c.offer_orders+' طلب' : '') +
    sales.offers.map(v=>'\n• '+v.name+' · '+v.orders+' طلب · خصم '+arMoney(v.saving)+' · صافي الأصناف '+arMoney(v.sales)).join('') +
    (top.length ? `\n\n🏆 المشروبات والسناكس الأكثر مبيعًا:\n${top.map((p, i) => `${i + 1}. ${p.name} — ${p.q} (${arMoney(p.s)})`).join('\n')}` : '\n\nمفيش مشروبات أو سناكس اتباعت في الفترة دي.');
}
// --- PDF files for Telegram: the full stock, a shift, a report ---
// Built as an Arabic (right-to-left) page and turned into a PDF by the crft Play app itself (global.kurPdf, set in main.js — Chromium, so Arabic letters
// join properly). Without the app (server.js run on its own) the same page is sent as an .html file, which opens in any phone browser.
const hx = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const reportAmount = n => roundMoney(n).toLocaleString('en-US', { minimumFractionDigits: currencyDigits(), maximumFractionDigits: currencyDigits() });
function pdfPage(title, sub, body) {
  const cafe = getSettings().cafe_name || 'crft Play';
  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${hx(title)}</title><style>
    @page { size: A4; margin: 14mm 12mm; }
    body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #1d1d1d; font-size: 11.5px; margin: 0; }
    header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #4a1c14; padding-bottom: 8px; margin-bottom: 12px; }
    h1 { font-size: 20px; margin: 0; color: #4a1c14; } .sub { color: #555; margin-top: 3px; } .cafe { font-weight: 700; color: #4a1c14; text-align: left; }
    h2 { font-size: 14px; margin: 16px 0 6px; color: #4a1c14; }
    table { width: 100%; border-collapse: collapse; } th, td { padding: 4px 6px; border-bottom: 1px solid #e3ddd5; text-align: right; vertical-align: top; }
    th { background: #f3ece3; font-weight: 700; } tr { break-inside: avoid; } td.n, th.n { text-align: left; direction: ltr; font-variant-numeric: tabular-nums; white-space: nowrap; } td.q { text-align: left; white-space: nowrap; font-variant-numeric: tabular-nums; }
    tfoot td { font-weight: 700; border-top: 2px solid #4a1c14; background: #faf6f1; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; } .kpi { border: 1px solid #e3ddd5; border-radius: 6px; padding: 6px 8px; }
    .kpi b { display: block; font-size: 15px; direction: ltr; text-align: right; } .kpi span { color: #666; font-size: 10.5px; }
    .bad { color: #b3261e; font-weight: 700; } .warn { color: #a15c00; font-weight: 700; } .ok { color: #2e7d32; } .muted { color: #777; }
    .cat td { background: #f8f3ec; font-weight: 700; color: #4a1c14; }
    footer { margin-top: 14px; color: #888; font-size: 10px; text-align: center; }
  </style></head><body><header><div><h1>${hx(title)}</h1><div class="sub">${hx(sub)}</div></div><div class="cafe">🎮 ${hx(cafe)}<div class="muted" style="font-weight:400">اتعمل ${hx(waWhen())}</div></div></header>
  ${body}<footer>اتعمل بواسطة crft Play</footer></body></html>`;
}
const pTable = (head, rows, foot) => `<table><thead><tr>${head.map(h => `<th${h.n ? ' class="n"' : ''}>${hx(h.t ?? h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody>${foot ? `<tfoot>${foot}</tfoot>` : ''}</table>`;
const kpi = (label, v, cls = '') => `<div class="kpi"><span>${hx(label)}</span><b class="${cls}">${hx(v)}</b></div>`;
function pdfStock(lowOnly = false) {
  let items = db.prepare(`SELECT g.*, COALESCE(c.name, '') AS cat FROM ingredients g LEFT JOIN ing_categories c ON c.id = g.category_id WHERE g.active = 1 AND kur_stocked(g.key_item, g.is_prepared, g.on_demand, g.product_id) ORDER BY (c.name IS NULL), c.name COLLATE NOCASE, g.name COLLATE NOCASE`).all();
  if (lowOnly) { // "مخزون": only what is out or running low
    items = items.filter(g => g.stock <= 0 || (g.min_stock > 0 && g.stock <= g.min_stock));
    if (!items.length) return null;
  }
  const value = g => Math.max(0, g.stock) * g.cost, total = roundMoney(items.reduce((a, g) => a + value(g), 0));
  const out = items.filter(g => g.stock <= 0).length, low = items.filter(g => g.stock > 0 && g.min_stock > 0 && g.stock <= g.min_stock).length;
  const rows = []; let cat = null;
  for (const g of items) {
    if (g.cat !== cat) { cat = g.cat; const sub = items.filter(x => x.cat === cat); rows.push(`<tr class="cat"><td colspan="5">${hx(cat || 'بدون مجموعة')} (${sub.length})</td><td class="n">${reportAmount(sub.reduce((a, x) => a + value(x), 0))}</td></tr>`); }
    const st = g.stock <= 0 ? '<span class="bad">خلص</span>' : g.min_stock > 0 && g.stock <= g.min_stock ? '<span class="warn">قرب يخلص</span>' : '<span class="ok">تمام</span>';
    rows.push(`<tr><td>${hx(g.name)}</td><td>${st}</td><td class="q">${hx(arQ(g.stock, g.unit))}</td><td class="q">${g.min_stock > 0 ? hx(arQ(g.min_stock, g.unit)) : '—'}</td><td class="q">${reportAmount(g.cost * (g.unit === 'g' || g.unit === 'ml' ? 1000 : 1))}${g.unit === 'g' ? ' / كجم' : g.unit === 'ml' ? ' / لتر' : ''}</td><td class="n">${reportAmount(value(g))}</td></tr>`);
  }
  const body = `<div class="kpis">${kpi('عدد الأصناف', items.length)}${kpi('قيمة المخزون (' + arabicCurrency() + ')', reportAmount(total))}${kpi('خلص', out, out ? 'bad' : '')}${kpi('قرب يخلص', low, low ? 'warn' : '')}</div>
    <h2>كل المخزون</h2>${pTable(['الصنف', 'الحالة', { t: 'الكمية', n: 1 }, { t: 'التنبيه عند', n: 1 }, { t: 'التكلفة', n: 1 }, { t: 'القيمة (' + arabicCurrency() + ')', n: 1 }], rows, `<tr><td colspan="5">الإجمالي</td><td class="n">${reportAmount(total)}</td></tr>`)}`;
  if (lowOnly) return { name: `stock-low-${new Date().toLocaleDateString('sv')}.pdf`, html: pdfPage('⚠️ اللي خلص واللي قرب يخلص', waWhen(), body.replace('<h2>كل المخزون</h2>', '<h2>محتاج يتطلب</h2>')),
    caption: `⚠️ المخزون — ${out ? `🚫 ${out} خلص` : ''}${out && low ? ' · ' : ''}${low ? `⚠️ ${low} قرب يخلص` : ''}\nدوس 📄 ملفات PDF ← المخزون كله علشان كل الأصناف` };
  return { name: `stock-${new Date().toLocaleDateString('sv')}.pdf`, html: pdfPage('📦 تقرير المخزون', `كل الأصناف — ${waWhen()}`, body), caption: `📦 المخزون كله — ${items.length} صنف · قيمته ${arMoney(total)}` };
}
// recipes: what goes into one of each product, what that costs at today's stock prices, and the margin. Ready-made products (a can of Pepsi) and
// products without stock tracking are listed too, so nothing on the menu is missing from the book.
function recipeOf(itemId) {
  return db.prepare('SELECT r.ingredient_id, r.qty, g.name, g.unit, g.cost FROM recipes r JOIN ingredients g ON g.id = r.ingredient_id WHERE r.item_id = ? ORDER BY r.rowid').all(itemId);
}
const recipeCost = lines => roundMoney(lines.reduce((a, l) => a + l.qty * l.cost, 0));
function pdfRecipes() {
  const cats = db.prepare('SELECT id, name FROM categories ORDER BY sort, id').all();
  const items = db.prepare('SELECT id, name, price, category_id, inventory_mode, options FROM items WHERE active = 1 ORDER BY sort, name').all();
  const groups = [...cats.map(c => [c.name, items.filter(i => i.category_id === c.id)]), ['بدون مجموعة', items.filter(i => !cats.some(c => c.id === i.category_id))]].filter(([, l]) => l.length);
  let withRecipe = 0;
  const rows = [];
  for (const [name, list] of groups) {
    rows.push(`<tr class="cat"><td colspan="5">${hx(name)} (${list.length})</td></tr>`);
    for (const it of list) {
      const lines = it.inventory_mode === 'recipe' ? recipeOf(it.id) : [], cost = recipeCost(lines);
      if (lines.length) withRecipe++;
      const extras = JSON.parse(it.options || '[]').filter(o => o.ingredient_id && o.qty > 0).map(o => { const g = db.prepare('SELECT name, unit FROM ingredients WHERE id = ?').get(o.ingredient_id); return g ? `+ <bdi>${hx(o.name)}</bdi>: <bdi>${hx(g.name)}</bdi> <bdi>${hx(arQ(o.qty, g.unit))}</bdi>` : ''; }).filter(Boolean);
      const what = it.inventory_mode === 'simple' ? '<span class="muted">منتج جاهز (بيتباع زي ما هو)</span>' : !lines.length ? '<span class="warn">مفيش وصفة</span>'
        : lines.map(l => `<bdi>${hx(l.name)}</bdi> — <b><bdi>${hx(arQ(l.qty, l.unit))}</bdi></b>`).join('<br>') + (extras.length ? `<br><span class="muted">${extras.join('<br>')}</span>` : '');
      const margin = lines.length && it.price > 0 ? Math.round((it.price - cost) / it.price * 100) : null;
      rows.push(`<tr><td><b>${hx(it.name)}</b></td><td>${what}</td><td class="n">${lines.length ? reportAmount(cost) : '—'}</td><td class="n">${reportAmount(it.price)}</td><td class="n">${margin === null ? '—' : `<span class="${margin < 50 ? 'warn' : 'ok'}">${margin}٪</span>`}</td></tr>`);
    }
  }
  const body = `<div class="kpis">${kpi('أصناف المنيو', items.length)}${kpi('ليها وصفة', withRecipe)}${kpi('من غير وصفة', items.filter(i => i.inventory_mode === 'none').length)}</div>
    <h2>الوصفات — كل صنف بيتعمل من إيه</h2>${pTable(['الصنف', 'المكونات (لواحد)', { t: 'التكلفة (' + arabicCurrency() + ')', n: 1 }, { t: 'السعر (' + arabicCurrency() + ')', n: 1 }, { t: 'هامش الربح', n: 1 }], rows)}
    <p class="muted">التكلفة بأسعار المخزون النهارده. تغيير الوصفة بيأثر على المبيعات الجاية بس — المبيعات اللي فاتت بتفضل زي ما هي.</p>`;
  return { name: `recipes-${new Date().toLocaleDateString('sv')}.pdf`, html: pdfPage('📖 كتاب الوصفات', waWhen(), body), caption: `📖 كل الوصفات — ${withRecipe} صنف ليه وصفة من ${items.length}` };
}
function tgRecipe(name) {
  const f = tgFind(db.prepare('SELECT * FROM items').all(), name, 'صنف');
  if (f.err) return f.err;
  const it = f.row;
  if (it.inventory_mode === 'simple') return `🥤 ${it.name} منتج جاهز — بيتباع زي ما هو، مالوش وصفة.`;
  const lines = it.inventory_mode === 'recipe' ? recipeOf(it.id) : [];
  if (!lines.length) return `📖 ${it.name} — مفيش وصفة متسجلة.\nعلشان تضيف مكوّن اكتب: وصفة ${it.name} لبن 200 مل`;
  const cost = recipeCost(lines), margin = it.price > 0 ? Math.round((it.price - cost) / it.price * 100) : 0;
  return `📖 وصفة ${it.name}${it.active ? '' : ' (متوقف من المنيو)'}\n${lines.map(l => `• ${l.name}: ${arQ(l.qty, l.unit)}`).join('\n')}\n\nالتكلفة: ${arMoney(cost)} · السعر: ${arMoney(it.price)} · الربح ${margin}٪` +
    `\n\nعلشان تغيّر: وصفة ${it.name} ${lines[0].name} ${q4(lines[0].qty)}\n(0 = يتشال من الوصفة)`;
}
function pdfShift(id) {
  const s = shiftSummary(id, true);
  if (!s) return null;
  const t = s.totals, closed = !!s.closed_at;
  const items = db.prepare(`SELECT oi.name, SUM(oi.qty) q, SUM(oi.qty * oi.unit_price) v FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.shift_id = ? AND o.payment_status = 'paid' GROUP BY oi.name ORDER BY v DESC`).all(id);
  // every order of the shift (paid, on a tab, refunded, cancelled), each with its items, discount and who rang it up
  const end = s.closed_at || new Date().toISOString().slice(0, 19).replace('T', ' ');
  const orders = db.prepare(`SELECT o.id, o.number, o.created_at, o.paid_at, o.status, o.payment_status, o.payment_method, o.subtotal, o.discount + o.loyalty_discount AS disc, o.total, o.paid_total, o.refund_note, o.refunded_by,
      u.name AS staff, a.name AS account FROM orders o LEFT JOIN users u ON u.id = o.user_id LEFT JOIN accounts a ON a.id = o.account_id
    WHERE o.shift_id = ? OR (o.shift_id IS NULL AND o.account_id IS NOT NULL AND o.created_at >= ? AND o.created_at <= ?) ORDER BY o.id`).all(id, s.opened_at, end); // + drinks put on a tab during the shift (not paid yet, so not in any shift)
  const lines = db.prepare('SELECT qty, name, options FROM order_items WHERE order_id = ?');
  for (const o of orders) o.items = lines.all(o.id).map(i => `${i.qty}× ${i.name}${JSON.parse(i.options || '[]').map(x => ' + ' + x.name).join('')}`).join('، ');
  const remakes = db.prepare(`SELECT r.*, o.number, u.name AS staff FROM remakes r JOIN orders o ON o.id = r.order_id LEFT JOIN users u ON u.id = r.user_id WHERE r.created_at >= ? AND r.created_at <= ? ORDER BY r.id`).all(s.opened_at, end);
  const remakeCost = roundMoney(db.prepare(`SELECT COALESCE(SUM(-change * unit_cost), 0) c FROM inventory_log WHERE shift_id = ? AND reason = 'waste' AND category = 'remake'`).get(id).c);
  const REMAKE_AR = Object.fromEntries(Object.entries(REMAKE_REASONS).map(([k, en]) => [en, AR_REMAKE[k]]));
  const PAY = { ...Object.fromEntries(getSettings().payment_methods.map(m => [m.id, m.name])), ...AR_METHOD, shift: 'تسجيل آخر الوردية', payroll: 'من المرتب' };
  const time = t => t ? new Date(utcMs(t)).toLocaleTimeString('ar-u-nu-latn', { hour: '2-digit', minute: '2-digit', hour12: true }) : '';
  const state = o => o.status === 'cancelled' ? (o.payment_status === 'refunded' ? '<span class="bad">مرتجع</span>' : o.payment_status === 'voided' ? '<span class="bad">اتلغى (غلط)</span>' : '<span class="bad">اتلغى</span>') : o.payment_status === 'paid' ? hx(PAY[o.payment_method] || o.payment_method || '') : o.account ? '<span class="warn">على الحساب</span>' : '<span class="warn">لسه مدفعش</span>';
  const disc = orders.filter(o => o.disc > 0 && o.status !== 'cancelled'), back = orders.filter(o => o.status === 'cancelled'), staffOrders = orders.filter(o => o.payment_method === 'payroll' && o.status !== 'cancelled');
  const diffCell = (exp, got, d) => got === null || got === undefined ? `<td class="n">${reportAmount(exp)}</td><td class="muted">لم يتم العد</td><td></td>` : `<td class="n">${reportAmount(exp)}</td><td class="n">${reportAmount(got)}</td><td class="${d ? 'bad' : 'ok'}">${!d ? 'مظبوط ✓' : (d < 0 ? 'عجز ' : 'زيادة ') + reportAmount(Math.abs(d))}</td>`;
  const body = `<div class="kpis">${kpi('المبيعات (' + arabicCurrency() + ')', reportAmount(t.revenue))}${kpi('عدد الطلبات', t.orders)}${kpi('متوسط الطلب', reportAmount(t.orders ? t.revenue / t.orders : 0))}${kpi('ساعات الوردية', s.hours)}</div>
    <h2>الربح بعد تكلفة البضاعة</h2>${pTable(['', { t: arabicCurrency(), n: 1 }], [
      ['صافي المبيعات', t.sales], ['تكلفة البضاعة', -(t.cogs + (t.variance || 0))], ...(t.variance ? [['فرق الجرد', t.variance]] : []), ['إجمالي الربح', t.gross]
    ].map(([label, value]) => `<tr><td>${label}</td><td class="n">${reportAmount(value)}</td></tr>`))}
    ${t.missing_costs ? '<p>تكلفة بعض الأصناف غير مسجلة، وقد يظهر الربح أعلى من الفعلي.</p>' : ''}
    ${s.tenders.length ? '<h2>تسجيل آخر الوردية</h2>' + pTable(['طريقة الدفع', {t:arabicCurrency(),n:1}],s.tenders.map(m=>`<tr><td>${hx(PAY[m.method] || m.method)}</td><td class="n">${reportAmount(m.amount)}</td></tr>`)) + '<p>فرق المدفوعات: '+reportAmount(s.payment_difference)+'</p>' : ''}
    <h2>الفلوس</h2>${pTable(['', { t: arabicCurrency(), n: 1 }], [
      `<tr><td>كاش</td><td class="n">${reportAmount(t.cash)}</td></tr>`, `<tr><td>فيزا</td><td class="n">${reportAmount(t.card)}</td></tr>`, `<tr><td>التحويلات والمحافظ</td><td class="n">${reportAmount(t.other)}</td></tr>`,
      s.opening_cash ? `<tr><td>كاش البداية</td><td class="n">${reportAmount(s.opening_cash)}</td></tr>` : '',
      ...s.moves.map(m => `<tr><td>${m.amount < 0 ? '➖ كاش اتسحب' : '➕ كاش اتحط'} <span class="muted">${time(m.created_at)}</span>${m.reason ? ' — ' + hx(m.reason) : ''}${m.user_name ? ` <span class="muted">(${hx(m.user_name)})</span>` : ''}</td><td class="n">${reportAmount(m.amount)}</td></tr>`),
      t.refunds ? `<tr><td>مرتجعات (${t.refunds})</td><td class="n">${reportAmount(t.refunds_amount)}</td></tr>` : '', s.tabs?.n ? `<tr><td>على الحساب (${s.tabs.n})</td><td class="n">${reportAmount(s.tabs.amount)}</td></tr>` : '',
      s.drawer_opens ? `<tr><td>الدرج اتفتح من غير بيع</td><td class="q">${s.drawer_opens} مرة</td></tr>` : ''])}
    <h2>${closed ? 'العد آخر الوردية' : 'المفروض دلوقتي'}</h2>${pTable(['', { t: 'المتوقع', n: 1 }, { t: 'المعدود', n: 1 }, 'الفرق'], [
      `<tr><td>الدرج (كاش)</td>${closed ? diffCell(s.expected_cash, s.counted_cash, s.difference) : `<td class="n">${reportAmount(s.expected_now)}</td><td></td><td></td>`}</tr>`,
      ...(closed && (s.expected_card === null || s.expected_card === undefined) // a shift closed before card and online were counted apart
        ? [`<tr><td>البطاقات والتحويلات</td>${diffCell(s.expected_online ?? s.expected_online_now, s.counted_online, s.online_difference)}</tr>`]
        : [`<tr><td>فيزا</td>${closed ? diffCell(s.expected_card, s.counted_card, s.card_difference) : `<td class="n">${reportAmount(s.expected_card_now)}</td><td></td><td></td>`}</tr>`,
          `<tr><td>التحويلات والمحافظ</td>${closed ? diffCell(s.expected_other, s.counted_other, s.other_difference) : `<td class="n">${reportAmount(s.expected_other_now)}</td><td></td><td></td>`}</tr>`])])}
    ${s.note ? `<p><b>ملاحظة:</b> ${hx(s.note)}</p>` : ''}
    <h2>اللي اتباع (${items.reduce((a, i) => a + i.q, 0)} قطعة)</h2>${items.length ? pTable(['الصنف', { t: 'العدد', n: 1 }, { t: arabicCurrency(), n: 1 }], items.map(i => `<tr><td>${hx(i.name)}</td><td class="n">${i.q}</td><td class="n">${reportAmount(i.v)}</td></tr>`), `<tr><td>الإجمالي</td><td class="n">${items.reduce((a, i) => a + i.q, 0)}</td><td class="n">${reportAmount(items.reduce((a, i) => a + i.v, 0))}</td></tr>`) : '<p class="muted">مفيش مبيعات.</p>'}
    ${disc.length ? `<h2>الخصومات — ${reportAmount(disc.reduce((a, o) => a + o.disc, 0))} ${arabicCurrency()} (${disc.length} طلب)</h2>${pTable(['الطلب', 'الكاشير', { t: 'قبل الخصم', n: 1 }, { t: 'الخصم', n: 1 }, { t: 'دفع', n: 1 }],
      disc.map(o => `<tr><td>#${o.number}</td><td>${hx(o.staff || '')}</td><td class="n">${reportAmount(o.subtotal)}</td><td class="n bad">${reportAmount(o.disc)}</td><td class="n">${reportAmount(o.total)}</td></tr>`))}` : ''}
    ${back.length ? `<h2>مرتجعات وإلغاء (${back.length})</h2>${pTable(['الطلب', 'اللي فيه', 'الحالة', { t: arabicCurrency(), n: 1 }], back.map(o => `<tr><td>#${o.number}</td><td>${hx(o.items)}${o.refund_note ? `<br><span class="muted">السبب: ${hx(o.refund_note)}</span>` : ''}${o.refunded_by ? `<br><span class="muted">${hx(o.refunded_by.replace(' (approved by ', ' — بموافقة ').replace(/\)$/, ''))}</span>` : ''}</td><td>${state(o)}</td><td class="n">${reportAmount(o.payment_status === 'refunded' ? o.paid_total : o.total)}</td></tr>`))}` : ''}
    ${remakes.length ? `<h2>إعادة عمل (ريميك) — ${remakes.reduce((a, r) => a + r.qty, 0)} مشروب · تكلفتها ${reportAmount(remakeCost)} ${arabicCurrency()}</h2>${pTable(['الوقت', 'الطلب', 'المشروب', 'السبب', 'بواسطة'],
      remakes.map(r => `<tr><td class="q">${time(r.created_at)}</td><td>#${r.number}</td><td>${r.qty}× ${hx(r.item_name)}</td><td>${hx(REMAKE_AR[r.reason] || r.reason || '')}${r.note ? ' — ' + hx(r.note) : ''}</td><td>${hx(r.staff || '')}</td></tr>`))}` : ''}
    ${s.waste.some(w => w.category !== 'remake') ? `<h2>الهدر — ${reportAmount(s.waste_cost - remakeCost)} ${arabicCurrency()}</h2>${pTable(['الصنف', { t: 'الكمية', n: 1 }, 'السبب'], s.waste.filter(w => w.category !== 'remake').map(w => `<tr><td>${hx(w.name)}</td><td class="q">${hx(arQ(w.qty, w.unit))}</td><td>${hx(AR_WASTE[w.category] || w.category || '')}${w.note ? ' — ' + hx(w.note) : ''}</td></tr>`))}` : ''}
    ${staffOrders.length ? `<h2>مشروبات الموظفين (من المرتب)</h2>${pTable(['الطلب', 'الموظف', 'اللي فيه', { t: arabicCurrency(), n: 1 }], staffOrders.map(o => `<tr><td>#${o.number}</td><td>${hx(o.account || '')}</td><td>${hx(o.items)}</td><td class="n">${reportAmount(o.paid_total)}</td></tr>`))}` : ''}
    ${orders.length ? `<h2>كل الطلبات (${orders.length})</h2>${pTable(['الطلب', 'الوقت', 'اللي فيه', 'الدفع', 'الكاشير', { t: arabicCurrency(), n: 1 }],
      orders.map(o => `<tr><td>#${o.number}</td><td class="q">${time(o.paid_at || o.created_at)}</td><td>${hx(o.items)}${o.account && o.payment_method !== 'payroll' ? ` <span class="muted">(حساب ${hx(o.account)})</span>` : ''}</td><td>${state(o)}</td><td>${hx(o.staff || '')}</td><td class="n">${reportAmount(o.payment_status === 'paid' || o.payment_status === 'refunded' ? o.paid_total : o.total)}</td></tr>`))}` : ''}`;
  return { name: `shift-${id}.pdf`, html: pdfPage(`🧾 الوردية #${id} — ${s.name_ar || s.user_name}`, `${waWhen(new Date(utcMs(s.opened_at)))} ← ${closed ? waWhen(new Date(utcMs(s.closed_at))) : 'لسه مفتوحة'}${s.worked_by.length > 1 ? ' · اشتغل فيها: ' + s.worked_by.join('، ') : ''}`, body),
    caption: `🧾 الوردية #${id} — ${s.name_ar || s.user_name} · المبيعات ${arMoney(t.revenue)} · إجمالي الربح ${arMoney(t.gross)}${t.missing_costs ? ' ⚠' : ''}${closed && s.difference ? ` · ${s.difference < 0 ? 'عجز' : 'زيادة'} ${arMoney(Math.abs(s.difference))}` : ''}` };
}
function pdfReport(word) {
  const [from, to, label] = tgPeriod(word), c = reportTotals(from, to), P = `o.payment_status = 'paid' AND ${inDays('o.paid_at')}`;
  const analysis=reporting.paid(from,to), play = playtime.report(from, to);
  const items=analysis.products.map(p=>({name:p.name,q:p.qty,v:p.sales}));
  const pay = db.prepare(`SELECT p.method m, COUNT(DISTINCT o.id) n, SUM(p.amount) v FROM orders o JOIN order_payments p ON p.order_id = o.id WHERE ${P} GROUP BY p.method ORDER BY v DESC`).all(from, to); // ✂ part cash, part card: in both
  const exp = expenseBook.period(from,to).categories.filter(x=>!x.stock).map(x=>({category:x.category,v:x.amount}));
  const days = from === to ? [] : db.prepare(`SELECT date(o.paid_at, 'localtime') d, COUNT(*) n, SUM(o.paid_total - o.tax) v FROM orders o WHERE ${P} GROUP BY d ORDER BY d`).all(from, to);
  const PAY = { ...Object.fromEntries(getSettings().payment_methods.map(m => [m.id, m.name])), ...AR_METHOD, shift: 'تسجيل آخر الوردية', payroll: 'من المرتب' };
  const line = (l, v, cls = '') => `<tr><td>${l}</td><td class="n ${cls}">${reportAmount(v)}</td></tr>`;
  const body = `<div class="kpis">${kpi('الإيراد (' + arabicCurrency() + ')', reportAmount(c.sales))}${kpi('وقت اللعب', reportAmount(play.revenue))}${kpi('المشروبات والسناكس', reportAmount(play.drinks))}${kpi('صافي الربح', reportAmount(c.net), c.net < 0 ? 'bad' : 'ok')}</div>
    <h2>المكسب</h2>${c.missing_costs ? '<p>تكلفة بعض الأصناف غير مسجلة، وقد يظهر الربح أعلى من الفعلي.</p>' : ''}${pTable(['', { t: arabicCurrency(), n: 1 }], [line('وقت اللعب', play.revenue), line('المشروبات والسناكس', play.drinks), line('تكلفة البضاعة', -(c.cogs + c.variance)), c.variance ? line('فرق الجرد', c.variance) : '', line('المكسب الإجمالي', c.gross), line('الهدر', -c.waste),
      c.staff_drinks ? line('مشروبات مجانية للموظفين', -c.staff_drink_cost) : '',
      c.payment_fees ? line('رسوم الدفع', -c.payment_fees) : '', line('المصاريف والسحب اليدوي', -c.total_expenses)], `<tr><td>صافي الربح</td><td class="n ${c.net < 0 ? 'bad' : ''}">${reportAmount(c.net)}</td></tr>`)}
    ${c.discounts || c.refunds ? `<p class="muted">خصومات: ${reportAmount(c.discounts)} ${arabicCurrency()}${c.refunds ? ` · مرتجعات: ${c.refunds} (${reportAmount(c.refunds_amount)} ${arabicCurrency()})` : ''}</p>` : ''}
    <h2>الأوض</h2><p>لعبوا ${mins(play.minutes)} في ${play.sessions} مرة${play.used_pct === null ? '' : ` · الأوض كانت شغالة ${play.used_pct}% من وقت الفتح`} · الساعة بتجيب ${reportAmount(play.per_hour)} ${arabicCurrency()}</p>${pTable(['الأوضة', { t: 'المرات', n: 1 }, { t: 'الوقت', n: 1 }, { t: 'وقت اللعب (' + arabicCurrency() + ')', n: 1 }, { t: 'مشروبات (' + arabicCurrency() + ')', n: 1 }], play.rooms.map(r => `<tr><td>${hx(r.name)}</td><td class="n">${r.sessions}</td><td class="n">${mins(r.minutes)}</td><td class="n">${reportAmount(r.revenue)}</td><td class="n">${reportAmount(r.drinks)}</td></tr>`))}
    ${analysis.offers.length?'<h2>عروض المنيو</h2>'+pTable(['العرض','الطلبات','الكمية','قبل الخصم','قيمة الخصم','صافي الأصناف','التكلفة'],analysis.offers.map(p=>`<tr><td>${hx(p.name)}</td><td>${p.orders}</td><td>${p.qty}</td><td>${reportAmount(p.before)}</td><td>${reportAmount(p.saving)}</td><td>${reportAmount(p.sales)}</td><td>${reportAmount(p.cost)}</td></tr>`)):''}
    ${pTable(['تفاصيل المبيعات',arabicCurrency()], [['عروض المنيو',c.offer_saving],['خصم يدوي',c.manual_saving],['نقاط الولاء',c.points_saving],['الخدمة',c.service],['الضريبة',c.tax]].filter(([,v])=>v).map(([k,v])=>line(k,v)))}
    ${pay.length ? `<h2>طرق الدفع</h2>${pTable(['', { t: 'عدد الطلبات', n: 1 }, { t: arabicCurrency(), n: 1 }], pay.map(p => `<tr><td>${hx(PAY[p.m] || p.m || '—')}</td><td class="n">${p.n}</td><td class="n">${reportAmount(p.v)}</td></tr>`))}` : ''}
    <h2>السحب من الدرج</h2>${pTable(['', {t:arabicCurrency(),n:1}], [line('السحب اليدوي',c.manual_cash_out),line('مصروفات من الدرج',c.drawer_expenses),line('مشتريات المخزون',c.drawer_stock),line('سحب المالك',c.owner_draw),line('تحويل للخزنة',c.safe_transfer),line('مرتجعات نقدية',c.drawer_refunds)], `<tr><td>إجمالي السحب من الدرج</td><td class="n">${reportAmount(c.cash_out)}</td></tr>`)}
    ${exp.length || c.manual_cash_out ? `<h2>المصاريف والسحب اليدوي</h2>${pTable(['', { t: arabicCurrency(), n: 1 }], exp.map(e => line(hx(AR_EXPENSE[e.category] || e.category), e.v)).concat(line('السحب اليدوي', c.manual_cash_out)), `<tr><td>الإجمالي</td><td class="n">${reportAmount(c.total_expenses)}</td></tr>`)}` : ''}
    ${days.length > 1 ? `<h2>كل يوم</h2>${pTable(['اليوم', { t: 'عدد الطلبات', n: 1 }, { t: arabicCurrency(), n: 1 }], days.map(d => `<tr><td>${hx(new Date(d.d + 'T12:00:00').toLocaleDateString('ar-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'short' }))}</td><td class="n">${d.n}</td><td class="n">${reportAmount(d.v)}</td></tr>`))}` : ''}
    <h2>المشروبات والسناكس اللي اتباعت</h2>${items.length ? pTable(['الصنف', { t: 'العدد', n: 1 }, { t: arabicCurrency(), n: 1 }], items.map(i => `<tr><td>${hx(i.name)}</td><td class="n">${i.q}</td><td class="n">${reportAmount(i.v)}</td></tr>`)) : '<p class="muted">مفيش مبيعات في الفترة دي.</p>'}`;
  return { name: `report-${from}${from === to ? '' : '_' + to}.pdf`, html: pdfPage(`📊 تقرير ${label}`, from === to ? from : `${from} ← ${to}`, body), caption: `📊 تقرير ${label} — الإيراد ${arMoney(c.sales)} · وقت اللعب ${arMoney(play.revenue)} · صافي الربح ${arMoney(c.net)}` };
}
async function tgSendDoc(cfg, file, chat = cfg.telegram_chat) {
  let buf = null, name = file.name, type = 'application/pdf';
  if (global.kurPdf) { try { buf = await global.kurPdf(file.html); } catch (e) { logError('make PDF', e); } }
  if (!buf) { buf = Buffer.from(file.html, 'utf8'); name = name.replace(/\.pdf$/, '.html'); type = 'text/html'; }
  const send = async to => { const fd = new FormData(); fd.append('chat_id', String(to)); if (file.caption) fd.append('caption', file.caption); fd.append('document', new Blob([buf], { type }), name);
    return (await fetch(`https://api.telegram.org/bot${cfg.telegram_token}/sendDocument`, { method: 'POST', body: fd, signal: AbortSignal.timeout(60000) })).json(); };
  let j = await send(chat);
  if (!j.ok && j.parameters?.migrate_to_chat_id) { tgFollowChat(j.parameters.migrate_to_chat_id); j = await send(j.parameters.migrate_to_chat_id); }
  if (!j.ok) throw new Error(j.description || 'Telegram refused the file');
}
// "مخزون pdf" / "وردية pdf" / "تقرير اسبوع pdf" (also "ملف", "/stockpdf", "/shiftpdf", "/reportpdf") → the file; null when it isn't a file request
function tgFile(w) {
  w = w.replace(/^(stock|shift|report)pdf\b/, '$1 pdf');
  if (!/(pdf|بي ?دي ?اف|ملف)/.test(w)) return null;
  if (/(وصف|recipe)/.test(w)) return pdfRecipes();
  if (/(مخزون|stock)/.test(w)) return pdfStock();
  if (/(وردي|shift)/.test(w)) {
    const n = (tgDigits(w).match(/\d+/) || [])[0], open = currentShift();
    const id = n ? Number(n) : /(مفتوح|دلوقتي|now|open)/.test(w) && open ? open.id : db.prepare('SELECT id FROM shifts WHERE closed_at IS NOT NULL ORDER BY closed_at DESC, id DESC LIMIT 1').get()?.id ?? open?.id;
    return (id && pdfShift(id)) || 'مفيش وردية بالرقم ده.';
  }
  if (/(تقرير|ريبورت|report)/.test(w)) return pdfReport(w);
  return 'قولي عايز ملف إيه: مخزون pdf · وردية pdf · تقرير pdf (أو تقرير اسبوع pdf / تقرير شهر pdf) · وصفات pdf';
}

// --- changes from Telegram ---
// names are matched loosely: أ/إ/آ = ا, ة = ه, ى = ي, no tashkeel, any case; Arabic digits work too
const tgNorm = s => String(s || '').toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
const tgDigits = s => String(s || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/٫/g, '.');
const isNumTok = t => /^\d+(\.\d+)?$/.test(t);
function tgFind(rows, name, what) {
  const byId = /^#(\d+)$/.exec(String(name || '').trim()); // "#12": picked from the bot's buttons — exactly that one, whatever its name looks like
  if (byId) { const r = rows.find(x => x.id === Number(byId[1])); return r ? { row: r } : { err: `${what} ده مش موجود أو اتوقف — اختاره تاني.` }; }
  const q = tgNorm(name);
  if (!q) return { err: `اكتب اسم ${what}.` };
  const exact = rows.filter(r => tgNorm(r.name) === q);
  if (exact.length === 1) return { row: exact[0] };
  const part = exact.length ? exact : rows.filter(r => tgNorm(r.name).includes(q));
  if (part.length === 1) return { row: part[0] };
  if (!part.length) return { err: `مش لاقي ${what} اسمه "${name}". اكتب جزء من الاسم زي ما هو في crft Play.` };
  return { err: `في أكتر من ${what} بالاسم ده — اكتب الاسم بالظبط:\n${part.slice(0, 12).map(r => '• ' + r.name).join('\n')}` };
}
// "name words… 12 [unit] [more…]": the name is everything before the first number
function tgArgs(rest) {
  const toks = tgDigits(rest).split(/\s+/).filter(Boolean), i = toks.findIndex(isNumTok);
  return i < 0 ? { name: toks.join(' '), nums: [], words: [] } : { name: toks.slice(0, i).join(' '), nums: toks.slice(i).filter(isNumTok).map(Number), words: toks.slice(i).filter(t => !isNumTok(t)) };
}
const TG_UNITS = { 'كيلو': ['g', 1000], 'كجم': ['g', 1000], 'كج': ['g', 1000], 'kg': ['g', 1000], 'جرام': ['g', 1], 'جم': ['g', 1], 'g': ['g', 1],
  'لتر': ['ml', 1000], 'l': ['ml', 1000], 'مل': ['ml', 1], 'ملي': ['ml', 1], 'ml': ['ml', 1], 'قطعه': ['pcs', 1], 'حبه': ['pcs', 1], 'pcs': ['pcs', 1] };
// a quantity typed with a unit word → the item's own unit; null when no unit word was typed; a string = what is wrong
function tgUnitQty(qty, words, g) {
  const w = words.map(tgNorm).find(x => TG_UNITS[x]);
  if (!w) return null;
  const [base, f] = TG_UNITS[w], amount = qty * f; // in g / ml / pcs
  if (g.unit === base) return amount;
  if (g.unit === 'kg' && base === 'g') return amount / 1000;
  if (g.unit === 'L' && base === 'ml') return amount / 1000;
  return `${g.name} بيتحسب بال${AR_UNIT[g.unit] || g.unit} — اكتب الكمية بالوحدة دي.`;
}
const TG_EXP_WORDS = [[/كهربا|كهرب|مياه|ميه|مايه|غاز|نت|انترنت|نور/, 'Utilities'], [/ايجار|اجار/, 'Rent'], [/مرتب|راتب|اجور|اجر/, 'Salaries'], [/صيان|تصليح|سباك|كهربائي/, 'Maintenance'],
  [/معدات|جهاز|ماكينه|اجهزه/, 'Equipment'], [/تسويق|اعلان|دعايه|سوشيال/, 'Marketing'], [/مكونات|بضاعه|خامات/, 'Ingredients']];
// the change is recorded under the first active manager account, named after the Telegram person who confirmed it + "(تليجرام)"
let tgActor = '';
function tgUser() {
  const u = db.prepare(`SELECT id, name FROM users WHERE role IN ('owner', 'admin') AND active = 1 ORDER BY role = 'owner' DESC, id LIMIT 1`).get();
  return { id: u?.id ?? null, name: (tgActor || u?.name || 'المالك') + ' (تليجرام)', role: 'admin' };
}
// runs one of crft Play's own routes, exactly as if the change was made on the crft Play screen. Its owner alert is skipped: the bot answers in the chat itself.
async function tgRun(method, p, body) {
  for (const r of routes) {
    const m = r.method === method && p.match(r.re);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    let out; waMute = true;
    try { out = r.handler({ params, query: {}, body, user: tgUser() }); } finally { waMute = false; }
    return await out;
  }
  throw new Error('no route for ' + p);
}
// Who paid: the buttons under a delivery or an expense. 'drawer' only while a shift is open (the money comes out of that shift's cash, so the
// cashier is not short when the drawer is counted); 'later' only for a delivery with a supplier named (it is owed to them until paid in Bills to pay).
function tgPayChoices({ later = false } = {}) {
  return [['cash', '💵 من فلوس المالك (كاش)'], ...(currentShift() ? [['drawer', '🗄 من درج الوردية المفتوحة']] : []), ['bank', '🏦 بنك / تحويل'], ...(later ? [['later', '⏳ آجل — هندفع بعدين']] : [])];
}
const TG_PAY_AR = { cash: 'من فلوس المالك (كاش)', drawer: 'من درج الوردية', bank: 'بنك / تحويل', later: 'آجل (لسه متدفعش)' };
// "… من ناطور" at the end of a delivery = the supplier; returned without those words
function tgSupplier(words) { const i = words.findIndex(x => /^(من|المورد)$/.test(tgNorm(x))); return i < 0 ? { supplier: '', words } : { supplier: words.slice(i + 1).join(' ').slice(0, 80), words: words.slice(0, i) }; }
// a change command → { ask: what will happen, run(choice): does it and returns the reply, choices?: [[key, button text]] } — or a plain answer
function tgChange(w, raw) {
  const cmd = w.split(/\s+/)[0], rest = String(raw).trim().replace(/^\/?\S+\s*/, '');
  if (/^(سعر|price)$/.test(cmd)) {
    const items = db.prepare('SELECT id, name, price, active FROM items').all(), toks = tgDigits(rest).split(/\s+/).filter(Boolean);
    const a = { name: toks.join(' '), nums: [] }; // the price is the LAST number, unless the whole text is a name ("Pepsi 330")
    if (toks.length > 1 && isNumTok(toks.at(-1)) && !items.some(r => tgNorm(r.name) === tgNorm(a.name))) { a.name = toks.slice(0, -1).join(' '); a.nums = [Number(toks.at(-1))]; }
    const f = tgFind(items, a.name, 'صنف');
    if (f.err) return f.err;
    const it = f.row;
    if (!a.nums.length) return `💰 سعر ${it.name}: ${arMoney(it.price)}${it.active ? '' : ' (متوقف من المنيو)'}\nعلشان تغيّره اكتب: سعر ${it.name} 95`;
    const p = roundMoney(a.nums[0]);
    if (!(p >= 0 && p <= 1e6)) return 'اكتب سعر صحيح.';
    if (p === roundMoney(it.price)) return `سعر ${it.name} أصلًا ${arMoney(p)}.`;
    return { ask: `💰 تغيير سعر ${it.name}\nمن ${arMoney(it.price)} إلى ${arMoney(p)}`, run: async () => { await tgRun('PUT', `/api/items/${it.id}`, { price: p }); return `✅ سعر ${it.name} بقى ${arMoney(p)} — ظاهر على الكاشير دلوقتي.`; } };
  }
  if (/^(خلص|وقف|اوقف|sold)$/.test(cmd) || /^(رجع|شغل|available)$/.test(cmd)) {
    const on = /^(رجع|شغل|available)$/.test(cmd), f = tgFind(db.prepare('SELECT id, name, active FROM items').all(), tgDigits(rest), 'صنف');
    if (f.err) return f.err;
    const it = f.row;
    if (!!it.active === on) return on ? `${it.name} أصلًا موجود في المنيو.` : `${it.name} أصلًا متوقف.`;
    return { ask: on ? `▶️ رجوع ${it.name} للمنيو (الكاشير هيقدر يبيعه)` : `⏸️ إيقاف ${it.name} من المنيو (مش هيظهر للكاشير لحد ما تكتب: رجع ${it.name})`,
      run: async () => { await tgRun('PUT', `/api/items/${it.id}`, { active: on }); return on ? `✅ ${it.name} رجع للمنيو.` : `✅ ${it.name} اتوقف من المنيو.`; } };
  }
  if (/^(استلام|توريد|وصل)$/.test(cmd)) {
    const a = tgArgs(rest), f = tgFind(db.prepare('SELECT * FROM ingredients WHERE active = 1').all(), a.name, 'مكوّن');
    if (f.err) return f.err;
    const g = f.row, sup = tgSupplier(a.words); a.words = sup.words;
    if (sup.supplier) { // one of the supplier accounts, however much of the name was written
      const s = tgFind(db.prepare('SELECT id, name FROM suppliers WHERE active = 1 ORDER BY name').all(), sup.supplier, 'مورد');
      if (s.err) return s.err + '\n(الموردين بيتضافوا من crft Play: المخزون ← المشتريات ← الموردين)';
      sup.supplier = s.row.name;
    }
    if (g.is_prepared) return `${g.name} بيتعمل في المحل — سجّله من crft Play كتحضير مش استلام.`;
    if (!a.nums.length) return `اكتب الكمية: استلام ${g.name} 2 (يعني 2 ${puAr(g.purchase_unit)} = ${arQ(2 * g.purchase_size, g.unit)}) أو بالوحدة: استلام ${g.name} 5 ${AR_UNIT[g.unit] || g.unit}`;
    const u = tgUnitQty(a.nums[0], a.words, g);
    if (typeof u === 'string') return u;
    const size = g.purchase_size > 0 ? g.purchase_size : 1, baseQty = q4(u ?? a.nums[0] * size);
    if (!(baseQty > 0 && baseQty <= 1e9)) return 'اكتب كمية صحيحة.';
    const typed = a.nums.length > 1, cost = roundMoney(typed ? a.nums[1] : baseQty * g.cost);
    if (!typed && !(cost > 0)) return `ماعنديش تكلفة لـ${g.name} — اكتب المبلغ اللي اتدفع في الآخر: استلام ${g.name} ${a.nums[0]} 300`;
    const qtyTxt = u === null && size !== 1 ? `${q4(a.nums[0])} ${puAr(g.purchase_unit)} (= ${arQ(baseQty, g.unit)})` : arQ(baseQty, g.unit);
    const shiftOpen = !!currentShift();
    return { ask: `📦 استلام ${g.name}: ${qtyTxt}${sup.supplier ? '\nالمورد: ' + sup.supplier : ''}\nالمبلغ: ${arMoney(cost)}${typed ? '' : ' (بالتكلفة الحالية — لو دفعت مبلغ تاني اكتبه بعد الكمية)'}\nالمخزون: ${arQ(g.stock, g.unit)} ← ${arQ(g.stock + baseQty, g.unit)}` +
        `\n\n💰 اتدفع منين؟${shiftOpen ? '' : '\n(مفيش وردية مفتوحة — علشان كده مفيش "من درج الوردية")'}${sup.supplier ? '' : '\n(للآجل ابعتها تاني ومعاها اسم المورد: استلام ' + g.name + ' ' + a.nums.join(' ') + ' من ناطور)'}`,
      choices: tgPayChoices({ later: !!sup.supplier }),
      run: async (pay = 'cash') => {
        const later = pay === 'later';
        const r = await tgRun('POST', '/api/purchases', { lines: [{ ingredient_id: g.id, purchase_unit: g.purchase_unit, purchase_qty: baseQty / size, size, total_cost: cost }], supplier: sup.supplier, note: 'من تليجرام',
          ...(later ? { on_account: true } : { pay_method: ['drawer', 'bank'].includes(pay) ? pay : 'cash' }) });
        return `✅ اتسجل الاستلام (توريد #${r.id}) — ${g.name} بقى ${arQ(ing(g.id).stock, g.unit)}.\n💰 ${TG_PAY_AR[pay] || TG_PAY_AR.cash}${later ? ` — ${arMoney(cost)} لـ${sup.supplier}، تدفعها من crft Play: المخزون ← المشتريات ← فواتير للدفع` : pay === 'drawer' ? ' — اتخصمت من فلوس الوردية' : ''}`; } };
  }
  // "وصفة لاتيه لبن 250 [مل]": that ingredient's amount in one Latte (added if it is not in the recipe yet, 0 = taken out)
  if (/^(وصفه|recipe)$/.test(cmd)) {
    const toks = tgDigits(rest).split(/\s+/).filter(Boolean), i = toks.findIndex(isNumTok);
    if (i < 1) return 'اكتب: وصفة لاتيه لبن 250 — الصنف، المكوّن، والكمية في واحد';
    const names = toks.slice(0, i), qty = Number(toks[i]), words = toks.slice(i + 1).filter(t => !isNumTok(t));
    const items = db.prepare('SELECT * FROM items').all(), ings = db.prepare('SELECT * FROM ingredients WHERE active = 1 AND product_id IS NULL').all();
    // the words before the number are "<product> <ingredient>": try every split, keep the ones where both are found
    const fits = [];
    for (let k = 1; k < names.length; k++) {
      const fi = tgFind(items, names.slice(0, k).join(' '), 'صنف'), fg = tgFind(ings, names.slice(k).join(' '), 'مكوّن');
      if (fi.row && fg.row) fits.push({ it: fi.row, g: fg.row, exact: (tgNorm(fi.row.name) === tgNorm(names.slice(0, k).join(' '))) + (tgNorm(fg.row.name) === tgNorm(names.slice(k).join(' '))) });
    }
    if (!fits.length) {
      const fi = tgFind(items, names.join(' '), 'صنف');
      return fi.row ? `اكتب المكوّن كمان: وصفة ${fi.row.name} لبن 250` : `مش لاقي الصنف والمكوّن في "${names.join(' ')}".\nاكتب: وصفة لاتيه لبن 250 (اسم الصنف وبعده اسم المكوّن زي ما هم في crft Play)`;
    }
    const { it, g } = fits.sort((a, b) => b.exact - a.exact)[0];
    if (it.inventory_mode === 'simple') return `🥤 ${it.name} منتج جاهز — مالوش وصفة.`;
    const u = tgUnitQty(qty, words, g);
    if (typeof u === 'string') return u;
    const amount = q4(u ?? qty);
    if (!(amount >= 0 && amount <= 1e6)) return 'اكتب كمية صحيحة.';
    const before = it.inventory_mode === 'recipe' ? recipeOf(it.id) : [], cur = before.find(l => l.ingredient_id === g.id);
    if (!cur && amount === 0) return `${g.name} أصلًا مش في وصفة ${it.name}.`;
    if (cur && q4(cur.qty) === amount) return `${g.name} في ${it.name} أصلًا ${arQ(amount, g.unit)}.`;
    const after = amount === 0 ? before.filter(l => l.ingredient_id !== g.id) : cur ? before.map(l => l.ingredient_id === g.id ? { ...l, qty: amount } : l) : [...before, { ingredient_id: g.id, qty: amount, name: g.name, unit: g.unit, cost: g.cost }];
    if (!after.length) return `دي آخر حاجة في وصفة ${it.name} — لو عايز تشيل الوصفة كلها اعملها من crft Play ← Menu.`;
    const what = amount === 0 ? `شيل ${g.name} (كان ${arQ(cur.qty, g.unit)})` : cur ? `${g.name}: من ${arQ(cur.qty, g.unit)} إلى ${arQ(amount, g.unit)}` : `إضافة ${g.name}: ${arQ(amount, g.unit)}`;
    return { ask: `📖 تعديل وصفة ${it.name} (لواحد)\n${what}\nالتكلفة: ${arMoney(recipeCost(before))} ← ${arMoney(recipeCost(after))} (السعر ${arMoney(it.price)})\nبيأثر على المبيعات الجاية بس.`,
      run: async () => { await tgRun('PUT', `/api/items/${it.id}/recipe`, { mode: 'recipe', lines: after.map(l => ({ ingredient_id: l.ingredient_id, qty: l.qty })) });
        return `✅ وصفة ${it.name} اتعدلت.\n${recipeOf(it.id).map(l => `• ${l.name}: ${arQ(l.qty, l.unit)}`).join('\n')}`; } };
  }
  if (/^(تصحيح|صحح)$/.test(cmd)) {
    const a = tgArgs(rest), f = tgFind(db.prepare('SELECT * FROM ingredients WHERE active = 1').all(), a.name, 'مكوّن');
    if (f.err) return f.err;
    const g = f.row;
    if (!a.nums.length) return `${g.name} في النظام: ${arQ(g.stock, g.unit)}\nاكتب الرقم الصح: تصحيح ${g.name} 12 ${AR_UNIT[g.unit] || g.unit}`;
    const u = tgUnitQty(a.nums[0], a.words, g);
    if (typeof u === 'string') return u;
    const target = q4(u ?? a.nums[0]);
    if (target === q4(g.stock)) return `${g.name} أصلًا ${arQ(target, g.unit)}.`;
    return { ask: `✏️ تصحيح رقم ${g.name}\nمن ${arQ(g.stock, g.unit)} إلى ${arQ(target, g.unit)}\n(كأن الرقم الصح كان مكتوب من الأول — مش هيتحسب عجز ولا زيادة ولا خسارة)`,
      run: async () => { await tgRun('POST', `/api/ingredients/${g.id}/fix-start`, { stock: target, note: 'من تليجرام' }); return `✅ ${g.name} بقى ${arQ(target, g.unit)}.`; } };
  }
  if (/^(مصروف|مصاريف|صرف)$/.test(cmd)) {
    const toks = tgDigits(rest).split(/\s+/).filter(Boolean), n = toks.find(isNumTok), words = toks.filter(t => !isNumTok(t)), amount = roundMoney(Number(n));
    if (!n || !(amount > 0 && amount <= 1e9)) return 'اكتب المصروف والمبلغ: مصروف كهربا 500';
    const noteWords = words.filter(x => !/^(بنك|تحويل|فيزا|انستاباي|bank|كاش|cash)$/.test(tgNorm(x)));
    const cat = (TG_EXP_WORDS.find(([re]) => noteWords.some(x => re.test(tgNorm(x)))) || [, 'Other'])[1], note = noteWords.join(' ').slice(0, 200);
    return { ask: `💸 مصروف جديد — ${AR_EXPENSE[cat]}: ${arMoney(amount)}${note ? '\n' + note : ''}\nبتاريخ النهارده\n\n💰 اتدفع منين؟${currentShift() ? '' : '\n(مفيش وردية مفتوحة — علشان كده مفيش "من درج الوردية")'}`,
      choices: tgPayChoices(),
      run: async (pay = 'cash') => { const method = ['drawer', 'bank'].includes(pay) ? pay : 'cash'; await tgRun('POST', '/api/expenses', { category: cat, amount, note, method });
        return `✅ المصروف اتسجل — ${AR_EXPENSE[cat]} ${arMoney(amount)}.\n💰 ${TG_PAY_AR[method]}${method === 'drawer' ? ' — اتخصم من فلوس الوردية' : ''}`; } };
  }
  if (/^(خصم|discount)$/.test(cmd)) {
    const cur = getSettings().max_discount, a = tgArgs(rest);
    if (!a.nums.length) return `أقصى خصم للكاشير دلوقتي: ${cur}٪\nعلشان تغيّره اكتب: خصم 15`;
    const p = roundMoney(a.nums[0]);
    if (!(p >= 0 && p <= 100)) return 'الخصم نسبة من 0 لـ 100.';
    return { ask: `🏷️ أقصى خصم للكاشير\nمن ${cur}٪ إلى ${p}٪`, run: async () => { await tgRun('PUT', '/api/settings', { max_discount: String(p) }); return `✅ أقصى خصم للكاشير بقى ${p}٪.`; } };
  }
  return null;
}
const TG_CHANGE_CMD = /^(وصفه|recipe|سعر|price|خلص|وقف|اوقف|sold|رجع|شغل|available|استلام|توريد|وصل|تصحيح|صحح|مصروف|مصاريف|صرف|خصم|discount)(\s|$)/;
function tgAnswer(text, ctx = {}) {
  const btn = TG_BTN[String(text || '').trim()]; // a button of the keyboard under the chat
  if (btn?.menu) return { menu: btn.menu };
  if (btn) text = btn;
  const w = String(text || '').trim().replace(/^\//, '').replace(/@\S+/, '').trim().toLowerCase();
  if (/^(قائمه|القائمه|menu|زراير|الزراير|start)$/.test(tgNorm(w))) return TG_HELP;
  if (/^(وصفات|الوصفات|recipes)(\s|$)/.test(tgNorm(w))) return { doc: pdfRecipes() };
  if (/^(وصفه|recipe)(\s|$)/.test(tgNorm(w)) && !/\d/.test(tgDigits(w))) { const n = String(text).trim().replace(/^\/?\S+\s*/, ''); return n ? tgRecipe(n) : 'اكتب اسم الصنف: وصفة لاتيه — أو "وصفات" علشان ملف بكل الوصفات'; }
  if (TG_CHANGE_CMD.test(tgNorm(w))) {
    if (!ctx.changes) return '🔒 التعديل من تليجرام مقفول — افتحه من crft Play ← Settings ← Telegram.';
    if (!ctx.allowed) return ctx.anonymous ? '🔒 إنت باعت كأدمن مجهول (Remain anonymous) — اقفلها من إعدادات الأدمن في الجروب علشان أعرف مين بيعدّل.' : '🔒 التعديل لأدمن الجروب بس.';
    return tgChange(tgNorm(w), String(text).trim()) || TG_HELP;
  }
  const file = tgFile(w);
  if (file) return typeof file === 'string' ? file : { doc: file };
  if (/^(اوض|أوض|الاوض|الأوض|اوضه|الغرف|غرف|rooms)/.test(w)) return tgRooms();
  if (/^(حضور|الحضور|مين موجود|attendance)/.test(w)) return tgAttendance();
  if (/^(مخزون|المخزون|stock)\s*(كله|كلّه|الكل|all)/.test(w)) return { doc: pdfStock() }; // stock answers come as PDF files (they are long tables)
  if (/^(مخزون|المخزون|stock)/.test(w)) { const f = pdfStock(true); return f ? { doc: f } : `📦 المخزون — ${waWhen()}\n\n✅ كل الأصناف تمام — مفيش حاجة خلصت أو قربت تخلص.\nدوس 📄 ملفات PDF ← المخزون كله علشان ملف بكل الأصناف`; }
  if (/(وردي|وردية|الوردية|shift)/.test(w)) return tgShift();
  if (/^(تقرير|التقرير|ريبورت|report)/.test(w)) return tgReport(w);
  return TG_HELP; // "مساعدة", "/start", or anything else
}
// Every change confirmed from Telegram (done, or refused with the reason), for Settings → Notifications → "Changes made from Telegram".
db.exec(`CREATE TABLE IF NOT EXISTS telegram_changes (id INTEGER PRIMARY KEY, created_at TEXT NOT NULL DEFAULT (datetime('now')), by_name TEXT NOT NULL DEFAULT '',
  request TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', result TEXT NOT NULL DEFAULT '', ok INTEGER NOT NULL DEFAULT 1)`);
function tgLogChange(p, ok, result) {
  try { db.prepare('INSERT INTO telegram_changes(by_name, request, summary, result, ok) VALUES (?,?,?,?,?)').run(str(p.byName, 60), str(p.text || '', 300), String(p.ask || '').slice(0, 1000), String(result || '').slice(0, 1000), ok ? 1 : 0); }
  catch (e) { logError('telegram change log', e); }
}
route('GET', '/api/telegram/changes', [], ({ query }) => {
  const kind = query.kind === 'failed' ? 'AND ok = 0' : query.kind === 'done' ? 'AND ok = 1' : '';
  return db.prepare(`SELECT id, datetime(created_at, 'localtime') AS at, by_name, request, summary, result, ok FROM telegram_changes WHERE 1 ${kind} ORDER BY id DESC LIMIT 200`).all();
});
let tgOffset = null, tgSeq = 0, tgActiveToken = '';
const tgPending = new Map(), TG_PENDING_MS = 10 * 60e3; // changes waiting for ✅ — forgotten after 10 minutes (and when crft Play restarts)
const tgSeen = new Map(); // chats the bot has heard from lately (id → {chat_id, name, type}), for Settings' "find my chat id" while the bot is running
// Who may make changes: in the owner's private chat, the owner. In a GROUP, only the group's admins (owner / creator) — staff in the group can
// still ask questions, but cannot change anything. Asked from Telegram, remembered for 5 minutes.
const tgAdminCache = new Map();
async function tgCanChange(cfg, chat, from) {
  if (chat.type === 'private') return String(from?.id) === String(chat.id);
  if (!from || from.is_bot) return false; // "anonymous admin" posts come from a bot account: nobody to hold to it
  const k = chat.id + ':' + from.id, c = tgAdminCache.get(k);
  if (c && Date.now() - c.at < 5 * 60e3) return c.ok;
  const j = await tgApi(cfg, 'getChatMember', { chat_id: chat.id, user_id: from.id }).catch(() => ({}));
  const ok = !!j.ok && ['creator', 'administrator'].includes(j.result?.status);
  tgAdminCache.set(k, { ok, at: Date.now() }); return ok;
}
const tgWho = from => [from?.first_name, from?.last_name].filter(Boolean).join(' ').slice(0, 40) || 'تليجرام';
// one message to the bot (typed, or put together by its buttons — `show` is then the readable version for the log): answer it
async function tgHandle(cfg, chat, from, text, { replyTo, senderChat, show } = {}) {
  let answer; try {
    const change = TG_CHANGE_CMD.test(tgNorm(String(text).trim().replace(/^\//, '').replace(/@\S+/, '').trim()));
    answer = tgAnswer(text, { changes: cfg.changes !== false, allowed: change && await tgCanChange(cfg, chat, from), anonymous: !!senderChat });
  } catch (e) { logError('telegram answer', e); answer = '⚠️ حصل خطأ وأنا بجهز الرد — جرب تاني.'; }
  const reply = replyTo ? { reply_to_message_id: replyTo } : {};
  if (answer?.menu) { // a keyboard button that opens a menu of buttons
    const mn = await tgMenu(cfg, chat, from, answer.menu, []);
    await tgApi(cfg, 'sendMessage', { chat_id: cfg.telegram_chat, text: mn.text, reply_markup: { inline_keyboard: mn.kb || [] } }).catch(e => logError('telegram menu', e));
  } else if (answer?.doc) { // a PDF: "uploading a file…" shows in the chat while it is made
    tgApi(cfg, 'sendChatAction', { chat_id: cfg.telegram_chat, action: 'upload_document' }).catch(() => {});
    await tgSendDoc(cfg, answer.doc).catch(e => { logError('telegram file', e); return tgReply(cfg, '⚠️ ماقدرتش أبعت الملف — جرب تاني.').catch(() => {}); });
  } else if (answer && typeof answer === 'object') { // a change: ask first, with ✅ / ❌ buttons that only the person who asked can press
    const id = String(++tgSeq), ask = answer.ask + (chat.type === 'private' ? '' : `\n(طلب ${tgWho(from)})`);
    tgPending.set(id, { ...answer, ask, at: Date.now(), by: from.id, byName: tgWho(from), text: String(show || text).slice(0, 300) });
    for (const [k, p] of tgPending) if (Date.now() - p.at > TG_PENDING_MS) tgPending.delete(k);
    const keys = answer.choices ? [...answer.choices.map(([k, label]) => [{ text: label, callback_data: `c:${id}:${k}` }]), [{ text: '❌ إلغاء', callback_data: 'no:' + id }]] // who paid: pressing one also confirms
      : [[{ text: '✅ تأكيد', callback_data: 'ok:' + id }, { text: '❌ إلغاء', callback_data: 'no:' + id }]];
    await tgApi(cfg, 'sendMessage', { chat_id: cfg.telegram_chat, ...reply, text: ask + (answer.choices ? '' : '\n\nأأكد؟'), reply_markup: { inline_keyboard: keys } }).catch(e => logError('telegram reply', e));
  } else if (answer === TG_HELP) { // "مساعدة", /start, or anything not understood: the main menu, as buttons inside the message
    const mn = await tgMenu(cfg, chat, from, 'main', []);
    await tgApi(cfg, 'sendMessage', { chat_id: cfg.telegram_chat, ...reply, text: mn.text, reply_markup: { inline_keyboard: mn.kb } }).catch(e => logError('telegram menu', e));
  } else await tgReply(cfg, answer).catch(e => logError('telegram reply', e));
}

/* --- the bot's buttons: choose instead of typing ---
   A keyboard stays under the chat (📦 مخزون · 💰 وردية · 📊 تقرير · ✏️ تعديل · 📄 ملفات PDF · ❓ مساعدة). ✏️ تعديل opens buttons for each change:
   pick the item / ingredient from a list (by category, in pages), then a quick amount or type it. The buttons only PUT TOGETHER the same command
   one would type (with the item's id, "#12", so names with numbers or look-alike names can't be mixed up) and send it through tgHandle — so the
   ✅ confirmation, "only the group's admins", and the log of changes all work exactly as for typed commands. */
const TG_BTN = { '📦 مخزون': 'مخزون', '💰 وردية': 'وردية', '📊 تقرير': { menu: 'report' }, '✏️ تعديل': { menu: 'edit' }, '📄 ملفات PDF': { menu: 'pdf' }, '❓ مساعدة': 'مساعدة' };
const TG_Q = { s: 'مخزون', sh: 'وردية', r0: 'تقرير', r1: 'تقرير امبارح', r7: 'تقرير اسبوع', r30: 'تقرير شهر', rp0: 'تقرير pdf', rp7: 'تقرير اسبوع pdf', rp30: 'تقرير شهر pdf',
  sp: 'مخزون pdf', sa: 'مخزون كله', shp: 'وردية pdf', rc: 'وصفات', att: 'حضور', rm: 'الأوض' };
const TG_EXP = { el: ['⚡ كهربا', 'كهربا'], wa: ['💧 مياه', 'مياه'], gas: ['🔥 غاز', 'غاز'], net: ['🌐 نت', 'نت'], rent: ['🏠 إيجار', 'ايجار'], fix: ['🔧 صيانة', 'صيانه'],
  sal: ['👥 مرتبات', 'مرتبات'], mkt: ['📣 تسويق', 'تسويق'], ing: ['🥛 خامات', 'خامات'], eq: ['🛠 معدات', 'معدات'], oth: ['📝 حاجة تانية', ''] };
const TG_KIND_AR = { price: '💰 تغيير سعر', off: '⏸️ إيقاف صنف (خلص)', on: '▶️ رجوع صنف', recipe: '📖 تعديل وصفة', recv: '📦 استلام بضاعة', fix: '✏️ تصحيح رقم مخزون' };
const tgWait = new Map(), TG_WAIT_MS = 5 * 60e3; // "type the number": chat:person → { cmd, show, at }
const tgCmds = new Map(); // quick-amount buttons → the command each one sends
function tgCmdBtn(text, cmd, show) {
  const id = String(++tgSeq); tgCmds.set(id, { cmd, show, at: Date.now() });
  if (tgCmds.size > 400) tgCmds.delete(tgCmds.keys().next().value);
  return { text, callback_data: 'go:' + id };
}
const tgB = (text, data) => ({ text: String(text).slice(0, 40), callback_data: data });
const tgRows = (btns, per = 2) => { const r = []; for (let i = 0; i < btns.length; i += per) r.push(btns.slice(i, i + per)); return r; };
const TG_CANCEL = [tgB('❌ قفل', 'x')], TG_HOME = [tgB('🏠 القائمة', 'm:main'), tgB('❌ قفل', 'x')];
const TG_PAGE = 12;
function tgPager(list, page, data) { // one page of buttons + ◀️ ▶️
  const pages = Math.max(1, Math.ceil(list.length / TG_PAGE)), p = Math.min(Math.max(0, page), pages - 1);
  const nav = [...(p > 0 ? [tgB('▶️ اللي قبل', data(p - 1))] : []), ...(p < pages - 1 ? [tgB('اللي بعد ◀️', data(p + 1))] : [])];
  return { slice: list.slice(p * TG_PAGE, (p + 1) * TG_PAGE), nav, label: pages > 1 ? ` (صفحة ${p + 1} من ${pages})` : '' };
}
function tgItemRows(kind) {
  let rows = db.prepare(`SELECT i.id, i.name, i.price, i.active, i.inventory_mode, i.category_id, c.name AS cat FROM items i LEFT JOIN categories c ON c.id = i.category_id
    ORDER BY COALESCE(c.sort, 1e9), c.id, i.sort, i.name`).all();
  if (kind === 'off') rows = rows.filter(r => r.active);
  if (kind === 'on') rows = rows.filter(r => !r.active);
  if (kind === 'recipe') rows = rows.filter(r => r.inventory_mode !== 'simple');
  return rows;
}
function tgIngRows(kind) {
  return db.prepare('SELECT id, name, unit, stock, purchase_unit, purchase_size, is_prepared, product_id FROM ingredients WHERE active = 1 ORDER BY name').all()
    .filter(g => kind === 'recv' ? !g.is_prepared : kind === 'recipe' ? !g.product_id : true);
}
// a menu: { text, kb } — or { run: command, show } when a choice is complete (sent through tgHandle), or { wait: {cmd, show}, text, kb } to ask for a number
async function tgMenu(cfg, chat, from, name, a) {
  const needChange = !['main', 'report', 'pdf'].includes(name);
  if (needChange) {
    if (cfg.changes === false) return { text: '🔒 التعديل من تليجرام مقفول — افتحه من crft Play ← Settings ← Telegram.' };
    if (!await tgCanChange(cfg, chat, from)) return { text: '🔒 التعديل لأدمن الجروب بس.', alert: true };
  }
  if (name === 'main') return { text: '🎮 crft Play — اختار:', kb: [[tgB('🎮 الأوض دلوقتي', 'q:rm')], [tgB('📦 المخزون', 'q:s'), tgB('💰 الوردية', 'q:sh')], [tgB('📊 التقارير', 'm:report'), tgB('📄 ملفات PDF', 'm:pdf')],
    [tgB('✏️ تعديل', 'm:edit'), tgB('👥 الحضور', 'q:att')]] };
  if (name === 'report') return { text: '📊 تقرير عن إمتى؟', kb: [[tgB('النهارده', 'q:r0'), tgB('امبارح', 'q:r1')], [tgB('آخر أسبوع', 'q:r7'), tgB('الشهر ده', 'q:r30')],
    [tgB('📄 PDF النهارده', 'q:rp0'), tgB('📄 PDF أسبوع', 'q:rp7'), tgB('📄 PDF شهر', 'q:rp30')], [tgB('👥 الحضور', 'q:att')], TG_HOME] };
  if (name === 'pdf') return { text: '📄 أنهي ملف؟', kb: [[tgB('📦 المخزون', 'q:sp'), tgB('📦 المخزون كله', 'q:sa')], [tgB('💰 آخر وردية', 'q:shp'), tgB('📖 كل الوصفات', 'q:rc')],
    [tgB('📊 تقرير النهارده', 'q:rp0'), tgB('📊 أسبوع', 'q:rp7'), tgB('📊 شهر', 'q:rp30')], TG_HOME] };
  if (name === 'edit') return { text: '✏️ عايز تعدّل إيه؟ (هسألك تأكيد قبل أي تغيير)', kb: [[tgB('💰 سعر', 'e:price'), tgB('⏸️ خلص', 'e:off'), tgB('▶️ رجع', 'e:on')],
    [tgB('📦 استلام', 'e:recv'), tgB('💸 مصروف', 'e:exp'), tgB('📖 وصفة', 'e:recipe')], [tgB('✏️ تصحيح مخزون', 'e:fix'), tgB('🏷️ خصم الكاشير', 'e:disc')], TG_HOME] };
  const back = [tgB('↩️ رجوع', 'm:edit'), ...TG_CANCEL];
  if (name === 'e') { // a kind of change was chosen
    const kind = a[0];
    if (kind === 'exp') return { text: '💸 مصروف إيه؟', kb: [...tgRows(Object.entries(TG_EXP).map(([k, [l]]) => tgB(l, 'ex:' + k)), 3), back] };
    if (kind === 'disc') {
      const cur = getSettings().max_discount;
      return { text: `🏷️ أقصى خصم للكاشير دلوقتي: ${cur}٪\nاختار الجديد أو اكتبه:`, wait: { cmd: 'خصم', show: 'خصم' },
        kb: [...tgRows([0, 5, 10, 15, 20, 25, 30, 50].map(n => tgCmdBtn(n + '٪', 'خصم ' + n, 'خصم ' + n)), 4), back] };
    }
    if (['recv', 'fix'].includes(kind)) return tgMenu(cfg, chat, from, 'gi', [kind, '0', '0']);
    // items: by category first when there are several categories and more than one page of items
    const rows = tgItemRows(kind);
    if (!rows.length) return { text: kind === 'on' ? '✅ مفيش أصناف متوقفة — كله موجود في المنيو.' : 'مفيش أصناف.', kb: [back] };
    const cats = [...new Map(rows.map(r => [r.category_id || 0, r.cat || 'من غير قسم'])).entries()];
    if (cats.length > 1 && rows.length > TG_PAGE) return { text: `${TG_KIND_AR[kind]} — اختار القسم:`, kb: [...tgRows(cats.map(([id, n]) => tgB(n, `ic:${kind}:${id}:0`))), [tgB('كل الأصناف', `ic:${kind}:-1:0`)], back] };
    return tgMenu(cfg, chat, from, 'ic', [kind, '-1', '0']);
  }
  if (name === 'ic') { // items of one category (-1 = all), one page
    const [kind, cat, page] = [a[0], Number(a[1]), Number(a[2])];
    const rows = tgItemRows(kind).filter(r => cat === -1 || (r.category_id || 0) === cat);
    const pg = tgPager(rows, page, p => `ic:${kind}:${cat}:${p}`);
    return { text: `${TG_KIND_AR[kind]} — اختار الصنف${pg.label}:`, kb: [...tgRows(pg.slice.map(r => tgB(kind === 'price' ? `${r.name} · ${roundMoney(r.price)}` : r.name, `it:${kind}:${r.id}`))), ...(pg.nav.length ? [pg.nav] : []), [tgB('↩️ رجوع', 'e:' + kind), ...TG_CANCEL]] };
  }
  if (name === 'gi') { // ingredients, one page (ctx = the product, for a recipe)
    const [kind, page, ctx] = [a[0], Number(a[1]), a[2] || '0'];
    const rows = tgIngRows(kind);
    if (!rows.length) return { text: 'مفيش مكوّنات في المخزون.', kb: [back] };
    const pg = tgPager(rows, page, p => `gi:${kind}:${p}:${ctx}`);
    return { text: `${kind === 'recipe' ? '📖 أنهي مكوّن؟' : TG_KIND_AR[kind] + ' — اختار المكوّن'}${pg.label}:`, kb: [...tgRows(pg.slice.map(g => tgB(g.name, `ig:${kind}:${g.id}:${ctx}`))), ...(pg.nav.length ? [pg.nav] : []), kind === 'recipe' ? [tgB('↩️ رجوع', 'it:recipe:' + ctx), ...TG_CANCEL] : back] };
  }
  if (name === 'it') { // an item was chosen
    const [kind, id] = [a[0], Number(a[1])], it = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    if (!it) return { text: 'الصنف ده مش موجود — اختاره تاني.', kb: [back] };
    if (kind === 'off') return { run: `خلص #${id}`, show: `خلص ${it.name}` };
    if (kind === 'on') return { run: `رجع #${id}`, show: `رجع ${it.name}` };
    if (kind === 'price') {
      const p = roundMoney(it.price), steps = [-10, -5, 5, 10].map(d => roundMoney(p + d)).filter(v => v >= 0);
      return { text: `💰 ${it.name} — السعر دلوقتي ${arMoney(p)}\nاختار السعر الجديد أو اكتبه (رقم بس):`, wait: { cmd: `سعر #${id}`, show: `سعر ${it.name}` },
        kb: [steps.map(v => tgCmdBtn(String(v), `سعر #${id} ${v}`, `سعر ${it.name} ${v}`)), [tgB('↩️ رجوع', 'e:price'), ...TG_CANCEL]] };
    }
    if (kind === 'recipe') {
      const lines = it.inventory_mode === 'recipe' ? recipeOf(id) : [];
      return { text: `📖 وصفة ${it.name} (لواحد)\n${lines.length ? lines.map(l => `• ${l.name}: ${arQ(l.qty, l.unit)}`).join('\n') : 'مالهاش وصفة لسه.'}\n\nاختار المكوّن اللي هتغيّره، أو ضيف مكوّن:`,
        kb: [...tgRows(lines.map(l => tgB(`${l.name} · ${arQ(l.qty, l.unit)}`, `ig:recipe:${l.ingredient_id}:${id}`))), [tgB('➕ مكوّن تاني', `gi:recipe:0:${id}`)], [tgB('↩️ رجوع', 'e:recipe'), ...TG_CANCEL]] };
    }
  }
  if (name === 'ig') { // an ingredient was chosen
    const [kind, id, ctx] = [a[0], Number(a[1]), Number(a[2] || 0)], g = db.prepare('SELECT * FROM ingredients WHERE id = ?').get(id);
    if (!g) return { text: 'المكوّن ده مش موجود — اختاره تاني.', kb: [back] };
    const unitAr = AR_UNIT[g.unit] || g.unit;
    if (kind === 'recv') {
      const pu = puAr(g.purchase_unit) || unitAr;
      return { text: `📦 استلام ${g.name} — المخزون دلوقتي ${arQ(g.stock, g.unit)}\nكام ${pu}؟ (الـ${pu} = ${arQ(g.purchase_size > 0 ? g.purchase_size : 1, g.unit)})\n\nاختار أو اكتب الكمية. ممكن تكتب المبلغ اللي اتدفع بعدها: 2 300\nوللآجل اكتب المورد في الآخر: 2 300 من ناطور`,
        wait: { cmd: `استلام #${id}`, show: `استلام ${g.name}` }, kb: [[1, 2, 3, 5, 10].map(n => tgCmdBtn(String(n), `استلام #${id} ${n}`, `استلام ${g.name} ${n}`)), [tgB('↩️ رجوع', 'e:recv'), ...TG_CANCEL]] };
    }
    if (kind === 'fix') return { text: `✏️ ${g.name} في النظام: ${arQ(g.stock, g.unit)}\nاكتب الرقم الصح (بال${unitAr}):`, wait: { cmd: `تصحيح #${id}`, show: `تصحيح ${g.name}` }, kb: [[tgB('↩️ رجوع', 'e:fix'), ...TG_CANCEL]] };
    if (kind === 'recipe') {
      const it = db.prepare('SELECT id, name, inventory_mode FROM items WHERE id = ?').get(ctx);
      if (!it) return { text: 'الصنف ده مش موجود — اختاره تاني.', kb: [back] };
      const cur = (it.inventory_mode === 'recipe' ? recipeOf(it.id) : []).find(l => l.ingredient_id === id);
      return { text: `📖 ${g.name} في ${it.name}: ${cur ? arQ(cur.qty, g.unit) : 'مش في الوصفة'}\nاكتب الكمية الجديدة لواحد (بال${unitAr}):`, wait: { cmd: `وصفة #${it.id} #${id}`, show: `وصفة ${it.name} ${g.name}` },
        kb: [...(cur ? [[tgCmdBtn('🗑 شيله من الوصفة', `وصفة #${it.id} #${id} 0`, `وصفة ${it.name} ${g.name} 0`)]] : []), [tgB('↩️ رجوع', 'it:recipe:' + it.id), ...TG_CANCEL]] };
    }
  }
  if (name === 'ex') { // an expense category was chosen
    const [label, word] = TG_EXP[a[0]] || TG_EXP.oth;
    return { text: `💸 مصروف ${label}\nاكتب المبلغ (وممكن ملاحظة بعده): 500 فاتورة الشهر`, wait: { cmd: ('مصروف ' + word).trim(), show: ('مصروف ' + word).trim() }, kb: [[tgB('↩️ رجوع', 'e:exp'), ...TG_CANCEL]] };
  }
  return { text: '⌛ الزرار ده قديم — ابدأ من القائمة.', kb: [TG_HOME] };
}
// a menu button was pressed: open the next menu in the same message, or send the finished command
async function tgMenuButton(cfg, q) {
  const chat = q.message.chat, data = String(q.data || ''), [kind, ...a] = data.split(':');
  const wk = chat.id + ':' + q.from.id;
  if (kind === 'x') { tgWait.delete(wk); await tgApi(cfg, 'answerCallbackQuery', { callback_query_id: q.id }).catch(() => {}); return tgApi(cfg, 'deleteMessage', { chat_id: chat.id, message_id: q.message.message_id }).catch(() => {}); }
  let r;
  if (kind === 'q') r = TG_Q[a[0]] ? { run: TG_Q[a[0]], keep: true } : { text: '⌛ الزرار ده قديم — ابدأ من القائمة.', kb: [TG_HOME] };
  else if (kind === 'go') { const c = tgCmds.get(a[0]); r = c && Date.now() - c.at < TG_PENDING_MS ? { run: c.cmd, show: c.show } : { text: '⌛ الزرار ده قديم — ابدأ من ✏️ تعديل تاني.' }; }
  else if (kind === 'm') r = await tgMenu(cfg, chat, q.from, a[0], a.slice(1)); // "m:edit", "m:main"…: open that menu
  else r = await tgMenu(cfg, chat, q.from, kind, a);
  await tgApi(cfg, 'answerCallbackQuery', { callback_query_id: q.id, ...(r.alert ? { text: r.text, show_alert: true } : {}) }).catch(() => {});
  if (r.alert) return;
  if (r.run) {
    tgWait.delete(wk);
    if (!r.keep) await tgApi(cfg, 'editMessageText', { chat_id: chat.id, message_id: q.message.message_id, text: '↪️ ' + (r.show || r.run) }).catch(() => {}); // the menu is done: no double pressing
    return tgHandle(cfg, chat, q.from, r.run, { show: r.show });
  }
  if (r.wait) tgWait.set(wk, { ...r.wait, at: Date.now() }); else tgWait.delete(wk);
  await tgApi(cfg, 'editMessageText', { chat_id: chat.id, message_id: q.message.message_id, text: r.text, reply_markup: { inline_keyboard: r.kb || [] } }).catch(() => {});
}

// ✅ / ❌ pressed: only in the lounge's chat, only by the person who asked for the change (and still allowed to), each change done at most once
async function tgButton(cfg, q) {
  const chat = q.message?.chat;
  if (!chat || String(chat.id) !== String(cfg.telegram_chat)) return;
  if (!/^(ok|no|c):/.test(String(q.data || ''))) return tgMenuButton(cfg, q); // the menus' buttons
  const [act, id, choice] = String(q.data || '').split(':'), p = tgPending.get(id); // 'ok:id', 'no:id', or 'c:id:<choice>' (who paid)
  if (p && String(q.from?.id) !== String(p.by)) { // someone else pressed it: tell only them, leave the request waiting
    await tgApi(cfg, 'answerCallbackQuery', { callback_query_id: q.id, text: 'الزرار ده لـ ' + p.byName + ' بس', show_alert: true }).catch(() => {});
    return;
  }
  tgPending.delete(id);
  await tgApi(cfg, 'answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
  let result;
  if (!p || Date.now() - p.at > TG_PENDING_MS) result = '⌛ الطلب ده انتهى — ابعته تاني لو لسه عايزه.';
  else if (act !== 'ok' && act !== 'c') result = '❌ اتلغى — ماحصلش أي تغيير.';
  else if (cfg.changes === false) result = '🔒 التعديل من تليجرام اتقفل — ماحصلش أي تغيير.';
  else if (!await tgCanChange(cfg, chat, q.from)) result = '🔒 التعديل لأدمن الجروب بس — ماحصلش أي تغيير.';
  else if (act === 'c' && !(p.choices || []).some(([k]) => k === choice)) result = '⚠️ الاختيار ده مش متاح — ابعت الطلب تاني.';
  else {
    let ok = false;
    try { tgActor = p.byName; result = await p.run(act === 'c' ? choice : undefined); ok = true; }
    catch (e) { if (!(e instanceof HttpError)) logError('telegram change', e); result = '⚠️ ماتعملش: ' + (e.message || e); }
    finally { tgActor = ''; }
    tgLogChange(p, ok, result); // every change confirmed from Telegram is kept, so the owner can see them all in crft Play
  }
  await tgApi(cfg, 'editMessageText', { chat_id: chat.id, message_id: q.message.message_id, text: (p ? p.ask : String(q.message.text || '').replace(/\n\nأأكد؟$/, '')) + '\n\n' + result });
}
// a group that Telegram turned into a "supergroup" gets a new id: follow it, so alerts keep arriving
function tgFollowChat(newId) {
  try { const c = waConfig(); c.telegram_chat = String(newId); db.prepare(`INSERT INTO settings(key, value) VALUES ('wa_config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(c)); } catch (e) { logError('telegram new group id', e); }
}
async function tgLoop() {
  for (;;) {
    const cfg = waConfig();
    if (away() || cfg.provider !== 'telegram' || !cfg.telegram_token || !cfg.telegram_chat || cfg.commands === false) { tgOffset = null; await new Promise(r => setTimeout(r, 20000)); continue; }
    try {
      if (tgOffset === null) { // starting up: skip whatever was sent while crft Play was closed
        const j = await tgApi(cfg, 'getUpdates', { offset: -1, timeout: 0 });
        tgOffset = j.ok && j.result.length ? j.result[j.result.length - 1].update_id + 1 : 0;
        continue;
      }
      tgActiveToken = cfg.telegram_token;
      const j = await tgApi(cfg, 'getUpdates', { offset: tgOffset, timeout: 25, allowed_updates: ['message', 'callback_query', 'my_chat_member'] }, 40000);
      if (!j.ok) throw new Error(j.description || 'Telegram refused getUpdates');
      for (const u of j.result) {
        tgOffset = u.update_id + 1;
        const seen = u.message?.chat || u.my_chat_member?.chat;
        if (seen) { tgSeen.delete(String(seen.id)); tgSeen.set(String(seen.id), { chat_id: String(seen.id), name: seen.title || seen.first_name || '', type: seen.type }); if (tgSeen.size > 20) tgSeen.delete(tgSeen.keys().next().value); }
        if (u.callback_query) { await tgButton(cfg, u.callback_query).catch(e => logError('telegram button', e)); continue; }
        const m = u.message;
        if (m?.migrate_to_chat_id && String(m.chat?.id) === String(cfg.telegram_chat)) { tgFollowChat(m.migrate_to_chat_id); continue; }
        if (!m || !m.text || String(m.chat?.id) !== String(cfg.telegram_chat)) continue; // only the lounge's own chat (the owner's, or the owners' group)
        let text = m.text, show;
        const wk = m.from ? m.chat.id + ':' + m.from.id : '', wait = tgWait.get(wk); // the bot asked this person to type a number (after picking with buttons)
        if (wait) {
          tgWait.delete(wk);
          // only a reply that starts with the number counts as the answer — anything else is read as a new message
          if (Date.now() - wait.at < TG_WAIT_MS && !TG_BTN[String(text).trim()] && /^\d/.test(tgDigits(String(text).trim()))) { show = wait.show + ' ' + String(text).trim(); text = wait.cmd + ' ' + String(text).trim(); }
        }
        await tgHandle(cfg, m.chat, m.from, text, { replyTo: m.message_id, senderChat: m.sender_chat, show });
      }
    } catch (e) { if (e.name !== 'TimeoutError') logError('telegram bot', e.message || e); await new Promise(r => setTimeout(r, 15000)); }
  }
}
if (!process.env.KUR_NO_TG_BOT) setTimeout(() => { tgLoop(); }, 3000);
// after pressing Start on the new bot, its chat id is in the bot's updates: find it so nobody has to dig for it
route('POST', '/api/whatsapp/telegram-chat', [], async ({ body }) => {
  const tk = str(body.token, 120) || waConfig().telegram_token;
  if (!tk) throw new HttpError(400, 'Paste the bot token first');
  const me = await fetch(`https://api.telegram.org/bot${tk}/getMe`, { signal: AbortSignal.timeout(15000) }).then(r => r.json()).catch(() => ({}));
  if (!me.ok) throw new HttpError(400, me.description || 'Telegram did not accept that token');
  // in a group the bot only sees messages starting with "/" — unless it is an admin of the group or its privacy mode is off (@BotFather → /setprivacy)
  const groupHint = me.result?.can_read_all_group_messages ? '' : 'To ask the bot questions in the group, make the bot an admin of the group (or in @BotFather: /setprivacy → Disable).';
  const pick = c => ({ chat_id: c.chat_id, name: c.name, group: c.type !== 'private', hint: c.type !== 'private' ? groupHint : '' });
  if (tgOffset !== null && tgActiveToken === tk) { // the bot is running and takes the updates itself: use the chats it has heard from
    const last = [...tgSeen.values()].pop();
    if (!last) throw new HttpError(400, 'Nothing heard yet — send /start in the group (or in the bot’s chat), then press this again');
    return pick(last);
  }
  const r = await fetch(`https://api.telegram.org/bot${tk}/getUpdates`, { signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new HttpError(400, j.description || 'Telegram did not accept that token');
  const msg = [...(j.result || [])].reverse().map(u => u.message || u.channel_post || (u.my_chat_member && { chat: u.my_chat_member.chat })).find(m => m && m.chat);
  if (!msg) throw new HttpError(400, 'No message found yet — send /start in the group (or open your bot and press Start), then try again');
  return pick({ chat_id: String(msg.chat.id), name: msg.chat.first_name || msg.chat.title || '', type: msg.chat.type });
});
route('POST', '/api/whatsapp/test', [], async () => {
  const cfg = waConfig();
  if (!waReady(cfg)) throw new HttpError(400, 'Fill in the Telegram bot token and chat id first');
  return { results: await waDeliver(cfg, '🎮 ' + (getSettings().cafe_name || 'crft Play') + '\n✅ رسالة تجريبية — التنبيهات شغالة. هتوصلك رسالة هنا لما أي مكوّن يقرب يخلص، ولما يحصل أي حاجة مهمة.', 'test') };
});

  return { waNotify, waSendSure, stockAlert, tgSendDoc, pdfShift };
};
