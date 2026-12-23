'use strict';

// Restore an order, request approval and serialize lines for edits and new orders.
// ✏️ Edit order: the order's lines go into the POS cart; the cashier changes them (add, remove, more, fewer) and saves
async function editOrder(o) {
  if (
    cafeUI.direct() &&
    !(await confirmBox(
      cafeUI.t(
        'Discard the current delivery and edit this order?',
        'هل تريد مسح طلب التوصيل الحالي وتعديل هذا الطلب؟'
      ),
      tr('Replace')
    ))
  )
    return;
  await loadMenu(true);
  posReset();
  const paid = o.payment_status === 'paid' && o.payment_method !== 'payroll';
  Object.assign(pos, {
    type: o.type,
    platformId: o.platform_id,
    channel: o.channel === 'talabat' ? 'talabat' : 'store',
    staff: false,
    dtype: o.discount_type === 'percent' ? 'percent' : 'amount',
    dval: o.discount_value || 0,
    offerItems: o.offer_items || null,
    note: o.note || '',
    q: '',
    cat: 'all',
    edit: {
      rules: JSON.parse(o.promo_rules || '[]'),
      taxRate: o.tax_rate,
      taxIncl: o.tax_incl,
      commissionRate: o.commission_rate,
      platformName: o.platform_name,
      id: o.id,
      number: o.number,
      paid,
      before: paid ? o.paid_total : o.total,
      loyalty: o.loyalty_discount || 0,
      method: o.payment_method,
      was: o.payment_method,
      tab: isTabOrder(o),
      serviceRate: o.service_rate || 0,
      started: orderStarted(o),
      orig: o.items.map((i) => ({
        key: lineKeyOf({
          item_id: i.item_id,
          size: i.size,
          options: i.options.map((x) => x.name),
          note: i.note,
          grams: i.grams,
        }),
        qty: i.qty,
      })),
    },
    tpay: { talabat_cash: 'cash', talabat_online: 'online' }[o.payment_method] || 'card',
  });
  for (const i of o.items) {
    const it = state.menu.items.find((x) => x.id === i.item_id),
      opts = i.options.map((x) => x.name);
    if (it && (!it.by_weight || i.grams)) {
      const size = it.sizes?.length ? (sizeOf(it, i.size) || it.sizes[0]).name : '';
      pos.cart.push({
        ...cartLine(it, opts, i.note || '', i.qty, size, it.by_weight ? i.grams : 0, !!i.staff),
        to_go: !!i.to_go,
      });
      continue;
    }
    pos.cart.push({
      key: [i.item_id, i.size || '', opts.join(','), i.note || '', i.grams || 0].join('|'),
      item_id: i.item_id,
      name: i.name,
      size: i.size || '',
      grams: i.grams || 0,
      options: opts,
      note: i.note || '',
      qty: i.qty,
      unit: i.unit_price,
    });
  }
  if (state.view === views.pos) {
    drawItems();
    drawCart();
  } else go('pos');
}
// a lower total on a paid order gives money back: a cashier needs the owner or an allowed manager to type their password (like a return)
async function approvalModal(text) {
  const who = await api('/api/approvers');
  if (!who.length)
    throw new Error(
      tr('No one can approve this yet — the owner can allow managers to in Settings → 👑 Owner')
    );
  return new Promise((res) => {
    const m = modal({
      title: tr('Approval needed'),
      body: ui`<p style="margin-top:0">${text}</p>
      <div class="grid2"><div class="field"><label>Approved by</label><select name="appr">${who.map((a) => `<option value="${a.id}">${a.owner ? '👑 ' : ''}${esc(a.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Their password</label><input name="apin" type="password" maxlength="40" autocomplete="off"></div></div>`,
      footer: ui(
        '<button class="btn" data-close>Cancel</button><button class="btn primary" id="ap-ok">Approve</button>'
      ),
    });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      res(v);
    };
    new MutationObserver((_, ob) => {
      if (!m.el.isConnected) {
        ob.disconnect();
        finish(null);
      }
    }).observe($('#modal-root'), { childList: true }); // closed with ✕, Esc or a click outside
    m.el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('#ap-ok', m.el).click();
    });
    setTimeout(() => $('[name=apin]', m.el)?.focus(), 50);
    $('#ap-ok', m.el).onclick = () => {
      if (!val(m.el, 'apin')) return toast(tr('The owner or manager has to type their password'), 'err');
      const v = { approver_id: Number(val(m.el, 'appr')), approver_pin: val(m.el, 'apin') };
      finish(v);
      m.close();
    };
  });
}

// Creation and editing send the same line fields. Omit staff for regular sales.
const serializePosItem = (line) => ({
  item_id: line.item_id,
  to_go: !!line.to_go,
  qty: line.qty,
  size: line.size || '',
  grams: line.grams || 0,
  options: line.options,
  note: line.note,
  ...(line.staff ? { staff: true } : {}),
});

async function saveOrderEdit() {
  const e = pos.edit,
    t = cartTotals(),
    tal = pos.channel === 'talabat';
  const body = {
    items: pos.cart.map(serializePosItem),
    note: pos.note,
    ...(tal ? {} : { discount_type: pos.dtype, discount_value: pos.dval }),
    ...(e.paid && e.method !== e.was ? { method: e.method } : {}),
  };
  const now = new Map();
  for (const l of pos.cart) now.set(lineKeyOf(l), (now.get(lineKeyOf(l)) || 0) + l.qty);
  const takenOff = e.started && e.orig.some((l) => (now.get(l.key) || 0) < l.qty); // something already made is being taken off
  const lower = e.paid && roundMoney(Math.max(0, t.total - e.loyalty)) < roundMoney(e.before);
  if ((takenOff || lower) && !hasPerm('refunds') && !isWaiter()) {
    const a = await approvalModal(
      takenOff
        ? ui`The barista has already started this order. Taking something off needs the owner or a manager — what was taken off is counted as waste.${lower ? ui` <b>${money(e.before - Math.max(0, t.total - e.loyalty))}</b> goes back to the customer.` : ''}`
        : ui`The new total is lower, so <b>${money(e.before - Math.max(0, t.total - e.loyalty))}</b> goes back to the customer. The owner or a manager approves it with their password.`
    );
    if (!a) return;
    Object.assign(body, a);
  }
  const r = await api(`/api/orders/${e.id}/items`, 'PUT', body);
  posReset();
  pos.channel = 'store';
  drawItems();
  drawCart();
  await loadMenu(true);
  drawItems();
  const held = r.prep === 'held'; // ⏸ still on hold: its ticket prints when it is sent
  if (isWaiter()) {
    toast(
      held
        ? ui`Order ${orderNo(r.number)} changed ✔ — still on hold`
        : ui`Order ${orderNo(r.number)} changed ✔ — a new barista ticket was sent`
    );
    return go('tables');
  }
  const d = r.difference,
    cash = ['cash', 'talabat_cash'].includes(r.payment_method);
  if (cash && (d || e.method !== e.was)) kickDrawer(); // money changes hands, or it was switched to cash
  const m = modal({
    title: ui`Order ${orderNo(r.number)} changed ✔`,
    body: ui`<div style="text-align:center"><div style="font-size:44px">${d > 0 ? '💵' : d < 0 ? '↩' : '✏️'}</div>
      <h2 style="margin:6px 0">${d > 0 ? ui`Collect ${money(d)} more` : d < 0 ? ui`Give back ${money(-d)}` : tr('Nothing to pay')}</h2>
      <p class="muted">${esc(r.items.map((i) => `${i.qty}× ${i.name}`).join(', '))}<br>New total ${money(r.payment_status === 'paid' ? r.paid_total : r.total)}${d ? ui` · was ${money(r.before)}` : ''}${d ? ` · ${esc({ cash: tr('cash'), card: tr('card'), instapay: tr('InstaPay'), vodafone: tr('Vodafone Cash'), other: transferLabel(), talabat: tr('Paid through platform'), talabat_cash: tr('Delivery cash'), talabat_online: tr('Delivery transfer') }[r.payment_method] || paymentName(r.payment_method) || '')}` : ''}</p>
      ${held ? ui('<p class="muted">⏸ Still on hold — its ticket prints when you press 🔥 Send now on the table.</p>') : '<p class="muted">🖨 ' + cafeUI.t('Updated receipt sent to the printer', 'تم إرسال الإيصال المعدل للطابعة') + '</p>'}</div>`,
    footer: ui`<button class="btn" data-close>Close</button>${e.tab ? '' : ui('<button class="btn" id="ed-pc">🖨 Customer receipt</button>')}<button class="btn primary" id="ed-pt">🖨 Barista ticket</button>`,
  });
  showCafePrinter(m.el, r.id);
  const pr = (which) => safe(() => printSale({ ...r, edited: true }, which));
  if ($('#ed-pc', m.el)) $('#ed-pc', m.el).onclick = pr('customer');
  $('#ed-pt', m.el).onclick = pr('ticket');
  cafeUI.checkChangePrinting(r);
  showStockWarnings(r);
}
