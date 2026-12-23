'use strict';

// The sale is already recorded. Closing or skipping never sends a print request.
function receiptChoice({ title, body, order, print, returnTo, onClose }) {
  const manualTicket = order && !isSupermarket() && state.settings.auto_print !== '1';
  const m = modal({
    title,
    body: `${body}
      <div class="receipt-question">
        <strong>${tr('Print a receipt for the customer?')}</strong>
        ${manualTicket ? ui('<button class="btn small" id="pt">🖨 Barista ticket</button>') : ''}
      </div>`,
    footer: ui`<button class="btn" id="no-receipt" data-close>No receipt</button>
      <button class="btn primary" id="pc">Print receipt</button>`,
    returnTo,
    onClose,
  });
  if (order) showCafePrinter(m.el, order.id);
  if (manualTicket) $('#pt', m.el).onclick = safe(() => printSale(order, 'ticket'));
  $('#pc', m.el).onclick = safe(async () => {
    if (print) await print();
    else await printSale(order, 'customer');
    m.close();
  });
  if (!TOUCH()) $('#no-receipt', m.el).focus();
}

// Receipt preview, customer and station print actions.
function receiptModal(o, history = false) {
  const tal = o.channel === 'talabat',
    tab = isTabOrder(o),
    offPay = o.payment_method === 'payroll',
    hasItems = o.items.length > 0;
  const ask = !history && asksForReceipt(o);
  const auto = !ask && !isSupermarket() && state.settings.auto_print === '1' && window.kurDesktop && hasItems;
  const only = tab; // tab orders need only the barista ticket (no customer receipt); Talabat orders print both, like a normal sale
  const summary = {
    title: o.staff_drink
      ? history
        ? tr('Free drinks')
        : tr('Free drinks recorded')
      : tab
        ? tr('Added to a tab')
        : tal
          ? ui`${esc(o.platform_name)} order recorded`
          : tr('Payment complete'),
    body: o.staff_drink
      ? ui`<div style="text-align:center"><h2>${esc(o.guest_name)}</h2>
        <p>${o.items[0].qty} × ${esc(o.items[0].name)}</p>
        <p class="muted">${orderNo(o.number)} · ${tr('Total')} ${money(0)}</p>
        <p class="muted">${fmtDT(o.created_at)} · ${tr('Recorded by')} ${esc(o.staff_name)}</p></div>`
      : tab
        ? `<div style="text-align:center"><div style="font-size:44px">🧾</div><h2>${money(offPay ? o.paid_total : o.total)}</h2>
        <p class="muted">${orderNo(o.number)} · ${offPay ? ui`taken off <b>${esc(o.account_name)}</b>’s pay${o.paid_total < o.total ? ui` (menu price ${money(o.total)}, staff discount)` : ''} — nothing to pay now` : ui`on <b>${esc(o.account_name)}</b>’s tab — to be paid later`}</p>
        ${auto ? ui('<p class="muted">🖨 Barista ticket sent to the printer</p>') : ''}</div>`
        : tal
          ? `<div style="text-align:center"><div style="font-size:44px">🛵</div><h2>${money(o.paid_total)}</h2>
        <p class="muted">${orderNo(o.number)}${o.channel_ref ? ' · ' + esc(o.platform_name) + ' ' + esc(o.channel_ref) : ''} · ${o.payment_method === 'talabat_cash' ? tr('paid in cash — in the drawer') : o.payment_method === 'talabat_online' ? tr('paid online (bank transfer / wallet) — received') : tr('paid through platform — awaiting payout')}</p>
        ${o.commission ? ui`<p>Platform commission <b>${money(o.commission)}</b> · ${o.payment_method === 'talabat_cash' || o.payment_method === 'talabat_online' ? tr('it is taken from its next payment to you') : ui`you receive <b>${money(o.paid_total - o.commission)}</b>`}</p>` : ''}
        ${auto ? ui('<p class="muted">🖨 Sent to the printer: customer receipt + barista ticket</p>') : ''}</div>`
          : `<div style="text-align:center"><div style="font-size:44px">✅</div><h2>${money(o.paid_total)}</h2>
        <p class="muted">${orderNo(o.number)} · ${esc(o.payment_method === 'mixed' || o.payments?.length > 1 ? paymentsText(o.payments) : o.payment_method === 'other' ? transferLabel() : paymentName(o.payment_method))}${o.change_given ? ui` · change <b>${money(o.change_given)}</b>` : ''}</p>
        ${auto ? ui('<p class="muted">🖨 Sent to the printer: customer receipt + barista ticket</p>') : ''}</div>`,
  };
  if (ask)
    return receiptChoice({
      ...summary,
      order: o,
      onClose: () => {
        if (isSupermarket() && $('#pos-q')) marketFocus();
      },
    });
  const m = modal({
    ...summary,
    footer:
      hasItems && isSupermarket()
        ? ui`<button class="btn" id="pc">Customer receipt</button><button class="btn primary" data-close>Done</button>`
        : hasItems
          ? ui`<button class="btn" data-close>Close</button>${tab ? '' : ui('<button class="btn" id="pc">Customer receipt</button>')}<button class="btn ${only ? 'primary' : ''}" id="pt">🖨 Barista ticket</button>${only ? '' : ui('<button class="btn primary" id="pb">🖨 Print both</button>')}`
          : ui('<button class="btn primary" data-close>Done</button>'),
  });
  if (hasItems) showCafePrinter(m.el, o.id);
  const go_ = (which) => safe(() => printSale(o, which));
  if (hasItems) {
    if ($('#pc', m.el)) $('#pc', m.el).onclick = go_('customer');
    if ($('#pt', m.el)) $('#pt', m.el).onclick = go_('ticket');
    if ($('#pb', m.el)) $('#pb', m.el).onclick = go_('both');
  }
}
