'use strict';

// Kitchen preparation board and cancellation acknowledgements.
/* 🔔 Orders board (QR order tracking): every order goes New → Making → Ready → handed over. Each tap shows on the phone of a customer who
   scanned the QR on their receipt. Ready orders leave the board
   when tapped "Handed over" (or by themselves after an hour). */
const PREP_COLS = [
  ['waiting', tr('🆕 New'), 'new'],
  ['preparing', tr('☕ Making'), 'preparing'],
  ['ready', tr('✅ Ready'), 'ready'],
];
views.board = {
  title: tr('Orders board'),
  icon: '🔔',
  get roles() {
    return isWaiter() && !hasPerm('board') ? ['cashier'] : ['cashier', 'waiter'];
  },
  hidden: () => !boardOn(), // with table service the buffet taps ☕ Start, which locks the order
  async render(el) {
    const kitchen = state.user.role === 'kitchen';
    this.seen = null;
    el.innerHTML = kitchen
      ? ui`<div class="page-head"><h2>🔔 Orders board</h2><div><span class="conn"></span><b class="conn-off">${say('No connection. New orders may not show here', 'مفيش اتصال. الطلبات الجديدة ممكن ماتظهرش هنا')}</b> <span class="muted">${esc(state.settings.cafe_name)}</span></div></div>
      <div id="b-cancellations" role="alert" aria-atomic="true"></div>
      <div id="b-list"><div class="empty">Loading…</div></div>`
      : ui`<div class="page-head"><h2>🔔 Orders board</h2><div class="row wrap" style="gap:8px${isWaiter() ? ';display:none' : ''}">
        <button class="btn" id="b-clear" title="Every order in Ready has been handed over">👋 All ready handed over</button>
        <button class="btn" id="b-all" title="Empty the board (e.g. it was not used for a while)">Clear board</button></div></div>
      <p class="muted" style="margin:-6px 0 12px;font-size:13px">${state.settings.qr_tracking === '1' ? ui`Tap each order along as you make it — a customer who scanned the QR on their receipt sees it change on their phone straight away, and their phone buzzes when it is <b>Ready</b>.` : say('Update each order as you prepare it.', 'حدّث حالة كل طلب أثناء تحضيره.')} ${say('Acknowledge a cancellation once the affected stations have stopped work.', 'أكّد استلام الإلغاء بعد توقف المحطات المعنية عن التحضير.')}</p>
      <div id="b-cancellations" role="alert" aria-atomic="true"></div>
      <div id="b-list"><div class="empty">Loading…</div></div>`;
    if (!kitchen) this.clearing(el);
    $('#b-list', el).onclick = safe(async (e) => {
      const p = e.target.closest('[data-pay]');
      if (p) {
        // paid now, then handed over
        const o = (this.list || []).find((x) => x.id === Number(p.dataset.pay));
        if (!o) return;
        return payModal(
          o.total,
          null,
          async () => {
            await api(`/api/orders/${o.id}/prep`, 'POST', { prep: 'done' }).catch((err) =>
              toast(err.message, 'err')
            );
            await this.refresh();
          },
          o
        );
      }
      const b = e.target.closest('[data-step]');
      if (!b) return;
      b.disabled = true;
      try {
        await api(`/api/orders/${b.dataset.id}/prep`, 'POST', { prep: b.dataset.step });
      } finally {
        b.disabled = false;
      }
      await this.refresh();
    });
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (!$('#b-list')) return;
      this.draw();
      if (kitchen) this.refresh().catch((e) => e.status === 401 && location.reload()); // never behind, whatever happened to the live line
    }, 30000); // the "x min ago" ages
    await this.refresh();
  },
  clearing(el) {
    $('#b-clear', el).onclick = safe(async () => {
      const r = await api('/api/prep/clear', 'POST', { which: 'ready' });
      toast(r.cleared ? ui`${r.cleared} handed over ✔` : tr('Nothing in Ready'));
    });
    $('#b-all', el).onclick = safe(async () => {
      if (
        !(await confirmBox(
          tr(
            'Take every order off the board? (Customers who scan an old receipt will see it as handed over.)'
          ),
          tr('Clear board')
        ))
      )
        return;
      await api('/api/prep/clear', 'POST', { which: 'all' });
      toast(tr('Board cleared'));
    });
  },
  stop() {
    clearInterval(this.timer);
  },
  async refresh(type) {
    if (!$('#b-list') || (type && !['orders', 'prep', 'settings'].includes(type))) return;
    await Promise.all([
      api('/api/prep').then((list) => {
        // a screen in the kitchen: nobody is looking at the till's message
        if (state.user?.role === 'kitchen' && this.seen && list.some((o) => !this.seen.has(o.id))) beep();
        this.seen = new Set(list.map((o) => o.id));
        this.list = list;
        this.draw();
      }),
      drawCancellations(),
    ]);
  },
  draw() {
    const box = $('#b-list');
    if (!box) return;
    const mins = minutesSinceUtc;
    const ago = (m) => (m < 1 ? tr('just now') : m + ' ' + tr('min'));
    const card = (o) => {
      const m = mins(o.created_at),
        late = o.prep !== 'ready' && m >= 10;
      const btn = (step, label, primary) =>
        `<button class="btn small ${primary ? 'primary' : ''}" data-id="${o.id}" data-step="${step}">${label}</button>`;
      const actions =
        o.prep === 'waiting'
          ? btn('preparing', tr('☕ Start'), false) + btn('ready', tr('✅ Ready'), true)
          : o.prep === 'preparing'
            ? btn('waiting', '↩', false) + btn('ready', tr('✅ Ready'), true)
            : btn('preparing', '↩', false) +
              (toPay(o) && !o.table_id
                ? state.user?.role === 'kitchen' || isWaiter() // the cashier takes the payment and hands it over
                  ? `<small class="muted">${say('The cashier takes the payment', 'الكاشير يحصّل الأول')}</small>`
                  : `<button class="btn small primary" data-pay="${o.id}">${tr('💳 Take payment')}</button>`
                : btn('done', o.table_id && toPay(o) ? tr('✅ Served') : tr('👋 Handed over'), true));
      return `<div class="kcard ${PREP_COLS.find((c) => c[0] === o.prep)[2]} ${late ? 'late' : ''}">
        <div class="hd"><span>${orderNo(o.number)}${o.guest_name ? ` <small style="font-weight:700">· ${esc(o.guest_name)}</small>` : ''}${o.guest_phone ? ` <small class="muted" dir="ltr">📞 ${esc(o.guest_phone)}</small>` : ''}</span><span class="muted" style="font-size:13px;font-weight:600" title="${esc(fmtDT(o.created_at))}">${o.prep === 'ready' && o.prep_ready_at ? say('ready ', 'جاهز ') + ago(mins(o.prep_ready_at)) : ago(m)}</span></div>
        ${kindPill(o)}${o.account_id && state.user?.role !== 'kitchen' ? ui`<span class="pill unpaid">Tab · ${esc(o.account_name || '')}</span>` : ''}${o.online ? ui`<span class="pill new">📱 Online</span>` : ''}${o.table_name ? `<span class="pill new">🎮 ${esc(o.table_name)}</span>` : ''}${toPay(o) && state.user?.role !== 'kitchen' ? (o.table_id ? ui`<span class="pill unpaid">On the room’s bill · ${money(o.total)}</span>` : ui`<span class="pill unpaid">💳 Not paid · ${money(o.total)}</span>`) : ''}
        <ul>${o.items.map((i) => `<li><b>${i.qty}×</b> ${esc(i.name)}${i.offer_name ? ' · ' + esc(i.offer_name) : ''}${i.options.length ? `<br><small class="muted">+ ${esc(i.options.map((x) => x.name).join(', '))}</small>` : ''}${i.note ? `<br><small>“${esc(i.note)}”</small>` : ''}</li>`).join('')}</ul>
        ${o.note ? `<div style="font-size:13px;margin-bottom:6px">📝 ${esc(o.note)}</div>` : ''}
        <div class="row" style="gap:6px;justify-content:flex-end">${actions}</div></div>`;
    };
    const list = this.list || [];
    box.innerHTML = `<div class="kitchen">${PREP_COLS.map(([k, label]) => {
      const col = list.filter((o) => o.prep === k);
      return `<div class="kcol"><h3>${label}<span class="muted">${col.length}</span></h3>${col.map(card).join('') || '<div class="empty" style="padding:18px">—</div>'}</div>`;
    }).join('')}</div>`;
  },
};
async function drawCancellations() {
  const box = $('#b-cancellations');
  if (!box) return;
  const request = (box.sequence || 0) + 1;
  box.sequence = request;
  const alerts = await api('/api/prep/cancellations');
  if (!box.isConnected || request !== box.sequence) return;
  if (alerts.some((a) => !box.querySelector('[data-ack="' + a.id + '"]'))) beep();
  if (box.dataset.list === alerts.map((a) => a.id).join(',')) return;
  box.dataset.list = alerts.map((a) => a.id).join(',');
  box.innerHTML = alerts
    .map((a) => {
      const label =
        a.cancellation === 'partial'
          ? say('Cancel listed items only', 'إلغاء الأصناف التالية فقط')
          : say('Order cancelled', 'تم إلغاء الطلب');
      const heading = [
        label,
        orderNo(a.number),
        a.parent ? say('Original order ', 'الطلب الأصلي ') + orderNo(a.parent) : '',
        a.table_name,
        fmtDT(a.created_at),
      ]
        .filter(Boolean)
        .join(' · ');
      return `<section class="card kitchen-alert"><div class="row spread wrap"><strong>${esc(heading)}</strong>
      <button class="btn small" data-ack="${a.id}">${say('Acknowledge', 'تأكيد الاستلام')}</button></div>
      <ul>${a.items.map((i) => `<li><b>${i.qty} × ${esc(i.name)}</b>${i.options.length ? ' + ' + esc(i.options.map((x) => x.name).join(', ')) : ''}${i.note ? ' · ' + esc(i.note) : ''}</li>`).join('')}</ul></section>`;
    })
    .join('');
  box.onclick = safe(async (e) => {
    const b = e.target.closest('[data-ack]');
    if (!b) return;
    await api('/api/prep/cancellations/' + b.dataset.ack + '/ack', 'POST', {});
    await drawCancellations();
  });
}
// 🔗 A linked device that is the buffet's screen: the board and nothing else, with nobody signed in (backend/runtime/devices.js).
function kitchenScreen(me) {
  document.title = state.settings.cafe_name + tr(' — crft Play');
  $('#root').innerHTML = '<div id="app" class="kitchen-only"><main class="main" id="main"></main></div>';
  startSSE();
  Till.take(me);
  go('board');
  const awake = () =>
    document.visibilityState === 'visible' && navigator.wakeLock?.request('screen').catch(() => {}); // it does not go dark
  awake();
  document.onvisibilitychange = awake;
}
