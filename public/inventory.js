'use strict';

// Register stock tabs and coordinate loading and active-view refresh.
/* ------------------------------ shell ------------------------------ */
const TABS_ADMIN = [
  ['stock', tr('Stock')],
  ['recipes', tr('Recipes')],
  ['bills', tr('Bills to pay')],
  ['history', tr('History')],
];
const TABS_CASHIER = [['stock', tr('Stock')]];
const TAB_RENDER = {};
views.inventory = {
  title: tr('Inventory'),
  icon: '📦',
  roles: [],
  perm: 'inventory', // the owner, and managers allowed to
  async render(el) {
    const tabs = isAdmin() ? TABS_ADMIN : TABS_CASHIER;
    if (!tabs.some((t) => t[0] === inv.tab)) inv.tab = 'stock';
    el.innerHTML = ui`<div class="page-head"><h2>Inventory</h2></div>${tabs.length > 1 ? `<div class="cats" id="i-tabs" style="margin-bottom:12px">${tabs.map(([k, l]) => `<div class="cat" data-t="${k}">${l}</div>`).join('')}</div>` : ''}<div id="inv"></div>`;
    if ((isSupermarket() || state.settings.business_type === 'bakery') && hasPerm('inventory'))
      marketInventory(el);
    if (tabs.length > 1)
      $('#i-tabs').onclick = (e) => {
        const c = e.target.closest('.cat');
        if (c) {
          inv.tab = c.dataset.t;
          this.refresh(true);
        }
      };
    await this.refresh(true);
  },
  // live updates (a sale changes stock) refresh only the Stock list, so a form you are filling in is never wiped
  async refresh(force) {
    const box = $('#inv');
    if (!box) return;
    $$('#i-tabs .cat').forEach((c) => c.classList.toggle('active', c.dataset.t === inv.tab));
    if (force !== true && inv.tab !== 'stock') return;
    await loadIngs();
    await TAB_RENDER[inv.tab](box, force !== true);
  },
};
