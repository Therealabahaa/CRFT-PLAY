'use strict';

// Date and weekday grouping, the busy-times map and the findings in plain words.
// ---- Reports: the screen. Everything below is drawn from one server answer (/api/reports/overview). ----
const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5]; // the week starts on Saturday
const DOW_LONG = [
    tr('Sunday'),
    tr('Monday'),
    tr('Tuesday'),
    tr('Wednesday'),
    tr('Thursday'),
    tr('Friday'),
    tr('Saturday'),
  ],
  DOW_SHORT = [tr('Sun'), tr('Mon'), tr('Tue'), tr('Wed'), tr('Thu'), tr('Fri'), tr('Sat')];
const WASTE_LABEL = {
  spillage: tr('Spilled'),
  expired: tr('Expired'),
  damaged: tr('Damaged'),
  preparation: tr('Preparation waste'),
  other: tr('Other'),
  remake: tr('Remade drinks'),
  return: tr('Returned drinks'),
  '': tr('Not said'),
};
// where drinks and snacks are sold
const MIX_LABEL = {
  get dine_in() {
    return say('In the rooms', 'في الأوض');
  },
  get takeaway() {
    return say('Quick sale', 'البيع السريع');
  },
};
const addDay = (d, n) => {
  const t = new Date(d + 'T12:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

// change in a PERCENTAGE (cost, labour…): shown in points, because "% of a %" would confuse
function ptsChip(cur, prev, hasPrev, upGood = false) {
  if (!hasPrev) return '';
  const d = Math.round((cur - prev) * 10) / 10;
  if (Math.abs(d) < 0.5)
    return ui('<span class="rp-delta flat" title="About the same as the previous period">▬ same</span>');
  const up = d > 0,
    good = up === upGood;
  return ui`<span class="rp-delta ${good ? 'good' : 'bad'}" title="Previous period: ${prev}%">${up ? '▲' : '▼'} ${Math.abs(d)} pts</span>`;
}

// long periods are shown by week (or by month) so the bars stay readable
function groupSales(days) {
  const row = (label, title) => ({ label, title, value: 0, parts: [0, 0], minutes: 0 });
  const add = (g, d) => {
    g.value = roundMoney(g.value + d.sales);
    g.parts[0] = roundMoney(g.parts[0] + d.play);
    g.parts[1] = roundMoney(g.value - g.parts[0]);
    g.minutes += d.minutes;
    return g;
  };
  if (days.length <= 62) return { unit: 'day', rows: days.map((d) => add(row(dShort(d.d), dLong(d.d)), d)) };
  const byMonth = days.length > 400,
    lang = document.documentElement.lang,
    groups = new Map();
  for (const d of days) {
    let key = d.d.slice(0, 7);
    if (!byMonth) key = addDay(d.d, -((new Date(d.d + 'T12:00:00').getDay() + 1) % 7));
    if (!groups.has(key)) {
      const month = new Date(key + '-15T12:00:00');
      groups.set(
        key,
        byMonth
          ? row(
              month.toLocaleDateString(lang, { month: 'short', year: '2-digit' }),
              month.toLocaleDateString(lang, { month: 'long', year: 'numeric' })
            )
          : row(dShort(key), tr('Week of ') + dLong(key))
      );
    }
    add(groups.get(key), d);
  }
  return { unit: byMonth ? 'month' : 'week', rows: [...groups.values()] };
}

// the hours a lounge works, in order: it often closes after midnight, so the list starts after the longest quiet stretch
function openHours(active) {
  const on = [...new Set(active)].sort((a, b) => a - b);
  if (!on.length) return [];
  let start = on[0],
    longest = -1;
  on.forEach((h, i) => {
    const gap = (h - on[(i + on.length - 1) % on.length] + 24) % 24 || 24;
    if (gap > longest) [longest, start] = [gap, h];
  });
  const last = on.reduce((a, h) => Math.max(a, (h - start + 24) % 24), 0);
  return Array.from({ length: last + 1 }, (_, i) => (start + i) % 24);
}
const hourSpan = (h) => hLabel(h) + ' – ' + hLabel((h + 1) % 24);
const roomsWord = (n) => say(n + (n === 1 ? ' room' : ' rooms'), n + ' أوضة');
// how many of each weekday the period holds so far
function weekdaysIn(from, to) {
  const n = [0, 0, 0, 0, 0, 0, 0];
  for (let d = from; d <= to && d <= today(); d = addDay(d, 1)) n[new Date(d + 'T12:00:00').getDay()]++;
  return n;
}

// when are the rooms busy? weekday × hour, darker = more rooms in use at that time
function heatmap(r) {
  const hours = openHours(r.play.heat.map((h) => h.h));
  if (!hours.length)
    return `<div class="empty">${say('No playtime in this period', 'مفيش وقت لعب في الفترة دي')}</div>`;
  const days = weekdaysIn(r.from, r.to),
    rooms = new Map(
      r.play.heat.map((x) => [x.dow + ':' + x.h, days[x.dow] ? x.minutes / 60 / days[x.dow] : 0])
    ),
    max = Math.max(...rooms.values()),
    every = hours.length > 14 ? 2 : 1;
  const cell = (dow, h) => {
    const n = rooms.get(dow + ':' + h) || 0;
    return n > 0
      ? `<div class="hc" tabindex="0" data-tip="1" data-v="${esc(roomsWord(Math.round(n * 10) / 10))}" data-t="${DOW_LONG[dow]} ${esc(hourSpan(h))}" data-s="${esc(say('in use on average', 'شغالة في المتوسط'))}" style="opacity:${(0.14 + (0.86 * n) / max).toFixed(2)}"></div>`
      : '<div class="hc e"></div>';
  };
  return `<div class="hm" style="grid-template-columns:50px repeat(${hours.length}, minmax(0, 1fr))"><span></span>${hours.map((h, i) => `<span class="hx">${i % every === 0 ? hLabel(h) : ''}</span>`).join('')}
    ${WEEK_ORDER.map((dow) => `<span class="hl">${DOW_SHORT[dow]}</span>${hours.map((h) => cell(dow, h)).join('')}`).join('')}</div>
    <div class="hm-key"><span>${tr('quiet')}</span><i></i><span>${tr('busiest')}</span></div>`;
}

// plain-language findings, most important first. Each has an icon AND words, never colour alone.
function insightsFor(r, preset) {
  const c = r.current,
    p = r.previous,
    play = r.play,
    before = r.previous_play,
    out = [],
    add = (tone, en, ar) => out.push({ tone, text: say(en, ar) });
  const change = (now, was) => (was > 0 && now > 0 ? Math.round(((now - was) / was) * 100) : 0);
  const time = loungeUI.short;

  const income = change(c.sales, p.sales);
  if (Math.abs(income) >= 5)
    add(
      income > 0 ? 'good' : 'warn',
      `Income is ${income > 0 ? 'up' : 'down'} ${Math.abs(income)}% on the period before (${repFmt(p.sales)} → ${repFmt(c.sales)}).`,
      `الإيراد ${income > 0 ? 'زاد' : 'قل'} ${Math.abs(income)}% عن الفترة اللي قبلها (${repFmt(p.sales)} ← ${repFmt(c.sales)}).`
    );
  const hours = change(play.minutes, before.minutes);
  if (Math.abs(hours) >= 10)
    add(
      hours > 0 ? 'good' : 'warn',
      `Hours played are ${hours > 0 ? 'up' : 'down'} ${Math.abs(hours)}% (${time(before.minutes)} → ${time(play.minutes)}).`,
      `ساعات اللعب ${hours > 0 ? 'زادت' : 'قلت'} ${Math.abs(hours)}% (${time(before.minutes)} ← ${time(play.minutes)}).`
    );
  if (c.shifts_closed && c.cash_short < 0)
    add(
      'warn',
      `Cash drawers were short ${repFmt(-c.cash_short)}. See Staff for who counted.`,
      `الدرج ناقص ${repFmt(-c.cash_short)}. شوف مين اللي عدّ في صفحة الموظفين.`
    );
  if (c.variance > 0 && c.cogs <= 0)
    add(
      'warn',
      'Stock counts found more than everything that was sold. Check the quantities and units. New deliveries belong in Purchases.',
      'الجرد طلّع زيادة أكتر من تكلفة كل اللي اتباع. راجع الكميات والوحدات، وسجل التوريدات الجديدة في المشتريات.'
    );
  if (c.missing_costs)
    out.push({ tone: 'warn', text: tr('Some item costs are missing. Profit may be overstated.') });
  if (play.owed > 0)
    add(
      'warn',
      `${repFmt(play.owed)} of playtime is not paid yet.`,
      `فيه وقت لعب بقيمة ${repFmt(play.owed)} لسه مدفعش.`
    );

  const busiest = play.hours.reduce((a, n, h) => (n > play.hours[a] ? h : a), 0);
  if (play.sessions >= 3)
    add(
      'info',
      `Rooms are busiest ${hourSpan(busiest)}.`,
      `أكتر وقت الأوض بتكون مشغولة: ${hourSpan(busiest)}.`
    );
  const days = r.byWeekday.filter((w) => w.days_open >= 2).sort((a, b) => b.avg_sales - a.avg_sales);
  if (r.days >= 14 && days.length >= 4) {
    const top = days[0],
      low = days[days.length - 1];
    add(
      'info',
      `${DOW_LONG[top.dow]} is your best day, about ${repFmt(top.avg_sales)}. ${DOW_LONG[low.dow]} is the quietest (${repFmt(low.avg_sales)}).`,
      `${DOW_LONG[top.dow]} أحسن يوم عندك، حوالي ${repFmt(top.avg_sales)}. و${DOW_LONG[low.dow]} أهدى يوم (${repFmt(low.avg_sales)}).`
    );
  }
  const idle = play.rooms.filter((x) => !x.sessions && !loungeUI.byId(x.id)?.session); // a room being played in now is not idle
  if (play.sessions >= 3 && idle.length && play.rooms.length > 1)
    add(
      'warn',
      `Nobody played in ${idle
        .slice(0, 3)
        .map((x) => x.name)
        .join(', ')}${idle.length > 3 ? ` and ${idle.length - 3} more` : ''}.`,
      `محدش لعب في ${idle
        .slice(0, 3)
        .map((x) => x.name)
        .join('، ')}${idle.length > 3 ? ` و${idle.length - 3} كمان` : ''}.`
    );
  const kinds = play.kinds.filter((k) => k.kind && k.minutes >= 60).sort((a, b) => b.per_hour - a.per_hour);
  if (kinds.length > 1 && kinds[0].per_hour > kinds[1].per_hour)
    add(
      'info',
      `${loungeUI.kindName(kinds[0].kind)} earns the most for its time: ${repFmt(kinds[0].per_hour)} an hour.`,
      `${loungeUI.kindName(kinds[0].kind)} أكتر نوع بيكسب في الساعة: ${repFmt(kinds[0].per_hour)}.`
    );
  if (r.to === today() && preset === 'month' && c.sales > 0 && r.days >= 3) {
    const d = new Date(),
      length = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    if (length > r.days)
      add(
        'info',
        `At this pace the month ends around ${repFmt(roundMoney((c.sales / r.days) * length))}.`,
        `بالمعدل ده الشهر هيقفل على حوالي ${repFmt(roundMoney((c.sales / r.days) * length))}.`
      );
  }
  const guests = play.customers;
  if (guests.total >= 3 && guests.returning)
    add(
      'good',
      `${guests.returning} of ${guests.total} saved customers came back.`,
      `${guests.returning} من ${guests.total} عميل مسجل رجعوا تاني.`
    );
  const low = r.products
    .filter((x) => x.tracked && x.qty >= 5 && x.sales > 0)
    .map((x) => ({ ...x, margin: Math.round((x.profit / x.sales) * 100) }))
    .sort((a, b) => a.margin - b.margin)[0];
  if (low && low.margin < ownerTools.marginGoal)
    add(
      'warn',
      `${low.name} keeps only ${low.margin}% of its price as profit.`,
      `${low.name} بيسيبلك ${low.margin}% بس من سعره ربح.`
    );
  if (c.waste > c.drinks * 0.03)
    add(
      'warn',
      `Waste cost ${repFmt(c.waste)}, mostly “${WASTE_LABEL[r.wasteBy[0]?.c] ?? tr('Not said')}”.`,
      `الهالك كلّف ${repFmt(c.waste)}، أغلبه «${WASTE_LABEL[r.wasteBy[0]?.c] ?? tr('Not said')}».`
    );
  if (r.stock?.out)
    add('warn', `${r.stock.out} stock items have run out.`, `${r.stock.out} صنف خلص من المخزون.`);
  // what needs attention first, and never a long list
  return [...out.filter((x) => x.tone === 'warn'), ...out.filter((x) => x.tone !== 'warn')].slice(0, 6);
}
