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
// opt.series: names for stacked bars; each row then has parts, one number for each name, from the bottom up
// opt.fmt: how a value is written (money when left out)
function colChart(rows, opt = {}) {
  const fmt = opt.fmt || repFmt,
    max = Math.max(0, ...rows.map((r) => r.value)),
    top = niceMax(max);
  if (!top) return `<div class="empty">${opt.empty || tr('No sales in this period')}</div>`;
  const avg =
    opt.avg > 0
      ? `<div class="avgl" style="bottom:${(opt.avg / top) * 100}%"><span>${esc(opt.avgLabel || 'average')} ${esc(opt.fmt ? fmt(opt.avg) : repShort(opt.avg))}</span></div>`
      : '';
  const every = Math.max(1, Math.ceil(rows.length / 8));
  const legend = opt.series
    ? `<div class="legend">${opt.series.map((name, i) => `<span><i class="s${i + 1}"></i>${esc(name)}</span>`).join('')}</div>`
    : '';
  const parts = (r) =>
    opt.series
      ? r.parts.map((v, i) => (v > 0 ? `<b class="s${i + 1}" style="flex:${v}"></b>` : '')).join('')
      : '';
  const detail = (r) =>
    [
      opt.series && r.value ? opt.series.map((name, i) => name + ' ' + fmt(r.parts[i])).join(' · ') : '',
      r.sub,
    ]
      .filter(Boolean)
      .join(' · ');
  const bars = rows
    .map(
      (r) =>
        `<div class="colw" tabindex="0" data-tip="1" data-v="${esc(fmt(r.value))}" data-t="${esc(r.title)}" data-s="${esc(detail(r))}"><i class="bar ${opt.series ? 'stack' : ''}" style="height:${(r.value / top) * 100}%">${parts(r)}</i></div>`
    )
    .join('');
  const xl = rows
    .map(
      (r, i) =>
        `<div class="xl">${i % every === 0 || (i === rows.length - 1 && (rows.length - 1) % every > every / 2) ? `<span>${esc(r.label)}</span>` : ''}</div>`
    )
    .join('');
  const tick = (n) => (top < 5 ? String(Math.round(n * 100) / 100) : repShort(n));
  return `${legend}<div class="plot"><div class="yaxis">${[1, 0.5, 0].map((f) => `<span style="bottom:${f * 100}%">${tick(top * f)}</span>`).join('')}</div>
    <div class="grid"><u style="bottom:50%"></u><u style="bottom:100%"></u></div><div class="cols">${bars}</div>${avg}</div><div class="xaxis">${xl}</div>`;
}
// horizontal bars: one series, one colour, value (+ share) at the tip
function hBars(rows, { total } = {}) {
  if (!rows.length) return ui('<div class="empty" style="padding:18px">Nothing in this period</div>');
  const max = Math.max(...rows.map((r) => r.value), 1),
    sum = total ?? rows.reduce((a, r) => a + r.value, 0);
  return rows
    .map(
      (
        r
      ) => `<div class="hb"><span class="hn" title="${esc(r.label)}">${esc(r.label)}</span><span class="ht"><i style="width:${Math.max(1.5, (r.value / max) * 100)}%"></i></span>
    <span class="hv"><b>${esc(repFmt(r.value))}</b>${sum > 0 ? `<small>${pct(r.value, sum)}%</small>` : ''}</span></div>`
    )
    .join('');
}
// every day of the period, the quiet ones too, with its income and the minutes played
function fillDays(from, to, byDay, minutes = {}) {
  const map = new Map(byDay.map((d) => [d.d, d])),
    out = [];
  for (
    let d = from;
    d <= to;
    d = new Date(new Date(d + 'T12:00:00Z').getTime() + 864e5).toISOString().slice(0, 10)
  )
    out.push({ d, sales: map.get(d)?.sales || 0, play: map.get(d)?.play || 0, minutes: minutes[d] || 0 });
  return out;
}
