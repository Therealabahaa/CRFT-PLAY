'use strict';

// Inventory → To buy: what is needed for the days ahead, grouped by who it was last bought from, to print, send or receive as it is.
TAB_RENDER.buy = async (el) => {
  const t = loungeUI.t,
    { label, head, empty, priceOf, count } = StockPages;
  const CHOICES = [
    [3, t('3 days', '3 أيام')],
    [7, t('A week', 'أسبوع')],
    [14, t('2 weeks', 'أسبوعين')],
    [30, t('A month', 'شهر')],
  ];
  const KEY = 'crft.stock.buyDays',
    saved = Number(localStorage.getItem(KEY)),
    days = CHOICES.some(([d]) => d === saved) ? saved : 7;
  const { items } = await api('/api/inventory/to-buy?days=' + days);
  // amounts typed over the suggested ones stay while the app is open, until other days are chosen
  if (inv.buy?.days !== days) inv.buy = { days, qty: new Map() };
  const typed = inv.buy.qty,
    amount = (g) => (typed.has(g.id) ? typed.get(g.id) : g.qty),
    cost = (g) => amount(g) * g.price,
    chosen = (list) => list.filter((g) => amount(g) > 0);
  // the amount is typed in kilos or litres, or in grams when it is less than one
  const units = new Map(
    items.map((g) => {
      const big = bigUnit(g.unit),
        small = amount(g) > 0 && amount(g) < 1000;
      return [g.id, big && !small ? big : [g.unit, 1]];
    })
  );
  const groups = [...new Set(items.map((g) => g.supplier))]
    .map((name) => ({ name, items: items.filter((g) => g.supplier === name) }))
    .sort((a, b) => !a.name - !b.name || a.name.localeCompare(b.name));
  const RANK = { out: 0, low: 1, soon: 2 };
  for (const g of groups)
    g.items.sort((a, b) => RANK[a.status] - RANK[b.status] || a.name.localeCompare(b.name));
  const total = (list) => roundMoney(list.reduce((a, g) => a + cost(g), 0));
  const title = (g) =>
    g.name
      ? esc(g.name)
      : groups.length > 1
        ? t('Supplier not recorded', 'من غير مورد مسجل')
        : t('Items', 'الأصناف');
  const state_ = (g) =>
    g.status === 'soon'
      ? pill('okk', t('Enough for now', 'مكفي دلوقتي'))
      : statusPill(g.stock < 0 ? 'negative' : g.status);

  el.innerHTML =
    `<div class="card">${head(
      t('What to buy', 'المطلوب شراؤه'),
      t(
        'Enough for the days you choose at the pace of the last two weeks, and to stay above the level you asked to be warned at. Change any amount before you order.',
        'اللي يكفي الأيام اللي تختارها على معدل آخر أسبوعين، ويفضل فوق حد التنبيه اللي حددته. عدّل أي كمية قبل ما تطلب.'
      )
    )}
    <div class="row wrap spread"><div class="seg" id="buy-days" role="group" aria-label="${t('Buy enough for', 'اشتري ما يكفي')}">${CHOICES.map(
      ([d, name]) =>
        `<button type="button" data-d="${d}" class="${d === days ? 'on' : ''}" aria-pressed="${d === days}">${name}</button>`
    ).join('')}</div>
      ${
        items.length
          ? `<div class="row wrap"><button type="button" class="btn" id="buy-copy">${t('Copy for WhatsApp', 'نسخ للواتساب')}</button><button type="button" class="btn" id="buy-print">${t('Print', 'طباعة')}</button></div>`
          : ''
      }</div>
    ${items.length ? `<p class="stk-sum" id="buy-sum" aria-live="polite"></p>` : ''}</div>` +
    (items.length
      ? groups
          .map(
            (g, i) =>
              `<section class="card" data-group="${i}"><div class="row wrap spread stk-head"><h3>${title(g)}</h3><div class="row wrap"><b data-sum></b><button type="button" class="btn gold" data-receive>${t('It arrived — receive it', 'وصلت — استلمها')}</button></div></div>
        <div class="tbl-wrap"><table class="tbl-cards buy-table"><thead><tr><th>${tr('Item')}</th><th class="right">${tr('In stock')}</th><th class="right">${tr('Lasts about')}</th><th>${t('Buy', 'الكمية المطلوبة')}</th><th class="right">${t('Last price', 'آخر سعر')}</th><th class="right">${t('About', 'التكلفة التقريبية')}</th></tr></thead><tbody>
        ${g.items
          .map((x) => {
            const [unit, factor] = units.get(x.id);
            return `<tr data-id="${x.id}"><td><b>${esc(x.name)}</b> ${state_(x)}</td><td class="right">${fmtQty(x.stock, x.unit)}</td><td class="right">${lasts(x)}</td>
          <td class="wide"><span class="row buy-qty"><input type="number" inputmode="decimal" step="any" min="0" value="${amount(x) ? +(amount(x) / factor).toFixed(4) : ''}" placeholder="0" aria-label="${t('How much to buy', 'هتشتري كام')} — ${esc(x.name)}"><span>${esc(tr(unit))}</span></span></td>
          <td class="right nowrap">${x.price > 0 ? priceOf(x.price, x.unit) : '—'}</td><td class="right nowrap" data-cost></td></tr>`;
          })
          .join('')}</tbody></table></div></section>`
          )
          .join('') +
        (items.some((g) => !g.supplier)
          ? `<p class="muted rp-note">${t('Choose the supplier when you receive a delivery, and its items are grouped here under their name.', 'اختار المورد وانت بتستلم التوريد، وأصنافه هتتجمع هنا تحت اسمه.')}</p>`
          : '')
      : `<div class="card">${empty(`<b>${t('Nothing to buy for these days 👍', 'مفيش حاجة محتاج تشتريها للأيام دي 👍')}</b><br>${t('What you have is enough.', 'اللي عندك مكفي.')}`)}</div>`);
  label(el);

  const sums = () => {
    for (const box of $$('[data-group]', el)) {
      const list = groups[box.dataset.group].items,
        sum = total(list);
      $('[data-sum]', box).textContent = sum ? moneyN(sum, 0) : '';
      $('[data-receive]', box).disabled = !chosen(list).length;
      for (const row of $$('tr[data-id]', box)) {
        const g = list.find((x) => x.id == row.dataset.id);
        $('[data-cost]', row).textContent = cost(g) > 0 ? moneyN(cost(g), 0) : '—';
      }
    }
    const list = chosen(items),
      unknown = list.filter((g) => !(g.price > 0)).length;
    if ($('#buy-sum', el))
      $('#buy-sum', el).innerHTML =
        `<b>${count(list.length, 'item', 'items', 'صنف')}</b> · ${t('about', 'حوالي')} <b>${moneyN(total(items), 0)}</b> <span class="muted">${t('at the last prices', 'بآخر أسعار')}${unknown ? ' · ' + t(`${unknown} with no price yet`, `${unknown} من غير سعر لسه`) : ''}</span>`;
  };
  sums();
  el.oninput = (e) => {
    const row = e.target.closest('.buy-qty')?.closest('tr[data-id]');
    if (!row) return;
    const id = Number(row.dataset.id);
    typed.set(id, Math.max(0, Number(e.target.value) || 0) * units.get(id)[1]);
    sums();
  };
  $('#buy-days', el).onclick = (e) => {
    const d = e.target.closest('[data-d]')?.dataset.d;
    if (!d || Number(d) === days) return;
    localStorage.setItem(KEY, d);
    TAB_RENDER.buy(el).then(() => $(`#buy-days [data-d="${d}"]`, el)?.focus({ preventScroll: true }));
  };
  const ready = () => {
    const list = groups.map((g) => ({ ...g, items: chosen(g.items) })).filter((g) => g.items.length);
    if (!list.length)
      throw new Error(t('Type how much to buy of at least one item', 'اكتب كمية صنف واحد على الأقل'));
    return list;
  };
  if (items.length) {
    $('#buy-copy', el).onclick = safe(async () => {
      const text = ready()
        .map(
          (g) =>
            (g.name ? `*${g.name}*\n` : '') +
            g.items.map((x) => `- ${x.name}: ${fmtQty(amount(x), x.unit)}`).join('\n')
        )
        .join('\n\n');
      await copyText(
        `${state.settings.cafe_name} — ${t('Shopping list', 'قائمة المشتريات')} ${dLong(today())}\n\n${text}`
      );
      toast(t('Copied ✔ Paste it to the supplier', 'اتنسخت ✔ ابعتها للمورد'));
    });
    $('#buy-print', el).onclick = safe(() => {
      const list = ready();
      return stockSlip(`<div class="c">${slipLogo()}<b style="font-size:16px">${esc(state.settings.cafe_name)}</b><br>${t('SHOPPING LIST', 'قائمة المشتريات')}</div><hr>
      <div>${new Date().toLocaleString()}</div><hr>
      ${list
        .map(
          (g) =>
            `${list.length > 1 || g.name ? `<div style="margin-top:6px"><b>— ${title(g)} —</b></div>` : ''}${g.items
              .map(
                (x) => `<div class="r"><span>☐ ${esc(x.name)}</span><b>${fmtQty(amount(x), x.unit)}</b></div>`
              )
              .join('')}`
        )
        .join('')}<hr>
      <div class="r"><span>${t('About', 'حوالي')}</span><b>${moneyN(total(items), 0)}</b></div>`);
    });
  }
  el.onclick = (e) => {
    const box = e.target.closest('[data-receive]')?.closest('[data-group]');
    if (!box) return;
    const g = groups[box.dataset.group];
    receiveModal({
      supplier: g.name,
      lines: chosen(g.items).map((x) => ({ id: x.id, qty: amount(x), about: cost(x) })),
    });
  };
};
