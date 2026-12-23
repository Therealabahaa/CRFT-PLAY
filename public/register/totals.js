'use strict';

// Channel offers, order types, total calculations and the charge summary.
// offerNow() is the offer in Settings now; an order being edited keeps its own (pos.offerItems, at pos.dval).
const offerNow = () => parseOffer(posPlatform()?.offer_items, talabatOffer());
// % off one item on the delivery order being rung up / edited (0 = not on offer)
function offerPctFor(itemId) {
  const def = pos.edit ? Number(pos.dval) || 0 : talabatOffer();
  if (!def && !pos.edit) return 0; // offer switched off
  const m = pos.edit ? parseOffer(pos.offerItems, def) : offerNow();
  return m ? m.get(Number(itemId)) || 0 : def;
}
const talabatOffer = () =>
  !posPlatform()?.offer_on ? 0 : Math.min(100, Math.max(0, Number(posPlatform()?.discount) || 0)); // % off while Talabat runs a special offer (switched on in Settings → Sales)
// is this cart line one the Platform offer comes off? (only when the offer is on some items: on every item there is nothing to point out)
function cartOfferMark(l) {
  return offerPctFor(l.item_id);
}
function counterType() {
  if (pos.edit) return pos.type;
  if (cafeUI.direct()) return 'delivery';
  if (posTable()) return 'dine_in';
  if (isSupermarket()) return 'takeaway';
  if (pos.phone) return pos.type;
  if (tablesOn()) return 'takeaway';
  if (pos.type) return pos.type;
  return state.settings.counter_type === 'ask' ? '' : state.settings.counter_type || '';
}
function orderTypeButtons() {
  const delivery = pos.channel === 'talabat';
  if (cafeUI.direct()) return ''; // The locked delivery summary replaces the order type buttons.
  if (pos.phone && pos.type) return kindPill(pos);
  const canDeliver = !pos.phone && planOk('pro') && activePlatforms().length;
  const byTable = (tablesOn() || isSupermarket()) && !pos.phone;
  const ownDelivery = !pos.phone && cafeUI.on('own_delivery_on');
  if (byTable && !ownDelivery && !canDeliver && !delivery) return '';
  const choices = byTable
    ? [['store', tr('🏪 In-store')]]
    : [
        ['dine_in', '🍽 ' + tr('Dine in')],
        ['takeaway', '🥡 ' + tr('Takeaway')],
      ];
  if (ownDelivery) choices.push(['delivery', '🛵 ' + cafeUI.own()]);
  if (canDeliver || delivery)
    choices.push(['talabat', '🛵 ' + tr(ownDelivery ? 'Delivery platforms' : 'Delivery')]);
  return `<div class="seg" id="c-ch" role="group" aria-label="${tr('Order type')}">${choices
    .map(([key, label]) => {
      const selected = key === (delivery ? 'talabat' : byTable ? 'store' : counterType());
      const blocked =
        (pos.cart.length && delivery !== (key === 'talabat')) ||
        (posTable() && ['talabat', 'delivery'].includes(key));
      return `<button data-ch="${key === 'talabat' ? 'talabat' : 'store'}" data-kind="${key}" class="${selected ? 'on' : ''}" aria-pressed="${selected}" ${blocked ? 'disabled' : ''}>${label}</button>`;
    })
    .join('')}</div>`;
}
function cartTotals() {
  const sub = roundMoney(pos.cart.reduce((a, l) => a + l.unit * l.qty, 0)),
    talabat = pos.channel === 'talabat';
  // no manual discounts on platform orders: a new Talabat order gets Talabat's current offer (Settings); an edited one keeps the offer it was made with
  const [dtype, dval] = talabat && !pos.edit ? ['percent', talabatOffer()] : [pos.dtype, pos.dval];
  // a Talabat order: each line at its own offer % (the same % on every line when the offer is on every item)
  let saving = !talabat && isSupermarket() ? basketSavings() : 0;
  const basePrice = sub - saving;
  const discount = talabat
    ? pos.cart.reduce((a, l) => a + (l.unit * l.qty * offerPctFor(l.item_id)) / 100, 0)
    : saving +
      Math.max(0, dtype === 'percent' ? (basePrice * Math.min(dval, 100)) / 100 : Math.min(dval, basePrice));
  const promo = cafeUI.promos(roundMoney(discount));
  saving += promo.saving;
  const disc = Math.max(roundMoney(discount), promo.saving);
  const deliveryFee = cafeUI.direct() ? roundMoney(+pos.delivery?.fee || 0) : 0;
  const rate = pos.edit
    ? Number(pos.edit.serviceRate) || 0
    : !talabat && counterType() === 'dine_in'
      ? Math.min(30, Math.max(0, Number(state.settings.service_charge) || 0))
      : 0;
  const packed = pos.cart.flatMap((l, i) =>
    l.to_go ? [{ ...l, offer_saving: promo.lines[i]?.saving }] : []
  );
  const service = roundMoney((CafePricing.serviceBase(sub, disc, packed, promo.saving) * rate) / 100);
  // 🧾 the tax: an order being changed keeps the % it was made with; prices that include it have it taken out (same as recalc in server.js)
  const own = pos.edit && pos.edit.taxRate != null,
    taxRate = own ? Number(pos.edit.taxRate) || 0 : Number(state.settings.tax_rate) || 0,
    taxIncl = own ? !!pos.edit.taxIncl : state.settings.tax_inclusive === '1',
    base = sub - disc + service + deliveryFee;
  const tax = roundMoney(taxIncl ? (base * taxRate) / (100 + taxRate) : (base * taxRate) / 100);
  return {
    sub,
    disc,
    saving,
    service,
    promo,
    deliveryFee,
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
  const t = cartTotals(),
    tal = pos.channel === 'talabat',
    comm = Number(pos.edit?.commissionRate ?? posPlatform()?.commission) || 0;
  // a cashier is told straight away when the discount is above the limit set in Settings (the server refuses it anyway)
  const capPct = Math.min(100, Math.max(0, Number(state.settings.max_discount ?? 20))),
    capEgp =
      state.settings.max_discount_egp === '' || state.settings.max_discount_egp == null
        ? null
        : Number(state.settings.max_discount_egp);
  const overLimit =
    !hasPerm('discounts') &&
    !tal &&
    t.disc > t.saving &&
    (t.disc - t.saving > ((t.sub - t.saving) * capPct) / 100 + moneyStep() / 2 ||
      (capEgp !== null && Number.isFinite(capEgp) && t.disc - t.saving > capEgp + moneyStep() / 2));
  $$('[data-offer-line]').forEach((node) => {
    const d = t.promo.lines[+node.dataset.offerLine];
    node.textContent = d?.saving ? d.name + ' −' + money(d.saving) : '';
    node.hidden = !d?.saving;
  });
  sum.innerHTML = ui`<div class="sumrow"><span>Subtotal</span><span>${money(t.sub)}</span></div>
      ${t.disc ? `<div class="sumrow"><span>${tal ? ui`🏷 Platform offer${pos.edit || offerNow() ? '' : ` (${talabatOffer()}%)`}` : tr(t.saving ? 'Discount incl. offers' : 'Discount')}</span><span>-${money(t.disc)}</span></div>` : ''}
      ${t.deliveryFee ? `<div class="sumrow"><span>${cafeUI.fee()}</span><span>${money(t.deliveryFee)}</span></div>` : ''}
      ${overLimit ? ui`<div class="sumrow" style="color:var(--bad);font-weight:700;display:block" role="alert">⚠ Over your discount limit (${capPct}%${capEgp !== null && Number.isFinite(capEgp) ? ' / ' + money(capEgp) : ''}) — a manager has to give this discount.</div>` : ''}
      ${t.service ? ui`<div class="sumrow"><span>Service (${t.rate}%)</span><span>${money(t.service)}</span></div>` : ''}
      ${t.tax && !t.taxIncl ? ui`<div class="sumrow"><span>Tax (${t.taxRate}%)</span><span>${money(t.tax)}</span></div>` : ''}
      <div class="sumrow total"><span>Total</span><span>${money(t.total)}</span></div>
      ${t.tax && t.taxIncl ? ui`<div class="sumrow muted"><span>Includes tax (${t.taxRate}%)</span><span>${money(t.tax)}</span></div>` : ''}
      ${
        tal && pos.cart.length
          ? (comm
              ? ui`<div class="sumrow muted"><span>Platform commission (${comm}%)</span><span>-${money((t.total * comm) / 100)}</span></div>`
              : '') +
            (pos.tpay === 'cash' || pos.tpay === 'online' // 'online' = an old Talabat-online order being edited
              ? `<div class="sumrow"><span>${pos.tpay === 'cash' ? tr('Cash into the drawer now') : tr('Received online')}</span><b>${money(t.total)}</b></div>${comm ? ui('<div class="muted" style="font-size:12px">The platform takes its commission out of its next payment to you.</div>') : ''}`
              : ui`<div class="sumrow"><span>Expected from platform</span><b>${money(t.total - roundMoney((t.total * comm) / 100))}</b></div>`)
          : ''
      }`;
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
  if (cafeUI.direct() && !cafeUI.on('own_delivery_on')) {
    btn.disabled = true;
    btn.textContent = cafeUI.t('Delivery is turned off', 'التوصيل متوقف');
    return;
  }
  if (isWaiter() && !posTable() && !pos.edit) {
    btn.disabled = true;
    btn.textContent = tr('Choose a table first');
    return;
  }
  if (!tal && !counterType() && pos.cart.length) {
    btn.disabled = true;
    btn.textContent = tr('Choose Dine in or Takeaway');
    return;
  }
  btn.textContent =
    `${cafeUI.direct() ? (pos.delivery?.method ? cafeUI.t('Record paid delivery', 'تسجيل توصيل مدفوع') : cafeUI.t('Send · collect later', 'إرسال · التحصيل لاحقًا')) : tal ? tr('Record delivery order') : pos.phone ? tr('📤 Send to the barista — pays on pickup') : posTable() ? (pos.hold ? '⏸ ' + tr('Hold for') : '🍽 ' + tr('Send to')) + ' ' + posTable().name + ' ·' : tr('Charge')} ${pos.cart.length ? money(t.total) : ''}`.trim();
}
