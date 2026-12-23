'use strict';

// Order readiness, sale references and the main payment dialog.
// an order still to be paid by the customer (an online order before it is handed over); tab orders are paid later on the Tabs screen
const toPay = (o) => o.payment_status === 'unpaid' && !o.account_id && o.status !== 'cancelled';
// ☕ where an order is on the 🔔 Orders board. Once the barista starts it, it is locked: taking something off (or cancelling) needs the owner or a manager
const orderStarted = (o) => !!o?.prep && o.prep !== 'waiting' && o.prep !== 'held'; // ⏸ a held course has not gone to the kitchen yet
// The kitchen can also use the board without public QR tracking.
const boardOn = () =>
  state.settings.qr_tracking === '1' || state.settings.online_menu === '1' || !isSupermarket() || tablesOn();
function prepPill(order) {
  if (order.status === 'cancelled' || !order.prep) return '';
  if (order.prep === 'held') return pill('unpaid', tr('⏸ On hold'));
  if (!boardOn()) return '';
  switch (order.prep) {
    case 'waiting':
      return pill('new', tr('🆕 Waiting'));
    case 'preparing':
      return pill('preparing', tr('☕ Being made'));
    case 'ready':
      return pill('ready', tr('✅ Ready'));
    default:
      return pill('completed', tr('Served'));
  }
}
async function fireOrder(o) {
  // 🔥 a held course goes to the kitchen now
  const r = await api(`/api/orders/${o.id}/fire`, 'POST', {});
  toast(ui`Order ${orderNo(r.number)} sent to the barista 🔥`);
  if (!isWaiter()) autoPrintCopy(r, 'ticket');
  return r;
}
const lineKeyOf = (l) =>
  [
    Number(l.item_id),
    l.size || '',
    [...new Set(l.options || [])].sort().join(','),
    (l.note || '').trim(),
    Number(l.grams) || 0,
  ].join('|');
function newSaleReference() {
  return crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random();
}

// Creates the order and takes payment in one step, so nothing is left half-finished.
// existing: an order made earlier and paid now (an online order when it is handed over) — no tab, and only the customer's receipt prints
function payModal(total, payload, done, existing = null) {
  const deferred = !existing && state.settings.shift_payments === '1';
  let method = deferred ? 'shift' : 'cash';
  const ref = newSaleReference(); // one key per sale: sending it twice can never create two orders
  const need = roundMoney(existing?.paid_so_far ? existing.owed : total); // ✂ part of it already paid: only the rest
  const m = modal({
    title: tr('Charge') + (isSupermarket() && !existing ? '' : ' · ' + orderKind(existing || payload)),
    body: ui`
    ${existing?.delivery ? `<div class="existing"><b>${orderNo(existing.number)} · <bdi>${esc(existing.delivery.name)}</bdi></b> · <bdi dir="ltr">${esc(existing.delivery.phone)}</bdi><br>${esc([existing.delivery.zone, existing.delivery.address].filter(Boolean).join(' · '))}</div>` : ''}
    <div class="row spread" style="margin-bottom:14px"><span class="muted">Amount due</span><b style="font-size:32px;color:var(--maroon)">${money(need)}</b></div>
    ${existing?.paid_so_far ? ui`<div class="existing" style="margin:-6px 0 12px">Already paid: <b>${money(existing.paid_so_far)}</b> of ${money(existing.total)} — ${esc(paymentsText(existing.payments))}</div>` : ''}
    ${deferred ? ui`<p class="muted">Payment methods will be entered at shift close.</p>` : ''}
    <div class="field" ${deferred && !state.accounts?.length ? 'hidden' : ''}>${deferred ? '' : ui('<label>Payment method</label>')}<div class="chips" id="methods">
      ${[...(deferred ? [['shift', tr('Pay now')]] : paymentChoices()), ...(state.accounts?.length && !existing ? [['tab', tr('🧾 Pay later')]] : [])].map(([k, l]) => `<div class="chip ${k === method ? 'on' : ''}" data-m="${k}">${l}</div>`).join('')}</div></div>
    <div id="tabbox" class="field hidden"><label>Whose tab?</label><select name="acct"><option value="">Choose a person…</option>${(
      state.accounts || []
    )
      .filter((a) => a.active)
      .map(
        (a) =>
          `<option value="${a.id}">${esc(a.name)}${a.balance ? tr(' — owes ') + money(a.balance) : ''}</option>`
      )
      .join('')}</select>
      ${hasPerm('tabs') ? ui('<div style="margin:8px 0 6px"><button class="btn small" type="button" id="newacct">＋ Someone who doesn’t work here</button></div>') : ''}
      <small class="muted">The ingredients come off the stock now. A cashier's or barista's own drink comes off their pay automatically; anyone else pays later from the Tabs screen.</small></div>`,
    footer: ui`<button class="btn" data-close>Cancel</button><button class="btn" id="split" title="Part cash, part card · split equally · each pays for what they had">✂ Split the bill</button><button class="btn primary big" id="confirm">Confirm payment</button>`,
  });
  const el = m.el;
  // cash is always the exact amount due (there is no "cash received" box): the Confirm button is focused, so Enter completes the sale
  if (!matchMedia('(pointer:coarse)').matches) $('#confirm', el).focus();
  const calc = () => {
    $('#confirm', el).disabled = method === 'tab' && !val(el, 'acct');
    $('#confirm', el).textContent = method === 'tab' ? tr('Put on tab') : tr('Confirm payment');
  };
  $('#methods', el).onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    method = c.dataset.m;
    $$('.chip', el).forEach((x) => x.classList.toggle('on', x === c));
    $('#tabbox', el).classList.toggle('hidden', method !== 'tab');
    calc();
    if (method !== 'tab') $('#confirm', el).focus();
  };
  // ✂ split: the first part creates the order (paid in part); each next part is paid on it; the receipt comes when it is all paid
  $('#split', el).onclick = () => {
    m.close();
    let order = existing;
    const lines = existing
      ? existing.items.map((i) => ({ name: i.name, qty: i.qty, unit: i.unit_price }))
      : pos.cart.map((l) => ({ name: l.name, qty: l.qty, unit: l.unit }));
    splitPayModal({
      title: existing ? ui`Split — order ${orderNo(existing.number)}` : tr('Split the bill'),
      owed: need,
      total: existing ? existing.total : need,
      lines,
      pay: async (parts) => {
        const first = !order;
        order = order
          ? await api(`/api/orders/${order.id}/pay`, 'POST', {
              parts,
              expected_owed: order.delivery ? order.owed : undefined,
            })
          : await api('/api/orders', 'POST', { ...payload, client_ref: ref, pay: { parts } });
        if (first && !existing) done?.(order); // the order exists now: the POS is cleared at once, so it can never be rung up twice
        return { owed: order.payment_status === 'paid' ? 0 : order.owed, order };
      },
      finish: () => {
        if (order?.payment_status === 'paid') {
          receiptModal(order);
          if (existing) {
            autoPrintCopy(order, 'customer');
          } else autoPrint(order);
        } else if (order)
          toast(
            ui`Order ${orderNo(order.number)}: ${money(order.owed)} still to pay — it is on the Sales screen`,
            'err',
            7000
          );
        if (existing) done?.(order);
      },
    });
  };
  el.addEventListener('change', (e) => {
    if (e.target.name === 'acct') calc();
  });
  if ($('#newacct', el))
    $('#newacct', el).onclick = () => {
      // manager: open a tab for anyone, staff or not, without leaving the sale
      const n = modal({
        title: tr('New tab'),
        body: ui(
          '<div class="field"><label>Name</label><input name="nm" maxlength="60" placeholder="e.g. Ahmed (friend of the owner)"></div>'
        ),
        footer: ui(
          '<button class="btn" data-close>Cancel</button><button class="btn primary" id="nsave">Add</button>'
        ),
      });
      n.el.querySelector('[name=nm]').focus();
      n.el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') $('#nsave', n.el).click();
      });
      $('#nsave', n.el).onclick = safe(async () => {
        const a = await api('/api/accounts', 'POST', { name: val(n.el, 'nm') });
        state.accounts = await api('/api/accounts');
        n.close();
        const sel = el.querySelector('[name=acct]');
        sel.innerHTML = ui`<option value="">Choose a person…</option>${state.accounts
          .filter((x) => x.active)
          .map(
            (x) =>
              `<option value="${x.id}">${esc(x.name)}${x.balance ? tr(' — owes ') + money(x.balance) : ''}</option>`
          )
          .join('')}`;
        sel.value = String(a.id);
        calc();
      });
    };
  $('#confirm', el).onclick = safe(async () => {
    if (existing) {
      const paid = await api(`/api/orders/${existing.id}/pay`, 'POST', {
        method,
        expected_owed: existing.delivery ? need : undefined,
      });
      m.close();
      toast(tr('Payment received ✔'));
      if (method === 'cash') kickDrawer();
      receiptModal(paid);
      autoPrintCopy(paid, 'customer');
      done?.(paid);
      return;
    }
    const onTab = method === 'tab';
    const paid = await api(
      '/api/orders',
      'POST',
      onTab
        ? { ...payload, client_ref: ref, account_id: Number(val(el, 'acct')) }
        : { ...payload, client_ref: ref, pay: { method } }
    );
    m.close();
    toast(
      onTab
        ? paid.payment_method === 'payroll'
          ? ui`Taken off ${paid.account_name}'s pay ✔`
          : ui`Added to ${paid.account_name}'s tab ✔`
        : tr('Payment received ✔')
    );
    if (method === 'cash') kickDrawer(); // cash sale: the drawer opens by itself (Settings → Printing)
    if (!isSupermarket() || asksForReceipt(paid)) receiptModal(paid);
    if (isSupermarket() && $('#mk-receipt')) {
      const b = $('#mk-receipt');
      b.hidden = false;
      b.onclick = () => printReceipt(paid);
    }
    autoPrint(paid);
    await done?.(paid);
    if (isSupermarket() && !asksForReceipt(paid)) marketFocus();
  });
  calc();
}
