'use strict';

// Coordinate submission, retries and successful checkout.
// Keep the same reference until the basket changes or the server accepts the order.
function sendCart(payload) {
  pos.attempt ||= newSaleReference();
  return api('/api/orders', 'POST', { ...payload, client_ref: pos.attempt });
}

function showStockWarnings(order) {
  if (order?.warnings?.length) toast(tr('⚠ Stock alert: ') + order.warnings.join('; '), 'err');
}

function buildStoreOrder(items) {
  if (!counterType()) throw new Error(tr('Choose Room or Quick sale'));
  const payload = {
    type: counterType(),
    items,
    note: pos.note,
    discount_type: pos.dtype,
    discount_value: pos.dval,
    ...(pos.phone ? { phone_order_id: pos.phone.id, guest_name: pos.phone.name } : {}),
  };
  if (settingOn('offers_on')) payload.expected_total = cartTotals().total;
  return payload;
}

async function submitPickupOrder(payload) {
  const o = await sendCart(payload);
  posReset();
  drawCart();
  await loadMenu(true);
  drawItems();
  phoneCheck();
  toast(ui`Online order ${orderNo(o.number)} sent to the buffet — the customer pays when they collect it`);
  autoPrintCopy(o, 'ticket');
  showStockWarnings(o);
}

async function submitTableOrder(payload, t) {
  const phone = pos.phone;
  const o = await sendCart({
    ...payload,
    type: 'dine_in',
    table_id: t.id,
  });
  posReset();
  await loadTables();
  drawCart();
  await loadMenu(true);
  drawItems();
  if (phone) return phoneSent(o, phone);
  toast(
    ui`${esc(t.name)}: order ${orderNo(o.number)} sent to the buffet ✔`
  );
  if (isWaiter()) return go('tables'); // the waiter goes back to the tables for the next one
  autoPrintCopy(o, 'ticket');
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

  const payload = buildStoreOrder(items);
  // drinks for a room belong to whoever is playing there (backend/customers.js): only a quick sale asks
  if (state.settings.ask_customer_info === '1' && !items.every((line) => line.staff) && !(isLounge() && posTable())) {
    const contact = await customerInfo.request(pos.phone);
    if (!contact) return;
    Object.assign(payload, contact);
  }
  const table = posTable();
  if (pos.phone && !table) return submitPickupOrder(payload);
  if (table) return submitTableOrder(payload, table);
  if (isWaiter()) throw new Error(tr('Choose the table this order is for'));
  const total = cartTotals().total;
  payModal(total, payload, finishCounterSale);
}
