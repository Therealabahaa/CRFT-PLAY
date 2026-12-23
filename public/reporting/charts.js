'use strict';

// Chart markup, labels, missing-day handling and pointer interaction.
// one floating tooltip for every chart: the hovered/focused mark carries data-v (value), data-t (title), data-s (detail). textContent only.
function bindTips(root) {
  let tip = $('#rp-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'rp-tip';
    tip.className = 'rp-tip hidden';
    tip.innerHTML = '<b></b><span></span><small></small>';
    document.body.appendChild(tip);
  }
  const show = (el, x, y) => {
    const [v, t, s] = tip.children;
    v.textContent = el.dataset.v;
    t.textContent = el.dataset.t;
    s.textContent = el.dataset.s || '';
    tip.classList.remove('hidden');
    const r = tip.getBoundingClientRect();
    tip.style.left = Math.min(innerWidth - r.width - 8, Math.max(8, x + 12)) + 'px';
    tip.style.top = Math.max(8, y - r.height - 12) + 'px';
  };
  root.addEventListener('pointermove', (e) => {
    const el = e.target.closest('[data-tip]');
    if (el) show(el, e.clientX, e.clientY);
    else tip.classList.add('hidden');
  });
  root.addEventListener('pointerleave', () => tip.classList.add('hidden'));
  root.addEventListener('focusin', (e) => {
    const el = e.target.closest('[data-tip]');
    if (el) {
      const r = el.getBoundingClientRect();
      show(el, r.left + r.width / 2, r.top);
    }
  });
  root.addEventListener('focusout', () => tip.classList.add('hidden'));
}

// column chart: thin (≤24px) bars with a rounded data end, hairline grid, a few axis labels, and a tooltip + focus target per bar.
// opt.avg: a solid hairline at the average with a small label ("typical day"), so above / below average reads at a glance
function colChart(rows, opt = {}) {
  const max = Math.max(0, ...rows.map((r) => r.value)),
    top = niceMax(max);
  if (!top) return `<div class="empty">${opt.empty || tr('No sales in this period')}</div>`;
  const avg =
    opt.avg > 0
      ? `<div class="avgl" style="bottom:${(opt.avg / top) * 100}%"><span>${esc(opt.avgLabel || 'average')} ${esc(repShort(opt.avg))}</span></div>`
      : '';
  const every = Math.max(1, Math.ceil(rows.length / 8));
  const bars = rows
    .map(
      (r) =>
        `<div class="colw" tabindex="0" data-tip="1" data-v="${esc(repFmt(r.value))}" data-t="${esc(r.title)}" data-s="${esc(r.sub || '')}"><i class="bar" style="height:${(r.value / top) * 100}%"></i></div>`
    )
    .join('');
  const xl = rows
    .map(
      (r, i) =>
        `<div class="xl">${i % every === 0 || (i === rows.length - 1 && (rows.length - 1) % every > every / 2) ? `<span>${esc(r.label)}</span>` : ''}</div>`
    )
    .join('');
  return `<div class="plot"><div class="yaxis">${[1, 0.5, 0].map((f) => `<span style="bottom:${f * 100}%">${repShort(top * f)}</span>`).join('')}</div>
    <div class="grid"><u style="bottom:50%"></u><u style="bottom:100%"></u></div><div class="cols">${bars}</div>${avg}</div><div class="xaxis">${xl}</div>`;
}
// horizontal bars: one series, one colour, value (+ share) at the tip
function hBars(rows, { total, dim } = {}) {
  if (!rows.length) return ui('<div class="empty" style="padding:18px">Nothing in this period</div>');
  const max = Math.max(...rows.map((r) => r.value), 1),
    sum = total ?? rows.reduce((a, r) => a + r.value, 0);
  return rows
    .map(
      (
        r
      ) => `<div class="hb"><span class="hn" title="${esc(r.label)}">${esc(r.label)}</span><span class="ht"><i style="width:${Math.max(1.5, (r.value / max) * 100)}%;${r.dim ? 'background:var(--chart-dim)' : ''}"></i></span>
    <span class="hv"><b>${esc(repFmt(r.value))}</b>${sum > 0 ? `<small>${pct(r.value, sum)}%</small>` : ''}</span></div>`
    )
    .join('');
}
function sparkline(vals) {
  if (vals.length < 2 || !vals.some((v) => v > 0)) return '';
  const w = 130,
    h = 40,
    max = Math.max(...vals),
    pts = vals.map((v, i) => [
      4 + (i * (w - 8)) / (vals.length - 1),
      h - 5 - (max ? (v / max) * (h - 12) : 0),
    ]);
  const last = pts[pts.length - 1];
  return `<svg class="rp-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline points="${pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ')}" fill="none" stroke="var(--chart-dim)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${last[0]}" cy="${last[1]}" r="4.5" fill="var(--chart)" stroke="var(--card)" stroke-width="2"/></svg>`;
}
function fillDays(from, to, byDay) {
  const map = new Map(byDay.map((d) => [d.d, d])),
    out = [];
  for (
    let d = from;
    d <= to;
    d = new Date(new Date(d + 'T12:00:00Z').getTime() + 864e5).toISOString().slice(0, 10)
  )
    out.push({ d, orders: map.get(d)?.orders || 0, sales: map.get(d)?.sales || 0 });
  return out;
}
