'use strict';

// 🏪 Reports → All branches (the owner, once the account has more than one): each branch's sales side by side, and one branch in detail.
// The numbers come from crft.live, where every branch's PC sends its days (backend/cloud/numbers.js).
const Branches = (() => {
  const t = (en, ar) => loungeUI.t(en, ar);
  const n = (b, k) => Number(b.sums[k]) || 0;
  const amount = (value, currency) =>
    !currency || currency === state.settings.currency
      ? money(value)
      : `${value < 0 ? '−' : ''}${Math.abs(value).toLocaleString('en', { maximumFractionDigits: 2 })} ${esc(currency)}`;
  const tile = (label, value, sub = '', cls = '') =>
    `<div class="card rp-tile ${cls}"><div class="l">${label}</div><div class="v">${value}</div><div class="rp-foot"><small class="muted">${sub}</small></div></div>`;
  const hours = (minutes) => {
    const h = Math.round(minutes / 6) / 10; // as in the room reports: 12.5 h
    return `<bdi>${h.toLocaleString('en')} ${t('h', 'س')}</bdi>`;
  };
  const rooms = (b) => (b.now?.rooms ? t(`${b.now.rooms.playing} of ${b.now.rooms.total} rooms playing`, `${b.now.rooms.playing} من ${b.now.rooms.total} أوض شغالة`) : '');
  const orders = (count) => t(`${count} order${count === 1 ? '' : 's'}`, `${count} طلب`);
  let known = null; // does the account have more than one branch? asked once per sign-in

  async function many() {
    if (!isOwner() || state.twin || state.settings.cloud_on !== '1') return false;
    known ??= api('/api/branches')
      .then((a) => a.branches.length > 1)
      .catch(() => ((known = null), false));
    return known;
  }
  const load = (vault = '') =>
    api(`/api/branches/report?from=${rep.from}&to=${rep.to}${vault ? '&vault=' + vault : ''}`);

  // how the branch stands right now, or since when it has not been heard of
  function standing(b) {
    if (!b.running) return `<span class="cx-state">${t('Closed branch', 'فرع مقفول')}</span>`;
    if (!b.online)
      return `<span class="cx-state">${t('PC off', 'الجهاز مقفول')}</span> <small class="muted">${t('last saved', 'آخر حفظ')} ${CloudPage.ago(b.copy_at)}</small>`;
    const s = b.now?.shift;
    return s
      ? `<span class="cx-state on">${t('Selling', 'شغال')}</span> <small class="muted">${[rooms(b), esc(s.by), amount(s.taken, b.currency)].filter(Boolean).join(' · ')}</small>`
      : `<span class="cx-state wait">${t('No shift open', 'مفيش وردية مفتوحة')}</span>`;
  }

  function draw(data, body) {
    const list = [...data.branches].sort((a, b) => n(b, 'sales') - n(a, 'sales')),
      one = new Set(list.map((b) => b.currency || state.settings.currency)).size === 1,
      cur = list[0]?.currency,
      sum = (k) => list.reduce((s, b) => s + n(b, k), 0),
      sales = sum('sales'),
      top = Math.max(1, ...list.map((b) => n(b, 'sales')));
    body.innerHTML = `${
      one
        ? `<div class="rp-grid">${tile(t('All branches', 'كل الفروع'), amount(sales, cur), t('Net sales', 'صافي المبيعات'), 'rp-lead')}${tile(
            t('Net profit', 'صافي الربح'),
            amount(sum('net'), cur),
            sales > 0
              ? t(
                  `${Math.round((sum('net') / sales) * 100)}% of sales`,
                  `${Math.round((sum('net') / sales) * 100)}% من المبيعات`
                )
              : ''
          )}${tile(t('Playtime', 'وقت اللعب'), amount(sum('playtime'), cur), hours(sum('play_minutes')))}${tile(
            t('Open now', 'مفتوح دلوقتي'),
            `${list.filter((b) => b.online && b.now?.shift).length} / ${list.filter((b) => b.running).length}`,
            t('branches selling', 'فروع شغالة')
          )}</div>`
        : `<div class="cx-note">${t('The branches use different currencies, so there is no total.', 'الفروع بعملات مختلفة، فمفيش إجمالي.')}</div>`
    }
    <div class="card"><div class="tbl-wrap" tabindex="0"><table id="br-table"><thead><tr><th>${t('Branch', 'الفرع')}</th><th>${t('Now', 'دلوقتي')}</th><th class="num">${t('Net sales', 'صافي المبيعات')}</th><th class="num">${t('Playtime', 'وقت اللعب')}</th><th class="num">${t('Drinks & snacks', 'المشروبات والسناكس')}</th><th class="num">${t('Expenses', 'المصروفات')}</th><th class="num">${t('Net profit', 'صافي الربح')}</th></tr></thead><tbody>${list
      .map(
        (b) =>
          `<tr><td><button class="rp-person" data-branch="${esc(b.vault)}">${esc(b.name)}</button>${b.this_pc ? ` <small class="muted">${t('this PC', 'الجهاز ده')}</small>` : ''}</td><td>${standing(b)}</td><td class="num"><b>${amount(n(b, 'sales'), b.currency)}</b>${one ? `<div class="rp-minibar"><i style="width:${Math.max(0, Math.round((n(b, 'sales') / top) * 100))}%"></i></div>` : ''}</td><td class="num">${amount(n(b, 'playtime'), b.currency)}<br><small class="muted">${hours(n(b, 'play_minutes'))}</small></td><td class="num">${amount(n(b, 'sales') - n(b, 'playtime'), b.currency)}</td><td class="num">${amount(n(b, 'expenses'), b.currency)}</td><td class="num" ${n(b, 'net') < 0 ? 'style="color:var(--bad)"' : ''}>${amount(n(b, 'net'), b.currency)}</td></tr>`
      )
      .join('')}</tbody></table></div>
      <p class="muted rp-note">${t('Each branch sends its numbers every few minutes while its PC is on. Press a branch to see it in detail.', 'كل فرع بيبعت أرقامه كل كام دقيقة طول ما جهازه شغال. دوس على الفرع تشوف تفاصيله.')}</p></div>`;
    for (const b of $$('[data-branch]', body))
      b.onclick = safe(async () => {
        const d = await load(b.dataset.branch);
        if (b.isConnected) detail(d.branches[0], body, () => draw(data, body));
      });
  }

  function detail(b, body, back) {
    const cur = b.currency,
      m = (k) => amount(n(b, k), cur),
      d = b.detail || {};
    const table = (title, heads, rows, empty) =>
      `<div class="card"><h3>${title}</h3>${rows.length ? `<div class="tbl-wrap"><table><thead><tr>${heads.map((h, i) => `<th ${i ? 'class="num"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x, i) => `<td ${i ? 'class="num"' : ''}>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : `<div class="empty">${empty}</div>`}</div>`;
    const none = t('Nothing in this period', 'مفيش حاجة في الفترة دي');
    const line = (label, k) => `<div class="wt"><span>${label}</span><b>${m(k)}</b></div>`;
    body.innerHTML = `<div class="row wrap"><button class="btn" id="br-back">${t('All branches', 'كل الفروع')}</button><h3 style="margin:0" tabindex="-1">${esc(b.name)}</h3><span>${standing(b)}</span></div>
      <div class="rp-grid">${tile(t('Net sales', 'صافي المبيعات'), m('sales'), orders(n(b, 'orders')), 'rp-lead')}${tile(t('Playtime', 'وقت اللعب'), m('playtime'), hours(n(b, 'play_minutes')))}${tile(t('Net profit', 'صافي الربح'), m('net'))}${tile(t('Expenses', 'المصروفات'), m('expenses'))}</div>
      <div class="rp-two even">${table(
        t('Day by day', 'يوم بيوم'),
        [
          t('Day', 'اليوم'),
          t('Net sales', 'صافي المبيعات'),
          t('Orders', 'الطلبات'),
          t('Net profit', 'صافي الربح'),
        ],
        [...b.days]
          .reverse()
          .map((x) => [esc(dLong(x.day)), amount(x.sales, cur), x.orders, amount(x.net, cur)]),
        none
      )}<div class="card"><h3>${t('Also in this period', 'كمان في الفترة دي')}</h3>${line(t('Discounts', 'الخصومات'), 'discounts')}${line(t('Refunds', 'المرتجعات'), 'refunds_amount')}${line(t('Stock bought', 'مشتريات المخزون'), 'purchases')}${line(t('Cost of what was sold', 'تكلفة المباع'), 'cogs')}${line(t('Waste', 'الهالك'), 'waste')}${line(t('Tips', 'البقشيش'), 'tips')}${line(t('Drawer over or short', 'زيادة أو عجز الدرج'), 'cash_diff')}</div></div>
      <div class="rp-two even">${table(
        t('Rooms', 'الأوض'),
        [t('Room', 'الأوضة'), t('Groups', 'المجموعات'), t('Hours', 'الساعات'), t('Playtime', 'وقت اللعب')],
        (d.rooms || []).map((x) => [esc(x.name), Number(x.groups) || 0, hours(x.minutes), amount(x.sales, cur)]),
        none
      )}${table(
        t('Best sellers', 'الأكثر مبيعًا'),
        [t('Item', 'الصنف'), t('Sold', 'اتباع'), t('Sales', 'المبيعات')],
        (d.items || []).map((x) => [esc(x.name), Number(x.qty), amount(x.sales, cur)]),
        none
      )}</div>
      <div class="rp-two even">${table(
        t('Payments', 'المدفوعات'),
        [t('Method', 'الطريقة'), t('Orders', 'الطلبات'), t('Amount', 'المبلغ')],
        (d.methods || []).map((x) => [esc(x.name), x.orders, amount(x.amount, cur)]),
        none
      )}${table(
        t('Cashiers', 'الكاشيرات'),
        [t('Name', 'الاسم'), t('Orders', 'الطلبات'), t('Sales', 'المبيعات')],
        (d.cashiers || []).map((x) => [esc(x.name), x.orders, amount(x.sales, cur)]),
        none
      )}</div>`;
    $('#br-back', body).onclick = back;
    $('h3', body).focus({ preventScroll: true });
  }
  return { many, load, draw };
})();
