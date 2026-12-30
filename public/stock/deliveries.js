'use strict';

// Inventory → Purchases: every delivery with its money, and what each item cost the last times it was bought.
async function deliveriesPage(el) {
  const t = loungeUI.t,
    { label, head, more, empty, tiles, count, day, open } = StockPages,
    { status, items } = DeliveryWindow,
    { tile } = StockPages;
  freshRange();
  let show = 40;
  const nameOf = (s) => s || t('Supplier not recorded', 'من غير مورد مسجل');
  const load = () =>
    api(
      `/api/inventory/deliveries?from=${inv.rFrom}&to=${inv.rTo}&limit=${show}${inv.supplier == null ? '' : '&supplier=' + encodeURIComponent(inv.supplier)}`
    );
  let d = await load();
  // a supplier picked before who sold nothing in these dates
  if (inv.supplier != null && !d.suppliers.some((s) => s.name === inv.supplier)) {
    inv.supplier = null;
    d = await load();
  }
  const dearer = (p) => p.lines.filter((l) => l.percent >= 5);
  const rows = () =>
    d.rows
      .map(
        (p) =>
          `<tr data-delivery="${p.id}" tabindex="0"><td class="nowrap"><b>${day(p.date)}</b><br><small class="muted">#${p.id}${p.user_name ? ' · ' + esc(p.user_name) : ''}</small></td><td>${p.supplier ? `<b>${esc(p.supplier)}</b>` : '<span class="muted">—</span>'}</td>
      <td class="wide">${items(p.lines)}${dearer(p).length ? `<br><span class="rp-delta bad">▲ ${t(`${dearer(p).length} dearer than before`, `${dearer(p).length} سعره زاد عن اللي قبله`)}</span>` : ''}</td>
      <td class="right nowrap"><b>${moneyN(p.total_cost)}</b></td><td>${status(p)}</td></tr>`
      )
      .join('');
  el.innerHTML = `${tiles(
    tile(
      t('Bought', 'اشتريت بـ'),
      moneyN(d.bought, 0),
      '',
      count(d.count, 'delivery', 'deliveries', 'توريد')
    ),
    tile(
      t('Not paid yet from these', 'لسه عليك منهم'),
      moneyN(d.owed, 0),
      '',
      d.owed ? t('See the bills', 'شوف الفواتير') : t('All paid', 'كله مدفوع'),
      d.owed ? 'dash-warning' : '',
      'bills'
    )
  )}<div class="card">${head(
    tr('Deliveries'),
    t(
      'Press a delivery to see its items and prices, or to correct or remove one that was entered by mistake.',
      'اضغط على التوريد تشوف أصنافه وأسعاره، أو تعدّله أو تمسحه لو اتسجل غلط.'
    ),
    `<button type="button" class="btn primary" id="dl-new">${tr('Receive delivery')}</button>${d.rows.length ? csvBtn('dl-csv') : ''}`
  )}<div class="row wrap stk-filter">${rangeBar()}
    ${
      d.suppliers.length > 1 || inv.supplier != null
        ? `<select id="dl-supplier" aria-label="${tr('Supplier')}"><option value="*">${t('All suppliers', 'كل الموردين')}</option>${d.suppliers
            .map(
              (s, i) =>
                `<option value="${i}" ${s.name === inv.supplier ? 'selected' : ''}>${esc(nameOf(s.name))} · ${moneyN(s.bought, 0)}</option>`
            )
            .join('')}</select>`
        : ''
    }</div>
    <div id="dl-list"></div></div>${
      d.removed.length
        ? `<details class="card" id="dl-removed"><summary><b>${t('Removed deliveries', 'توريدات اتمسحت')} (${d.removed.length})</b></summary>${d.removed
            .map(
              (p) =>
                `<div class="row spread bill-row"><span><b>#${p.id}</b>${p.supplier ? ' ' + esc(p.supplier) : ''} <small class="muted">${day(p.date)}</small><br><small>${items(p.lines, 20)}</small><br><small class="muted">${t('Removed by', 'مسحه')} <bdi>${esc(p.by_name)}</bdi> · <bdi>${fmtDT(p.at)}</bdi>${p.reason ? ' · ' + esc(p.reason) : ''}</small></span><b class="nowrap">${moneyN(p.total)}</b></div>`
            )
            .join('')}</details>`
        : ''
    }`;
  const draw = () => {
    $('#dl-list', el).innerHTML = d.rows.length
      ? `<div class="tbl-wrap"><table class="tbl-cards stk-press"><thead><tr><th>${t('Date', 'التاريخ')}</th><th>${tr('Supplier')}</th><th>${t('Items', 'الأصناف')}</th><th class="right">${tr('Total')}</th><th>${tr('Status')}</th></tr></thead><tbody>${rows()}</tbody></table></div>${more(d.rows.length, d.count)}`
      : empty(tr('Nothing in this period'));
    label(el);
  };
  draw();
  bindRange(el, () => TAB_RENDER.deliveries(el));
  const pickSupplier = $('#dl-supplier', el);
  if (pickSupplier)
    pickSupplier.onchange = safe(() => {
      inv.supplier = pickSupplier.value === '*' ? null : d.suppliers[pickSupplier.value].name;
      return TAB_RENDER.deliveries(el);
    });
  $('#dl-new', el).onclick = () => receiveModal();
  if ($('#dl-csv', el))
    $('#dl-csv', el).onclick = safe(async () => {
      show = 1000;
      const all = await load();
      downloadCSV(
        'deliveries',
        [
          tr('Date'),
          t('No.', 'رقم'),
          tr('Supplier'),
          tr('Item'),
          tr('Quantity'),
          tr('Unit'),
          tr('Cost'),
          tr('Status'),
        ],
        all.rows.flatMap((p) =>
          p.lines.map((l) => [
            p.date,
            p.id,
            p.supplier,
            l.name,
            l.qty,
            tr(l.unit),
            roundMoney(l.cost),
            p.paid ? tr('Paid') : p.owed < p.total_cost ? t('Part paid', 'اتدفع جزء') : tr('Unpaid'),
          ])
        )
      );
    });
  el.onclick = safe(async (e) => {
    const to = e.target.closest('[data-go]')?.dataset.go;
    if (to) return open(to);
    if (e.target.closest('[data-more]')) {
      show += 40;
      d = await load();
      return draw();
    }
    const row = e.target.closest('[data-delivery]');
    if (row) DeliveryWindow.show(d.rows.find((p) => p.id == row.dataset.delivery));
  });
  el.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-delivery]')) e.target.click();
  };
}

async function pricesPage(el) {
  const t = loungeUI.t,
    { label, head, empty, priceOf, perUnit, unitName, change, day } = StockPages;
  const all = (await api('/api/inventory/prices')).filter((g) => g.active);
  const SORTS = [
    ['rise', t('Biggest rise first', 'الأكتر زيادة الأول')],
    ['date', t('Bought last first', 'آخر حاجة اتشترت الأول')],
    ['name', t('By name', 'بالاسم')],
  ];
  const ORDER = {
    rise: (a, b) => (b.percent ?? -1e9) - (a.percent ?? -1e9) || a.name.localeCompare(b.name),
    date: (a, b) => b.list[0].purchase_id - a.list[0].purchase_id,
    name: (a, b) => a.name.localeCompare(b.name),
  };
  const view = (inv.prices ||= { sort: 'rise', q: '' });
  el.innerHTML = `<div class="card">${head(
    t('Purchase prices', 'أسعار الشراء'),
    t(
      'The last price you paid for each item next to the time before. The average price is what your stock and recipes are worked out with. Press an item for its earlier prices.',
      'آخر سعر دفعته في كل صنف جنب المرة اللي قبلها. متوسط السعر هو اللي بيتحسب بيه المخزون والوصفات. اضغط على الصنف تشوف أسعاره القديمة.'
    ),
    all.length ? csvBtn('pr-csv') : ''
  )}
    ${
      all.length
        ? `<div class="row wrap stk-tools"><input type="search" id="pr-q" placeholder="${tr('Search stock')}" aria-label="${tr('Search stock')}" value="${esc(view.q)}"><select id="pr-sort" aria-label="${t('Sort', 'الترتيب')}">${SORTS.map(([k, name]) => `<option value="${k}" ${k === view.sort ? 'selected' : ''}>${name}</option>`).join('')}</select></div>
    <div class="tbl-wrap"><table class="tbl-cards stk-press"><thead><tr><th>${tr('Item')}</th><th class="right">${t('Last price', 'آخر سعر')}</th><th class="right">${t('Than the time before', 'عن المرة اللي قبلها')}</th><th class="right">${t('Average price', 'متوسط السعر')}</th><th>${t('Last bought', 'آخر شراء')}</th></tr></thead><tbody id="pr-rows"></tbody></table></div>`
        : empty(t('The prices show here after the first delivery.', 'الأسعار هتظهر هنا بعد أول توريد.'))
    }</div>`;
  if (!all.length) return;
  const draw = () => {
    const q = view.q.trim().toLowerCase(),
      list = all.filter((g) => g.name.toLowerCase().includes(q)).sort(ORDER[view.sort]);
    $('#pr-rows', el).innerHTML = list.length
      ? list
          .map(
            (g) =>
              `<tr data-price="${g.id}" tabindex="0"><td><b>${esc(g.name)}</b></td><td class="right nowrap">${priceOf(g.price, g.unit)}</td><td class="right nowrap">${change(g.percent, `<span class="muted">${t('First time', 'أول مرة')}</span>`)}</td><td class="right nowrap">${priceOf(g.cost, g.unit)}</td><td>${day(g.date)}${g.supplier ? `<br><small class="muted">${esc(g.supplier)}</small>` : ''}</td></tr>`
          )
          .join('')
      : `<tr><td colspan="5">${empty(tr('Nothing matches'))}</td></tr>`;
    label(el);
  };
  draw();
  $('#pr-q', el).oninput = (e) => {
    view.q = e.target.value;
    draw();
  };
  $('#pr-sort', el).onchange = (e) => {
    view.sort = e.target.value;
    draw();
  };
  $('#pr-csv', el).onclick = () =>
    downloadCSV(
      'purchase-prices',
      [
        tr('Item'),
        tr('Unit'),
        t('Last price', 'آخر سعر'),
        t('The time before', 'المرة اللي قبلها'),
        t('Average price', 'متوسط السعر'),
        t('Last bought', 'آخر شراء'),
        tr('Supplier'),
      ],
      all.map((g) => [
        g.name,
        unitName(g.unit),
        roundMoney(perUnit(g.price, g.unit)),
        g.was == null ? '' : roundMoney(perUnit(g.was, g.unit)),
        roundMoney(perUnit(g.cost, g.unit)),
        g.date,
        g.supplier,
      ])
    );
  const history = (g) =>
    modal({
      wide: true,
      title: `${g.name} — ${t('purchase prices', 'أسعار الشراء')}`,
      body: `<p class="muted" style="margin-top:0">${t('Its average price now is', 'متوسط سعره دلوقتي')} ${priceOf(g.cost, g.unit)}. ${t(`Bought ${g.times} times`, `اتشترى ${g.times} مرة`)}${g.times > g.list.length ? t(`, the last ${g.list.length} are here`, `، ودي آخر ${g.list.length}`) : ''}.</p>
      <div class="tbl-wrap"><table class="rp-table stk-small"><thead><tr><th>${t('Delivery', 'التوريد')}</th><th class="right">${tr('Quantity')}</th><th class="right">${t('Price, and than the time before', 'السعر، وعن المرة اللي قبلها')}</th></tr></thead><tbody>${g.list
        .map((x, i) => {
          const was = g.list[i + 1]?.price;
          return `<tr><td>${dShort(x.date)} ${x.date.slice(0, 4)}<br><small class="muted">#${x.purchase_id}${x.supplier ? ' · ' + esc(x.supplier) : ''}</small></td><td class="right nowrap">${fmtQty(x.qty, g.unit)}</td><td class="right">${priceOf(x.price, g.unit)}${was ? `<br>${change(Math.round((x.price / was - 1) * 1000) / 10)}` : ''}</td></tr>`;
        })
        .join('')}</tbody></table></div>`,
      footer: `<button type="button" class="btn" data-close>${tr('Close')}</button>`,
    });
  el.onclick = (e) => {
    const row = e.target.closest('[data-price]');
    if (row) history(all.find((g) => g.id == row.dataset.price));
  };
  el.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-price]')) e.target.click();
  };
}
Object.assign(TAB_RENDER, { deliveries: deliveriesPage, prices: pricesPage });
