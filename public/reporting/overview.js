'use strict';

// Render the report dashboard, staff sales and balance reconciliation.
function drawReport() {
  const r = rep.data,
    c = r.current,
    p = r.previous,
    one = r.from === r.to,
    body = $('#rep-body'),
    hasPrev = p.sales > 0;
  $('#rp-sub').innerHTML =
    ui`${one ? esc(dLong(r.from)) : `${esc(dLong(r.from))} – ${esc(dLong(r.to))}`} <span class="muted">· compared with ${r.prev_from === r.prev_to ? esc(dLong(r.prev_from)) : `${esc(dShort(r.prev_from))} – ${esc(dShort(r.prev_to))}`}</span>`;

  const tile = (label, value, chip, sub, cls = '') =>
    `<div class="card rp-tile ${cls}"><div class="l">${label}</div><div class="v">${value}</div><div class="rp-foot">${chip || ''}<small class="muted">${sub || ''}</small></div></div>`;
  const t = cafeUI.t;

  const lines =
    (c.paid_orders ?? c.orders)
      ? `<button class="btn small" id="rp-lines">${t('View sold items', 'مراجعة الأصناف المباعة')}</button>`
      : '';
  const breakdown = (heading, ...keys) => CafeReports.draw(r, false, { keys, heading });
  const pair = (a, b) => (a && b ? `<div class="rp-two even">${a}${b}</div>` : a || b);
  const netTile = tile(
    tr('Net profit'),
    `<span style="color:${c.net < 0 ? 'var(--bad)' : 'inherit'}">${c.net < 0 ? '−' : ''}${esc(repFmt(Math.abs(c.net)))}</span>`,
    deltaChip(c.net, p.net),
    c.missing_costs ? t('Incomplete costs', 'تكاليف ناقصة') : c.sales > 0 ? c.net_pct + tr('% of sales') : '',
    c.missing_costs ? 'dash-warning' : ''
  );
  const watch = (icon, label, val, cls = '') =>
    `<div class="wt"><span>${icon} ${label}</span><b class="${cls}">${val}</b></div>`;

  function overview() {
    const days = fillDays(r.from, r.to, r.byDay);
    /* main chart: sales per hour (one day), or per day / week / month */
    let rows, ctitle, cunit;
    if (one) {
      const hm = new Map(r.byHour.map((h) => [h.h, h])),
        hs = r.byHour.map((h) => h.h),
        lo = hs.length ? Math.max(0, Math.min(...hs) - 1) : 7,
        hi = hs.length ? Math.min(23, Math.max(...hs) + 1) : 20;
      rows = [];
      for (let h = lo; h <= hi; h++)
        rows.push({
          label: hLabel(h),
          title: hLabel(h) + ' – ' + hLabel((h + 1) % 24),
          value: hm.get(h)?.sales || 0,
          sub: (hm.get(h)?.orders || 0) + tr(' orders'),
          orders: hm.get(h)?.orders || 0,
        });
      ctitle = tr('Sales by hour');
      cunit = tr('Hour');
    } else {
      const g = groupSales(days);
      rows = g.rows;
      ctitle = tr('Sales by ') + tr(g.unit);
      cunit = tr(g.unit[0].toUpperCase() + g.unit.slice(1));
    }
    const best = rows.reduce((a, b) => (b.value > a.value ? b : a), { value: 0 });

    /* when do customers come? */
    const wdRows = WEEK_ORDER.map((dow) => {
      const w = r.byWeekday.find((x) => x.dow === dow);
      return {
        label: DOW_SHORT[dow],
        title: DOW_LONG[dow],
        value: w ? w.avg_sales : 0,
        sub: w
          ? ui`${w.avg_orders} orders on a typical ${DOW_LONG[dow]} · ${w.days_open} day${w.days_open === 1 ? '' : 's'} counted`
          : tr('no sales'),
      };
    });
    // one compact card with tabs instead of three big charts: the trend over time, the weekday pattern, the busy times, or the plain table
    const tabs = one
      ? [
          ['main', tr('By hour')],
          ['table', t('Table', 'جدول')],
        ]
      : [
          [
            'main',
            t(
              'By ' + cunit.toLowerCase(),
              days.length <= 62 ? 'يومي' : days.length <= 400 ? 'أسبوعي' : 'شهري'
            ),
          ],
          ['weekday', t('By weekday', 'أيام الأسبوع')],
          ['heat', tr('Busy times')],
          ['table', t('Table', 'جدول')],
        ];
    if (!tabs.some((x) => x[0] === rep.trend)) rep.trend = 'main';
    const tableHTML = ui`<div class="tbl-wrap" style="max-height:260px;overflow:auto"><table><thead><tr><th>${cunit}</th><th class="right">Orders</th><th class="right">Sales</th><th class="right">Average</th></tr></thead><tbody>${rows.map((x) => `<tr><td>${esc(x.title)}</td><td class="right">${x.orders}</td><td class="right">${esc(repFmt(x.value))}</td><td class="right">${x.orders ? esc(repFmt(x.value / x.orders)) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
    const trendNote = {
      main:
        best.value > 0
          ? ui`Best ${cunit.toLowerCase()}: ${esc(best.title)} — ${esc(repFmt(best.value))}`
          : tr('No sales in this period'),
      weekday: tr('A typical day, counting only the days you were open'),
      heat: tr('Darker = busier. Hover a square for the numbers.'),
      table: '',
    }[rep.trend];
    // the typical bar = the average over the hours / days / weeks that had sales (closed days don't drag it down)
    const avgOf = (list) => {
      const open = list.filter((x) => x.value > 0);
      return open.length > 1 ? open.reduce((a, x) => a + x.value, 0) / open.length : 0;
    };
    const chartCard = `<div class="card rp-main"><div class="row spread wrap" style="gap:8px;margin-bottom:2px"><h3>${rep.trend === 'main' ? ctitle : rep.trend === 'weekday' ? tr('Average sales by weekday') : rep.trend === 'heat' ? tr('Busy times') : tr('Sales table')}</h3>
      <div class="seg" id="rp-tabs" style="width:${one ? 190 : 360}px">${tabs.map(([k, l]) => `<button data-v="${k}" class="${rep.trend === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="muted" style="font-size:12px;margin-bottom:2px;min-height:16px">${trendNote}</div>
    ${
      rep.trend === 'table'
        ? tableHTML
        : rep.trend === 'weekday'
          ? colChart(wdRows, { avg: avgOf(wdRows), avgLabel: tr('typical day') })
          : rep.trend === 'heat'
            ? heatmap(r)
            : colChart(rows, {
                avg: avgOf(rows),
                avgLabel: tr(one ? 'typical hour' : 'typical ' + groupSales(days).unit),
              })
    }</div>`;
    /* how they order and pay */
    const mixCard = ui`<div class="card"><h3 style="margin-bottom:8px">How customers order</h3>${hBars(r.mix.map((x) => ({ label: MIX_LABEL[x.k] || x.k, value: x.sales })))}<p class="muted rp-note">${r.mix.map((x) => ui`${MIX_LABEL[x.k] || x.k}: ${x.orders} order${x.orders === 1 ? '' : 's'}` + (x.service ? ' · ' + tr('Service charge') + ' ' + esc(repFmt(x.service)) : '')).join(' · ')}</p></div>`;
    /* what stands out */
    const ins = insightsFor(r, rep.preset),
      ICON = { good: '▲', warn: '⚠', info: '●' };
    const insCard = ins.length
      ? ui`<div class="card rp-ins" style="margin-bottom:0"><h3 style="margin-bottom:6px">What stands out</h3>${ins.map((i) => `<div class="in ${i.tone}"><span class="ic" aria-hidden="true">${ICON[i.tone]}</span><span>${esc(i.text)}</span></div>`).join('')}</div>`
      : '';

    return ui`<div class="rp-grid">
       ${tile(tr('Net sales'), esc(repFmt(c.sales)), deltaChip(c.sales, p.sales), '', 'rp-lead')}
       ${tile(
         tr('Orders'),
         c.orders,
         deltaChip(c.orders, p.orders, true, (n) => n + tr(' orders')),
         c.staff_drink_orders
           ? tr('Free drink orders') + ' · ' + c.staff_drink_orders
           : c.orders
             ? c.items_per_order === 1
               ? t('1 item per order', 'صنف واحد لكل طلب')
               : ui`${c.items_per_order} items per order`
             : ''
       )}${tile(tr(c.staff_drink_orders ? 'Average paid order' : 'Average order'), esc(repFmt(c.avg)), deltaChip(c.avg, p.avg), '')}
       ${netTile}
      </div>
      ${chartCard}
      ${pair(insCard, mixCard)}`;
  }
  let sortedProducts;
  function productRows(prods, sortKey) {
    const needle = rep.search.trim().toLowerCase();
    const matches = needle ? prods.filter((p) => p.name.toLowerCase().includes(needle)) : prods;
    const shown = rep.all ? matches : matches.slice(0, 8),
      maxP = Math.max(1, ...prods.map((x) => x[sortKey] ?? 0));

    const html = matches.length
      ? ui`<div class="tbl-wrap"><table class="rp-products"><thead><tr><th>Product</th><th class="right">Sold</th><th class="right">Sales</th><th class="right" title="Compared with the previous ${r.days === 1 ? tr('day') : r.days + tr(' days')}">vs before</th><th class="right">Est. profit</th><th class="right">Margin</th></tr></thead><tbody>
      ${shown
        .map(
          (
            x
          ) => `<tr><td><b>${esc(x.name)}</b><div class="rp-minibar"><i style="width:${Math.max(2, ((x[sortKey] ?? 0) / maxP) * 100)}%"></i></div></td><td class="right">${x.qty}</td><td class="right">${esc(repFmt(x.sales))}</td>
        <td class="right">${hasPrev ? (sortKey === 'qty' ? deltaChip(x.qty, x.prev_qty, true, (n) => n + ' ' + tr('sold')) : deltaChip(x.sales, x.prev_sales)) : '<span class="muted">—</span>'}</td>
        <td class="right" style="color:${x.profit != null && x.profit < 0 ? 'var(--bad)' : ''}">${x.tracked ? esc(repFmt(x.profit)) : '<span class="muted">—</span>'}</td><td class="right">${x.tracked && x.sales > 0 ? Math.round((x.profit / x.sales) * 100) + '%' : '<span class="muted">—</span>'}</td></tr>`
        )
        .join('')}</tbody></table></div>
      ${matches.length > 8 ? `<button class="btn small" id="rp-all" style="margin-top:8px">${rep.all ? tr('Show top 8') : ui`Show all ${matches.length}`}</button>` : ''}
      <p class="muted rp-note">${cafeUI.t('Item sales reflect discounts and exclude tax, service and delivery fees. Profit uses stock costs recorded at sale, including packaging, before stock checks. A dash means cost data is missing.', 'مبيعات الصنف بعد الخصومات وبدون الضريبة ورسوم الخدمة والتوصيل. الربح يستخدم تكلفة المخزون وقت البيع شاملة التغليف وقبل تسويات الجرد. الشرطة تعني نقص بيانات التكلفة.')}</p>`
      : prods.length
        ? '<div class="empty">' + tr('Nothing matches') + '</div>'
        : ui('<div class="empty">No products sold in this period</div>');
    return { count: matches.length, html };
  }
  function productReport() {
    /* best sellers */
    const sortKey = rep.sort,
      prods = [...r.products].sort((a, b) =>
        sortKey === 'qty'
          ? b.qty - a.qty
          : sortKey === 'profit'
            ? (b.profit ?? -1e12) - (a.profit ?? -1e12)
            : b.sales - a.sales
      );

    sortedProducts = prods;
    const result = productRows(prods, sortKey);
    const prodCard = ui`<div class="card"><div class="row spread wrap" style="margin-bottom:8px"><h3>Best sellers</h3>${lines}</div>
<div class="row spread wrap rp-product-tools"><input type="search" id="rp-product-search" aria-label="${t('Search products', 'بحث في الأصناف')}" placeholder="${t('Search products', 'بحث في الأصناف')}" value="${esc(rep.search)}"><span role="status" class="muted">${result.count} / ${prods.length}</span><div class="seg" id="rp-sort" style="width:330px"><button data-k="sales" class="${sortKey === 'sales' ? 'on' : ''}">By sales</button><button data-k="qty" class="${sortKey === 'qty' ? 'on' : ''}">By quantity</button><button data-k="profit" class="${sortKey === 'profit' ? 'on' : ''}">By profit</button></div></div>
    <div id="rp-matches">${result.html}</div></div>`;
    const catCard = ui`<div class="card"><h3 style="margin-bottom:8px">Sales by category</h3>${hBars(r.categories.map((x) => ({ label: x.name === 'Other' ? tr('Other') : x.name, value: x.sales })))}</div>`;

    const unsold = ui`<div class="card rp-unsold"><details><summary>${t('Products with no sales', 'أصناف بدون مبيعات')} · ${r.unsold.length}</summary>
      ${r.unsold.length ? `<div class="chipsm">${r.unsold.map((n) => `<em>${esc(n)}</em>`).join('')}</div>` : t('Every product sold at least once.', 'تم بيع كل صنف مرة على الأقل.')}</details></div>`;
    return (
      prodCard +
      breakdown(t('Offers & order costs', 'العروض وتكاليف الطلبات'), 'discounts', 'costs') +
      catCard +
      unsold
    );
  }
  function profitReport() {
    const foodChip = ptsChip(c.food_cost_pct, p.food_cost_pct, hasPrev && p.cogs > 0 && c.cogs > 0),
      labChip = ptsChip(c.labour_pct, p.labour_pct, hasPrev && p.labour > 0 && c.labour > 0);

    /* profit & loss: from what the items were worth, down to what is left */
    const plCard = ui`<div class="card"><h3 style="margin-bottom:8px">Profit &amp; loss</h3>
    ${CafeReports.profit(c)}
    ${c.missing_costs ? `<p class="muted rp-note">${tr('Some item costs are missing. Profit may be overstated.')}</p>` : ''}
    ${c.stock_purchases > 0 ? ui`<p class="muted rp-note">${cafeUI.t('Paid to suppliers in this period', 'المدفوع للموردين خلال الفترة')} · ${esc(repFmt(c.stock_purchases))}</p>` : ''}</div>`;

    const exRows = r.expenses
      .filter((x) => !x.stock)
      .map((x) => ({ label: tr(x.category), value: x.amount }));
    if (c.manual_cash_out) exRows.push({ label: tr('Manual cash out'), value: c.manual_cash_out });
    const expCard = ui`<div class="card"><div class="row spread" style="margin-bottom:8px"><h3>Where the money went</h3><button class="btn small" id="rp-exp">Manage expenses →</button></div><div class="pl sum"><span>${tr('Total expenses and cash out')}</span><b>${esc(repFmt(c.total_expenses))}</b></div>${hBars(exRows)}
    ${c.stock_purchases ? ui`<p class="muted rp-note">${cafeUI.t('Paid to suppliers in this period', 'المدفوع للموردين خلال الفترة')} · ${esc(repFmt(c.stock_purchases))}</p>` : ''}</div>`;

    /* money that did not become profit */
    const wb = r.wasteBy
      .map(
        (w) =>
          `<div class="wt sub"><span>${esc(WASTE_LABEL[w.c] ?? w.c)} ${w.c === 'remake' || w.c === 'return' ? '' : `<small class="muted">${w.n}×</small>`}</span><b>${esc(repFmt(w.cost))}</b></div>`
      )
      .join('');
    const leakCard = ui`<div class="card"><h3 style="margin-bottom:6px">${cafeUI.t('Discounts, refunds and waste', 'الخصومات والمرتجعات والهالك')}</h3>
    ${watch('💸', tr('Discounts given'), c.discounts > 0 ? `${esc(repFmt(c.discounts))} <small class="muted">${c.discount_pct}%</small>` : ui('<span class="muted">none</span>'), c.discount_pct > 5 ? 'bad' : '')}
    ${watch('↩️', tr('Refunds'), c.refunds ? `${c.refunds} · ${esc(repFmt(c.refunds_amount))}` : ui('<span class="muted">none</span>'), c.refunds ? 'bad' : '')}
    ${watch('🗑', tr('Waste'), c.waste > 0 ? esc(repFmt(c.waste)) : ui('<span class="muted">none</span>'))}${wb}
    ${c.staff_orders ? watch('👤', tr('Staff sales'), `${c.staff_orders} · ${esc(repFmt(c.staff_sales))}`) : ''}
    ${c.staff_drinks ? watch('☕', tr('Free drinks'), `${c.staff_drinks} · ${esc(repFmt(c.staff_drink_cost))}`) : ''}
    ${r.remakes.n ? watch('🔁', tr('Drinks made again'), ui`${r.remakes.qty} <small class="muted">cost counted in waste</small>`) : ''}
    ${watch('💵', tr('Drawer'), c.shifts_closed ? (!c.cash_short && !c.cash_over ? tr('✓ Balanced') : `${c.cash_short ? tr('Short ') + esc(repFmt(-c.cash_short)) : ''}${c.cash_short && c.cash_over ? ' · ' : ''}${c.cash_over ? tr('Over ') + esc(repFmt(c.cash_over)) : ''}`) : ui('<span class="muted">no shifts closed</span>'), c.cash_short ? 'bad' : '')}
    <p class="muted rp-note">${cafeUI.t('Discounts and refunds already reduce sales. Waste is deducted from gross profit. Drawer differences are shown separately.', 'تُخصم الخصومات والمرتجعات من المبيعات بالفعل. يخصم الهالك من إجمالي الربح. تظهر فروق الدرج بشكل مستقل.')}</p></div>`;

    return `<div class="rp-grid">${netTile}${tile(tr('Gross profit'), `<span style="color:${c.gross < 0 ? 'var(--bad)' : 'inherit'}">${c.gross < 0 ? '−' : ''}${esc(repFmt(Math.abs(c.gross)))}</span>`, deltaChip(c.gross, p.gross), c.missing_costs ? tr('Some item costs are missing. Profit may be overstated.') : tr('After food cost') + (c.sales > 0 ? ' · ' + c.gross_pct + tr('% of sales') : ''))}${tile(cafeUI.t('Stock cost', 'تكلفة المخزون'), esc(repFmt(c.cogs)), foodChip, c.missing_costs ? tr('Some item costs are missing') : c.variance ? cafeUI.t('Stock checks', 'الجرد') + ' · ' + (c.variance > 0 ? '+' : '') + repFmt(c.variance) : c.food_cost_pct + tr('% of sales'))}
      ${tile(tr('Wages'), c.labour > 0 ? c.labour_pct + '%' : '—', labChip, c.labour > 0 ? ui`of sales · ${esc(repFmt(c.labour))} paid` : tr('no wages paid in this period'))}</div>
      <div class="rp-two even"><div class="rp-stack">${plCard}${expCard}</div>${leakCard}</div>
      ${breakdown(t('Adjustments & recurring costs', 'التعديلات والتكاليف الدورية'), 'changes', 'monthly')}`;
  }
  function payments() {
    /* your money right now: the first thing an owner wants to know */
    const mo = r.money,
      cf = r.cashflow,
      lastCheck = mo.checks && mo.checks[0];
    const mtile = (icon, label, value, sub, big, bad) =>
      `<div class="mt ${big ? 'big' : ''}"><div class="l">${icon} ${label}</div><div class="v" dir="ltr" ${bad ? 'style="color:var(--bad)"' : ''}>${value}</div><small class="muted">${sub || ''}</small></div>`;
    const moneyCard = ui`<div class="card rp-money"><div class="row spread wrap" style="gap:8px;margin-bottom:8px"><div><h3>Your money right now</h3><div class="muted" style="font-size:12px">${t('Live balances across all dates. Changing the period only affects the activity below.', 'الأرصدة الحالية لكل الفترات. تغيير الفترة يؤثر فقط على الحركة بالأسفل.')}${lastCheck ? ui` Last counted ${esc(fmtDT(lastCheck.created_at))}.` : tr(' Press “Count it” once to match it to what you really have.')}</div></div><button class="btn small" id="rp-count">🔢 Count it / correct it</button></div>
    <div class="mt-grid">${mtile('💵', tr('Cash'), esc(repFmt(mo.cash)), tr('drawer and safe'), true, mo.cash < 0)}${mtile('🏦', tr('Bank &amp; online'), esc(repFmt(mo.bank)), tr('card, online and transfers'), true, mo.bank < 0)}
      ${mtile('🛵', tr('Due from platforms'), esc(repFmt(mo.talabat_owed)), tr('awaiting payout'))}${mtile('🧾', tr('Tabs owe you'), esc(repFmt(mo.tabs_owed)), tr('not paid yet'))}${mtile('🏭', tr('You owe suppliers'), esc(repFmt(mo.suppliers_owed)), tr('bills to pay'), false, mo.suppliers_owed > 0)}</div></div>`;
    const cfRow = (l, a, b, strong) =>
      `<tr ${strong ? 'class="sum"' : ''}><td>${l}</td><td class="right nowrap">${a === null ? '' : esc(repFmt(a))}</td><td class="right nowrap">${b === null ? '' : esc(repFmt(b))}</td></tr>`;
    const cashflowCard = ui`<div class="card"><h3 style="margin-bottom:2px">Cash and bank in this period</h3><div class="muted" style="font-size:12px;margin-bottom:6px">How the money moved between the dates above</div><div class="tbl-wrap"><table class="cf"><thead><tr><th></th><th class="right">Cash</th><th class="right">Bank &amp; online</th></tr></thead><tbody>
    ${cfRow(tr('Sales received'), cf.sales_cash, cf.sales_bank)}${cf.talabat_cash || cf.talabat_bank ? cfRow(tr('Delivery payments received'), cf.talabat_cash, cf.talabat_bank) : ''}${cf.drawer_in ? cfRow(tr('Cash put into the drawer'), cf.drawer_in, null) : ''}
    ${cfRow(tr('Expenses and stock paid'), -cf.spent_cash, -cf.spent_bank)}${cf.drawer_out ? cfRow(tr('Cash taken out of the drawer'), -cf.drawer_out, null) : ''}${cf.short_over ? cfRow(tr('Drawer shortages / overs'), cf.short_over, null) : ''}
    ${cfRow(tr('Change in this period'), cf.cash_net, cf.bank_net, true)}</tbody></table></div><p class="muted rp-note">Cash taken out of the drawer during a shift counts as spent — don’t also add it under Expenses.</p></div>`;

    const METHOD = {
      instapay: tr('InstaPay'),
      vodafone: tr('Vodafone Cash'),
      cash: tr('Cash'),
      card: tr('Card'),
      other: transferLabel(),
      talabat: tr('Paid through platform'),
      talabat_cash: tr('Delivery cash'),
      talabat_online: tr('Delivery online'),
      payroll: tr('Staff tab (off salary)'),
    };
    const payCard = ui`<div class="card"><h3 style="margin-bottom:8px">Payment methods</h3>${hBars(r.methods.map((x) => ({ label: METHOD[x.m] || paymentName(x.m) || '—', value: x.sales })))}${shiftTenderReport(r)}${c.tips > 0 ? ui`<p class="muted rp-note">Tips received: ${esc(repFmt(c.tips))} (not included in sales).</p>` : ''}${c.service > 0 ? ui`<p class="muted rp-note">🍽 Service charge: ${esc(repFmt(c.service))} (included in sales).</p>` : ''}${c.guests > 0 ? ui`<p class="muted rp-note">👥 Guests at tables: ${c.guests} · on average ${esc(repFmt(c.per_guest))} per guest.</p>` : ''}</div>`;
    const tl = r.talabat;
    const talOwed = r.talabat_owed || 0;
    const tg = (l, v, strong) =>
      `<div class="tl"><small>${l}</small><b ${strong ? 'style="color:var(--maroon)"' : ''}>${v}</b></div>`;
    const talCard =
      tl.orders || talOwed !== 0
        ? ui`<div class="card"><div class="row spread" style="margin-bottom:8px"><h3>🛵 Delivery platforms</h3><button class="btn small" id="rp-tal">Platform balances →</button></div>
    <div class="tl-grid">${tg(tr('Orders'), tl.orders + (c.sales > 0 ? ui` <span class="muted" style="font-weight:600">· ${pct(tl.sales, c.sales)}% of sales</span>` : ''))}${tg(tr('Paid through platform'), esc(repFmt(tl.card_sales)))}${tg(tr('Collected by café (cash / transfer)'), esc(repFmt(tl.cash_sales)))}${tg(tr('Commission'), '−' + esc(repFmt(tl.commission)))}
      ${tg(tr('Expected from platforms (this period)'), esc(repFmt(tl.card_sales - tl.commission)), true)}${tg(talOwed < 0 ? tr('Due to platforms (all time)') : tr('Due from platforms (all time)'), esc(repFmt(Math.abs(talOwed))), true)}</div>
    <p class="muted rp-note">Record each payout under its platform. Each platform’s commission (Settings → Delivery) is fixed on each order when it is sold.</p></div>`
        : '';

    return `${moneyCard}${pair(cashflowCard, payCard)}
          <section class="card rp-cashout">
      <div class="rp-grid">
        <div><h3>${tr('Total cash out')}</h3><strong>${esc(repFmt(c.cash_out))}</strong></div>
        <div><span>${tr('Manual cash out')}</span><b>${esc(repFmt(c.manual_cash_out))}</b></div>
        ${c.owner_draw ? '<div><span>' + ExpenseUI.label('owner') + '</span><b>' + esc(repFmt(c.owner_draw)) + '</b></div>' : ''}
        ${c.safe_transfer ? '<div><span>' + ExpenseUI.label('safe') + '</span><b>' + esc(repFmt(c.safe_transfer)) + '</b></div>' : ''}
        <div><span>${tr('Expenses paid from drawer')}</span><b>${esc(repFmt(c.drawer_expenses))}</b></div>
        <div><span>${tr('Stock purchases')}</span><b>${esc(repFmt(c.drawer_stock))}</b></div>
        <div><span>${tr('Cash refunds')}</span><b>${esc(repFmt(c.drawer_refunds))}</b></div>
      </div>
      <p class="muted rp-note">${tr('Net profit already deducts manual cash out and operating expenses. Stock costs count when sold. Refunds reduce sales.')}</p>
    </section>

      ${talCard}${breakdown(t('Deliveries & outstanding orders', 'التوصيل والطلبات المعلقة'), 'delivery', 'open', 'pending')}`;
  }
  function stockReport() {
    const st = r.stock || { items: 0, out: 0, low: 0, value: 0 };
    const watchCard = ui`<div class="card"><h3 style="margin-bottom:6px">${t('Stock right now', 'المخزون الآن')}</h3>
    ${watch('📦', tr('Stock'), st.out ? ui`${st.out} out${st.low ? ' · ' + st.low + ' ' + tr('low') : ''}` : st.low ? ui`${st.low} running low` : ui('<span class="muted">all fine</span>'), st.out ? 'bad' : '')}
    ${watch('💰', tr('Stock on the shelves'), esc(repFmt(st.value)))}</div>`;

    return watchCard + breakdown(t('Purchases & stock checks', 'المشتريات والجرد'), 'purchases', 'checks');
  }
  function staffReport() {
    /* people */
    const staffTakenCard = r.staff_items?.length
      ? `<div class="card" id="rp-taken" style="margin-bottom:16px"><h3 style="margin-bottom:2px">👤 ${tr('Taken by staff')}</h3><p class="muted" style="margin:0 0 8px;font-size:13px">${tr('Everything sold at the staff price in these dates.')}</p>${staffTable(r.staff_items)}</div>`
      : '';
    const teamCard = ui`<div class="card"><h3 style="margin-bottom:2px">Cashiers</h3><p class="muted" style="margin:0 0 8px;font-size:13px">Tap a name to see everything they sold in these dates.</p>${
      r.staff.length
        ? ui`<div class="tbl-wrap"><table><thead><tr><th>Name</th><th class="right">Orders</th><th class="right">Sales</th><th class="right">Avg order</th><th class="right">Discounts</th><th class="right">${cafeUI.t('Manual only', 'اليدوي فقط')}</th><th class="right">Drawer</th></tr></thead><tbody id="rp-staff">
    ${r.staff
      .map(
        (
          s
        ) => `<tr data-person="${s.id || 0}" style="cursor:pointer"><td><button type="button" class="rp-person">${esc(s.name)} <span aria-hidden="true">›</span></button></td><td class="right">${s.orders}</td><td class="right nowrap">${esc(repFmt(s.sales))}</td><td class="right nowrap">${esc(repFmt(s.sales / s.orders))}</td>
      <td class="right nowrap">${s.discounts > 0 ? esc(repFmt(s.discounts)) + (s.before_discounts > 0 ? ` <small class="muted">${Math.round((s.discounts / s.before_discounts) * 1000) / 10}%</small>` : '') : '<span class="muted">—</span>'}</td>
      <td class="right nowrap">${esc(repFmt(s.manual))}</td>
      <td class="right nowrap" style="color:${s.cash_short < 0 ? 'var(--bad)' : ''}">${!s.shifts ? '<span class="muted">—</span>' : s.cash_short < 0 ? tr('Short ') + esc(repFmt(-s.cash_short)) : s.cash_over > 0 ? tr('Over ') + esc(repFmt(s.cash_over)) : '✓'}</td></tr>`
      )
      .join('')}</tbody></table></div>`
        : ui('<div class="empty" style="padding:18px">No sales yet</div>')
    }</div>`;
    // who took the orders — waiters on tablets and cashiers at the till — whoever took the money (shown once anyone but the cashiers takes orders)
    const takers = r.takers || [],
      takersCard = takers.some((p) => p.role === 'waiter')
        ? ui`<div class="card"><h3 style="margin-bottom:2px">Who took the orders</h3><p class="muted" style="margin:0 0 8px;font-size:13px">The person who rang each order up — a waiter on a tablet or a cashier at the till — whoever took the payment.</p>
    <div class="tbl-wrap"><table><thead><tr><th>Name</th><th class="right">Orders</th><th class="right">Sales</th><th class="right">Avg order</th><th class="right">Tables served</th></tr></thead><tbody>
    ${takers.map((p) => `<tr><td><b>${esc(p.name)}</b>${p.role === 'waiter' ? ` <span class="muted">${tr('🍽 waiter')}</span>` : ''}</td><td class="right">${p.orders}</td><td class="right nowrap">${esc(repFmt(p.sales))}</td><td class="right nowrap">${esc(repFmt(p.sales / p.orders))}</td><td class="right">${p.tables || '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div></div>`
        : '';

    const drawer = `<div class="card rp-drawer">${watch('', tr('Drawer opened without a sale'), r.drawer_opens || 0)}
      ${watch('', t('Cash shortage', 'عجز الدرج'), repFmt(-c.cash_short), c.cash_short ? 'bad' : '')}
      ${watch('', t('Cash overage', 'زيادة الدرج'), repFmt(c.cash_over))}</div>`;
    return (
      teamCard +
      drawer +
      takersCard +
      staffTakenCard +
      breakdown(t('Staff activity', 'نشاط الموظفين'), 'staff-drinks', 'captains')
    );
  }
  const pages = {
    overview,
    products: productReport,
    profit: profitReport,
    payments,
    stock: stockReport,
    staff: staffReport,
  };
  const same = body.dataset.reportPage === rep.section;
  const open = new Map($$('details[data-panel]', body).map((n) => [n.dataset.panel, n.open]));
  const search = $('[data-stock-search]', body)?.value;
  const filter = $('[data-stock-filter]', body)?.value;
  pages.rooms = () => loungeReports.page(rep.from, rep.to);
  body.innerHTML = pages[rep.section]();
  body.dataset.reportPage = rep.section;
  if (same) {
    for (const panel of $$('details[data-panel]', body))
      if (open.has(panel.dataset.panel)) panel.open = open.get(panel.dataset.panel);
    if (search && $('[data-stock-search]', body)) $('[data-stock-search]', body).value = search;
    if (filter && $('[data-stock-filter]', body)) $('[data-stock-filter]', body).value = filter;
  }
  for (const wrap of $$('.tbl-wrap:not([tabindex])', body)) {
    if (wrap.scrollWidth > wrap.clientWidth || wrap.scrollHeight > wrap.clientHeight) wrap.tabIndex = 0;
  }
  for (const bar of $$('[data-tip]', body)) {
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', [bar.dataset.t, bar.dataset.v, bar.dataset.s].filter(Boolean).join(' · '));
  }
  for (const b of $$('.seg button', body)) b.setAttribute('aria-pressed', String(b.classList.contains('on')));
  CafeReports.bindStock(body, r);
  if ($('#rp-lines', body)) $('#rp-lines', body).onclick = safe(() => CafeReports.drill(r));
  const redo = (selector) => {
    drawReport();
    $(selector, body)?.focus({ preventScroll: true });
  };
  if ($('#rp-tabs', body))
    $('#rp-tabs', body).onclick = (e) => {
      const b = e.target.closest('button');
      if (b) {
        rep.trend = b.dataset.v;
        redo('#rp-tabs .on');
      }
    };
  if ($('#rp-sort', body))
    $('#rp-sort', body).onclick = (e) => {
      const b = e.target.closest('button');
      if (b) {
        rep.sort = b.dataset.k;
        redo('#rp-sort .on');
      }
    };

  const input = $('#rp-product-search', body);
  if (input) {
    const results = $('#rp-matches', body);
    const labelColumns = () => {
      const labels = $$('th', results).map((cell) => cell.textContent);
      for (const row of $$('tbody tr', results))
        for (const cell of row.cells) cell.dataset.label = labels[cell.cellIndex];
    };
    labelColumns();
    // Keep the search field mounted while typing, including during Arabic input.
    const update = () => {
      const result = productRows(sortedProducts, rep.sort);
      results.innerHTML = result.html;
      $('.rp-product-tools [role=status]', body).textContent = result.count + ' / ' + sortedProducts.length;
      labelColumns();
    };
    results.onclick = (e) => {
      if (!e.target.closest('#rp-all')) return;
      rep.all = !rep.all;
      update();
      $('#rp-all', results)?.focus({ preventScroll: true });
    };
    input.oninput = () => {
      rep.search = input.value;
      rep.all = false;
      update();
    };
  }
  const expenses = $('#rp-exp', body);
  if (expenses) {
    expenses.hidden = !hasPerm('expenses');
    expenses.onclick = () => go('expenses');
  }
  if ($('#rp-tal', body)) $('#rp-tal', body).onclick = () => go('talabat');
  if ($('#rp-count', body)) $('#rp-count', body).onclick = () => countMoneyModal(r.money);
  if ($('#rp-staff', body))
    $('#rp-staff', body).onclick = (e) => {
      const tr = e.target.closest('tr[data-person]');
      if (tr) personSalesModal(tr.dataset.person);
    };
}
// one person's sales in the chosen dates: what they sold (item, how many, how much), then their orders one by one
const personSalesModal = safe(async (id) => {
  const p = await api(`/api/reports/person?from=${rep.from}&to=${rep.to}&id=${id}`);
  const when = p.from === p.to ? dLong(p.from) : `${dLong(p.from)} – ${dLong(p.to)}`;
  const m = modal({
    wide: true,
    title: ui`${p.name} — what they sold`,
    body: ui`<p class="muted" style="margin-top:0">${esc(when)} · <b>${p.orders_n}</b> order${p.orders_n === 1 ? '' : 's'} · <b>${money(p.total)}</b> paid</p>
    <h3 style="margin:6px 0">Items</h3>${
      p.items.length
        ? ui`<div class="tbl-wrap"><table><thead><tr><th>Item</th><th class="right">How many</th><th class="right">${cafeUI.t('Net item sales', 'صافي مبيعات الأصناف')}</th></tr></thead><tbody>
      ${p.items.map((i) => `<tr><td><b>${esc(i.name)}</b></td><td class="right">${i.qty}</td><td class="right nowrap">${money(i.sales)}</td></tr>`).join('')}
      <tr><td><b>Total</b></td><td class="right"><b>${p.items.reduce((a, i) => a + i.qty, 0)}</b></td><td class="right nowrap"><b>${money(p.items.reduce((a, i) => a + i.sales, 0))}</b></td></tr></tbody></table></div>`
        : ui('<div class="empty">Nothing sold in these dates</div>')
    }
    ${
      p.orders.length
        ? ui`<h3 style="margin:16px 0 6px">Orders</h3><div class="tbl-wrap"><table><thead><tr><th>#</th><th>When</th><th>Items</th><th class="right">Paid</th><th>How</th></tr></thead><tbody>
      ${p.orders
        .map(
          (
            o
          ) => `<tr data-o="${o.id}" style="cursor:pointer"><td><b>${orderNo(o.number)}</b></td><td class="nowrap muted">${esc(fmtDT(o.paid_at))}</td><td>${o.channel === 'talabat' ? `<span class="pill preparing">${esc(o.platform_name)}</span> ` : ''}<small>${esc(o.items || '')}</small></td>
        <td class="right nowrap">${money(o.paid_total)}</td><td class="nowrap">${esc(METHOD_LABEL[o.payment_method] || paymentName(o.payment_method) || '')}</td></tr>`
        )
        .join('')}</tbody></table></div>
      ${p.orders.length < p.orders_n ? ui`<p class="muted">Showing the latest ${p.orders.length} of ${p.orders_n} orders — the item totals above count all of them.</p>` : ''}`
        : ''
    }`,
    footer: ui('<button class="btn" data-close>Close</button>'),
  });
  m.el.onclick = (e) => {
    const tr = e.target.closest('tr[data-o]');
    if (tr) orderModal(tr.dataset.o);
  };
});
// "I counted…": the owner types what is really in the drawer / safe and the bank; crft Play keeps the gap as an adjustment (and logs it)
function countMoneyModal(mo) {
  const m = modal({
    title: tr('Count your money'),
    body: ui`<p class="muted" style="margin-top:0">crft Play works out the cash and bank balance from what you recorded. Type what you <b>really</b> have to match it (leave a box empty to skip it). The difference is saved as an adjustment, so later figures stay right.</p>
    <div class="grid2"><div class="field"><label>Cash you counted (drawer + safe)</label><input name="cash" type="number" step="${moneyStep()}" inputmode="decimal" placeholder="crft Play says ${esc(repFmt(mo.cash))}"></div>
      <div class="field"><label>Bank / wallet balance</label><input name="bank" type="number" step="${moneyStep()}" inputmode="decimal" placeholder="crft Play says ${esc(repFmt(mo.bank))}"></div></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="mc-save">Save</button>'
    ),
  });
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') $('#mc-save', m.el).click();
  });
  $('#mc-save', m.el).onclick = safe(async () => {
    await api('/api/money/check', 'POST', { cash: val(m.el, 'cash'), bank: val(m.el, 'bank') });
    m.close();
    toast(tr('Saved — your money now matches your count ✔'));
    views.reports.refresh();
  });
}
