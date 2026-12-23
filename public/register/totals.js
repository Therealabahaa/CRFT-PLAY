'use strict';
function counterType() {
  if (pos.edit) return pos.type;
  if (posTable()) return 'dine_in';
  if (pos.phone) return pos.type;
  if (tablesOn()) return 'takeaway';
  if (pos.type) return pos.type;
  return state.settings.counter_type === 'ask' ? '' : state.settings.counter_type || '';
}
function orderTypeButtons() {
  if (pos.phone && pos.type) return kindPill(pos);
  if (tablesOn() && !pos.phone) return '';
  return `<div class="seg" id="c-ch" role="group" aria-label="${tr('Order type')}">${[
    ['dine_in', '🎮 ' + tr('Room')],
    ['takeaway', '🛒 ' + tr('Quick sale')],
  ]
    .map(([key, label]) => {
      const selected = key === counterType();
      return `<button data-kind="${key}" class="${selected ? 'on' : ''}" aria-pressed="${selected}">${label}</button>`;
    })
    .join('')}</div>`;
}
function cartTotals() {
  const sub = roundMoney(pos.cart.reduce((a, l) => a + l.unit * l.qty, 0));
  const discount = Math.max(
    0,
    pos.dtype === 'percent' ? (sub * Math.min(pos.dval, 100)) / 100 : Math.min(pos.dval, sub)
  );
  const promo = offersUI.promos(roundMoney(discount));
  const saving = promo.saving;
  const disc = Math.max(roundMoney(discount), saving);
  const rate = pos.edit
    ? Number(pos.edit.serviceRate) || 0
    : counterType() === 'dine_in'
      ? Math.min(30, Math.max(0, Number(state.settings.service_charge) || 0))
      : 0;
  const service = roundMoney(((sub - disc) * rate) / 100);
  // 🧾 the tax: an order being changed keeps the % it was made with; prices that include it have it taken out (same as recalc in server.js)
  const own = pos.edit && pos.edit.taxRate != null,
    taxRate = own ? Number(pos.edit.taxRate) || 0 : Number(state.settings.tax_rate) || 0,
    taxIncl = own ? !!pos.edit.taxIncl : state.settings.tax_inclusive === '1',
    base = sub - disc + service;
  const tax = roundMoney(taxIncl ? (base * taxRate) / (100 + taxRate) : (base * taxRate) / 100);
  return {
    sub,
    disc,
    saving,
    service,
    promo,
    rate,
    tax,
    taxRate,
    taxIncl,
    total: roundMoney(taxIncl ? base : base + tax),
  };
}
// the totals and the Charge button are updated IN PLACE (never redrawn): typing a discount and tapping Charge straight away must open the
// Charge window on the first tap — redrawing the button as the discount box loses focus would swallow that tap
function drawSum() {
  const sum = $('#c-sum'),
    btn = $('#c-pay');
  if (!sum || !btn) return;
  const t = cartTotals();
  // a cashier is told straight away when the discount is above the limit set in Settings (the server refuses it anyway)
  const capPct = Math.min(100, Math.max(0, Number(state.settings.max_discount ?? 20))),
    capEgp =
      state.settings.max_discount_egp === '' || state.settings.max_discount_egp == null
        ? null
        : Number(state.settings.max_discount_egp);
  const overLimit =
    !hasPerm('discounts') &&
    t.disc > t.saving &&
    (t.disc - t.saving > ((t.sub - t.saving) * capPct) / 100 + moneyStep() / 2 ||
      (capEgp !== null && Number.isFinite(capEgp) && t.disc - t.saving > capEgp + moneyStep() / 2));
  $$('[data-offer-line]').forEach((node) => {
    const d = t.promo.lines[+node.dataset.offerLine];
    node.textContent = d?.saving ? d.name + ' −' + money(d.saving) : '';
    node.hidden = !d?.saving;
  });
  sum.innerHTML = ui`<div class="sumrow"><span>Subtotal</span><span>${money(t.sub)}</span></div>
      ${t.disc ? `<div class="sumrow"><span>${tr(t.saving ? 'Discount incl. offers' : 'Discount')}</span><span>-${money(t.disc)}</span></div>` : ''}
      ${overLimit ? ui`<div class="sumrow" style="color:var(--bad);font-weight:700;display:block" role="alert">⚠ Over your discount limit (${capPct}%${capEgp !== null && Number.isFinite(capEgp) ? ' / ' + money(capEgp) : ''}) — a manager has to give this discount.</div>` : ''}
      ${t.service ? ui`<div class="sumrow"><span>Service (${t.rate}%)</span><span>${money(t.service)}</span></div>` : ''}
      ${t.tax && !t.taxIncl ? ui`<div class="sumrow"><span>Tax (${t.taxRate}%)</span><span>${money(t.tax)}</span></div>` : ''}
      <div class="sumrow total"><span>Total</span><span>${money(t.total)}</span></div>
      ${t.tax && t.taxIncl ? ui`<div class="sumrow muted"><span>Includes tax (${t.taxRate}%)</span><span>${money(t.tax)}</span></div>` : ''}
      `;
  btn.disabled = !pos.cart.length || overLimit;
  if (pos.edit) {
    // editing a sale: what changes for the customer
    const diff = pos.edit.paid ? roundMoney(Math.max(0, t.total - pos.edit.loyalty) - pos.edit.before) : 0;
    if (pos.edit.paid && pos.cart.length)
      sum.insertAdjacentHTML(
        'beforeend',
        `<div class="sumrow" style="font-weight:700;color:${diff < 0 ? 'var(--bad)' : diff > 0 ? 'var(--ok)' : ''}"><span>${diff > 0 ? tr('Collect more') : diff < 0 ? tr('Give back') : tr('Already paid')}</span><span>${diff ? money(Math.abs(diff)) : money(pos.edit.before)}</span></div>`
      );
    btn.textContent = pos.cart.length ? ui`💾 Save changes · ${money(t.total)}` : tr('Add at least one item');
    return;
  }
  if (isWaiter() && !posTable() && !pos.edit) {
    btn.disabled = true;
    btn.textContent = tr('Choose a table first');
    return;
  }
  if (!counterType() && pos.cart.length) {
    btn.disabled = true;
    btn.textContent = tr('Choose Room or Quick sale');
    return;
  }
  btn.textContent =
    `${pos.phone && !posTable() ? tr('📤 Send to the buffet — pays on pickup') : posTable() ? '🎮 ' + tr('Send to') + ' ' + posTable().name + ' ·' : tr('Charge')} ${pos.cart.length ? money(t.total) : ''}`.trim();
}
