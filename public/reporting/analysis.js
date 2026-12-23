'use strict';

// Date and weekday grouping, sales heatmap and insight calculations.
// ---- Reports: the screen. Everything below is drawn from one server answer (/api/reports/overview). ----
const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5]; // the café week starts on Saturday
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
const MIX_LABEL = {
  get delivery() {
    return cafeUI.own();
  },
  takeaway: tr('Takeaway'),
  dine_in: tr('Dine in'),
  talabat: tr('Delivery'),
};
const addDay = (d, n) => {
  const t = new Date(d + 'T12:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

// change in a PERCENTAGE (food cost, labour…): shown in points, because "% of a %" would confuse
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
  if (days.length <= 62)
    return {
      unit: 'day',
      rows: days.map((d) => ({
        label: dShort(d.d),
        title: dLong(d.d),
        value: d.sales,
        sub: d.orders + tr(' orders'),
        orders: d.orders,
      })),
    };
  const byMonth = days.length > 400,
    groups = new Map();
  for (const d of days) {
    let key, label, title;
    if (byMonth) {
      key = d.d.slice(0, 7);
      const dt = new Date(key + '-15T12:00:00');
      label = dt.toLocaleDateString(document.documentElement.lang, { month: 'short', year: '2-digit' });
      title = dt.toLocaleDateString(document.documentElement.lang, { month: 'long', year: 'numeric' });
    } else {
      const back = (new Date(d.d + 'T12:00:00').getDay() + 1) % 7;
      key = addDay(d.d, -back);
      label = dShort(key);
      title = tr('Week of ') + dLong(key);
    }
    const g = groups.get(key) || { label, title, value: 0, orders: 0 };
    g.value += d.sales;
    g.orders += d.orders;
    groups.set(key, g);
  }
  return {
    unit: byMonth ? 'month' : 'week',
    rows: [...groups.values()].map((g) => ({
      ...g,
      value: roundMoney(g.value),
      sub: g.orders + tr(' orders'),
    })),
  };
}

// when are customers here? weekday × hour, darker = busier (average per day that weekday was open)
function heatmap(r) {
  if (!r.heat.length) return ui('<div class="empty">No sales in this period</div>');
  const dayInfo = new Map(r.byWeekday.map((w) => [w.dow, w]));
  const hs = r.heat.map((h) => h.h),
    lo = Math.max(0, Math.min(...hs) - 0),
    hi = Math.min(23, Math.max(...hs) + 0);
  const cell = new Map(r.heat.map((h) => [h.dow + ':' + h.h, h]));
  const val = (dow, h) => {
    const c = cell.get(dow + ':' + h),
      di = dayInfo.get(dow);
    return c && di && di.days_open ? c.sales / di.days_open : 0;
  };
  let max = 0;
  for (const dow of WEEK_ORDER) for (let h = lo; h <= hi; h++) max = Math.max(max, val(dow, h));
  const cols = hi - lo + 1,
    every = cols > 14 ? 2 : 1;
  let out = `<div class="hm" style="grid-template-columns:34px repeat(${cols}, minmax(0, 1fr))"><span></span>${Array.from({ length: cols }, (_, i) => `<span class="hx">${i % every === 0 ? hLabel(lo + i) : ''}</span>`).join('')}`;
  for (const dow of WEEK_ORDER) {
    out += `<span class="hl">${DOW_SHORT[dow]}</span>`;
    for (let h = lo; h <= hi; h++) {
      const v = val(dow, h),
        c = cell.get(dow + ':' + h),
        di = dayInfo.get(dow);
      out +=
        v > 0 && max > 0
          ? `<div class="hc" tabindex="0" data-tip="1" data-v="${esc(ui`${repFmt(v)} on average`)}" data-t="${DOW_LONG[dow]} ${esc(hLabel(h))} – ${esc(hLabel((h + 1) % 24))}" data-s="${esc(ui`${Math.round((c.orders / di.days_open) * 10) / 10} orders per ${DOW_LONG[dow]}`)} · ${esc(di.days_open === 1 ? tr('1 day counted') : ui`${di.days_open} days counted`)}" style="opacity:${(0.14 + (0.86 * v) / max).toFixed(2)}"></div>`
          : '<div class="hc e"></div>';
    }
  }
  return out + ui`</div><div class="hm-key"><span>quiet</span><i></i><span>busiest</span></div>`;
}

// plain-language findings, most important first. Each has an icon AND words, never colour alone.
function insightsFor(r, preset) {
  const c = r.current,
    p = r.previous,
    out = [],
    add = (tone, text) => out.push({ tone, text });
  const hasPrev = p.sales > 0;
  if (hasPrev && c.sales > 0) {
    const ch = ((c.sales - p.sales) / p.sales) * 100;
    if (Math.abs(ch) >= 5)
      add(
        ch > 0 ? 'good' : 'warn',
        ui`Sales are ${ch > 0 ? tr('up') : tr('down')} ${Math.abs(Math.round(ch))}% on the previous ${r.days === 1 ? tr('day') : r.days + tr(' days')} (${repFmt(p.sales)} → ${repFmt(c.sales)}).`
      );
  }
  if (c.shifts_closed && c.cash_short < 0)
    add(
      'warn',
      ui`Cash drawers were short ${repFmt(-c.cash_short)} over ${c.shifts_closed} closed shift${c.shifts_closed === 1 ? '' : 's'}${c.cash_over ? ui` (and over ${repFmt(c.cash_over)} at other times)` : ''}. Check who counted.`
    );
  else if (c.shifts_closed >= 3 && c.cash_over_short === 0)
    add('good', ui`All ${c.shifts_closed} closed drawers balanced exactly.`);
  if (c.variance > 0 && c.cogs <= 0)
    add(
      'warn',
      cafeUI.t(
        'Stock checks offset the entire cost of paid items. Check the quantities and units. New deliveries belong in Purchases.',
        'عوضت تسويات الجرد كامل تكلفة المبيعات المدفوعة. راجع الكميات والوحدات وسجل التوريدات الجديدة في المشتريات.'
      )
    );
  if (c.missing_costs) {
    add('warn', tr('Some item costs are missing. Profit may be overstated.'));
  } else if (c.sales > 0 && c.cogs > 0) {
    if (hasPrev && !p.missing_costs && p.food_cost_pct && Math.abs(c.food_cost_pct - p.food_cost_pct) >= 2)
      add(
        c.food_cost_pct > p.food_cost_pct ? 'warn' : 'good',
        ui`Food cost ${c.food_cost_pct > p.food_cost_pct ? tr('rose') : tr('fell')} to ${c.food_cost_pct}% of sales (was ${p.food_cost_pct}%).`
      );
    else add('info', cafeUI.t('Stock cost', 'تكلفة المخزون') + ' · ' + c.food_cost_pct + tr('% of sales'));
  }
  const lowM = r.products
    .filter((x) => x.tracked && x.qty >= 5 && x.sales > 0)
    .map((x) => ({ ...x, m: (x.profit / x.sales) * 100 }))
    .sort((a, b) => a.m - b.m)[0];
  if (lowM && lowM.m < ownerTools.marginGoal)
    add(
      'warn',
      ui`${lowM.name} keeps only ${Math.round(lowM.m)}% of its price as profit (${lowM.qty} sold). Its price or recipe may need a look.`
    );
  if (c.discounts > 0) {
    add(
      'info',
      cafeUI.t('Discounts given', 'الخصومات') +
        ' · ' +
        repFmt(c.discounts) +
        ' (' +
        c.discount_pct +
        '%) · ' +
        CafeReports.sources(c)
          .map(([k, v]) => k + ' ' + repFmt(v))
          .join(' · ')
    );
  }
  if (r.to === today() && preset === 'month' && c.sales > 0 && r.days >= 3) {
    const d = new Date(),
      dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(),
      left = dim - r.days;
    if (left > 0)
      add(
        'info',
        ui`At this pace the month ends around ${repFmt((c.sales / r.days) * dim)} in sales (${repFmt(c.sales)} after ${r.days} days; ${left} to go).`
      );
  }
  const wd = r.byWeekday.filter((w) => w.days_open >= 2);
  if (r.days >= 14 && wd.length >= 4) {
    const sorted = [...wd].sort((a, b) => b.avg_sales - a.avg_sales),
      openDays = wd.reduce((a, w) => a + w.days_open, 0),
      typical = openDays ? wd.reduce((a, w) => a + w.sales, 0) / openDays : 0;
    if (typical > 0)
      add(
        'info',
        ui`${DOW_LONG[sorted[0].dow]}s are your best day — about ${repFmt(sorted[0].avg_sales)} (${Math.round((sorted[0].avg_sales / typical - 1) * 100)}% above a typical day). ${DOW_LONG[sorted[sorted.length - 1].dow]}s are the quietest (${repFmt(sorted[sorted.length - 1].avg_sales)}).`
      );
  }
  if (r.byHour.length >= 3 && c.sales > 0) {
    const hs = [...r.byHour].sort((a, b) => b.sales - a.sales),
      top3 = hs.slice(0, 3),
      share = Math.round(
        (top3.reduce((a, h) => a + h.sales, 0) / r.byHour.reduce((a, h) => a + h.sales, 0)) * 100
      );
    add(
      'info',
      ui`Busiest hour: ${hLabel(hs[0].h)} – ${hLabel((hs[0].h + 1) % 24)}. The 3 busiest hours bring ${share}% of your sales.`
    );
  }
  if (r.products.length) {
    const top = [...r.products].sort((a, b) => b.sales - a.sales)[0],
      tot = r.products.reduce((a, x) => a + x.sales, 0),
      best = r.products.filter((x) => x.tracked).sort((a, b) => b.profit - a.profit)[0];
    add(
      'info',
      ui`${top.name} is your top seller: ${tot > 0 ? Math.round((top.sales / tot) * 100) : 0}% of item sales (${top.qty} sold).${best && best.name !== top.name ? ui` The most profit comes from ${best.name} (${repFmt(best.profit)}).` : ''}`
    );
  }
  if (c.waste > 0 && r.wasteBy.length)
    add(
      c.waste > c.sales * 0.03 ? 'warn' : 'info',
      ui`Waste cost ${repFmt(c.waste)}; the biggest cause is “${WASTE_LABEL[r.wasteBy[0].c] ?? r.wasteBy[0].c}” (${repFmt(r.wasteBy[0].cost)}).`
    );
  if (r.stock && r.stock.out > 0)
    add(
      'warn',
      ui`${r.stock.out} ingredient${r.stock.out === 1 ? ' is' : tr('s are')} out of stock${r.stock.low ? ui` and ${r.stock.low} running low` : ''} — see Inventory.`
    );
  else if (r.stock && r.stock.low > 0)
    add(
      'info',
      ui`${r.stock.low} ingredient${r.stock.low === 1 ? ' is' : tr('s are')} running low — see Inventory.`
    );
  return out.slice(0, 8);
}
