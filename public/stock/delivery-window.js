'use strict';

// One delivery in a window: its items and prices, and the way back when it was entered by mistake. "Correct" opens it again as it was received;
// "Remove" takes it out as if it never came (backend/inventory/delivery-fixes.js). Opened from Purchases, Bills to pay and History.
const DeliveryWindow = (() => {
  const t = (en, ar) => loungeUI.t(en, ar);
  const comma = () => t(', ', '، ');
  const status = (p) =>
    p.paid
      ? `${pill('okk', tr('Paid'))}<br><small class="muted">${p.from.map((x) => esc(ExpenseUI.source(x.method, x.paid_with))).join(comma())}</small>`
      : `${pill('unpaid', p.owed < p.total_cost ? t('Part paid', 'اتدفع جزء') : tr('Unpaid'))}<br><small>${t('Left', 'باقي')} ${StockPages.cash(p.owed, moneyDigits())}</small>`;
  // the items in a line of text, the first ones only
  const items = (lines, most = 4) =>
    lines
      .slice(0, most)
      .map((l) => `<bdi>${esc(l.name)}</bdi> <bdi>${fmtQty(l.qty, l.unit)}</bdi>`)
      .join(comma()) + (lines.length > most ? ` <small class="muted">+${lines.length - most}</small>` : '');
  const name = (p) => `${t('Delivery', 'توريد')} #${p.id}`;

  // p: a row of /api/inventory/deliveries
  function show(p) {
    const { priceOf, change } = StockPages;
    const m = modal({
      wide: true,
      title: `${name(p)}${p.supplier ? ' — ' + p.supplier : ''}`,
      body: `<p class="muted" style="margin-top:0">${fmtDT(p.created_at)}${p.user_name ? ' · ' + esc(p.user_name) : ''}${p.note ? '<br>' + esc(p.note) : ''}</p>
      <div class="tbl-wrap"><table class="rp-table stk-small"><thead><tr><th>${tr('Item')}</th><th class="right">${tr('Quantity')}</th><th class="right">${t('Price, and than the time before', 'السعر، وعن المرة اللي قبلها')}</th><th class="right">${tr('Total')}</th></tr></thead><tbody>${p.lines
        .map(
          (l) =>
            `<tr><td><b>${esc(l.name)}</b></td><td class="right nowrap">${fmtQty(l.qty, l.unit)}</td><td class="right">${l.price ? priceOf(l.price, l.unit) : '—'}${l.percent == null ? '' : `<br>${change(l.percent)}`}</td><td class="right nowrap">${moneyN(l.cost)}</td></tr>`
        )
        .join(
          ''
        )}<tr class="b"><td colspan="3">${tr('Total')}</td><td class="right nowrap">${moneyN(p.total_cost)}</td></tr></tbody></table></div>
      <p>${status(p).replace('<br>', ' ')}</p>${p.changes
        .map(
          (c) =>
            `<p class="muted dw-was">✏️ ${t('Corrected by', 'عدّله')} <bdi>${esc(c.by_name)}</bdi> · <bdi>${fmtDT(c.at)}</bdi><br>${t('Before:', 'كان:')} ${c.supplier ? `<bdi>${esc(c.supplier)}</bdi> · ` : ''}${items(c.lines, 20)} · ${moneyN(c.total)}</p>`
        )
        .join('')}`,
      footer: `<button type="button" class="btn danger" id="dw-remove">${t('Remove', 'امسحه')}</button><button type="button" class="btn" id="dw-correct">${t('Correct', 'عدّله')}</button><span class="grow"></span>${p.owed > 0 ? `<button type="button" class="btn primary" id="dl-pay">${tr('Bills to pay')}</button>` : ''}<button type="button" class="btn" data-close>${tr('Close')}</button>`,
    });
    const next = (work) =>
      safe(async () => {
        const d = await api('/api/purchases/' + p.id);
        m.close();
        work(d);
      });
    $('#dw-remove', m.el).onclick = next(remove);
    $('#dw-correct', m.el).onclick = next((fix) => receiveModal({ fix }));
    if (p.owed > 0)
      $('#dl-pay', m.el).onclick = () => {
        m.close();
        StockPages.open('bills');
      };
  }
  // from a page that only knows its number
  const open = safe(async (id) => {
    const [p] = (await api('/api/inventory/deliveries?id=' + Number(id) + '&from=0001-01-01&to=9999-12-31'))
      .rows;
    if (!p) throw new Error(tr('This delivery was already removed. Open the list again.'));
    show(p);
  });

  // where its money goes: d is what /api/purchases/:id says
  function moneyBack(d) {
    const cash = (n) => StockPages.cash(n, moneyDigits());
    const list = d.payments.map((p) =>
      p.closed
        ? t(
            `${cash(p.amount)} was paid from the drawer of shift #${p.shift_id}, which is counted and closed. That shift stays as it is, and the money counts as back with the owner.`,
            `${cash(p.amount)} كانت مدفوعة من درج وردية #${p.shift_id}، والدرج ده اتعد واتقفل. الوردية هتفضل زي ما هي، والمبلغ هيتحسب إنه رجع للمالك.`
          )
        : p.shift_id
          ? t(
              `${cash(p.amount)} goes back into the drawer of shift #${p.shift_id}.`,
              `${cash(p.amount)} هترجع لدرج وردية #${p.shift_id}.`
            )
          : p.method === 'cash'
            ? t(`${cash(p.amount)} goes back to the owner’s cash.`, `${cash(p.amount)} هترجع لكاش المالك.`)
            : t(
                `${cash(p.amount)} goes back to <bdi>${esc(ExpenseUI.source(p.method, p.paid_with))}</bdi>.`,
                `${cash(p.amount)} هترجع لـ <bdi>${esc(ExpenseUI.source(p.method, p.paid_with))}</bdi>.`
              )
    );
    if (d.payments.some((p) => p.counted))
      list.push(
        t(
          'You counted your money after this delivery, so what you have stays as you counted it.',
          'انت عدّيت فلوسك بعد التوريد ده، فاللي معاك هيفضل زي ما عدّيته.'
        )
      );
    if (d.owed > 0)
      list.push(
        t(
          `${cash(d.owed)} comes off what you owe <bdi>${esc(d.supplier)}</bdi>.`,
          `${cash(d.owed)} هتتشال من اللي عليك لـ <bdi>${esc(d.supplier)}</bdi>.`
        )
      );
    return list;
  }

  function remove(d) {
    const arrow = t('→', '←');
    const after = (x) =>
      x.after === undefined
        ? `<small class="muted">${t('Its stock is not tracked, so nothing changes', 'رصيده مش بيتتبع، فمفيش حاجة هتتغير')}</small>`
        : x.checked
          ? `<b>${fmtQty(x.stock, x.unit)}</b><br><small class="muted">${t('You counted it since, so it stays as you counted it', 'اتجرد بعدها، فهيفضل زي ما عدّيته')}</small>`
          : `<span class="nowrap">${fmtQty(x.stock, x.unit)} ${arrow} <b ${x.after < 0 ? 'style="color:var(--bad)"' : ''}>${fmtQty(x.after, x.unit)}</b></span>${x.after < 0 ? `<br><small style="color:var(--bad)">${t('Some of it was already used or sold. Count it after this.', 'جزء منه اتباع أو اتستخدم. اجرده بعد المسح.')}</small>` : ''}`;
    const m = modal({
      title: t(`Remove delivery #${d.id}`, `مسح التوريد #${d.id}`),
      body: `<p style="margin-top:0">${t(
        'For a delivery that never came or was entered by mistake. The stock, the cost and the money go back to what they were without it.',
        'لتوريد موصلش أو اتسجل غلط. المخزون والتكلفة والفلوس هيرجعوا كأنه ما اتسجلش.'
      )}</p>
      <div class="tbl-wrap"><table class="rp-table stk-small" id="dw-stock"><thead><tr><th>${tr('Item')}</th><th class="right">${t('Comes out', 'هيتشال')}</th><th class="right">${t('Your stock', 'رصيدك')}</th></tr></thead><tbody>${d.stock
        .map(
          (x) =>
            `<tr><td><b>${esc(x.name)}</b></td><td class="right nowrap">${fmtQty(x.qty, x.unit)}</td><td class="right">${after(x)}</td></tr>`
        )
        .join('')}</tbody></table></div>
      <ul class="dw-money" id="dw-money">${moneyBack(d)
        .map((x) => `<li>${x}</li>`)
        .join('')}</ul>
      <div class="field"><label for="dw-why">${t('Why? (optional)', 'السبب (اختياري)')}</label><input id="dw-why" name="reason" maxlength="200" autocomplete="off"></div>`,
      footer: `<button type="button" class="btn" data-close>${tr('Cancel')}</button><button type="button" class="btn danger" id="dw-go">${t('Remove delivery', 'امسح التوريد')}</button>`,
    });
    $('#dw-go', m.el).onclick = safe(async () => {
      await api(`/api/purchases/${d.id}/remove`, 'POST', { version: d.version, reason: val(m.el, 'reason') });
      m.close();
      toast(t(`Delivery #${d.id} removed ✔`, `التوريد #${d.id} اتمسح ✔`));
      afterChange();
    });
  }
  return { show, open, remove, status, items };
})();
