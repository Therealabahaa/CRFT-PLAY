'use strict';

// Report periods, shared filters and localized metrics.
// One filter row scopes everything below it. Leads with one hero figure (net sales), then a short KPI row with change vs the previous period of
// the same length, a profit & loss, and only the charts a café acts on. One chart colour (brand maroon), thin rounded bars, hover tooltips.
const shiftDay = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toLocaleDateString('sv');
};
const REP_PRESETS = [
  ['today', tr('Today')],
  ['yesterday', tr('Yesterday')],
  ['week', tr('Last 7 days')],
  ['month', tr('This month')],
  ['lastmonth', tr('Last month')],
  ['custom', tr('Custom')],
];
function presetRange(p) {
  const t = today(),
    now = new Date();
  if (p === 'today') return [t, t];
  if (p === 'yesterday') return [shiftDay(1), shiftDay(1)];
  if (p === 'week') return [shiftDay(6), t];
  if (p === 'month') return [t.slice(0, 8) + '01', t];
  if (p === 'lastmonth') {
    const a = new Date(now.getFullYear(), now.getMonth() - 1, 1),
      b = new Date(now.getFullYear(), now.getMonth(), 0);
    return [a.toLocaleDateString('sv'), b.toLocaleDateString('sv')];
  }
  return [rep.from, rep.to];
}
const rep = {
  preset: 'week',
  from: shiftDay(6),
  to: today(),
  day: today(),
  data: null,
  trend: 'main',
  sort: 'sales',
  all: false,
};
const repFmt = money;
const repShort = (n) => {
  n = Number(n) || 0;
  return Math.abs(n) >= 1e6
    ? +(n / 1e6).toFixed(1) + tr('M')
    : Math.abs(n) >= 1e3
      ? +(n / 1e3).toFixed(1) + tr('K')
      : String(Math.round(n));
};
const dShort = (d) =>
  new Date(d + 'T12:00:00').toLocaleDateString(document.documentElement.lang, {
    day: 'numeric',
    month: 'short',
  });
const dLong = (d) =>
  new Date(d + 'T12:00:00').toLocaleDateString(document.documentElement.lang, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
const hLabel = (h) =>
  (h % 12 || 12) +
  (document.documentElement.lang === 'ar' ? ' ' + tr(h < 12 ? 'AM' : 'PM') : h < 12 ? 'am' : 'pm');
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
function niceMax(v) {
  if (v <= 0) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(v))),
    f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

// change vs the previous period. Colour = direction × whether "up" is good; always an arrow + words, never colour alone.
function deltaChip(cur, prev, upGood = true, fmt = repFmt) {
  if (!prev && !cur) return '';
  if (!prev) return ui`<span class="rp-delta flat" title="Nothing in the previous period">new</span>`;
  const ch = (cur - prev) / Math.abs(prev);
  if (Math.abs(ch) < 0.005)
    return ui`<span class="rp-delta flat" title="Same as the previous period">▬ 0%</span>`;
  const up = ch > 0,
    good = up === upGood;
  return ui`<span class="rp-delta ${good ? 'good' : 'bad'}" title="Previous period: ${esc(fmt(prev))}">${up ? '▲' : '▼'} ${Math.abs(Math.round(ch * 100))}%</span>`;
}
