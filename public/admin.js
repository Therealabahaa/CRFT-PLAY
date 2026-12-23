'use strict';

// Product management view and shared menu form controls.
const fieldHTML = (label, name, value = '', attrs = '') =>
  `<div class="field"><label>${label}</label><input name="${name}" value="${esc(value)}" ${attrs.replace('step="0.01"', `step="${moneyStep()}"`)}></div>`;
const confirmDelete = async (what) => confirmBox(ui`Delete ${what}? This cannot be undone.`, tr('Delete'));

/* ------------------------------ menu ------------------------------ */
// Laid out like the item lists of the big POS back-offices (Loyverse, Square, Foodics): an Items tab with a toolbar (add, category filter, stock
// filter, search) over one table — colour tile, name, category, price, cost, margin, stock, available — and a Categories tab of its own.
const menuUI = { tab: 'items', cat: 'all', stock: 'all', q: '' };
const CAT_COLORS = ['#8c3b2f', '#b7791f', '#2f7d4f', '#2b6cb0', '#7b4fa0', '#c05a7a', '#3c8a8a', '#6b5a45'];
views.menu = {
  get title() {
    return tr(isSupermarket() ? 'Products' : 'Menu');
  },
  get icon() {
    return isSupermarket() ? '🛒' : '📖';
  },
  roles: ['cashier'], // the owner (and managers allowed to) edit the menu; everyone else gets the recipe book (read-only, no costs)
  async render(el) {
    if (!hasPerm('menu')) return planOk('pro') ? recipeBook(el) : lockedNote(el, tr('Recipe book'), 'pro'); // recipes are in Pro
    el.innerHTML = ui`<div class="page-head"><h2>${views.menu.title}</h2><div class="seg" id="mn-tabs" style="min-width:240px"><button data-v="items">Items</button><button data-v="cats">Categories</button></div></div>
      <div class="card mn-card" id="mn-body"></div>`;
    if (cafeUI.on('offers_on')) {
      $('#mn-tabs').insertAdjacentHTML(
        'beforebegin',
        `<button class="btn" id="mn-offers">${cafeUI.offers()}</button>`
      );
      $('#mn-offers').onclick = safe(cafeUI.offerList);
    }
    $('#mn-tabs').onclick = (e) => {
      const b = e.target.closest('[data-v]');
      if (b) {
        menuUI.tab = b.dataset.v;
        this.draw();
      }
    };
    const body = $('#mn-body');
    body.onclick = (e) => {
      if (e.target.closest('.sw')) return; // the switch only shows / hides the item
      if (e.target.closest('#mn-scan')) return scanToAdd();
      if (e.target.closest('#mn-add'))
        return menuUI.tab === 'cats'
          ? catModal()
          : itemModal(null, typeof menuUI.cat === 'number' ? menuUI.cat : null);
      if (e.target.closest('#mn-import')) return isSupermarket() ? marketImport() : importMenuModal();
      if (e.target.closest('#mn-sheet')) return downloadRecipeSheet();
      const r = e.target.closest('[data-i]');
      if (r) return itemModal(this.data.items.find((i) => i.id == r.dataset.i));
      const c = e.target.closest('[data-c]');
      if (c) catModal(this.data.categories.find((x) => x.id == c.dataset.c));
    };
    body.onchange = safe(async (e) => {
      const t = e.target.closest('[data-t]');
      if (t) {
        await api('/api/items/' + t.dataset.t, 'PUT', { active: t.checked });
        state.menu = null;
        return this.refresh();
      }
      if (e.target.id === 'mn-cat') {
        menuUI.cat = /^\d+$/.test(e.target.value) ? Number(e.target.value) : e.target.value;
        this.draw();
      }
      if (e.target.id === 'mn-stock') {
        menuUI.stock = e.target.value;
        this.draw();
      }
    });
    body.oninput = (e) => {
      if (e.target.id === 'mn-q') {
        menuUI.q = e.target.value;
        this.drawRows();
      }
    };
    await this.refresh();
  },
  async refresh() {
    if (!$('#mn-body')) return;
    this.data = await api('/api/menu?all=1');
    this.draw();
  },
  color(catId) {
    const i = this.data.categories.findIndex((c) => c.id === catId);
    return i < 0 ? '#a0907c' : CAT_COLORS[i % CAT_COLORS.length];
  },
  draw() {
    const { categories, items } = this.data;
    $$('#mn-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.v === menuUI.tab));
    if (menuUI.tab === 'cats') {
      $('#mn-body').innerHTML =
        ui`<div class="mn-tool"><button class="btn primary" id="mn-add">＋ Add category</button></div>
        ${
          categories.length
            ? ui`<table class="mn-table"><thead><tr><th>Category</th><th class="num">Items</th><th class="num">Order</th></tr></thead><tbody>
        ${categories.map((c) => `<tr data-c="${c.id}"><td><span class="dot" style="background:${this.color(c.id)}"></span><b>${esc(c.name)}</b></td><td class="num">${items.filter((i) => i.category_id === c.id).length}</td><td class="num muted">${c.sort}</td></tr>`).join('')}</tbody></table>
        <div class="mn-foot">Click a category to rename it, change its order or delete it.</div>`
            : ui('<div class="empty">No categories yet</div>')
        }`;
      return;
    }
    if (typeof menuUI.cat === 'number' && !categories.some((c) => c.id === menuUI.cat)) menuUI.cat = 'all';
    $('#mn-body').innerHTML =
      ui`<div class="mn-tool"><button class="btn primary" id="mn-add">＋ Add item</button>${barcodeSalesOn() ? ui('<button class="btn" id="mn-scan" title="Scan to add or edit items with this barcode">🛒 Scan to add</button>') : ''}<button class="btn" id="mn-import" title="Dishes, prices and recipes from one Excel sheet">⬆ Import from Excel</button><button class="btn" id="mn-sheet" title="The menu and recipes as an Excel sheet — fill it in or change it, then import it">⬇ Recipe sheet</button>
        <select id="mn-cat"><option value="all">All categories</option>${categories.map((c) => `<option value="${c.id}" ${menuUI.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="none" ${menuUI.cat === 'none' ? 'selected' : ''}>No category</option></select>
        <select id="mn-stock">${[
          ['all', tr('All items')],
          ['low', tr('Low stock')],
          ['hidden', tr('Hidden from menu')],
          ['untracked', tr('Stock not set up')],
        ]
          .map(([k, l]) => `<option value="${k}" ${menuUI.stock === k ? 'selected' : ''}>${l}</option>`)
          .join('')}</select>
        <input id="mn-q" type="search" placeholder="Search" value="${esc(menuUI.q)}"></div>
      <div class="tbl-wrap"><table class="mn-table"><thead><tr><th>Item name</th><th>Category</th><th class="num">Price</th><th class="num">Cost</th><th class="num">Margin</th><th>In stock</th><th>Available</th></tr></thead><tbody id="mn-rows"></tbody></table></div>
      <div class="mn-foot" id="mn-count"></div>`;
    if (isSupermarket()) {
      $('#mn-sheet').remove();
      $('#mn-import').title = mt('Import new products', 'استيراد منتجات جديدة');
      marketProductTools();
    }
    this.drawRows();
  },
  drawRows() {
    const { categories, items } = this.data,
      known = new Set(categories.map((c) => c.id)),
      q = menuUI.q.trim().toLowerCase();
    const list = items.filter(
      (i) =>
        (menuUI.cat === 'all' ||
          (menuUI.cat === 'none' ? !known.has(i.category_id) : i.category_id === menuUI.cat)) &&
        (menuUI.stock === 'all' ||
          (menuUI.stock === 'low'
            ? i.out_of_stock
            : menuUI.stock === 'hidden'
              ? !i.active
              : i.inventory_mode === 'none')) &&
        (!q || i.name.toLowerCase().includes(q))
    );
    const cost = (i) =>
      i.inventory_mode === 'none' || !i.recipe.length
        ? null
        : i.recipe.reduce((a, r) => a + r.qty * (r.cost || 0), 0);
    const stock = (i) =>
      i.inventory_mode === 'none'
        ? '<span class="mn-stock na">—</span>'
        : i.inventory_mode === 'simple' && i.recipe[0]
          ? `<span class="mn-stock ${i.out_of_stock ? 'low' : ''}">${Math.floor(i.recipe[0].stock / (i.recipe[0].qty || 1))}</span>`
          : `<span class="mn-stock ${i.out_of_stock ? 'low' : ''}">${i.out_of_stock ? tr('Low') : tr('In stock')}</span>`;
    $('#mn-rows').innerHTML =
      list
        .map((i) => {
          const c = cost(i),
            margin = c !== null && i.price > 0 ? Math.round(((i.price - c) / i.price) * 100) : null;
          return `<tr data-i="${i.id}" class="${i.active ? '' : 'off'}">
        <td><div class="mn-it"><span><b dir="auto">${esc(i.name)}</b>${i.sizes?.length ? `<small>${esc(i.sizes.map((z) => z.name).join(' · '))}</small>` : ''}${i.options.length ? ui`<small>${i.options.length} option${i.options.length === 1 ? '' : 's'}</small>` : ''}</span></div></td>
        <td class="muted">${esc(categories.find((x) => x.id === i.category_id)?.name || '—')}</td>
        <td class="num">${money(i.price)}${i.staff_price != null ? ui`<br><small class="muted">Staff ${money(i.staff_price)}</small>` : ''}${deliveryPriceList(i)}</td>
        <td class="num">${c ? money(c) : '<span class="muted">—</span>'}</td>
        <td class="num">${margin !== null && c ? `<span style="${margin < 0 ? 'color:var(--bad);font-weight:700' : ''}" title="${margin < 0 ? tr('Costs more to make than it sells for — check the recipe and the ingredient costs in Inventory') : ''}">${margin}%</span>` : '<span class="muted">—</span>'}</td>
        <td>${stock(i)}</td>
        <td><label class="sw" title="${i.active ? tr('On the menu — click to hide') : tr('Hidden — click to show')}"><input type="checkbox" data-t="${i.id}" ${i.active ? 'checked' : ''}><i></i></label></td></tr>`;
        })
        .join('') ||
      `<tr><td colspan="7" class="empty" style="cursor:default">${q || menuUI.cat !== 'all' || menuUI.stock !== 'all' ? tr('No items match these filters') : tr('No items yet — press ＋ Add item')}</td></tr>`;
    $('#mn-count').textContent = ui`${list.length} of ${items.length} item${items.length === 1 ? '' : 's'}`;
  },
};
