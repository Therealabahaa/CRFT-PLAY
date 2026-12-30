'use strict';

/* The clock at the top of a room's bill window (tables.js → tableModal): stop and pay, pause, more time, another room, one bill for two rooms. */
(() => {
  const { t, long, short, time, perHour, price, leftText, isUp, ended } = loungeUI;
  const post = (t0, action, body = {}) => api(`/api/rooms/${t0.id}/${action}`, 'POST', body);
  const reopen = (id, m) => { m.close(); return tableModal(id); };

  // t0 = GET /api/tables/:id — its .room says whether a clock is running there
  loungeUI.panel = t0 => {
    const r = t0.room, s = r?.session, till = can(['cashier']), clock = able('rooms_clock');
    if (!r) return '';
    loungeUI.data.pricing = r.pricing;
    loungeUI.data.skew = r.now - Date.now();
    if (!s) return `<div class="lg-panel" data-status="bill"><div><b>${t('The clock is stopped', 'الوقت متوقف')}</b>${r.last ? `<small>${t('Played', 'لعبوا')} ${short(r.last.minutes)} · ${money(r.last.amount)}</small>` : `<small>${perHour(r.rate)}</small>`}</div>
      <span class="row wrap">${r.last && till ? `<button class="btn small" id="lc-reopen">↩ ${t('Continue the clock', 'كمّل الوقت')}</button>` : ''}${clock ? `<button class="btn small" id="lc-start">▶ ${t('Start on this bill', 'ابدأ على نفس الفاتورة')}</button>` : ''}</span></div>`;
    const p = price(s);
    return `<div class="lg-panel" data-status="${isUp(s) ? 'up' : s.status === 'paused' ? 'paused' : 'playing'}">
      <div><span class="lg-clock" data-clock="${t0.id}">${long(p.minutes)}</span><small>${s.status === 'paused' && !ended(s) ? t('Paused', 'متوقف مؤقتًا') + ' · ' : ''}<span data-left="${t0.id}">${leftText(s)}</span> · ${t('from', 'من')} ${time(s.started_at)}${s.start_was && s.start_was !== s.started_at ? ` (${t('was', 'كان')} ${time(s.start_was)})` : ''}${s.customer_name ? ' · ' + esc(s.customer_name) : ''}${s.package_name ? ' · ' + esc(s.package_name) : ''}</small>${s.code ? `<small class="lg-code">📱 ${t('Room code', 'كود الأوضة')} <b>${s.code}</b></small>` : ''}${consoleSetup.says(r.console, s.status === 'active') ? `<small class="lg-ps">🎮 ${consoleSetup.says(r.console, s.status === 'active')}</small>` : ''}</div>
      <div class="lg-money"><small>${t('Time', 'الوقت')}</small><b data-amount="${t0.id}">${money(p.amount)}</b>${s.discount_value ? `<small>${t('Discount', 'خصم')} ${loungeUI.discountText(loungeUI.discountOf(s))}</small>` : ''}</div>
      <div class="row wrap lg-acts">${till ? `<button class="btn primary" id="lc-stop">⏹ ${t('Stop & pay', 'اقفل وحصّل')}</button>` : ''}
        ${!clock ? '' : s.status === 'paused' ? `<button class="btn" id="lc-resume">▶ ${t('Continue', 'كمّل')}</button>` : `<button class="btn" id="lc-pause">⏸ ${t('Pause', 'إيقاف مؤقت')}</button>`}
        ${clock ? `<button class="btn" id="lc-time">✏️ ${t('Edit time', 'تعديل الوقت')}</button>` : ''}
        ${till && able('move_tables') ? `<button class="btn" id="lc-move">⇄ ${t('Another room', 'أوضة تانية')}</button>` : ''}
        ${clock && r.console && s.status === 'active' && r.console.seen && r.console.on !== true && !r.console.busy ? `<button class="btn" id="lc-ps">🎮 ${t('Turn it on', 'شغّل البلايستيشن')}</button>` : ''}
        ${s.code ? `<button class="btn" id="lc-slip">🖨 ${t('Order slip', 'ورقة الطلب')}</button>` : ''}
        ${till && able('cancel_orders') ? `<button class="btn danger" id="lc-cancel">${t('Cancel time', 'إلغاء الوقت')}</button>` : ''}</div></div>`;
  };
  loungeUI.payDrinks = () => t('Pay the drinks only', 'حصّل المشروبات بس');

  loungeUI.bind = (t0, m) => {
    const on = (id, fn) => { const b = $('#' + id, m.el); if (b) b.onclick = safe(fn); };
    if (t0.room?.session) {
      $('#tm-move', m.el)?.remove(); // the clock and the drinks move together, from the panel
      if (!loungeUI.byId(t0.id)?.session) loungeUI.watch();
      $('#tm-pay', m.el)?.classList.remove('primary', 'big');
    }
    on('lc-start', () => { const r = loungeUI.byId(t0.id); m.close(); loungeUI.startModal(r, { unpaid: true }); });
    on('lc-reopen', async () => { await post(t0, 'reopen'); toast(t('The clock goes on ✔', 'الوقت كمّل ✔')); await loungeUI.watch(); await reopen(t0.id, m); });
    on('lc-pause', async () => { await post(t0, 'pause'); await loungeUI.watch(); await reopen(t0.id, m); });
    on('lc-resume', async () => { await post(t0, 'resume'); await loungeUI.watch(); await reopen(t0.id, m); });
    on('lc-ps', async () => { await post(t0, 'console/again'); toast(t('Turning on…', 'بيشتغل…')); await reopen(t0.id, m); });
    on('lc-stop', () => stopModal(t0, m));
    on('lc-time', () => loungeUI.editModal(t0.room, t0.room.session, { after: () => reopen(t0.id, m) }));
    on('lc-move', () => moveModal(t0, m));
    on('lc-slip', () => orderSlip(t0));
    on('lc-cancel', () => cancelModal(t0, m));
  };

  // for the group to scan: the menu opens with their room and code filled in, until the time stops
  async function orderSlip(t0) {
    const { name, code, qr } = await api(`/api/rooms/${t0.id}/slip`);
    await printSlip('order-' + name, `<div class="c"><b style="font-size:16px">${esc(state.settings.cafe_name)}</b><br>🎮 ${esc(name)}</div><hr>
      <div class="c"><b>${t('Scan to order from your room', 'امسح الكود واطلب من أوضتك')}</b><br><img src="${qr}" alt="" style="width:42mm;height:42mm;margin:2mm auto;display:block">
      ${t('Room code', 'كود الأوضة')}<br><b style="font-size:26px;letter-spacing:4px">${code}</b><br>${t('It works until your time ends.', 'شغال لحد ما وقتكم يخلص.')}</div>`);
  }

  // the price is held from the moment this window opens, so what the cashier says is what is charged
  function stopModal(t0, parent) {
    const s = t0.room.session, at = Math.round(loungeUI.now()), p = Pricing.compute(s, t0.room.pricing, at), drinks = t0.total;
    const off = loungeUI.discountOf(s), was = JSON.stringify(off), may = able('give_discounts') && p.amount > 0, parts = s.segments;
    const net = () => roundMoney(Pricing.afterDiscount({ discount_type: off.type, discount_value: off.value }, p.amount));
    const m = modal({
      title: t(`Stop ${t0.name}`, `قفل ${t0.name}`),
      returnTo: () => $(`[data-room="${t0.id}"]`),
      body: `<div class="lg-bill"><div><span>${t('Played', 'مدة اللعب')}</span><b>${long(p.minutes)}</b></div>
        <div><span>${s.package_name ? esc(s.package_name) : [...new Set(parts.map(g => g.rate))].map(perHour).join(' · ')}</span><b>${money(p.amount)}</b></div>
        ${s.package_name && p.overtime >= 1 ? `<div><span class="muted">${t('of it after the package', 'منها بعد الباقة')}</span><span class="muted">${short(p.overtime)}</span></div>` : ''}
        ${may ? `<div class="lg-bill-off"><span>${t('Discount on the time', 'خصم على الوقت')}</span><b id="ls-less" dir="ltr"></b>${loungeUI.discountBox()}</div>` : off.value ? `<div><span>${t('Discount on the time', 'خصم على الوقت')}</span><b dir="ltr">−${money(roundMoney(p.amount - net()))}</b></div>` : ''}
        ${drinks ? `<div><span>${t('Drinks and snacks', 'المشروبات والسناكس')}</span><b>${money(drinks)}</b></div>` : ''}
        <div class="lg-total"><span>${t('To pay', 'المطلوب')}</span><b id="ls-total">${money(roundMoney(net() + drinks))}</b></div></div>`,
      footer: `<button class="btn" data-close>${t('Keep playing', 'لسه بيلعبوا')}</button><button class="btn" id="ls-later">${t('Stop, pay later', 'اقفل والدفع بعدين')}</button><button class="btn primary big" id="ls-pay">⏹ ${t('Stop & pay', 'اقفل وحصّل')}</button>`,
    });
    if (may) loungeUI.bindDiscount($('.lg-bill-off', m.el), off, { full: () => p.amount, onChange: () => { $('#ls-less', m.el).textContent = off.value ? '−' + money(roundMoney(p.amount - net())) : ''; $('#ls-total', m.el).textContent = money(roundMoney(net() + drinks)); } });
    if (!TOUCH()) $('#ls-pay', m.el).focus();
    const stop = async () => {
      try { await post(t0, 'stop', { at, expected: p.amount, ...(may && JSON.stringify(off) !== was ? { discount_type: off.type, discount_value: off.value } : {}) }); }
      catch (e) { if (e.status === 409) { m.close(); await reopen(t0.id, parent); } throw e; }
      m.close(); parent.close();
      loungeUI.watch();
      return api('/api/tables/' + t0.id);
    };
    $('#ls-later', m.el).onclick = safe(async () => { await stop(); toast(t(`${t0.name} stopped ✔`, `${t0.name} اتقفلت ✔`)); });
    $('#ls-pay', m.el).onclick = safe(async () => {
      const bill = await stop();
      if (!bill.orders.length) return toast(t(`${t0.name}: nothing to pay ✔`, `${t0.name}: مفيش حاجة تتدفع ✔`));
      await tablePayModal(bill, bill.orders, bill.total, { close() {} });
    });
  }

  // two ways to leave a room: the game goes on somewhere else, or it ends here and everything goes on another room's bill
  function moveModal(t0, parent) {
    const free = loungeUI.data.rooms.filter(r => r.id !== t0.id && r.kind && loungeUI.status(r) === 'free'), others = loungeUI.data.rooms.filter(r => r.id !== t0.id && (r.session || r.open_orders));
    const row = (r, act, note) => `<button class="btn block lg-pick" data-${act}="${r.id}"><b>${loungeUI.icon(r.kind)} ${esc(r.name)}</b><span class="muted">${note}</span></button>`;
    const m = modal({
      title: t(`${t0.name}: another room`, `${t0.name}: أوضة تانية`),
      body: `<h3>${t('Go on playing in', 'يكملوا لعب في')}</h3><small class="muted">${t('The time so far keeps its price.', 'الوقت اللي فات بسعره.')}</small>${free.map(r => row(r, 'move', perHour(r.rate))).join('') || `<p class="muted">${t('No free room right now', 'مفيش أوضة فاضية دلوقتي')}</p>`}
        ${others.length ? `<h3 style="margin-top:16px">${t('Stop here, and pay with', 'يقفلوا هنا ويدفعوا مع')}</h3><small class="muted">${t('The time and drinks go on that bill.', 'الوقت والمشروبات بيروحوا على الفاتورة دي.')}</small>${others.map(r => row(r, 'join', r.session?.customer_name ? esc(r.session.customer_name) : money(r.total))).join('')}` : ''}`,
      footer: `<button class="btn" data-close>${tr('Cancel')}</button>`,
    });
    m.el.addEventListener('click', safe(async e => {
      const b = e.target.closest('[data-move],[data-join]');
      if (!b) return;
      const to = Number(b.dataset.move || b.dataset.join);
      await post(t0, b.dataset.move ? 'move' : 'join', { to });
      m.close(); parent.close();
      toast(b.dataset.move ? t('Moved ✔', 'اتنقلوا ✔') : t('One bill now ✔', 'بقت فاتورة واحدة ✔'));
      await loungeUI.watch();
      await tableModal(to);
    }));
  }
  function cancelModal(t0, parent) {
    const m = modal({
      title: t(`Cancel the time in ${t0.name}?`, `إلغاء الوقت في ${t0.name}؟`),
      body: `<p style="margin-top:0">${t('Nothing is charged for the time. Drinks stay on the bill. The owner is told.', 'مفيش حساب على الوقت. المشروبات بتفضل على الفاتورة. المالك بيوصله تنبيه.')}</p><div class="field"><label>${t('Why?', 'السبب؟')}</label><input name="why" maxlength="200"></div>`,
      footer: `<button class="btn" data-close>${tr('Close')}</button><button class="btn danger" id="lx-ok">${t('Cancel time', 'إلغاء الوقت')}</button>`,
    });
    $('#lx-ok', m.el).onclick = safe(async () => { await post(t0, 'cancel', { reason: val(m.el, 'why') }); m.close(); parent.close(); toast(t('Time cancelled', 'الوقت اتلغى')); await loungeUI.watch(); });
  }
})();
