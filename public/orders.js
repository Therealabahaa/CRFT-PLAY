'use strict';

// Sales list, order lookup and order details.
views.orders = {
  title: tr('Sales'),
  icon: '📋',
  roles: ['cashier', 'waiter'],
  ability: 'sales', // a waiter only when the owner ticks it (👑 Who can do what)
  async render(el) {
    if (ordersUI.day !== today()) {
      Object.assign(ordersUI, { day: today(), from: today(), to: today() });
    } // the app can stay open for days: a new day starts on the new date
    if (!hasPerm('reports')) ordersUI.from = ordersUI.to = today(); // a cashier sees only the open shift (a manager without Reports: today)
    if (!salesChannels().some(([key]) => key === ordersUI.channel)) ordersUI.channel = 'all';
    el.innerHTML = ui`<div class="page-head"><h2>Sales</h2><div class="row wrap"><div class="seg" id="o-chan" style="flex-wrap:wrap">${salesChannels()
      .map(([k, l]) => `<button data-c="${k}" class="${ordersUI.channel === k ? 'on' : ''}">${l}</button>`)
      .join(
        ''
      )}</div><select style="width:auto;max-width:240px" id="o-method" aria-label="${tr('Payment method')}">${salesMethodOptions(ordersUI.method)}</select><input id="o-num" placeholder="Order #" inputmode="numeric" style="width:110px" value="${esc(ordersUI.num)}"></div></div>
      ${
        hasPerm('reports')
          ? ui`<div id="o-period" class="row wrap" style="margin-bottom:12px;gap:10px"><div class="seg" id="o-presets" style="flex-wrap:wrap">${SALES_PRESETS.map(([k, l]) => `<button data-k="${k}">${l}</button>`).join('')}<button data-k="lastshift" title="Every sale of the shift that ended most recently">Last shift</button></div>
        <input type="date" id="o-from" style="width:auto" value="${ordersUI.from}"><span>→</span><input type="date" id="o-to" style="width:auto" value="${ordersUI.to}"></div>`
          : ''
      }
      ${hasPerm('reports') || isAdmin() ? '' : ui('<p id="o-period" class="muted" style="margin:-6px 0 10px;font-size:13px">The sales of the shift that is open now. Earlier shifts are in the manager’s reports.</p>')}
      <label id="o-due-filter" class="check" hidden style="margin-bottom:12px"><input type="checkbox" id="o-due"> ${cafeUI.t('Unpaid deliveries · all dates', 'التوصيل غير المسدد · كل التواريخ')}</label>
      <div id="o-sum"></div><div class="card tbl-wrap" id="o-list"></div>`;
    if (hasPerm('reports')) {
      $('#o-presets').onclick = safe(async (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.k === 'lastshift') {
          // the whole last shift, whatever days it ran over
          const s = await api('/api/shifts/last');
          if (!s) throw new Error(tr('No shift has ended yet'));
          ordersUI.shift = s;
          return this.refresh();
        }
        ordersUI.shift = null;
        [ordersUI.from, ordersUI.to] = SALES_PRESETS.find((p) => p[0] === b.dataset.k)[2]();
        $('#o-from').value = ordersUI.from;
        $('#o-to').value = ordersUI.to;
        this.refresh();
      });
      $('#o-from').onchange = (e) => {
        ordersUI.shift = null;
        ordersUI.from = e.target.value || ordersUI.from;
        if (ordersUI.to < ordersUI.from) {
          ordersUI.to = ordersUI.from;
          $('#o-to').value = ordersUI.to;
        }
        this.refresh();
      };
      $('#o-to').onchange = (e) => {
        ordersUI.shift = null;
        ordersUI.to = e.target.value || ordersUI.to;
        if (ordersUI.to < ordersUI.from) {
          ordersUI.from = ordersUI.to;
          $('#o-from').value = ordersUI.from;
        }
        this.refresh();
      };
    }
    $('#o-due').onchange = () => this.refresh();
    ordersUI.method = $('#o-method').value;
    $('#o-method').onchange = (e) => {
      ordersUI.method = e.target.value;
      this.refresh();
    };
    $('#o-num').oninput = (e) => {
      ordersUI.num = e.target.value.replace(/\D/g, '');
      this.refresh();
    };
    $('#o-chan').onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      ordersUI.channel = b.dataset.c;
      $$('#o-chan button').forEach((x) => x.classList.toggle('on', x === b));
      this.refresh();
    };
    await this.refresh();
  },
  async refresh() {
    if (!$('#o-list')) return;
    const dueFilter = $('#o-due');
    dueFilter.parentElement.hidden = ordersUI.channel !== 'delivery' || isWaiter();
    if (dueFilter.parentElement.hidden) dueFilter.checked = false;
    const due = dueFilter.checked;
    if ($('#o-period')) $('#o-period').hidden = due;
    $('#o-method').hidden = due;
    const admin = hasPerm('reports'),
      sh = admin && ordersUI.shift,
      many = due || (admin && (sh || ordersUI.from !== ordersUI.to));
    if (admin)
      $$('#o-presets button').forEach((b) => {
        if (b.dataset.k === 'lastshift') return b.classList.toggle('on', !!sh);
        const [f, t2] = SALES_PRESETS.find((p) => p[0] === b.dataset.k)[2]();
        b.classList.toggle('on', !sh && f === ordersUI.from && t2 === ordersUI.to);
      });
    const q = due
      ? 'scope=delivery_due&number=' + encodeURIComponent(ordersUI.num)
      : (sh
          ? `scope=shift&shift=${sh.id}`
          : admin
            ? `scope=range&from=${ordersUI.from}&to=${ordersUI.to}`
            : 'scope=day') +
        (ordersUI.channel !== 'all' ? '&channel=' + ordersUI.channel : '') +
        '&method=' +
        encodeURIComponent(ordersUI.method) +
        '&number=' +
        encodeURIComponent(ordersUI.num);
    const chanLabel =
      ordersUI.channel === 'all'
        ? ''
        : ' · ' +
          (salesChannels().find((c) => c[0] === ordersUI.channel)?.[1] || '').replace(/^\S+ /, '') +
          tr(' only');
    const box = $('#o-list'),
      request = (this.request = {});
    const [list, full] = await Promise.all([api('/api/orders?' + q), api('/api/orders/summary?' + q)]);
    if (!box.isConnected || this.request !== request) return;
    const paid = list.filter((o) => o.payment_status === 'paid'),
      refunded = list.filter((o) => o.status === 'cancelled' && o.payment_status === 'refunded');
    const total = full?.total ?? paid.reduce((a, o) => a + o.paid_total, 0),
      paidN = full ? full.paid : paid.length;
    const refN = full ? full.refunded : refunded.length,
      refAmt = full ? full.refunded_amount : refunded.reduce((a, o) => a + o.paid_total, 0);
    const capped = !!full && full.orders > list.length;
    const dateOf = (o) => utc(o.created_at).toLocaleDateString('sv'),
      staffOpen = !!$('#o-staff')?.open; // a live refresh keeps it open
    $('#o-sum').innerHTML =
      admin && !due && !full.blind
        ? ui`<div class="cards" style="margin-bottom:12px"><div class="card kpi"><div class="l">Sales</div><div class="v">${money(total)}</div><small class="muted">${esc((sh ? ui`Shift #${sh.id} · ${sh.shift_name || sh.user_name || ''} · ${fmtDT(sh.opened_at)} → ${fmtDT(sh.closed_at)}` : ordersUI.from === ordersUI.to ? dLong(ordersUI.from) : dLong(ordersUI.from) + ' – ' + dLong(ordersUI.to)) + chanLabel)}</small></div>
      <div class="card kpi"><div class="l">Orders</div><div class="v">${paidN + (full.free_orders || 0)}</div><small class="muted"> ${full.free_orders ? tr('Free drink orders') + ' · ' + full.free_orders : paidN ? ui`average ${money(total / paidN)}` : ''}</small></div>
      <div class="card kpi"><div class="l">Refunded</div><div class="v" style="color:${refN ? 'var(--bad)' : ''}">${refN}</div><small class="muted">${refN ? money(refAmt) : tr('none')}</small></div></div>
      ${salesMethodCards(full, total)}
      ${full.staff_items?.length ? `<details class="card" id="o-staff" style="margin-bottom:12px" ${staffOpen ? 'open' : ''}><summary style="cursor:pointer"><b>👤 ${tr('Taken by staff')}</b> · ${full.staff_items.reduce((a, x) => a + x.qty, 0)} ${tr('items')} · ${money(roundMoney(full.staff_items.reduce((a, x) => a + x.paid, 0)))}</summary>${staffTable(full.staff_items)}</details>` : ''}`
        : '';
    const shiftOnly = !admin && !isAdmin(); // a cashier: the open shift only
    const blind = due || !!full?.blind || !able('expected_cash'); // 🙈 the owner keeps the shift's money from this role: no total under the list
    $('#o-list').innerHTML = list.length
      ? ui`<table><thead><tr><th>#</th>${many ? ui('<th>Date</th>') : ''}<th>Time</th><th>Taken by</th><th>Items</th><th class="right">${!due && ordersUI.method ? tr('Method amount') : tr('Total')}</th><th>Payment</th></tr></thead><tbody>
      ${list
        .map(
          (
            o
          ) => `<tr data-id="${o.id}" style="cursor:pointer"><td><a href="#" class="order-link" aria-label="${esc(ui`Order details ${orderNo(o.number)}`)}"><b>${orderNo(o.number)}</b></a></td>${many ? `<td class="nowrap muted">${esc(dLong(dateOf(o)))}</td>` : ''}<td class="nowrap">${fmtTime(o.created_at)}</td><td class="nowrap">${esc(o.staff_name || '—')}${o.captain_name ? '<br><small>' + cafeUI.captain() + ' · ' + esc(o.captain_name) + '</small>' : ''}${o.cashier_name && o.cashier_name !== o.staff_name && o.payment_status === 'paid' && o.payment_method !== 'payroll' ? `<br><small class="muted">${esc(ui`paid to ${o.cashier_name}`)}</small>` : ''}</td>
      <td style="max-width:360px">${kindPill(o)} ${staffPill(o)}${o.channel === 'talabat' ? `<span class="pill preparing">${esc(o.platform_name)}</span> ` + (o.channel_ref ? '<small>' + esc(o.channel_ref) + '</small> ' : '') : ''}<small>${esc(o.summary)}</small></td><td class="right"><b>${money(o.method_amount ?? (o.payment_status === 'paid' || o.payment_status === 'refunded' ? o.paid_total : o.total))}</b></td>
      <td>${o.staff_drink ? pill('paid', tr('Free drinks')) : o.status === 'cancelled' ? pill('refunded', o.payment_status === 'refunded' ? tr('Refunded') : tr('Cancelled')) : o.payment_status === 'unpaid' && o.account_name ? pill('unpaid', tr('On tab · ') + o.account_name) : o.payment_status === 'unpaid' && o.table_name ? pill('unpaid', '🍽 ' + o.table_name + ' · ' + tr('not paid yet')) : o.payment_status === 'unpaid' && o.type === 'delivery' ? pill('unpaid', tr('Collect later')) : o.payment_status === 'unpaid' && o.pay_parts ? pill('unpaid', tr('part paid · rest to pay')) : pill('paid', o.payment_method === 'talabat' ? tr('Paid through platform') : o.payment_method === 'talabat_cash' ? tr('Delivery cash') : o.payment_method === 'talabat_online' ? tr('Delivery transfer') : o.payment_method === 'other' ? transferLabel() : o.payment_method === 'payroll' ? tr('off salary') : o.payment_method === 'mixed' ? tr('split') + (ordersUI.method ? ' · ' + salesMethodName(ordersUI.method) : '') : paymentName(o.payment_method || 'paid'))}</td></tr>`
        )
        .join('')}
      <tr${blind ? ' hidden' : ''}><td colspan="${many ? 5 : 4}"><b>${many ? tr('Total') : shiftOnly ? tr('Shift total') : tr('Day total')}${esc(chanLabel)}</b></td><td class="right"><b>${money(total)}</b></td><td></td></tr></tbody></table>${capped ? ui`<p class="muted" style="padding:8px 12px">Showing the latest ${list.length} of ${full.orders} orders — the totals above count all of them. Choose a shorter period to see the rest.</p>` : ''}`
      : due
        ? `<div class="empty">${cafeUI.t('No unpaid deliveries', 'لا توجد طلبات توصيل غير مسددة')}</div>`
        : shiftOnly
          ? ui('<div class="empty">No sales on this shift yet</div>')
          : ui`<div class="empty">No ${ordersUI.channel === 'talabat' ? 'delivery ' : ordersUI.channel === 'store' ? 'in-café ' : ''}sales in this period</div>`;
    $('#o-list').onclick = (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (tr) {
        e.preventDefault();
        orderModal(tr.dataset.id);
      }
    };
  },
};
async function orderModal(id) {
  const o = await api('/api/orders/' + id);
  if (o.staff_drink) return receiptModal(o, true);
  const m = modal({
    wide: true,
    title: ui`Order ${orderNo(o.number)}`,
    body: ui`
    <div class="row wrap" style="margin-bottom:12px">${o.status === 'cancelled' ? pill('refunded', o.payment_status === 'refunded' ? tr('Refunded') : tr('Cancelled')) : o.payment_status === 'unpaid' && o.table_name && !o.account_name ? pill('unpaid', '🍽 ' + o.table_name + ' · ' + tr('not paid yet')) : o.payment_status === 'unpaid' && o.delivery ? pill('unpaid', tr('Collect later')) : o.payment_status === 'unpaid' ? pill('unpaid', tr('On ') + (o.account_name || 'a') + tr('’s tab — not paid yet')) : pill('paid', tr('Paid · ') + ({ cash: tr('cash'), card: tr('card'), instapay: tr('InstaPay'), vodafone: tr('Vodafone Cash'), other: transferLabel(), talabat: tr('Paid through platform'), talabat_cash: tr('Delivery cash'), talabat_online: tr('Delivery transfer'), payroll: tr('taken off salary (staff tab)'), mixed: tr('split') }[o.payment_method] || paymentName(o.payment_method) || ''))}
      ${kindPill(o)}${staffPill(o)}${prepPill(o)}<span class="muted">${fmtDT(o.created_at)} · ${esc(ui`taken by ${o.staff_name || '—'}`)}${o.cashier_name && o.cashier_name !== o.staff_name && o.payment_status !== 'unpaid' && o.payment_method !== 'payroll' ? ' · ' + esc(ui`paid to ${o.cashier_name}`) : ''}${o.shift_id ? tr(' · Shift #') + o.shift_id : ''}${o.table_name ? ' · 🍽 ' + esc(o.table_name) : ''}</span>${o.channel === 'talabat' ? `<span class="pill preparing">${esc(o.platform_name)}${o.channel_ref ? ' ' + esc(o.channel_ref) : ''}</span>` : ''}</div>
    <table><tbody>${o.items.map((i) => `<tr><td><b>${i.qty}×</b> ${esc(i.name)}${i.to_go ? ' · ' + tr('Takeaway') : ''}${i.offer_name ? ' · ' + esc(i.offer_name) : ''}${i.options.length ? `<br><small class="muted">+ ${esc(i.options.map((x) => x.name).join(', '))}</small>` : ''}${i.note ? `<br><small>“${esc(i.note)}”</small>` : ''}</td><td class="right">${money(i.unit_price * i.qty)}</td></tr>`).join('')}</tbody></table>
    ${o.note ? `<div class="existing">📝 ${esc(o.note)}</div>` : ''}
    ${cafeUI.deliveryInfo(o)}
    ${o.captain_name ? '<b>' + cafeUI.captain() + ' · ' + esc(o.captain_name) + '</b>' : ''}
    ${cafeUI.on('captains_on') && hasPerm('settings') && o.type === 'dine_in' && o.status !== 'cancelled' && o.payment_status === 'unpaid' ? `<button class="btn small" id="change-captain">${cafeUI.captain()}</button>` : ''}
    ${
      o.edit_log
        ? ui`<div class="existing" style="margin-top:10px"><b>✏️ Changed</b>${o.edit_log
            .split('\n')
            .map((l) => `<div style="font-size:13px">${esc(l)}</div>`)
            .join('')}</div>`
        : ''
    }
    ${o.remakes && o.remakes.length ? ui`<div class="existing" style="margin-top:10px"><b>🔁 Remade</b>${o.remakes.map((r) => `<div style="font-size:13px">${r.qty}× ${esc(r.item_name)} — ${esc(tr(r.reason || ''))}${r.note ? ' (' + esc(r.note) + ')' : ''} <span class="muted">· ${esc(fmtDT(r.created_at))} · ${esc(r.staff_name || '')}</span></div>`).join('')}</div>` : ''}
    <div style="max-width:260px;margin-left:auto;margin-top:10px"><div class="sumrow"><span>Subtotal</span><span>${money(o.subtotal)}</span></div>
      ${o.delivery_fee ? `<div class="sumrow"><span>${cafeUI.fee()}</span><span>${money(o.delivery_fee)}</span></div>` : ''}
      ${o.discount ? ui`<div class="sumrow"><span>Discount</span><span>-${money(o.discount)}</span></div>` : ''}${o.service ? ui`<div class="sumrow"><span>Service (${Number(o.service_rate)}%)</span><span>${money(o.service)}</span></div>` : ''}${o.tax ? (o.tax_incl ? ui`<div class="sumrow muted"><span>Includes tax (${Number(o.tax_rate)}%)</span><span>${money(o.tax)}</span></div>` : ui`<div class="sumrow"><span>Tax</span><span>${money(o.tax)}</span></div>`) : ''}${Object.entries(
        feeLabels()
      )
        .map(([key, label]) =>
          o[key + '_fee']
            ? `<div class="sumrow muted"><span>${esc(label)}</span><span>−${money(o[key + '_fee'])}</span></div>`
            : ''
        )
        .join('')}
      <div class="sumrow total"><span>Total</span><span>${money(o.paid_total || o.total)}</span></div></div>
    ${o.payments?.length > 1 || o.paid_so_far ? ui`<div class="existing" style="margin-top:10px"><b>✂ Paid in parts</b>${o.payments.map((p) => `<div style="font-size:13px">${esc(methodIcon(p.method))} <b>${money(p.amount + (p.tip || 0))}</b> <span class="muted">· ${esc(fmtDT(p.paid_at))} · ${esc(p.cashier_name || '')}</span></div>`).join('')}${o.owed ? ui`<div style="margin-top:4px"><b>Still to pay: ${money(o.owed)}</b></div>` : ''}</div>` : ''}`,
    footer: `${o.status !== 'cancelled' && able('cancel_orders') ? ui('<button class="btn danger" id="m-cancel" title="Made by mistake: the stock comes back and the order counts nowhere">❌ Cancel (mistake)</button>') : ''}${o.status !== 'cancelled' && o.payment_status === 'paid' && able('cancel_orders') ? ui('<button class="btn danger" id="m-return" title="The customer gives it back and gets their money: counted as a refund">↩ Return</button>') : ''}${o.status !== 'cancelled' && o.items.length && can(['cashier']) && able('edit_orders') && !o.delivery && !o.zatca ? ui('<button class="btn" id="m-edit" title="Change the items: add, remove, more or fewer">✏️ Edit order</button>') : ''}${o.status !== 'cancelled' && o.items.some((i) => !i.packet) && can(['cashier']) && able('remakes') ? ui('<button class="btn" id="m-remake">🔁 Remake</button>') : ''}<span class="grow"></span>${toPay(o) && can(['cashier']) ? ui('<button class="btn primary" id="m-pay">💳 Take payment</button>') : ''}${o.items.some((i) => !i.packet) ? ui('<button class="btn" id="m-ticket">🖨 Barista ticket</button>') : ''}${o.items.length ? ui('<button class="btn primary" id="m-print">🖨 Receipt</button>') : ''}`,
  });
  if ($('#change-captain', m.el))
    $('#change-captain', m.el).onclick = () =>
      cafeUI.captainEdit(o, () => {
        m.close();
        return orderModal(o.id);
      });
  if (o.items.length) {
    showCafePrinter(m.el, o.id);
    $('#m-print', m.el).onclick = safe(() => printReceipt(o));
    if ($('#m-ticket', m.el)) $('#m-ticket', m.el).onclick = safe(() => printSale(o, 'ticket'));
  }
  if ($('#m-pay', m.el))
    $('#m-pay', m.el).onclick = () => {
      m.close();
      payModal(o.owed || o.total, null, () => state.view?.refresh?.(), o);
    }; // an online order paid at the counter (or the rest of a split bill)
  if ($('#m-remake', m.el))
    $('#m-remake', m.el).onclick = () => {
      m.close();
      remakeModal(o);
    };
  if ($('#m-edit', m.el))
    $('#m-edit', m.el).onclick = safe(async () => {
      m.close();
      await editOrder(o);
    });
  if ($('#m-cancel', m.el))
    $('#m-cancel', m.el).onclick = () => {
      m.close();
      returnModal(o, true);
    };
  if ($('#m-return', m.el))
    $('#m-return', m.el).onclick = () => {
      m.close();
      returnModal(o);
    };
}
