'use strict';

// Coordinate the POS view, table selection and product tiles.
// 🎮 table service (Settings → Sales → Tables): pos.table = the table this order is sent to (paid later from the Tables screen), else null
const tablesOn = () => state.settings.tables_on === '1';
const tabsOn = () => state.settings.tabs_on !== '0'; // 🧾 Settings → Sales: may a sale be put on a tab and paid later?
const posTable = () => (pos.table && (state.tables || []).find((t) => t.id === pos.table)) || null;
const tableOptions = () =>
  (state.tables || [])
    .map(
      (t) =>
        `<option value="${t.id}" ${t.id === pos.table ? 'selected' : ''}>${esc(t.name)}${t.open_orders ? ' · ' + tr('open bill') + ' ' + money(t.total) : ''}</option>`
    )
    .join('');
const isLounge = () => state.settings.business_type === 'lounge';
const roomWord = () =>
  isLounge() && !isWaiter()
    ? say('🎮 Put it on a room’s bill (optional)', '🎮 ضيفه على حساب أوضة (اختياري)')
    : tr('🎮 Room');
const noTableName = () => say('No room — pay now', 'من غير أوضة — الدفع دلوقتي');
const noTableOption = () =>
  isWaiter() ? ui('<option value="">Choose a room…</option>') : `<option value="">${noTableName()}</option>`; // a waiter's order always goes to a table
// Quick sale opened from the menu is for someone who is not in a room: a room chosen earlier is let go, and what was rung up for it waits there
function leaveRoom() {
  if (!isLounge() || isWaiter() || !pos.table || pos.edit || pos.phone) return;
  const from = posTable();
  stashDraft();
  if (pos.cart.length && from) toast(ui`${from.name}’s unsent order is kept for ${from.name}`);
  pos.table = null;
  loadDraft('counter');
}
function drawTableOptions() {
  const sel = $('#c-table');
  if (!sel) return;
  sel.innerHTML = noTableOption() + tableOptions();
  drawSum();
} // drawSum: the button, in case the chosen table was removed
async function loadTables() {
  state.tables = tablesOn() ? await api('/api/tables') : [];
  if (pos.table && !posTable()) pos.table = null;
  return state.tables;
}

views.pos = {
  title: tr('Quick sale'),
  icon: '🧾',
  roles: ['cashier', 'waiter'],
  async render(el) {
    const waiter = isWaiter(); // a waiter's tablet: no shift, money or tabs here — the server checks that a shift is open when the order is sent
    const [, cur, accts] = await Promise.all([
      loadMenu(settingOn('offers_on')),
      waiter ? { shift: true } : api('/api/shifts/current'),
      waiter || !tabsOn() ? [] : api('/api/accounts'),
      loadTables(),
    ]);
    state.accounts = accts; // the people who can have a tab (for \
    if (!cur.shift) {
      el.innerHTML = ui`<div class="card" style="max-width:460px;margin:60px auto;text-align:center"><div style="font-size:44px">⏱️</div><h2>No shift is open</h2>
        <p class="muted">Start your shift (count the cash in the drawer) before taking payments.</p><button class="btn primary big" id="go-shift">Start shift</button></div>`;
      $('#go-shift').onclick = () => go('shift');
      return;
    }
    el.innerHTML = ui`<div class="pos"><div class="pos-left">
      <div class="row" style="margin-bottom:10px"><input id="pos-q" placeholder="🔍 Search menu…" value="${esc(pos.q)}" class="grow">${waiter ? '' : ui('<button class="btn" id="pos-find" title="Find an order to edit, cancel, return or remake">✏️ Edit / Cancel / Return / Remake</button>') + (able('open_drawer') ? ui('<button class="btn" id="pos-drawer" title="Open the cash drawer without a sale (recorded)">🗄 Open drawer</button>') : '')}</div>
      <div class="cats" id="pos-cats"></div><div class="items" id="pos-items"></div></div><div class="cart" id="pos-cart"></div></div>`;
    if (!waiter && able('staff_sale')) {
      $('#pos-q').parentElement.insertAdjacentHTML(
        'beforeend',
        `<button class="btn" id="pos-staff" aria-pressed="false" hidden>${tr('👤 Staff sale')}</button>`
      );
      $('#pos-staff').onclick = () => setStaffSale(!pos.staff);
      $('#pos-staff').insertAdjacentHTML(
        'afterend',
        ui`<button class="btn" id="pos-drinks" hidden>Free drinks</button>`
      );
      $('#pos-drinks').onclick = safe(staffDrinks.record);
    }
    let typing;
    $('#pos-q').oninput = (e) => {
      if (!barcodeSalesOn()) {
        pos.q = e.target.value;
        return drawItems();
      }
      clearTimeout(typing);
      typing = setTimeout(() => {
        if (e.target.isConnected && pos.q !== e.target.value) {
          pos.q = e.target.value;
          drawItems();
        }
      }, 120); // the list is not redrawn for every digit of a scan
    };
    // 🛒 a barcode scanner types the code and presses Enter: into the search box, or anywhere on the till (see scanCode)
    $('#pos-q').onkeydown = (e) => {
      const scanned = scanKey(e);
      if (e.key !== 'Enter') return;
      const code = e.target.value.trim();
      if (!code) return;
      e.preventDefault();
      const whole = barcodeMatches(state.menu.items, code).some((i) => i.active);
      if (!whole && looksLikeBarcode(scanned) ? scanCode(scanned) : scanCode(code, true)) clearSearch(); // text left in the box is not part of the scanned code
    };
    if (barcodeSalesOn()) {
      $('#pos-q').placeholder = tr('🔍 Scan a barcode or search…');
      if (!TOUCH()) $('#pos-q').focus();
    }
    if (!waiter) $('#pos-find').onclick = () => findOrderModal();
    // opens the cash drawer through the receipt printer. Only the desktop app can do it; each use is recorded (who, when, which shift) so no-sale openings can be reviewed
    if ($('#pos-drawer'))
      $('#pos-drawer').onclick = safe(async () => {
        if (!able('open_drawer'))
          throw new Error(tr('The owner has not allowed your role to open the drawer without a sale'));
        if (!window.kurDesktop?.openDrawer)
          throw new Error(tr('The cash drawer can only be opened from the crft Play desktop app'));
        const r = await window.kurDesktop.openDrawer(state.settings.printer);
        if (!r || !r.ok)
          throw new Error(
            r?.error ||
              tr(
                'The drawer did not open — check that the receipt printer is on and the drawer cable is plugged into it'
              )
          );
        await api('/api/drawer/open', 'POST');
        toast(tr('🗄 Drawer opened'));
      });
    $('#pos-cats').onclick = (e) => {
      const c = e.target.closest('.cat');
      if (c) {
        pos.cat = c.dataset.id;
        drawCats();
        drawItems();
      }
    };
    $('#pos-items').onclick = (e) => {
      const t = e.target.closest('.tile');
      if (!t) return;
      if (barcodeSalesOn()) clearSearch();
      addToCart(state.menu.items.find((i) => i.id == t.dataset.id));
    };
    clearInterval(this.offerTimer);
    if (settingOn('offers_on'))
      this.offerTimer = setInterval(async () => {
        try {
          const next = await api('/api/menu');
          if (state.view === this && JSON.stringify(next.offers) !== JSON.stringify(state.menu?.offers)) {
            state.menu = next;
            drawItems();
            drawSum();
          }
        } catch {
          /* server also rechecks before accepting payment */
        }
      }, 15000);
    drawCats();
    drawItems();
    drawCart();
  },
  stop() {
    clearInterval(this.offerTimer);
  },
  async refresh(type) {
    if (!$('#pos-cats')) return;
    if (type === 'settings') {
      await Promise.all([loadMenu(true), loadTables()]);
      drawItems();
      drawCart();
      staffButton();
    } else if ((type === 'tables' || type === 'orders') && tablesOn()) {
      await loadTables();
      drawTableOptions();
    } // only the list of tables: the cashier may be typing a note
    if (type === 'menu' || !state.menu) {
      await loadMenu(true);
      drawCats();
      drawItems();
      staffButton();
      if (settingOn('offers_on')) drawSum();
    }
  },
};
function drawCats() {
  const cats = [
    { id: 'all', name: tr('All') },
    ...state.menu.categories.filter((c) => state.menu.items.some((i) => i.category_id === c.id)),
  ];
  $('#pos-cats').innerHTML = cats
    .map(
      (c) =>
        `<div class="cat ${String(c.id) === String(pos.cat) ? 'active' : ''}" data-id="${c.id}">${esc(c.name)}</div>`
    )
    .join('');
}
// an item added while 👤 Staff sale is on has its staff price, if it has one (l.staff on its cart line); what was added before keeps its price
const atStaff = (i, staff = pos.staff) => !!staff && i.staff_price != null;
const priceOf = (i, staff = pos.staff) => (atStaff(i, staff) ? i.staff_price : i.price);
// 👤 Staff sale: shown once an item has a staff price. On for this order only (posReset switches it off), so a customer is never rung up at staff prices by accident
function staffButton() {
  const b = $('#pos-staff');
  if (!b) return;
  $('#pos-drinks').hidden = state.settings.staff_drinks_on === '0' || !state.menu?.staff_drinks;
  b.hidden = !!pos.phone || (!pos.staff && !state.menu?.items.some((i) => i.active && i.staff_price != null));
  if (b.classList.contains('primary') === !!pos.staff) return;
  b.classList.toggle('primary', !!pos.staff);
  b.setAttribute('aria-pressed', !!pos.staff);
  b.textContent = pos.staff ? tr('👤 Staff sale: ON') : tr('👤 Staff sale');
  drawItems();
}
function setStaffSale(on) {
  pos.staff = on;
  pos.attempt = '';
  drawCart();
  if (barcodeSalesOn() && !TOUCH()) $('#pos-q')?.focus();
}
// sizes: a size adds its price step to the item's price (same rule as addItems in server.js)
const sizeOf = (i, name) => (i.sizes || []).find((z) => z.name === name) || null;
const lineUnit = (i, opts, size, staff = pos.staff) => {
  const z = sizeOf(i, size),
    add = i.options.filter((o) => opts.includes(o.name)).reduce((a, o) => a + o.price, 0);
  return Math.max(0, priceOf(i, staff) + (z ? z.price - i.price : 0)) + add;
};
const cartLine = (i, opts, note, qty, size = '', staff = pos.staff) => ({
  key: [i.id, size, opts.join(','), note, ...(atStaff(i, staff) ? ['staff'] : [])].join('|'),
  staff: atStaff(i, staff),
  item_id: i.id,
  name: size ? `${i.name} (${size})` : i.name,
  size,
  options: opts,
  note,
  qty,
  unit: lineUnit(i, opts, size, staff),
});
const tilePrice = (i) => {
  if (!i.sizes?.length) return money(priceOf(i));
  const p = i.sizes.map((z) => Math.max(0, priceOf(i) + z.price - i.price)),
    lo = Math.min(...p),
    hi = Math.max(...p);
  return lo === hi ? money(lo) : `${money(lo)} – ${money(hi)}`;
};
function drawItems() {
  const q = pos.q.trim().toLowerCase();
  const list = state.menu.items.filter(
    (i) =>
      i.active &&
      (pos.cat === 'all' || String(i.category_id) === String(pos.cat)) &&
      (!q || i.name.toLowerCase().includes(q) || (barcodeSalesOn() && barcodeMatches([i], q).length))
  );
  const blocking = state.settings.block_when_out === '1'; // otherwise a short item can still be sold (stock goes negative and management is warned)
  $('#pos-items').innerHTML = list.length
    ? list
        .map(
          (
            i
          ) => `<button class="tile ${i.out_of_stock && (blocking || i.barcode_untracked) ? 'off' : ''}" data-id="${i.id}">
    <div class="n">${esc(i.name)}</div><div><div class="p">${tilePrice(i)}${state.menu.offers?.some((r) => r.items.includes(i.id) && r.types.includes(counterType())) ? '<span class="offer-tag">' + offersUI.title() + '</span>' : ''}</div>${i.barcode_untracked ? ui('<div class="so">Stock not set up</div>') : i.out_of_stock ? (blocking ? ui('<div class="so">SOLD OUT</div>') : ui('<div class="so">⚠ low stock</div>')) : i.sizes?.length ? `<div class="muted" style="font-size:11px">${esc(i.sizes.map((z) => z.name).join(' · '))}</div>` : i.options.length ? `<div class="muted" style="font-size:11px">${i.options.some((o) => o.multi) ? tr('+ choose (mix)') : i.options.some((o) => o.pick) ? tr('+ choose one') : tr('+ options')}</div>` : ''}</div></button>`
        )
        .join('')
    : ui('<div class="empty" style="grid-column:1/-1">Nothing here</div>');
}
const workUnit = () => state.settings.work_display || 'hours';
const workLabel = (unit = workUnit()) => tr({ hours: 'Hours', shifts: 'Shifts', days: 'Days' }[unit]);
const workHeading = () =>
  tr({ hours: 'Hours worked', shifts: 'Shifts worked', days: 'Days worked' }[workUnit()]);
function workTotal(rows, formatHours) {
  const key = { hours: 'minutes', shifts: 'work_shifts', days: 'work_days' }[workUnit()];
  if (rows.some((row) => row[key] == null)) return '—';
  const value = rows.reduce((sum, row) => sum + row[key], 0);
  return key === 'minutes' ? formatHours(value) : value;
}
