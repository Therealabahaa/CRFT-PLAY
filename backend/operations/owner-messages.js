'use strict';

// Two messages to the owners on Telegram: a discount someone gave, and the summary of each day.
// The summary goes out just after midnight. If crft Play was closed then (or offline), it goes out when it is next open.
module.exports = function ownerMessages({
  db,
  playtime,
  reportTotals,
  arMoney,
  waWhen,
  waNotify,
  sendSure,
  wants,
  logError,
  away = () => false, // another copy of the lounge sends the summary (backend/sync)
}) {
  // ---- 🏷 a discount ----
  // order: as it is now (orderFull) · before: as it was, when it was edited · room + givenBy: the time of a room, when its clock stops
  function discountGiven(order, user, { before = null, room = '', givenBy = '' } = {}) {
    const type = order.discount_type === 'percent' ? 'percent' : 'amount';
    const value = Number(order.discount_value) || 0;
    if (before && (Number(before.discount_value) || 0) === value && (before.discount_type === 'percent' ? 'percent' : 'amount') === type) return;
    const promo = Number(order.promo_saving) || 0; // the menu's own offers are nobody's gift
    const off = order.discount - promo;
    if (!(value > 0 && off > 0)) return;
    const full = order.subtotal - promo;
    const free = off >= full - 0.001;
    const what = free ? 'مجاني' : type === 'percent' ? `خصم ${value}%` : `خصم ${arMoney(off)}`;
    const where = room
      ? `وقت ${room}`
      : `طلب #${order.number} (${order.table_name || (order.type === 'takeaway' ? 'بيع سريع' : 'على المكان')})`;
    const lines = [`🏷 ${what} — ${where}`];
    if (room && order.guest_name) lines.push(`العميل: ${order.guest_name}`);
    if (!room) lines.push(...order.items.slice(0, 15).map((i) => `• ${i.qty}× ${i.name}`));
    lines.push(`قبل الخصم ${arMoney(full)} · بعد الخصم ${arMoney(full - off)}${free ? '' : ` (أقل ${arMoney(off)})`}`);
    lines.push(
      givenBy && givenBy !== user.name
        ? `الخصم من ${givenBy} · قفل الوقت ${user.name} — ${waWhen()}`
        : `بواسطة ${user.name} — ${waWhen()}`
    );
    waNotify('discounts', lines.join('\n'));
  }

  // ---- 🌙 the day ----
  const MOST_ROOMS = 30; // a Telegram message has a longest length
  const dayOf = (d) => d.toLocaleDateString('sv');
  const shift = (day, n) => {
    const [y, m, d] = day.split('-').map(Number);
    return dayOf(new Date(y, m - 1, d + n));
  };
  const length = (m) => (m >= 60 ? `${Math.floor(m / 60)} س ${Math.floor(m % 60)} د` : `${Math.floor(m)} د`);

  // The text for one day, the same figures as Reports. Empty when nothing happened (a day off).
  function daySummary(day) {
    const play = playtime.report(day, day),
      c = reportTotals(day, day);
    if (!play.sessions && !play.cancelled && !c.sales && !c.refunds) return '';
    const [y, m, d] = day.split('-').map(Number);
    const title = new Date(y, m - 1, d).toLocaleDateString('ar-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });
    const used = play.rooms.filter((r) => r.sessions || r.revenue || r.drinks),
      idle = play.rooms.filter((r) => !used.includes(r));
    const lines = [
      `🌙 ملخص يوم ${title}`,
      '',
      `💰 الإيراد: ${arMoney(c.sales)}`,
      `🎮 وقت اللعب: ${arMoney(play.revenue)} — ${length(play.minutes)} · ${play.sessions} مرة`,
      `🥤 المشروبات والسناكس: ${arMoney(play.drinks)}`,
    ];
    if (play.owed) lines.push(`⏳ وقت لسه مدفعش: ${arMoney(play.owed)}`);
    if (used.length) {
      lines.push('', 'الأوض:');
      for (const r of used.slice(0, MOST_ROOMS))
        lines.push(`• ${r.name} — ${length(r.minutes)} · ${arMoney(r.revenue)}${r.drinks ? ` + مشروبات ${arMoney(r.drinks)}` : ''}`);
      if (used.length > MOST_ROOMS) lines.push(`… و${used.length - MOST_ROOMS} كمان`);
    }
    if (used.length && idle.length)
      lines.push(`محدش لعب في: ${idle.slice(0, MOST_ROOMS).map((r) => r.name).join('، ')}`);
    const rest = [
      c.discounts && `🏷 خصومات: ${arMoney(c.discounts)}`,
      play.cancelled && `❌ وقت اتلغى: ${play.cancelled} (${length(play.cancelled_minutes)})`,
      c.refunds && `↩️ مرتجعات: ${c.refunds} (${arMoney(c.refunds_amount)})`,
      c.op_expenses && `المصاريف: ${arMoney(c.op_expenses)}`,
      `${c.net < 0 ? '🔻' : '✅'} صافي الربح: ${arMoney(c.net)}`,
    ].filter(Boolean);
    lines.push('', ...rest);
    return lines.join('\n');
  }

  const lastSent = () => db.prepare("SELECT value FROM settings WHERE key = 'daily_summary_sent'").get()?.value || '';
  const markSent = (day) =>
    db.prepare("INSERT INTO settings(key, value) VALUES ('daily_summary_sent', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(day);
  let busy = false,
    waitUntil = 0;
  // Sends every finished day not sent yet, a week back at most. A day that did not go through is tried again in half an hour.
  async function sendDays(now = new Date()) {
    if (away() || busy || now.getTime() < waitUntil) return;
    busy = true;
    try {
      const yesterday = shift(dayOf(now), -1),
        last = lastSent();
      // switched off, just set up, or this PC's date was wrong: start from today, never with a pile of old days
      if (!wants('daily') || !last || last > yesterday) {
        if (last !== yesterday) markSent(yesterday);
        return;
      }
      const oldest = shift(yesterday, -6);
      for (let day = shift(last, 1) < oldest ? oldest : shift(last, 1); day <= yesterday; day = shift(day, 1)) {
        const text = daySummary(day);
        if (text && !(await sendSure('daily', text))) {
          waitUntil = now.getTime() + 30 * 60000;
          return;
        }
        markSent(day);
      }
    } catch (e) {
      waitUntil = now.getTime() + 30 * 60000;
      logError('daily summary', e);
    } finally {
      busy = false;
    }
  }
  function startClock() {
    const every = Number(process.env.KUR_SUMMARY_EVERY) || 60000; // the tests do not wait a minute
    setTimeout(() => sendDays(), Math.min(4000, every)).unref();
    setInterval(() => sendDays(), every).unref();
  }

  return { discountGiven, daySummary, sendDays, startClock };
};
