'use strict';

// What the Inventory pages share: going from one to another, the money on top, prices per kilo, the dates, and tables that become cards
// on a phone.
const StockPages = (() => {
  const t = (en, ar) => loungeUI.t(en, ar);
  // account: the supplier whose account is opened (the page of the suppliers)
  const open = (page, account = null) => {
    inv.tab = page;
    inv.account = account;
    return views.inventory.refresh(true);
  };
  // what is owed to suppliers and what was lost: asked for when a page opens, not at every sale. The page does not wait for it.
  function loadMoney() {
    api('/api/inventory/overview')
      .then((money) => {
        inv.money = money;
        views.inventory.mark();
        if ($('#stk-kpi')) drawStockTop();
      })
      .catch(() => {}); // the pages work without it
  }
  // an item's price for a kilo, a litre or a piece
  const perUnit = (price, unit) => price * (bigUnit(unit)?.[1] || 1);
  const unitName = (unit) => tr(bigUnit(unit)?.[0] || unit);
  const priceOf = (price, unit) =>
    `<bdi dir="ltr">${moneyN(perUnit(price, unit))}</bdi> <small class="muted">/ ${esc(unitName(unit))}</small>`;
  // an amount inside a sentence: it stays in one piece in Arabic too
  const cash = (n, d = 0) =>
    `<bdi dir="ltr" class="nowrap">${n < 0 ? '−' : ''}${moneyN(Math.abs(n), d)}</bdi>`;
  // dearer or cheaper than the delivery before
  const change = (percent, empty = '') =>
    percent == null
      ? empty
      : Math.abs(percent) < 0.5
        ? `<span class="rp-delta flat">${t('Same', 'نفس السعر')}</span>`
        : `<span class="rp-delta ${percent > 0 ? 'bad' : 'good'}"><bdi dir="ltr">${percent > 0 ? '▲' : '▼'} ${Math.abs(percent) < 10 ? Math.abs(percent) : Math.round(Math.abs(percent))}%</bdi></span>`;
  const count = (n, one, many, ar) => t(`${n} ${n === 1 ? one : many}`, `${n} ${ar}`);
  const day = (d) => esc(d ? dLong(d) : '');
  // every cell of a phone card says what it is: the heading of its column
  function label(root) {
    for (const table of $$('.tbl-cards', root)) {
      const heads = $$('thead th', table).map((h) => h.textContent);
      for (const row of $$('tbody tr', table))
        for (const cell of row.cells)
          if (cell.colSpan === 1) cell.dataset.label = heads[cell.cellIndex] || '';
    }
  }
  // the title of a page, what it is for, and what can be done on it
  const head = (title, about, actions = '') =>
    `<div class="row wrap spread stk-head"><div><h3>${title}</h3><p class="rp-about">${about}</p></div><div class="row wrap">${actions}</div></div>`;
  const more = (shown, all) =>
    shown < all
      ? `<div class="stk-more"><button type="button" class="btn" data-more>${t(`Show more (${all - shown} left)`, `اعرض المزيد (باقي ${all - shown})`)}</button></div>`
      : '';
  const empty = (text) => `<div class="empty">${text}</div>`;
  // one figure on top of a page; go = the page it opens
  const tile = (name, value, chip, sub, cls = '', go = '') => {
    const tag = go ? 'button' : 'div';
    return `<${tag} ${go ? `type="button" data-go="${go}"` : ''} class="card rp-tile ${cls}"><span class="l">${name}</span><span class="v">${value}</span><span class="rp-foot">${chip || ''}<small class="muted">${sub || ''}</small></span></${tag}>`;
  };
  // how much of the biggest one this is
  const bar = (n, max) =>
    n > 0
      ? `<div class="rp-minibar"><i style="width:${Math.max(2, (n / Math.max(1, max)) * 100)}%"></i></div>`
      : '';
  const tiles = (...list) => `<div class="rp-grid stk-tiles">${list.filter(Boolean).join('')}</div>`;
  return {
    open,
    loadMoney,
    perUnit,
    unitName,
    priceOf,
    cash,
    change,
    count,
    day,
    label,
    head,
    more,
    empty,
    tile,
    tiles,
    bar,
  };
})();
