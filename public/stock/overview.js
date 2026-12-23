'use strict';

// Stock lists, stock printing and the movement detail card.
/* ------------------------------ STOCK ------------------------------ */
TAB_RENDER.stock = async (el, onlyRows) => {
  if (onlyRows && $('#stk-rows')) {
    drawStockTop();
    return drawStockRows();
  }
  const admin = isAdmin(),
    canCheck = admin && cafeUI.on('variance_on') && hasPerm('inventory');
  el.innerHTML = ui`<div class="card"><div class="stock-toolbar row wrap spread">
      <div class="stock-filters row">
        <input type="search" id="stk-q" aria-label="Search stock" placeholder="Search stock" value="${esc(inv.q)}">
        <div id="stk-f" role="group" aria-label="Categories">
          <div class="cats" id="stk-chips"></div>
          <button class="btn" id="stk-picker" popovertarget="stk-categories" hidden><span></span></button>
          <div popover id="stk-categories" class="stock-menu">
            <input type="search" id="stk-cat-q" aria-label="Search categories" placeholder="Search categories">
            <button data-f="all">All categories</button>
            <div id="stk-cat-list"></div>
            <div class="muted" id="stk-cat-empty" hidden>Nothing matches</div>
          </div>
        </div>
      </div>
      <div class="stock-actions row wrap" role="group" aria-label="Stock actions">
        ${admin ? ui('<button class="btn primary" id="a-recv">Receive delivery</button>') : ''}
        <button class="btn" id="a-waste">Record waste</button>
        ${admin ? ui`
          ${canCheck ? ui`
            <button class="btn" popovertarget="stk-counts">Stock counts</button>
            <div popover id="stk-counts" class="stock-menu">
              <button id="a-count">Count stock<small>Correct quantities and record a reason. Reported profit stays the same.</small></button>
              <button id="a-portions">${cafeUI.stockTitle()}<small>Update quantities and adjust profit for actual usage. Use for required shift checks.</small></button>
            </div>` : ui('<button class="btn" id="a-count">Count stock</button>')}
          <button class="btn" popovertarget="stk-more">More</button>
          <div popover id="stk-more" class="stock-menu">
            <button id="a-new">New ingredient</button>
            <button id="a-categories">Manage categories</button>
            <button id="a-track">What to track</button>
            <hr>
            <button id="a-print">Print stock</button>
            <button id="a-csv">Export to Excel</button>
          </div>` : ''}
      </div>
    </div>
      <div class="stock-views row wrap spread">
        <div id="stk-availability" role="group" aria-label="Stock status">
          <button data-stock-view="in" aria-controls="stk-rows">In stock <span></span></button>
          <button data-stock-view="out" aria-controls="stk-rows">Out of stock <span></span></button>
          <button data-stock-view="all" aria-controls="stk-rows">All items <span></span></button>
        </div>
        <button class="btn small" id="stk-alert-toggle" aria-controls="stk-alerts" aria-expanded="false" hidden>
          <span aria-hidden="true">⚠</span> <span id="stk-alert-label"></span> <b id="stk-alert-count"></b>
        </button>
      </div>
      <ul id="stk-alerts" aria-label="Restock list" tabindex="0" hidden></ul>
      <div class="tbl-wrap"><table><thead><tr><th>Item</th><th class="right">In stock</th><th>Status</th><th class="right">Lasts about</th>${admin ? ui('<th class="right">Worth</th><th></th>') : ''}</tr></thead><tbody id="stk-rows"></tbody></table></div></div>
    <div id="stk-kpi" style="margin-top:12px"></div>`;
  $('#stk-availability', el).onclick = (e) => {
    const button = e.target.closest('[data-stock-view]');
    if (!button) return;
    inv.availability = button.dataset.stockView;
    drawStockRows();
  };
  const alerts = $('#stk-alert-toggle', el),
    preference = 'crft.stock.restockOpen.' + state.user.id;
  alerts.setAttribute('aria-expanded', String(localStorage.getItem(preference) === '1'));
  alerts.onclick = () => {
    const open = alerts.getAttribute('aria-expanded') !== 'true';
    alerts.setAttribute('aria-expanded', String(open));
    localStorage.setItem(preference, open ? '1' : '0');
    drawStockTop();
  };
  $('#stk-q').oninput = (e) => {
    inv.q = e.target.value;
    drawStockRows();
  };
  const filters = $('#stk-f', el),
    chips = $('#stk-chips', el),
    picker = $('#stk-picker', el),
    categories = $('#stk-categories', el),
    search = $('#stk-cat-q', el);
  // Measure the full row even when hidden. A long name, translation or resize can change what fits.
  if (categories.showPopover) {
    const stockSearch = $('#stk-q', el);
    const resize = new ResizeObserver(() => {
      if (!filters.isConnected) return resize.disconnect();
      stockSearch.placeholder = stockSearch.clientWidth < 136 ? tr('Search') : tr('Search stock');
      const compact = chips.getBoundingClientRect().width > filters.getBoundingClientRect().width;
      if (!compact && categories.matches(':popover-open')) categories.hidePopover();
      filters.classList.toggle('compact', compact);
      picker.hidden = !compact;
    });
    resize.observe(stockSearch);
    resize.observe(filters);
    resize.observe(chips);
  }
  const searchCategories = () => {
    const q = search.value.trim().toLowerCase();
    const matches = inv.cats.filter((c) => c.name.toLowerCase().includes(q));
    $('#stk-cat-list', el).innerHTML = matches.map((c) =>
      `<button data-f="cat:${c.id}" aria-pressed="${inv.filter === 'cat:' + c.id}">${esc(c.name)}</button>`
    ).join('');
    $('#stk-cat-list', el).scrollTop = 0;
    $('#stk-cat-empty', el).hidden = matches.length > 0;
    $('[data-f=all]', categories).setAttribute('aria-pressed', String(inv.filter === 'all'));
  };
  search.oninput = searchCategories;
  search.onkeydown = (e) => {
    if (e.isComposing) return;
    const first = $('#stk-cat-list button', el);
    if (e.key === 'Enter' && search.value.trim()) {
      e.preventDefault();
      first?.click();
    }
    if (e.key === 'ArrowDown' && first) {
      e.preventDefault();
      first.focus();
    }
  };
  categories.onbeforetoggle = (e) => {
    if (e.newState === 'open') {
      search.value = '';
      searchCategories();
    }
  };
  categories.ontoggle = (e) => {
    if (e.newState === 'open') {
      if (!TOUCH()) search.focus({ preventScroll: true });
      $('#stk-cat-list [aria-pressed=true]', el)?.scrollIntoView({ block: 'nearest' });
    }
  };
  filters.onclick = (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    if (categories.contains(b)) categories.hidePopover();
    inv.filter = b.dataset.f;
    drawStockRows();
    (picker.hidden ? $('.active', chips) : picker).focus({ preventScroll: true });
  };
  $('#a-waste').onclick = () => wasteModal();
  if (admin) {
    // Close before the action opens a dialog so focus returns to the toolbar.
    for (const menu of $$('.stock-actions .stock-menu', el)) {
      menu.addEventListener('click', (e) => {
        if (e.target.closest('button')) menu.hidePopover?.();
      }, true);
    }
    $('#a-categories').onclick = manageCats;
    $('#a-print').onclick = () => printStockModal();
    $('#a-csv').onclick = () =>
      downloadCSV(
        'stock-levels',
        [tr('Item'), tr('In stock'), tr('Unit'), tr('Warn below'), tr('Status'), tr('Worth')],
        activeIngs().map((g) =>
          hasStock(g)
            ? [g.name, g.stock, g.unit, g.min_stock, statusOf(g), roundMoney(Math.max(g.stock, 0) * g.cost)]
            : [g.name, '', g.unit, '', statusOf(g), '']
        )
      );
    if (canCheck) $('#a-portions').onclick = safe(cafeUI.portions);
    $('#a-recv').onclick = () => receiveModal();
    $('#a-count').onclick = () => countModal();
    $('#a-new').onclick = () => ingModal();
    $('#a-track').onclick = safe(trackingModal);
    $('#stk-rows').onclick = (e) => {
      const r = e.target.closest('[data-recv]');
      if (r) return receiveModal(r.dataset.recv);
      const tr = e.target.closest('tr[data-id]');
      if (tr) itemCard(tr.dataset.id);
    };
  }
  drawStockTop();
  drawStockRows();
};
/* printed stock receipt: "list" = what is in stock now (with worth); "sheet" = blank boxes to write the counted amount */
function printStockModal() {
  const m = modal({
    title: tr('Print stock'),
    body: ui`<p class="muted" style="margin-top:0">Ingredients only (ready-made products like Pepsi are not included). Prints on the receipt printer (${state.settings.paper === '58' ? '58' : '80'} mm).</p>
    <div class="field"><label>What to print</label><div class="chips" id="ps-kind"><div class="chip on" data-k="list">📋 Stock list <small class="muted">— what is in stock now</small></div><div class="chip" data-k="sheet">✍️ Count sheet <small class="muted">— blank boxes to count by hand</small></div></div></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary big" id="ps-go">🖨 Print</button>'
    ),
  });
  let kind = 'list';
  $('#ps-kind', m.el).onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    kind = c.dataset.k;
    $$('.chip', m.el).forEach((x) => x.classList.toggle('on', x === c));
  };
  $('#ps-go', m.el).onclick = safe(async () => {
    await printStock(kind);
    m.close();
  });
}
async function printStock(kind) {
  const list = stockedIngs()
    .filter((g) => !g.product_id)
    .sort(countOrder); // grouped by category (what is not tracked is not counted)
  const paper = state.settings.paper === '58' ? '58' : '80',
    sheet = kind === 'sheet';
  const worth = list.reduce((a, g) => a + Math.max(g.stock, 0) * (g.cost || 0), 0);
  const inner = ui`<div class="c">${slipLogo()}<b style="font-size:16px">${esc(state.settings.cafe_name)}</b><br>${sheet ? tr('STOCK COUNT SHEET') : tr('STOCK LIST')}</div><hr>
    <div>${new Date().toLocaleString()}</div><div>By: ${esc(state.user.name)}</div><hr>
    ${list
      .map(
        (g, i) =>
          (catName(g) !== (i ? catName(list[i - 1]) : null) && inv.cats.length
            ? `<div style="margin-top:6px"><b>— ${esc(catName(g) || tr('Other'))} —</b></div>`
            : '') +
          (sheet
            ? ui`<div><b>${esc(g.name)}</b></div><div class="r"><span>system: ${fmtQty(g.stock, g.unit)}</span><span>counted: ________</span></div>`
            : `<div class="r"><span>${esc(g.name)}${g.stock <= (g.min_stock || 0) ? ' ⚠' : ''}</span><b>${fmtQty(g.stock, g.unit)}</b></div>`)
      )
      .join('')}<hr>
    <div class="r"><span>${list.length} items</span>${sheet ? '' : ui`<b>Worth ${money(worth)}</b>`}</div>${sheet ? ui('<hr><div class="c">Counted by: ____________</div>') : ''}`;
  if (window.kurDesktop) {
    const res = await window.kurDesktop.print([{ title: 'stock', html: printDoc(inner, paper) }], {
      printer: state.settings.printer,
      paper,
      direct: state.settings.print_mode !== 'driver',
    });
    if (res.some((r) => !r.ok)) toast(tr('Could not print: ') + res.find((r) => !r.ok).error, 'err');
    else toast(tr('Sent to printer'));
  } else {
    $('#print-area').innerHTML = inner;
    setTimeout(() => window.print(), 100);
  }
}
function drawStockTop() {
  const admin = isAdmin(),
    act = stockedIngs();
  const low = act.filter((g) => statusOf(g) === 'low'),
    out = act.filter((g) => ['out', 'negative'].includes(statusOf(g)));
  const kpi = (l, v, color = '') =>
    `<div class="card kpi"><div class="l">${l}</div><div class="v" ${color ? `style="color:${color}"` : ''}>${v}</div></div>`;
  const mode = state.settings.stock_tracking || 'all';
  $('#stk-kpi').innerHTML =
    `${mode !== 'all' ? `<div class="existing" style="margin-bottom:10px">📦 ${mode === 'off' ? tr('Ingredient tracking is off. Packaged barcode products still track stock.') : tr('Tracking selected ingredients and packaged barcode products.')}${admin ? ui(' <button class="btn small" id="kpi-track">Change what to track</button>') : ''}</div>` : ''}<div class="cards">${kpi(tr('Items tracked'), act.length)}${kpi(tr('Running low'), low.length, low.length ? 'var(--warn)' : '')}${kpi(tr('Out of stock'), out.length, out.length ? 'var(--bad)' : '')}${
      admin
        ? kpi(
            tr('Stock worth'),
            moneyN(
              act.reduce((a, g) => a + Math.max(g.stock, 0) * (g.cost || 0), 0),
              0
            )
          )
        : ''
    }</div>`;
  if ($('#kpi-track')) $('#kpi-track').onclick = safe(trackingModal);
  const alerts = $('#stk-alert-toggle'),
    panel = $('#stk-alerts'),
    count = low.length + out.length,
    open = count > 0 && alerts.getAttribute('aria-expanded') === 'true';
  alerts.hidden = !count;
  $('#stk-alert-label').textContent = open ? tr('Hide restock list') : tr('Show restock list');
  $('#stk-alert-count').textContent = count;
  panel.hidden = !open;
  panel.innerHTML = open
    ? [...out, ...low].map((g) =>
        `<li><bdi>${esc(g.name)}</bdi><bdi>${fmtQty(g.stock, g.unit)}</bdi>${statusPill(statusOf(g))}</li>`
      ).join('')
    : '';
}
function drawStockRows() {
  const admin = isAdmin(),
    q = inv.q.trim().toLowerCase();
  const selected = inv.cats.find((c) => 'cat:' + c.id === inv.filter);
  if (!selected) inv.filter = 'all';
  const picker = $('#stk-picker');
  picker.title = $('span', picker).textContent = selected ? selected.name : tr('All categories');
  picker.classList.toggle('filtered', !!selected);
  const chips = $('#stk-chips');
  if (chips.categories !== inv.cats || chips.filter !== inv.filter) {
    chips.categories = inv.cats;
    chips.filter = inv.filter;
    chips.innerHTML = [['all', tr('All')], ...inv.cats.map((c) => ['cat:' + c.id, c.name])]
      .map(([k, l]) => `<button class="cat ${k === inv.filter ? 'active' : ''}" tabindex="0" aria-pressed="${k === inv.filter}" data-f="${k}">${esc(l)}</button>`)
      .join('');
  }
  // Tab counts follow search and category filters. The restock list and KPIs cover all stock.
  const groups = { in: [], out: [], all: [] };
  for (const g of inv.ings) {
    if (q && !g.name.toLowerCase().includes(q)) continue;
    if (selected && g.category_id != selected.id) continue;
    groups.all.push(g);
    if (g.active && hasStock(g)) groups[g.stock > 0 ? 'in' : 'out'].push(g);
  }
  const view = inv.availability ?? (stockedIngs().length ? 'in' : 'all');
  for (const button of $$('#stk-availability button')) {
    const key = button.dataset.stockView;
    button.setAttribute('aria-pressed', String(key === view));
    $('span', button).textContent = groups[key].length;
  }
  const list = groups[view]
    .sort((a, b) => b.active - a.active || a.name.localeCompare(b.name)); // items you switched off stay at the bottom, greyed out
  const empty = q || selected ? tr('Nothing matches')
    : view === 'out' ? tr('No items are out of stock.')
    : view === 'in' ? tr('No items in stock. Check Out of stock or All items.')
    : tr('Nothing matches');
  $('#stk-rows').innerHTML = list.length
    ? list
        .map(
          (
            g
          ) => ui`<tr data-id="${g.id}" style="${admin ? 'cursor:pointer;' : ''}${g.active ? '' : 'opacity:.55'}"><td><b>${esc(g.name)}</b>${g.is_prepared ? ui(' <span class="pill new">made in-house</span>') : ''}${g.product_id ? ui(' <span class="pill preparing">ready-made</span>') : ''}${catName(g) && !inv.filter.startsWith('cat:') ? `<br><small class="muted">${esc(catName(g))}</small>` : ''}</td>
    ${hasStock(g) ? ui`<td class="right"><b style="color:${g.stock < 0 ? 'var(--bad)' : ''}">${fmtQty(g.stock, g.unit)}</b><br><small class="muted">warn below ${fmtQty(g.min_stock, g.unit)}</small></td>` : '<td class="right muted">—</td>'}<td>${statusPill(statusOf(g))}${g.key_item && state.settings.stock_tracking === 'key' ? ' ⭐' : ''}${g.yield_pct < 100 ? ` <small class="muted" title="${esc(tr('Usable after trimming / cooking'))}">${+g.yield_pct}%</small>` : ''}</td><td class="right">${hasStock(g) ? lasts(g) : '—'}</td>
    ${admin ? `<td class="right">${hasStock(g) ? moneyN(Math.max(g.stock, 0) * (g.cost || 0), 0) : '—'}</td><td class="right nowrap">${g.active && !g.is_prepared ? ui`<button class="btn small gold" data-recv="${g.id}">Receive</button>` : ''}</td>` : ''}</tr>`
        )
        .join('')
    : `<tr><td colspan="${admin ? 6 : 4}"><div class="empty">${inv.ings.length ? empty : admin ? ui('<b>Start by adding what you use.</b><br>Coffee beans, milk, cups, syrups… press <b>＋ New ingredient</b> above. (Ready-made products like Pepsi are set up from the Menu.)') : tr('No items yet')}</div></td></tr>`;
}

/* item card: everything about one item in one place */
const itemCard = safe(async (id) => {
  const g = invById(id);
  if (!g) return;
  const mv = await api(`/api/inventory/movements?ingredient_id=${id}&limit=12`);
  const [sz, szf] = splitQty(g.unit, g.purchase_size);
  const stat = (l, v) =>
    `<div class="card kpi" style="padding:12px"><div class="l">${l}</div><div class="v" style="font-size:20px">${v}</div></div>`;
  const m = modal({
    wide: true,
    title: g.name,
    body: ui`
    <div class="row wrap spread" style="margin-bottom:12px"><div>${
      hasStock(g)
        ? ui`<span style="font-size:32px;font-weight:800;color:var(--maroon)">${fmtQty(g.stock, g.unit)}</span> <span class="muted">in stock</span>`
        : `<span class="muted">${g.is_prepared && g.on_demand ? tr('Made when it is sold: its ingredients come off stock with each sale.') : tr('Not tracked: sales don’t change its stock, but its cost still counts in the food cost.')}</span>`
    }</div>${statusPill(statusOf(g))}</div>
    <div class="cards" style="margin-bottom:12px;grid-template-columns:repeat(4,1fr)">${stat(tr('Warn me below'), fmtQty(g.min_stock, g.unit))}${stat(tr('Lasts about'), lasts(g))}${stat(tr('Worth'), moneyN(Math.max(g.stock, 0) * (g.cost || 0), 0))}${stat(ui`1 ${esc(tr(g.purchase_unit))} costs`, moneyN(g.cost * g.purchase_size))}</div>
    <div class="row wrap" style="margin-bottom:16px">${g.is_prepared ? ui('<button class="btn gold" data-a="batch">⚙️ Make a batch</button>') : g.active ? ui('<button class="btn gold" data-a="recv">📥 Receive delivery</button>') : ''}
      ${g.active ? ui('<button class="btn" data-a="waste">🗑 Record waste</button>') : ''}${g.active && hasStock(g) ? ui('<button class="btn" data-a="fix">✏️ Fix the amount</button>') : ''}<button class="btn" data-a="edit">Edit item</button></div>
    <div class="row spread" style="margin-bottom:4px"><h3>What happened recently</h3><button class="btn small" data-a="hist">Full history →</button></div>
    ${
      mv.length
        ? mv
            .map((x) => {
              const d = describeMove(x);
              return rowLine(
                `<b>${esc(d.title)}</b>${d.detail ? ` <small class="muted">${esc(d.detail)}</small>` : ''}<br><small class="muted">${fmtDT(x.created_at)}${x.user_name ? ' · ' + esc(x.user_name) : ''}</small>`,
                `<b style="color:${x.change < 0 ? 'var(--bad)' : 'var(--ok)'}">${fmtSigned(x.change, x.unit)}</b><br><small class="muted">${x.balance_after == null ? '' : tr('left: ') + fmtQty(x.balance_after, x.unit)}</small>`
              );
            })
            .join('')
        : ui('<div class="muted">Nothing recorded yet</div>')
    }`,
    footer: ui('<button class="btn" data-close>Close</button>'),
  });
  m.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    m.close();
    ({
      recv: () => receiveModal(id),
      waste: () => wasteModal(id),
      fix: () => fixModal(g),
      edit: () => (g.product_id ? readyModal(g) : ingModal(g)),
      batch: () => makeBatchModal(g),
      hist: () => {
        inv.hItem = String(id);
        inv.hType = '';
        inv.tab = 'history';
        afterChange();
      },
    })[b.dataset.a]();
  });
});
