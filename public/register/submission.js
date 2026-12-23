'use strict';

// Coordinate channel-specific submission, retries and successful checkout.
// Keep the same reference until the basket changes or the server accepts the order.
function sendCart(payload) {
  pos.attempt ||= newSaleReference();
  return api('/api/orders', 'POST', { ...payload, client_ref: pos.attempt });
}

function showStockWarnings(order) {
  if (order?.warnings?.length) toast(tr('⚠ Stock alert: ') + order.warnings.join('; '), 'err');
}

function buildStoreOrder(items) {
  if (!counterType()) throw new Error(tr('Choose Dine in or Takeaway'));
  const payload = {
    type: counterType(),
    items,
    note: pos.note,
    discount_type: pos.dtype,
    discount_value: pos.dval,
    ...(pos.phone ? { phone_order_id: pos.phone.id, guest_name: pos.phone.name } : {}),
  };
  if (cafeUI.canAssign()) {
    payload.captain_id = cafeUI.currentCaptain();
    if (!payload.captain_id && cafeUI.on('captain_required')) {
      $('[name=captain]')?.focus();
      throw Error(tr('Choose a captain for this order.'));
    }
  }
  if (cafeUI.direct() || cafeUI.on('offers_on') || cafeUI.on('packaging_on'))
    payload.expected_total = cartTotals().total;

  return payload;
}

async function submitPlatformOrder(items, contact) {
  if (!posPlatform()?.active) throw new Error(tr('Choose an active delivery platform'));
  const paid = await sendCart({
    ...contact,
    type: 'takeaway',
    channel: 'talabat',
    platform_id: pos.platformId,
    channel_ref: pos.ref,
    items,
    note: pos.note,
    pay: { method: pos.tpay === 'cash' ? 'talabat_cash' : 'talabat' },
  });
  posReset();
  pos.channel = 'store';
  drawItems();
  drawCart();
  await loadMenu(true);
  drawItems();
  if (paid.payment_method === 'talabat_cash') kickDrawer(); // the customer paid the rider / us in cash
  receiptModal(paid);
  autoPrint(paid);
  showStockWarnings(paid);
}

async function submitPickupOrder(payload) {
  const o = await sendCart(payload);
  posReset();
  drawCart();
  await loadMenu(true);
  drawItems();
  phoneCheck();
  toast(ui`Online order ${orderNo(o.number)} sent to the barista — the customer pays when they collect it`);
  autoPrintCopy(o, 'ticket');
  showStockWarnings(o);
}

async function submitTableOrder(payload, t) {
  const o = await sendCart({
    ...payload,
    type: 'dine_in',
    table_id: t.id,
    guests: pos.guests || undefined,
    hold: pos.hold || undefined,
  });
  posReset();
  await loadTables();
  drawCart();
  await loadMenu(true);
  drawItems();
  const held = o.prep === 'held';
  toast(
    held
      ? ui`${t.name}: order ${orderNo(o.number)} on hold ⏸ — press 🔥 Send on the table when it is time`
      : ui`${esc(t.name)}: order ${orderNo(o.number)} sent to the barista ✔`
  );
  if (isWaiter()) return go('tables'); // the waiter goes back to the tables for the next one
  if (!held) autoPrintCopy(o, 'ticket');
  showStockWarnings(o);
}

async function finishCounterSale(paid) {
  posReset();
  drawCart();
  await loadMenu(true);
  drawItems();
  showStockWarnings(paid);
}

async function submitCart() {
  if (pos.edit) return saveOrderEdit();
  const items = pos.cart.map(serializePosItem);

  const platform = pos.channel === 'talabat';
  const payload = platform ? {} : buildStoreOrder(items);
  if (state.settings.ask_customer_info === '1' && !items.every((line) => line.staff)) {
    if (cafeUI.direct()) {
      payload.customer_declined = !!pos.delivery?.customer_declined;
    } else {
      const contact = await customerInfo.request(pos.phone);
      if (!contact) return;
      Object.assign(payload, contact);
    }
  }
  if (platform) return submitPlatformOrder(items, payload);
  if (cafeUI.direct()) return cafeUI.submit(payload);
  if (pos.phone) return submitPickupOrder(payload);
  const table = posTable();
  if (table) return submitTableOrder(payload, table);
  if (isWaiter()) throw new Error(tr('Choose the table this order is for'));
  const total = cartTotals().total;
  if (isSupermarket()) payload.expected_total = total;
  payModal(total, payload, finishCounterSale);
}
