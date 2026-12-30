'use strict';

// Date filters, inventory history and movement reports.
/* ------------------------------ HISTORY ------------------------------ */
// the app can stay open for days: when the date changes, the default period moves with it
function freshRange() {
  if (inv.rDay !== today()) {
    inv.rDay = today();
    inv.rFrom = shiftDay(29);
    inv.rTo = today();
  }
}
const rangeBar =
  () => ui`<div class="row wrap stk-range"><div class="seg" id="rq"><button data-d="0">Today</button><button data-d="6">7 days</button><button data-d="29">30 days</button></div>
  <input type="date" id="rf" value="${inv.rFrom}" aria-label="${loungeUI.t('Start date', 'من تاريخ')}"><span>–</span><input type="date" id="rt" value="${inv.rTo}" aria-label="${loungeUI.t('End date', 'إلى تاريخ')}"></div>`;
function bindRange(el, again) {
  $$('#rq button', el).forEach((b) =>
    b.classList.toggle('on', inv.rTo === today() && inv.rFrom === shiftDay(+b.dataset.d))
  );
  $('#rq', el).onclick = (e) => {
    const b = e.target.closest('button');
    if (b) {
      inv.rFrom = shiftDay(+b.dataset.d);
      inv.rTo = today();
      again();
    }
  };
  $('#rf', el).onchange = (e) => {
    inv.rFrom = e.target.value;
    again();
  };
  $('#rt', el).onchange = (e) => {
    inv.rTo = e.target.value;
    again();
  };
}
const HIST_TYPES = [
  ['', tr('Everything')],
  ['purchase', tr('Deliveries')],
  ['waste', tr('Waste')],
  ['staff_drink', tr('Free drinks')],
  ['adjustments', tr('Counts & fixes')],
];
// what the money total means for each kind of list
const HIST_MONEY = { purchase: 'bought', waste: 'wasted' };
TAB_RENDER.history = async (el) => {
  freshRange();
  if (!HIST_TYPES.some(([k]) => k === inv.hType)) inv.hType = '';
  el.innerHTML = ui`<div class="card">
    <div class="row wrap spread" style="margin-bottom:12px;gap:10px"><div class="seg" id="h-type" style="flex-wrap:wrap">${HIST_TYPES.map(([k, l]) => `<button data-k="${k}" class="${k === inv.hType ? 'on' : ''}">${l}</button>`).join('')}</div>${csvBtn('csv')}</div>
    <div class="row wrap stk-filter">${rangeBar()}
      <select id="h-item" style="width:auto"><option value="">All items</option>${inv.ings.map((g) => `<option value="${g.id}" ${String(g.id) === String(inv.hItem) ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select></div>
    <div id="hsum"></div><div id="hb" class="tbl-wrap"></div></div>`;
  bindRange(el, () => TAB_RENDER.history(el));
  $('#h-type', el).onclick = (e) => {
    const b = e.target.closest('button');
    if (b) {
      inv.hType = b.dataset.k;
      TAB_RENDER.history(el);
    }
  };
  $('#h-item', el).onchange = (e) => {
    inv.hItem = e.target.value;
    load();
  };
  const DAY = 60; // entries shown at first, and with each "Show more"
  const load = safe(async () => {
    let show = DAY;
    const rows = await api(
      `/api/inventory/movements?from=${inv.rFrom}&to=${inv.rTo}&limit=1000${inv.hItem ? '&ingredient_id=' + inv.hItem : ''}${inv.hType ? '&type=' + inv.hType : '&no_sales=1'}`
    );
    const costOf = (x) =>
      ['purchase', 'waste', 'staff_drink'].includes(x.type) && x.unit_cost
        ? Math.abs(x.change) * x.unit_cost
        : null;
    const total = inv.hType && HIST_MONEY[inv.hType] ? rows.reduce((a, x) => a + (costOf(x) || 0), 0) : null;
    $('#hsum', el).innerHTML = rows.length
      ? ui`<div class="existing" style="margin-bottom:10px">${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}${total !== null ? ` · <b>${moneyN(total)}</b> ${HIST_MONEY[inv.hType]}` : ''}</div>`
      : '';
    // a heading for each day, and what happened under it; the newest first
    const list = () => {
      let last = '';
      return rows
        .slice(0, show)
        .map((x) => {
          const d = describeMove(x),
            c = costOf(x),
            day = utc(x.created_at).toLocaleDateString('sv'),
            head = day === last ? '' : `<tr class="stk-day"><th colspan="4">${esc(dLong(day))}</th></tr>`;
          last = day;
          return `${head}<tr><td><b>${esc(x.ingredient)}</b><br><small class="muted">${[fmtTime(x.created_at), x.user_name].filter(Boolean).map(esc).join(' · ')}</small></td><td>${esc(d.title)}${d.detail ? `<br><small class="muted">${esc(d.detail)}</small>` : ''}${x.can_drawer ? ui`<br><button class="btn small" data-drawer="${x.purchase_id}" title="It was paid with cash from the till: take it out of the open shift's drawer">🗄 It was paid from the counter</button>` : ''}${x.type === 'purchase' && x.purchase_id ? `<br><button class="btn small" data-delivery="${x.purchase_id}">${loungeUI.t('Open, correct or remove', 'افتحه أو عدّله أو امسحه')}</button>` : ''}</td>
        <td class="right nowrap" style="color:${x.change < 0 ? 'var(--bad)' : 'var(--ok)'}"><b>${fmtSigned(x.change, x.unit)}</b></td><td class="right nowrap">${c === null ? '' : moneyN(c)}</td></tr>`;
        })
        .join('');
    };
    const draw = () => {
      $('#hb', el).innerHTML = rows.length
        ? ui`<table class="tbl-cards stk-moves"><thead><tr><th>Item</th><th>What happened</th><th class="right">${loungeUI.t('Change', 'التغير')}</th><th class="right">Cost</th></tr></thead><tbody>${list()}</tbody></table>${StockPages.more(Math.min(show, rows.length), rows.length)}`
        : ui('<div class="empty">Nothing in this period</div>');
      StockPages.label(el);
    };
    draw();
    $('#hb', el).onclick = safe(async (e) => {
      if (e.target.closest('[data-more]')) {
        show += DAY;
        return draw();
      }
      const delivery = e.target.closest('[data-delivery]');
      if (delivery) return DeliveryWindow.open(delivery.dataset.delivery);
      const b = e.target.closest('[data-drawer]');
      if (!b) return;
      const pid = Number(b.dataset.drawer),
        total = rows.filter((r) => r.purchase_id === pid).reduce((a, r) => a + (costOf(r) || 0), 0);
      if (
        !(await confirmBox(
          ui`Delivery #${pid} was paid with cash from the till? Its whole amount (${moneyN(total)}) will be taken out of the open shift's drawer, so the cashier isn't short when the drawer is counted.`,
          tr('🗄 Yes, from the counter')
        ))
      )
        return;
      const r = await api(`/api/purchases/${pid}/from-drawer`, 'POST');
      toast(ui`${moneyN(r.amount)} taken out of shift #${r.shift_id}’s drawer ✔`);
      load();
    });
    $('#csv', el).onclick = () =>
      downloadCSV(
        'stock-history',
        [
          tr('Date'),
          tr('Item'),
          tr('What happened'),
          loungeUI.t('Change', 'التغير'),
          tr('Unit'),
          tr('Details'),
          tr('Cost'),
          tr('By'),
        ],
        rows.map((x) => {
          const d = describeMove(x),
            c = costOf(x);
          return [
            x.created_at,
            x.ingredient,
            d.title,
            x.change,
            x.unit,
            d.detail,
            c === null ? '' : roundMoney(c),
            x.user_name || '',
          ];
        })
      );
  });
  load();
};

/* ------------------------------ STOCK CHECK (Counts and waste → Where it went) ------------------------------ */
const REPORT = {
  async trace(el) {
    const draw = safe(async () => {
      const [r, rec] = await Promise.all([
        api(`/api/inventory/trace?from=${inv.rFrom}&to=${inv.rTo}`),
        api('/api/inventory/reconcile'),
      ]);
      const rows = r.rows.filter(
        (x) =>
          x.active ||
          x.opening ||
          x.closing ||
          x.purchased ||
          x.sold ||
          x.staff_drinks ||
          x.waste ||
          x.adjustments
      );
      const q = (v) => (v === 0 ? '<span class="muted">—</span>' : null);
      $('#tb', el).innerHTML =
        ui`${rec.drift.length ? ui`<div class="card" style="border-color:var(--bad);margin-bottom:12px">⚠ Some stock numbers don’t match their history: ${rec.drift.map((d) => `<b>${esc(d.name)}</b> (${fmtSigned(d.diff, d.unit)})`).join(', ')} <button class="btn small" id="repair">Repair from history</button></div>` : ui('<div class="muted" style="margin-bottom:10px">✔ Everything adds up: every stock number matches its recorded history.</div>')}
        <table class="tbl-cards stk-press"><thead><tr><th>Item</th><th class="right">Started with</th><th class="right">+ Delivered</th><th class="right">± Batches</th><th class="right">− Sold</th><th class="right">− ${tr('Free drinks')}</th><th class="right">− Wasted</th><th class="right">± Corrections</th><th class="right">= Should have now</th><th class="right">Last counted</th></tr></thead><tbody>
        ${rows
          .map(
            (
              x
            ) => `<tr data-id="${x.id}" style="cursor:pointer"><td><b>${esc(x.name)}</b></td><td class="right">${fmtQty(x.opening, x.unit)}</td><td class="right" style="color:var(--ok)">${q(x.purchased) || '+' + fmtQty(x.purchased, x.unit)}</td><td class="right">${q(x.produced - x.batch_use) || fmtSigned(x.produced - x.batch_use, x.unit)}</td>
        <td class="right">${q(x.sold) || '−' + fmtQty(x.sold, x.unit)}</td><td class="right">${q(x.staff_drinks) || '−' + fmtQty(x.staff_drinks, x.unit)}</td><td class="right" style="color:var(--bad)">${q(x.waste) || '−' + fmtQty(x.waste, x.unit)}</td><td class="right">${q(x.adjustments) || fmtSigned(x.adjustments, x.unit)}</td><td class="right"><b>${fmtQty(x.closing, x.unit)}</b></td>
        <td class="right nowrap">${x.last_count ? `${fmtQty(x.last_count.counted_qty, x.unit)}<br><small class="muted">${fmtDT(x.last_count.created_at)} · ${x.last_count.difference ? fmtSigned(x.last_count.difference, x.unit) : loungeUI.t('matched', 'مطابق')}</small>` : ui('<span class="muted">never</span>')}</td></tr>`
          )
          .join('')}</tbody></table>
        <p class="muted" style="font-size:13px;margin:12px 0 0"><b>Started with + delivered ± batches − sold − free drinks − wasted ± corrections = what you should have.</b> Count the shelf with Stock → 🔢 Count stock to compare. Click an item for its details.</p>`;
      StockPages.label(el);
      const rp = $('#repair', el);
      if (rp)
        rp.onclick = safe(async () => {
          if (
            await confirmBox(tr('Reset these stock numbers to match their recorded history?'), tr('Repair'))
          ) {
            await api('/api/inventory/reconcile', 'POST');
            toast(tr('Repaired'));
            draw();
          }
        });
      $('#tb', el).onclick = (e) => {
        const tr = e.target.closest('tr[data-id]');
        if (tr) itemCard(tr.dataset.id);
      };
      $('#csv', el).onclick = () =>
        downloadCSV(
          'where-it-went',
          [
            tr('Item'),
            tr('Unit'),
            tr('Started with'),
            tr('Delivered'),
            tr('Batches made'),
            tr('Used in batches'),
            tr('Sold'),
            tr('Free drinks'),
            tr('Wasted'),
            tr('Corrections'),
            tr('Should have now'),
            tr('Last counted'),
            tr('Last count difference'),
          ],
          rows.map((x) => [
            x.name,
            x.unit,
            x.opening,
            x.purchased,
            x.produced,
            x.batch_use,
            x.sold,
            x.staff_drinks,
            x.waste,
            x.adjustments,
            x.closing,
            x.last_count?.counted_qty ?? '',
            x.last_count?.difference ?? '',
          ])
        );
    });
    el.innerHTML = ui`<div class="card tbl-wrap"><div class="row spread" style="margin-bottom:8px"><h3>Where did my stock go?</h3>${csvBtn('csv')}</div>${rangeBar()}<div id="tb"></div></div>`;
    bindRange(el, () => REPORT.trace(el));
    draw();
  },
};
