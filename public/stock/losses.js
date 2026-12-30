'use strict';

// Inventory → Counts and waste: what each count found in money, what was not counted for a while, and what was thrown away and why.
// The dates are the ones the History uses.
const inTheProfit = () => pill('okk', loungeUI.t('In the profit', 'داخل في الربح'));
async function countsPage(el) {
  const t = loungeUI.t,
    { label, head, empty, tiles, count, cash } = StockPages,
    { tile } = StockPages;
  freshRange();
  const d = await api(`/api/inventory/counted?from=${inv.rFrom}&to=${inv.rTo}`);
  const net = roundMoney(d.found - d.missing),
    old = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 19).replace('T', ' '),
    late = d.items.filter((g) => !g.last || g.last < old).sort((a, b) => b.worth - a.worth);
  const differ = (c) => c.lines.filter((l) => l.difference).length;
  const why = (c) => [reasonLabel(c.category), c.note].filter(Boolean).join(' — ');
  const money = (v, cls) =>
    v ? `<b class="${cls}"><bdi dir="ltr">${moneyN(v)}</bdi></b>` : '<span class="muted">—</span>';
  el.innerHTML = `${tiles(
    tile(
      t('Missing', 'الناقص'),
      moneyN(d.missing, 0),
      '',
      count(d.counts.length, 'count', 'counts', 'جرد'),
      d.missing ? 'rp-loss' : ''
    ),
    tile(t('Found extra', 'زيادة'), moneyN(d.found, 0)),
    tile(t('Net', 'الصافي'), cash(net), '', t('found less missing', 'الزيادة ناقص الناقص')),
    tile(
      t('Not counted in 30 days', 'متجردش من 30 يوم'),
      late.length,
      '',
      t(`of ${d.items.length} items`, `من ${d.items.length} صنف`),
      late.length ? 'dash-warning' : ''
    )
  )}<div class="card">${head(
    t('Stock counts', 'مرات الجرد'),
    t(
      'What was on the shelf against what the system expected, at the average price on that day. Press a count to see its items.',
      'اللي اتعد على الرف مقابل اللي في السيستم، بمتوسط السعر يومها. اضغط على الجرد تشوف أصنافه.'
    ),
    `<button type="button" class="btn primary" id="ct-new">${tr('Count stock')}</button><button type="button" class="btn" id="ct-sheet">${t('Print count sheet', 'طباعة ورقة الجرد')}</button>${d.counts.length ? csvBtn('ct-csv') : ''}`
  )}${rangeBar()}
    ${
      d.counts.length
        ? `<div class="tbl-wrap"><table class="tbl-cards stk-press"><thead><tr><th>${t('When', 'امتى')}</th><th class="right">${t('Items counted', 'أصناف اتعدت')}</th><th class="right">${t('Different', 'فيها فرق')}</th><th class="right">${t('Missing', 'الناقص')}</th><th class="right">${t('Found extra', 'زيادة')}</th></tr></thead><tbody>${d.counts
            .map(
              (c, i) =>
                `<tr data-count="${i}" tabindex="0"><td><b>${fmtDT(c.created_at)}</b><br><small class="muted">${[c.user_name, why(c)].filter(Boolean).map(esc).join(' · ')}</small>${c.profit ? `<br>${inTheProfit()}` : ''}</td><td class="right">${c.lines.length}</td><td class="right">${differ(c) || t('All matched', 'كله مطابق')}</td><td class="right nowrap">${money(c.missing, 'rp-warn')}</td><td class="right nowrap">${money(c.found, '')}</td></tr>`
            )
            .join('')}</tbody></table></div>`
        : empty(t('No counts in these dates.', 'مفيش جرد في التواريخ دي.'))
    }</div>${
      late.length
        ? `<div class="card">${head(
            t('Not counted lately', 'متجردش بقاله فترة'),
            t(
              'The most valuable first. Nobody has checked these for 30 days.',
              'الأغلى الأول. محدش عدّهم من 30 يوم.'
            )
          )}<div class="tbl-wrap"><table class="tbl-cards"><thead><tr><th>${tr('Item')}</th><th class="right">${tr('In stock')}</th><th class="right">${tr('Worth')}</th><th>${t('Last counted', 'آخر جرد')}</th></tr></thead><tbody id="ct-late"></tbody></table></div><div id="ct-more"></div></div>`
        : ''
    }`;
  let show = 10;
  const drawLate = () => {
    if (!late.length) return;
    $('#ct-late', el).innerHTML = late
      .slice(0, show)
      .map(
        (g) =>
          `<tr><td><b>${esc(g.name)}</b></td><td class="right nowrap">${fmtQty(g.stock, g.unit)}</td><td class="right nowrap">${moneyN(g.worth, 0)}</td><td>${g.last ? fmtDT(g.last) : t('Never', 'ولا مرة')}</td></tr>`
      )
      .join('');
    $('#ct-more', el).innerHTML = StockPages.more(Math.min(show, late.length), late.length);
    label(el);
  };
  drawLate();
  label(el);
  bindRange(el, () => TAB_RENDER.counts(el));
  $('#ct-new', el).onclick = safe(() => countModal());
  $('#ct-sheet', el).onclick = safe(() => printStock('sheet'));
  if ($('#ct-csv', el))
    $('#ct-csv', el).onclick = () =>
      downloadCSV(
        'stock-counts',
        [
          tr('Date'),
          tr('By'),
          tr('Item'),
          tr('Unit'),
          tr('System says'),
          tr('You counted'),
          tr('Difference'),
          t('Worth of the difference', 'قيمة الفرق'),
          tr('Details'),
        ],
        d.counts.flatMap((c) =>
          c.lines.map((l) => [
            c.created_at,
            c.user_name || '',
            l.name,
            tr(l.unit),
            l.system,
            l.counted,
            l.difference,
            l.value,
            [why(c), c.profit ? t('In the profit', 'داخل في الربح') : ''].filter(Boolean).join(' · '),
          ])
        )
      );
  const details = (c) => {
    const lines = [...c.lines].sort(
        (a, b) => a.value - b.value || Math.abs(b.difference) - Math.abs(a.difference)
      ),
      all = countTotals(c.lines.map((l) => l.value));
    modal({
      wide: true,
      title: `${t('Stock count', 'جرد')} #${c.id}`,
      body: `<p class="muted" style="margin-top:0">${[fmtDT(c.created_at), c.user_name, why(c)].filter(Boolean).map(esc).join(' · ')} ${c.profit ? inTheProfit() : ''}</p>
      <div class="tbl-wrap"><table class="rp-table"><thead><tr><th>${tr('Item')}</th><th class="right">${tr('System says')}</th><th class="right">${tr('You counted')}</th><th class="right">${tr('Difference')}</th></tr></thead><tbody>${lines
        .map(
          (l) =>
            `<tr><td><b>${esc(l.name)}</b></td><td class="right nowrap">${fmtQty(l.system, l.unit)}</td><td class="right nowrap">${fmtQty(l.counted, l.unit)}</td><td class="right nowrap">${l.difference ? `<b class="${l.difference < 0 ? 'rp-warn' : ''}">${fmtSigned(l.difference, l.unit)}</b>${l.value ? `<br><small>${signedMoney(l.value)}</small>` : ''}` : '✓'}</td></tr>`
        )
        .join(
          ''
        )}</tbody></table></div>${all ? `<div class="existing" style="margin-top:10px">${all}</div>` : ''}`,
      footer: `<button type="button" class="btn" data-close>${tr('Close')}</button>`,
    });
  };
  el.onclick = (e) => {
    if (e.target.closest('[data-more]')) {
      show += 30;
      return drawLate();
    }
    const row = e.target.closest('[data-count]');
    if (row) details(d.counts[row.dataset.count]);
  };
  el.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-count]')) e.target.click();
  };
}

async function wastePage(el) {
  const t = loungeUI.t,
    { label, head, more, empty, tiles, count, cash } = StockPages,
    { tile, bar } = StockPages;
  freshRange();
  let show = 40,
    allItems = false;
  const load = () => api(`/api/inventory/wasted?from=${inv.rFrom}&to=${inv.rTo}&limit=${show}`);
  let d = await load();
  const share = d.used > 0 ? Math.round((d.total * 1000) / d.used) / 10 : 0,
    [first] = d.items;
  const reason = (c) => reasonLabel(c) || tr('Other');
  // two reasons can have the same name: one line for each name
  const reasons = [];
  for (const r of d.reasons) {
    const name = reason(r.category),
      same = reasons.find((x) => x.name === name);
    if (same) [same.n, same.cost] = [same.n + r.n, roundMoney(same.cost + r.cost)];
    else reasons.push({ name, n: r.n, cost: r.cost });
  }
  el.innerHTML = `${tiles(
    tile(
      t('Thrown away', 'اترمى بـ'),
      moneyN(d.total, 0),
      '',
      count(d.count, 'entry', 'entries', 'مرة'),
      d.total ? 'rp-loss' : ''
    ),
    d.used > 0
      ? tile(
          t('Against what was used', 'مقابل اللي اتستهلك'),
          `<bdi dir="ltr">${share}%</bdi>`,
          '',
          t(`of ${cash(d.used)} used`, `من ${cash(d.used)} اتستهلكت`)
        )
      : '',
    first
      ? tile(
          t('Most of it', 'أكتر صنف'),
          esc(first.name),
          '',
          `${fmtQty(first.qty, first.unit)} · ${cash(first.cost)}`
        )
      : ''
  )}<div class="card">${head(
    tr('Waste'),
    t(
      'At the average price when it was thrown away. Returned and remade orders are here too.',
      'بمتوسط السعر وقت ما اترمى. المرتجعات والأوردرات اللي اتعملت تاني محسوبة هنا كمان.'
    ),
    `<button type="button" class="btn primary" id="ws-new">${tr('Record waste')}</button>${d.rows.length ? csvBtn('ws-csv') : ''}`
  )}${rangeBar()}${
    d.count
      ? `<div class="stk-two"><div><h4>${t('Why', 'السبب')}</h4>${hBars(reasons.map((r) => ({ label: r.name, value: r.cost })))}</div>
      <div><h4>${t('What', 'الأصناف')}</h4><div class="tbl-wrap"><table class="rp-table"><thead><tr><th>${tr('Item')}</th><th class="right">${tr('Quantity')}</th><th class="right">${tr('Cost')}</th></tr></thead><tbody id="ws-items"></tbody></table></div></div></div>`
      : empty(t('Nothing was thrown away in these dates 👍', 'مفيش حاجة اترمت في التواريخ دي 👍'))
  }</div>${d.count ? `<div class="card"><h3>${t('Every entry', 'كل مرة')}</h3><div id="ws-list"></div></div>` : ''}`;
  const drawItems = () => {
    const list = allItems ? d.items : d.items.slice(0, 8);
    $('#ws-items', el).innerHTML =
      list
        .map(
          (g) =>
            `<tr><td><b>${esc(g.name)}</b>${bar(g.cost, first.cost)}</td><td class="right nowrap">${fmtQty(g.qty, g.unit)}</td><td class="right nowrap">${moneyN(g.cost)}</td></tr>`
        )
        .join('') +
      (list.length < d.items.length
        ? `<tr><td colspan="3"><button type="button" class="btn small" data-items>${t(`Show all ${d.items.length}`, `اعرض الكل (${d.items.length})`)}</button></td></tr>`
        : '');
  };
  const drawList = () => {
    $('#ws-list', el).innerHTML =
      `<div class="tbl-wrap"><table class="tbl-cards"><thead><tr><th>${tr('Item')}</th><th>${t('Why', 'السبب')}</th><th class="right">${tr('Quantity')}</th><th class="right">${tr('Cost')}</th><th>${t('When', 'امتى')}</th></tr></thead><tbody>${d.rows
        .map((x) => {
          const more = [refText(wasteNote(x)), ['Waste', tr('Waste')].includes(x.ref) ? '' : refText(x.ref)];
          return `<tr><td><b>${esc(x.ingredient)}</b></td><td>${esc(reason(x.category))}${more.some(Boolean) ? `<br><small class="muted">${more.filter(Boolean).map(esc).join(' · ')}</small>` : ''}</td><td class="right nowrap">${fmtQty(-x.change, x.unit)}</td><td class="right nowrap">${moneyN(x.cost)}</td><td>${fmtDT(x.created_at)}${x.user_name ? `<br><small class="muted">${esc(x.user_name)}</small>` : ''}</td></tr>`;
        })
        .join('')}</tbody></table></div>` + more(d.rows.length, d.count);
    label(el);
  };
  if (d.count) {
    drawItems();
    drawList();
  }
  bindRange(el, () => TAB_RENDER.waste(el));
  $('#ws-new', el).onclick = () => wasteModal();
  if ($('#ws-csv', el))
    $('#ws-csv', el).onclick = safe(async () => {
      show = 1000;
      const all = await load();
      downloadCSV(
        'waste',
        [
          tr('Date'),
          tr('Item'),
          t('Why', 'السبب'),
          tr('Quantity'),
          tr('Unit'),
          tr('Cost'),
          tr('Details'),
          tr('By'),
        ],
        all.rows.map((x) => [
          x.created_at,
          x.ingredient,
          reason(x.category),
          -x.change,
          tr(x.unit),
          x.cost,
          [refText(wasteNote(x)), refText(x.ref)].filter(Boolean).join(' · '),
          x.user_name || '',
        ])
      );
    });
  el.onclick = safe(async (e) => {
    if (e.target.closest('[data-items]')) {
      allItems = true;
      return drawItems();
    }
    if (e.target.closest('[data-more]')) {
      show += 40;
      d = await load();
      drawList();
    }
  });
}

// where each item went and whether it adds up: what came in, what was used and what should be there
async function checkPage(el) {
  freshRange();
  return REPORT.trace(el);
}

Object.assign(TAB_RENDER, { counts: countsPage, waste: wastePage, check: checkPage });
