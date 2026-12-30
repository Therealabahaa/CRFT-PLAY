'use strict';

// Register the stock pages and coordinate loading and active-view refresh.
/* ------------------------------ shell ------------------------------ */
// The tabs follow the work: what is there, what comes in, what is checked and lost, what the products use, and everything that happened.
// Each holds a few short pages; `inv.tab` is the page that is open. Staff with this switch only see the stock list.
const TABS_ADMIN = () => {
  const t = (en, ar) => loungeUI.t(en, ar);
  return [
    [
      'stock',
      tr('Stock'),
      [
        ['stock', t('What you have', 'الموجود')],
        ['buy', t('To buy', 'المطلوب شراؤه')],
      ],
    ],
    [
      'purchases',
      t('Purchases', 'المشتريات'),
      [
        ['deliveries', tr('Deliveries')],
        ['bills', tr('Bills to pay')],
        ['suppliers', t('Suppliers', 'الموردين')],
        ['prices', t('Purchase prices', 'أسعار الشراء')],
      ],
    ],
    [
      'losses',
      t('Counts and waste', 'الجرد والهالك'),
      [
        ['counts', t('Stock counts', 'مرات الجرد')],
        ['waste', tr('Waste')],
        ['check', t('Where it went', 'المخزون راح فين')],
      ],
    ],
    ['recipes', t('Recipes and costs', 'الوصفات والتكلفة'), [['recipes', tr('Recipes')]]],
    ['history', tr('History'), [['history', tr('History')]]],
  ];
};
const TABS_CASHIER = () => [['stock', tr('Stock'), [['stock', tr('Stock')]]]];
const stockTabs = () => (isAdmin() ? TABS_ADMIN() : TABS_CASHIER());
const TAB_RENDER = {};
views.inventory = {
  title: tr('Inventory'),
  icon: '📦',
  roles: [],
  perm: 'inventory', // the owner, and managers allowed to
  async render(el) {
    el.innerHTML = ui`<div class="stock-hub"><div class="page-head"><h2>Inventory</h2></div>${
      isAdmin()
        ? `<nav class="rp-sections" id="i-tabs" aria-label="${loungeUI.t('Inventory sections', 'أقسام المخزون')}"></nav><div class="rp-views" id="i-pages" role="group" aria-label="${loungeUI.t('Pages', 'الصفحات')}"></div>`
        : ''
    }<div id="inv"></div></div>`;
    if (isAdmin()) {
      $('#i-tabs', el).onclick = (e) => {
        const tab = e.target.closest('[data-t]')?.dataset.t;
        if (tab) StockPages.open(stockTabs().find(([key]) => key === tab)[2][0][0]);
      };
      $('#i-pages', el).onclick = (e) => {
        const page = e.target.closest('[data-p]')?.dataset.p;
        if (page)
          StockPages.open(page).then(() => $(`#i-pages [data-p="${page}"]`)?.focus({ preventScroll: true }));
      };
    }
    await this.refresh(true);
  },
  // the tabs, the pages of the open one, and how many things wait on a page
  mark() {
    if (!$('#i-tabs')) return;
    const tabs = stockTabs(),
      [open, , pages] = tabs.find(([, , list]) => list.some(([page]) => page === inv.tab)),
      act = stockedIngs().filter((g) => !g.is_prepared && ['out', 'negative', 'low'].includes(statusOf(g)));
    const waits = { buy: act.length, bills: inv.money?.suppliers || 0 };
    const draw = (box, html) => {
      if (box.drawn !== html) box.innerHTML = box.drawn = html; // a redraw loses the focus
    };
    draw(
      $('#i-tabs'),
      tabs
        .map(
          ([key, label]) =>
            `<button type="button" data-t="${key}" aria-pressed="${key === open}">${label}</button>`
        )
        .join('')
    );
    draw(
      $('#i-pages'),
      pages.length < 2
        ? ''
        : pages
            .map(
              ([page, label]) =>
                `<button type="button" data-p="${page}" aria-pressed="${page === inv.tab}">${label}${waits[page] ? ` <b class="stk-waits">${waits[page]}</b>` : ''}</button>`
            )
            .join('')
    );
  },
  // live updates (a sale changes stock) refresh only the Stock list, so a form you are filling in is never wiped
  async refresh(force) {
    const box = $('#inv');
    if (!box) return;
    // the stock check used to be one of the lists of the history
    if (inv.tab === 'history' && inv.hType === 'check') [inv.tab, inv.hType] = ['check', ''];
    if (!stockTabs().some(([, , pages]) => pages.some(([page]) => page === inv.tab))) inv.tab = 'stock';
    if (force !== true && inv.tab !== 'stock') return;
    if (force === true) this.mark();
    await loadIngs();
    if (!box.isConnected) return;
    // each page has its own box: one that is still loading when another is opened cannot draw over it
    let page = box.firstElementChild;
    if (page?.dataset.page !== inv.tab) {
      page = document.createElement('div');
      page.dataset.page = inv.tab;
      page.className = 'stock-page';
      box.replaceChildren(page);
    }
    if (force === true && isAdmin()) StockPages.loadMoney();
    this.mark();
    await TAB_RENDER[inv.tab](page, force !== true);
  },
};
