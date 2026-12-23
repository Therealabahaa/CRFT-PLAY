'use strict';

// Returns, cancellation, remakes and lookup from the register.
// return: given back for its money — everything, or (in the shift it was sold in) only some of it. Each line says where it goes: a shop item (a can, a
// packet) goes back on the shelf and its stock comes back; a drink that was made, or anything damaged, is waste. cancel (mistake = true): an order made by mistake — the stock
// comes back and it counts nowhere. For a PAID order both need someone allowed to refund; a cashier asks the owner or an allowed manager to approve
// it right there with their own password. An order not paid yet is cancelled straight away.
async function returnModal(o, mistake = false) {
  const open = mistake || o.payment_status !== 'paid' ? null : (await api('/api/shifts/current')).shift?.id;
  const refundMethod = !mistake && o.payment_method === 'shift' && o.shift_id !== open;
  const some =
    !mistake &&
    o.payment_status === 'paid' &&
    o.shift_id === open &&
    !o.pay_parts &&
    !o.zatca &&
    o.payment_method !== 'payroll' &&
    (o.items.length > 1 || o.items[0]?.qty > 1);
  const paid = o.payment_status === 'paid',
    started = orderStarted(o),
    self = hasPerm('refunds') || (!paid && !started),
    who = self ? [] : await api('/api/approvers');
  if (!self && !who.length)
    return toast(
      tr('No one can approve returns yet — the owner can allow managers to in Settings → 👑 Owner'),
      'err',
      8000
    );
  const fates = ((paid && !mistake) || started) && (barcodeSalesOn() || o.items.some((i) => i.packet)); // with sealed snacks on sale, every line is asked about; without them a return is always waste.
  // what comes back goes to the shelf or to waste; a cancelled order nobody made just goes back to the stock
  const m = modal({
    wide: fates || some,
    title: ui`${mistake ? tr('❌ Cancel') : tr('↩ Return')} — order ${orderNo(o.number)}`,
    body: ui`
    ${fates ? `<p style="margin:0 0 4px;font-size:16px"><b>${say('Is it still sealed, or was it made here?', 'مقفول زي ما هو، ولا اتعمل هنا؟')}</b></p><p class="muted" style="margin:0 0 8px;font-size:13px">${say('A sealed can or packet goes back to the stock. A drink that was made, or anything damaged, is waste.', 'الكانز أو الكيس المقفول بيرجع المخزون. المشروب اللي اتعمل أو أي حاجة تالفة هالك.')}</p>` : ''}
    ${some ? ui`<p class="muted" style="margin:0 0 8px;font-size:13px">Returning only some? Change how many — 0 = the customer keeps it.</p>` : ''}
    ${fates && o.items.length > 1 ? `<div class="row wrap" style="margin-bottom:8px"><button type="button" class="btn small" data-all="shelf">${say('📦 All sealed', '📦 كله مقفول')}</button><button type="button" class="btn small" data-all="waste">${say('🥤 All made here', '🥤 كله اتعمل هنا')}</button></div>` : ''}
    <div class="existing" style="margin-bottom:12px">${o.items
      .map((i) =>
        !fates && !some
          ? `<div>${i.qty}× ${esc(i.name)}</div>`
          : `<div class="row wrap rt-line" data-line="${i.id}" style="padding:6px 0;border-bottom:1px solid var(--line)">
      ${some ? `<input type="number" data-rq min="0" max="${i.qty}" step="1" value="${i.qty}" style="width:70px" aria-label="${esc(tr('How many are coming back'))}"><span class="muted">/ ${i.qty}</span>` : `<span>${i.qty}×</span>`} <b class="grow" dir="auto">${esc(i.name)}</b>
      ${fates ? `<button type="button" class="btn" data-fate="shelf" aria-pressed="false">${say('📦 Sealed', '📦 مقفول')}</button><button type="button" class="btn" data-fate="waste" aria-pressed="false">${say('🥤 Made here', '🥤 اتعمل هنا')}</button>` : ''}</div>`
      )
      .join(
        ''
      )}<div style="margin-top:6px">${mistake ? (started ? ui`This order was already started. It counts nowhere in the sales.${paid ? ui` <b>If money was taken (${money(o.paid_total)}), give it back.</b>` : ''}` : ui`The ingredients go back to the stock and this order counts nowhere — as if it was never made.${paid ? ui` <b>If money was taken (${money(o.paid_total)}), give it back.</b>` : ''}`) : ui`<b>Money back: <span id="rt-money">${money(o.paid_total)}</span></b> <span class="muted">(${esc(o.payment_method === 'other' ? transferLabel() : paymentName(o.payment_method || ''))})</span>`}</div></div>
    ${
      refundMethod
        ? `<div class="field"><label for="refund-method">${tr('Refund method')}</label><select id="refund-method" name="refund_method"><option value="">${tr('Choose a payment method')}</option>${paymentChoices()
            .map(([id, label]) => `<option value="${id}">${label}</option>`)
            .join('')}</select></div>`
        : ''
    }
    <div class="field"><label>Why? <span class="muted">(optional)</span></label><input name="reason" maxlength="200" placeholder="${mistake ? tr('e.g. pressed the wrong drink') : tr('e.g. customer changed their mind')}"></div>
    ${
      self
        ? ''
        : ui`<div class="existing" style="border:1px solid var(--warn)"><b>Approval</b> — the owner or a manager types their password here.
      <div class="grid2" style="margin-top:8px"><div class="field"><label>Approved by</label><select name="appr">${who.map((a) => `<option value="${a.id}">${a.owner ? '👑 ' : ''}${esc(a.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Their password</label><input name="apin" type="password" maxlength="40" autocomplete="off"></div></div></div>`
    }`,
    footer: ui`<button class="btn" data-close>Close</button><button class="btn danger" id="rt-go">${mistake ? tr('❌ Cancel the order') : tr('↩ Return and refund')}</button>`,
  });
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') $('#rt-go', m.el).click();
  });
  const rows = $$('.rt-line', m.el),
    shelf = () => rows.filter((r) => r.dataset.fate === 'shelf').map((r) => Number(r.dataset.line));
  // every item coming back has to be answered before the money goes out
  let priced = true;
  const ready = () => {
    $('#rt-go', m.el).disabled =
      !priced || (fates && rows.some((r) => !r.dataset.fate && $('[data-rq]', r)?.value !== '0'));
  };
  const answer = (row, fate) => {
    row.dataset.fate = fate;
    $$('[data-fate]', row).forEach((b) => {
      const on = b.dataset.fate === fate;
      b.classList.toggle('primary', on);
      b.setAttribute('aria-pressed', on);
    });
  };
  m.el.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-fate]'),
      all = e.target.closest('[data-all]');
    if (b) answer(b.closest('.rt-line'), b.dataset.fate);
    if (all) rows.forEach((r) => answer(r, all.dataset.all));
    if (b || all) ready();
  });
  ready();
  const lines = () => rows.map((r) => ({ id: Number(r.dataset.line), qty: Number($('[data-rq]', r).value) }));
  if (some) {
    // the money back for what is picked, worked out by the server (discounts, offers and tax included)
    let n = 0;
    const work = safe(async () => {
      const mine = ++n,
        picked =
          rows.every((r) => $('[data-rq]', r).value !== '' && $('[data-rq]', r).checkValidity()) &&
          lines().some((l) => l.qty > 0);
      priced = false;
      ready();
      if (!picked) return void ($('#rt-money', m.el).textContent = '—');
      const r = await api(`/api/orders/${o.id}/cancel`, 'POST', {
        mode: 'return',
        lines: lines(),
        preview: true,
      });
      if (mine === n && m.el.isConnected) {
        $('#rt-money', m.el).textContent = money(r.amount);
        priced = true;
        ready();
      }
    });
    $$('[data-rq]', m.el).forEach((x) => (x.oninput = work));
  }
  $('#rt-go', m.el).onclick = safe(async () => {
    const body = {
      reason: val(m.el, 'reason'),
      mode: mistake ? 'mistake' : 'return',
      ...(fates ? { shelf: shelf() } : {}),
      ...(some ? { lines: lines() } : {}),
    };
    if (refundMethod) body.refund_method = val(m.el, 'refund_method');
    if (!self) {
      body.approver_id = Number(val(m.el, 'appr'));
      body.approver_pin = val(m.el, 'apin');
      if (!body.approver_pin) throw new Error(tr('The owner or manager has to type their password'));
    }
    const done = await api(`/api/orders/${o.id}/cancel`, 'POST', body);
    checkChangePrinting(done);
    m.close();
    toast(
      mistake
        ? started
          ? ui`Order ${orderNo(o.number)} cancelled`
          : ui`Order ${orderNo(o.number)} cancelled — the stock is back`
        : ui`Order ${orderNo(o.number)} returned — give back ${money(done.returned ?? o.paid_total)}`
    );
    state.view?.refresh?.();
  });
}
// remake: make one or more drinks of an order again (no extra charge; the ingredients are recorded as waste against this order number)
function remakeModal(o) {
  const m = modal({
    title: ui`Remake — order ${orderNo(o.number)}`,
    body: ui`
    <p class="muted" style="margin-top:0">Pick what is being made again. The customer pays nothing more; the ingredients used are recorded as waste on this order.</p>
    ${o.items
      .filter((i) => !i.packet)
      .map(
        (
          i
        ) => ui`<div class="row spread" style="padding:6px 0;border-bottom:1px solid var(--line)"><label class="check" style="margin:0"><input type="checkbox" data-i="${i.id}"> <b>${esc(i.name)}</b>${i.options.length ? ' <small class="muted">+ ' + esc(i.options.map((x) => x.name).join(', ')) + '</small>' : ''}</label>
      <span class="row"><small class="muted">how many</small><input type="number" min="1" max="${i.qty}" value="1" data-q="${i.id}" style="width:70px"></span></div>`
      )
      .join('')}
    <div class="field" style="margin-top:12px"><label>Why?</label><select name="reason"><option value="wrong_order">Wrong order</option><option value="spilled">Spilled / dropped</option><option value="unhappy">Customer not happy</option><option value="other">Other</option></select></div>
    <div class="field"><label>Note <small class="muted">(required for “Other”)</small></label><input name="note" maxlength="200"></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="rm-go">Remake &amp; print ticket</button>'
    ),
  });
  $('#rm-go', m.el).onclick = safe(async () => {
    const lines = $$('[data-i]', m.el)
      .filter((c) => c.checked)
      .map((c) => ({
        order_item_id: Number(c.dataset.i),
        qty: Number(m.el.querySelector(`[data-q="${c.dataset.i}"]`).value) || 1,
      }));
    if (!lines.length) throw new Error(tr('Tick what is being remade'));
    const r = await api(`/api/orders/${o.id}/remake`, 'POST', {
      lines,
      reason: val(m.el, 'reason'),
      note: val(m.el, 'note'),
    });
    m.close();
    toast(ui`Remake recorded for order ${orderNo(r.number)} ✔`);
    if (r.warnings?.length) toast(tr('⚠ Stock alert: ') + r.warnings.join('; '), 'err');
    checkChangePrinting(r);
  });
}
// find an order by its number (today by default) — for returns and remakes, from the POS
function findOrderModal() {
  let date = today();
  const m = modal({
    wide: true,
    title: tr('Find an order — edit / cancel / return / remake'),
    body: ui`
    <div class="row wrap" style="margin-bottom:10px"><input id="fo-n" placeholder="Order number, e.g. 7" inputmode="numeric" style="width:200px">${hasPerm('reports') ? '<input type="date" id="fo-d" style="width:auto">' : ''}<span class="muted">Order numbers start again every day${hasPerm('reports') ? '' : isAdmin() ? tr(' — you can find today’s orders; a manager finds older ones') : tr(' — you can find the orders of the open shift; a manager finds older ones')}</span></div>
    <div id="fo-list" class="tbl-wrap"></div>`,
    footer: ui('<button class="btn" data-close>Close</button>'),
  });
  if ($('#fo-d', m.el)) $('#fo-d', m.el).value = date;
  let list = [];
  const draw = () => {
    const q = $('#fo-n', m.el).value.replace(/\D/g, '');
    const rows = list.filter((o) => !q || String(o.number).replace(/^FD/, '') === String(Number(q)));
    $('#fo-list', m.el).innerHTML = rows.length
      ? `<table><tbody>${rows.map((o) => `<tr data-id="${o.id}" style="cursor:pointer"><td><a href="#" class="order-link" aria-label="${esc(ui`Order details ${orderNo(o.number)}`)}"><b>${orderNo(o.number)}</b></a></td><td class="nowrap">${fmtTime(o.created_at)}</td><td><small>${o.staff_drink ? esc(o.guest_name) + ' · ' : ''}${esc(o.summary)}</small></td><td class="right"><b>${money(o.payment_status === 'unpaid' ? o.total : o.paid_total)}</b></td><td>${o.staff_drink ? pill('paid', tr('Free drinks')) : o.status === 'cancelled' ? pill('refunded', o.payment_status === 'refunded' ? tr('Refunded') : tr('Cancelled')) : o.payment_status === 'unpaid' && o.account_name ? pill('unpaid', tr('On tab')) : ''}</td></tr>`).join('')}</tbody></table>`
      : ui('<div class="empty">No order found</div>');
  };
  const load = safe(async () => {
    list = await api(`/api/orders?scope=day&date=${date}`);
    draw();
  });
  $('#fo-n', m.el).oninput = draw;
  if ($('#fo-d', m.el))
    $('#fo-d', m.el).onchange = (e) => {
      date = e.target.value || today();
      load();
    };
  $('#fo-list', m.el).onclick = (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) {
      e.preventDefault();
      m.close();
      orderModal(tr.dataset.id);
    }
  };
  load();
  $('#fo-n', m.el).focus();
}
