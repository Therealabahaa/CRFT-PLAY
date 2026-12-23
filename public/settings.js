'use strict';

// Coordinate settings pages and persist changes through the shared settings request.
const saveSettingsPatch = async (patch) => {
  state.settings = await api('/api/settings', 'PUT', patch);
};

views.settings = {
  title: tr('Settings'),
  icon: '⚙️',
  roles: [],
  perm: 'settings',
  async render(el) {
    const s = (state.settings = (await api('/api/me')).settings),
      desktop = !!window.kurDesktop;
    const activePart = el.dataset.settingsPart;
    el.innerHTML = ui`<div id="cafe-preferences"></div>

      <div class="set-page" data-spage="general" hidden><div class="set-grid">
      <div class="card"><h3 style="margin-bottom:10px">🏪 Business</h3>
        <div class="field"><label>Café name</label><input name="cafe_name" maxlength="60" value="${esc(s.cafe_name ?? '')}"></div>
        <div class="field"><label for="cafe-language">Language / اللغة</label><select id="cafe-language" name="language"><option value="en" lang="en" ${s.language === 'en' ? 'selected' : ''}>English</option><option value="ar" lang="ar" ${s.language === 'ar' ? 'selected' : ''}>العربية</option></select></div>
        <div class="field"><label for="sales-currency">Café currency</label><select id="sales-currency" name="currency" ${s.currency_locked ? 'disabled' : ''}>${currencyOptions()}</select>
        <small class="muted">${s.currency_locked ? tr('Your prices and financial records use ') + currency() + '.' : tr('Choose before adding prices or financial records.')}</small></div></div>
      <div class="card" id="startup-card" hidden></div>
      <div class="card set-col2" id="shop-card">${shopTypeCard(s)}</div>
      </div></div>

      ${roomSetup.page()}
      <div class="set-page" data-spage="sales" hidden><div class="set-grid">
      <div class="card" id="svc-card"><h3 style="margin-bottom:10px">🍽 Service</h3>
        <div class="field" style="margin-bottom:6px"><label>How are customers served?</label>
          <label class="check" style="margin-bottom:4px"><input type="radio" name="service" value="self" ${s.tables_on === '1' ? '' : 'checked'}> <span><b>Self service</b> — customers order and pay at the counter</span></label>
          <label class="check"><input type="radio" name="service" value="tables" ${s.tables_on === '1' ? 'checked' : ''}> <span><b>We serve customers at their tables</b></span></label></div>
        <div id="svc-tables" ${s.tables_on === '1' ? '' : 'hidden'}>
          <p style="margin:0 0 8px">Choose a table for dine-in. Without a table, the order is takeaway and paid immediately.</p>
          <p class="muted" style="font-size:13px;margin:0 0 10px">An order is sent to a table and goes to the barista straight away; the table pays when it asks for the bill, from the <b>🍽 Tables</b> screen (print the bill, pay all or part, put it on a tab, move to another table).</p>
          <label class="check" style="margin-bottom:6px"><input type="checkbox" name="waiters_on" ${s.waiters_on === '1' ? 'checked' : ''}> <span><b>Waiters take the orders on tablets</b></span></label>
          <p class="muted" style="font-size:13px;margin:0 0 10px">Give each waiter (or each tablet) an account in <b>Staff</b> with the role <b>Waiter</b>. On the tablet they sign in, choose the table and send the order — that is all they can do: the barista ticket prints, the cashier sees it on the Tables screen and takes the payment. Every order shows who took it, in Sales, on the ticket, in the shift report and in Reports.</p>
          <div id="waiter-count"></div>
          <button class="btn" id="tables-setup">⚙️ Set up tables</button></div>
          <div class="field" id="svc-counter" style="margin-top:12px" ${s.tables_on === '1' ? 'hidden' : ''}><label for="counter-type">Counter orders</label>
            <select id="counter-type" name="counter_type">${[
              ['ask', 'Ask every time'],
              ['takeaway', 'Default to Takeaway'],
              ['dine_in', 'Default to Dine in'],
            ]
              .map(
                ([key, label]) =>
                  `<option value="${key}" ${s.counter_type === key ? 'selected' : ''}>${tr(label)}</option>`
              )
              .join('')}</select>
            <small class="muted">Cashiers can change the order type before payment. Waiter and table orders are always dine-in.</small></div>
          <div class="field" style="max-width:300px;margin-top:6px"><label for="service-rate">Dine-in service charge</label><div class="row"><input id="service-rate" name="service_charge" type="number" min="0" max="30" step="0.5" value="${esc(s.service_charge ?? '0')}"><span>%</span></div>
            <small class="muted">Applies to dine-in orders at the counter and at tables. Takeaway and delivery have no service charge. Existing orders keep their original rate.</small></div>
</div>
      ${
        planOk('pro')
          ? ui`<div class="card" id="customer-settings">
        <h3>Customers</h3>
        <label class="check"><input type="checkbox" name="ask_customer_info" ${s.ask_customer_info === '1' ? 'checked' : ''}>
          <span>Ask for customer name and phone at the POS</span></label>
        <p class="muted">Match repeat orders by phone number. Customers can decline and still place an order.</p>
        ${hasPerm('reports') ? ui('<button class="btn small" id="open-customers">View customers</button>') : ''}
      </div>`
          : ''
      }
      <div class="card"><h3 style="margin-bottom:10px">🧾 ${tr('Tabs')}</h3>
        <label class="check" style="margin-bottom:6px"><input type="checkbox" name="tabs_on" ${s.tabs_on === '0' ? '' : 'checked'}> <span>${tr('Allow tabs (take now, pay later)')}</span></label>
        <p class="muted" style="font-size:13px;margin:0">${tr('When off, every sale is paid at once: “Pay later” and the Tabs screen are hidden. Tabs that still owe money stay until they are paid.')}</p></div>
      </div></div>

      <div class="set-page" data-spage="staff" hidden><div class="set-grid">
      <div class="card set-col2">
        <h3>${tr('Attendance & payroll')}</h3>
        <div class="field"><label for="work-display">${tr('Show work totals in')}</label>
          <select id="work-display" name="work_display">${['hours', 'shifts', 'days']
            .map(
              (unit) =>
                `<option value="${unit}" ${s.work_display === unit ? 'selected' : ''}>${workLabel(unit)}</option>`
            )
            .join('')}</select>
          <small class="muted">${tr('Each clock-in with time worked counts as a shift. A day counts once per employee, based on the start date. Pay stays the same.')}</small>
        </div>
      </div>
      <div class="card"><h3 style="margin-bottom:10px">⏱ Shifts</h3>
        <div class="field" style="margin-bottom:6px"><label>How are shifts named?</label>
          <label class="check" style="margin-bottom:4px"><input type="radio" name="shift_naming" value="cashier" ${s.shift_naming === 'period' ? '' : 'checked'}> <span>By the cashier’s name</span></label>
          <label class="check"><input type="radio" name="shift_naming" value="period" ${s.shift_naming === 'period' ? 'checked' : ''}> <span>By shift names and times (e.g. Morning, Evening, Night)</span></label></div>
        <div id="shift-times" ${s.shift_naming === 'period' ? '' : 'hidden'}><div id="shift-rows"></div>
          <div class="row wrap" style="gap:8px;margin-top:6px"><button type="button" class="btn small" id="shift-add">➕ Add a shift</button><button type="button" class="btn small primary" id="shift-save">Save shifts</button></div></div>
        <div class="field" style="margin:12px 0 0"><label>Order numbers start again from 1</label>
          <label class="check" style="margin-bottom:4px"><input type="radio" name="number_reset" value="day" ${s.number_reset === 'shifts' ? '' : 'checked'}> <span>Every night at 12 midnight</span></label>
          <label class="check"><input type="radio" name="number_reset" value="shifts" ${s.number_reset === 'shifts' ? 'checked' : ''}> <span>When all the shifts are over</span></label>
          <small class="muted" id="num-hint" style="display:block;margin-top:4px"></small></div>
        <p class="muted" style="font-size:13px;margin:6px 0 0">Everyone who signs in works on the open shift. Each sale stays under the name of who made it.</p></div>
      <div class="card"><h3 style="margin-bottom:10px">☕ ${tr('Free drinks')}</h3>
        <label class="check" style="margin-bottom:6px"><input type="checkbox" name="staff_drinks_on" ${s.staff_drinks_on === '0' ? '' : 'checked'}> <span>Allow free drinks for staff</span></label>
        <p class="muted" style="font-size:13px;margin:0">Set allowances in Staff. Turning this off hides free drinks and keeps allowances and history.</p>
        <p class="muted" style="font-size:13px;margin:6px 0 0">Uses tracked stock and your receipt printer settings. Turn on Important alerts in Telegram to notify the owner.</p></div>
      </div></div>

      <div class="set-page" data-spage="stock" hidden><div class="set-grid">
      <div class="card" id="inventory-settings"><h3 style="margin-bottom:10px">📦 Inventory</h3>
        <label class="check" style="margin-bottom:6px"><input type="checkbox" name="block_when_out" ${s.block_when_out === '1' ? 'checked' : ''}> Refuse sales when product or ingredient stock runs out</label>
        <p class="muted" style="font-size:13px;margin:0">When off, sales can take stock below zero. Barcode products still need stock tracking.</p></div>
      <div class="card set-col2"><h3 style="margin-bottom:10px">⚖️ Selling by weight</h3>
        <label class="check" style="margin-bottom:6px"><input type="checkbox" name="weight_sales" ${s.weight_sales === '1' ? 'checked' : ''}> <span>Sell some items by weight (coffee beans, nuts…)</span></label>
        <p class="muted" style="font-size:13px;margin:0">Then in Menu, open the item and tick “Sold by weight”. Its price is for 1 kg; the cashier types the grams.</p></div>
      </div></div>
      ${planOk('pro') ? '<div class="set-page" data-spage="expenses" hidden><div class="set-grid"><section class="card" id="expense-settings"></section></div></div>' : ''}

      ${
        !isSupermarket() || (planOk('pro') && hasPerm('talabat'))
          ? ui`<div class="set-page" data-spage="delivery" hidden><div class="set-grid">
      ${
        isSupermarket()
          ? ''
          : `<section class="card" id="delivery-settings"></section>
        <section class="card" id="delivery-areas"></section>
        <section class="card"><div class="row spread wrap"><h3>${tr('Payment methods')}</h3>
        <button class="btn small" type="button" data-setting-link="tax">${tr('Manage payment methods')}</button></div>
        <p class="muted" id="delivery-payments"></p></section>`
      }
      ${
        planOk('pro') && hasPerm('talabat')
          ? ui`<div class="card"><h3>Delivery platforms</h3>
        ${platforms()
          .map(
            (p) =>
              ui`<div class="row spread"><span>${esc(p.name)} · ${p.active ? p.commission + tr('% commission') : tr('Inactive')}</span><button class="btn small" data-edit-platform="${p.id}">Edit</button></div>`
          )
          .join('')}
        <button class="btn" id="add-platform">Add platform</button></div>`
          : ''
      }
      </div></div>`
          : ''
      }

      <div class="set-page" data-spage="tax" hidden><div class="set-grid" id="tax-card">
      <div class="card"><div class="pm-editor"></div></div>
      <div class="card"><h3 style="margin-bottom:10px">🧾 Discounts</h3>
        <div class="field" style="max-width:280px"><label>Biggest discount a cashier can give</label><div class="row"><input name="max_discount" type="number" min="0" max="100" step="1" value="${esc(s.max_discount ?? '20')}"><span>%</span></div></div>
        <div class="field" style="max-width:280px"><label>${tr('Maximum discount per order')} (${currency()})</label><div class="row"><input name="max_discount_egp" type="number" min="0" step="${moneyStep()}" placeholder="no limit" value="${esc(s.max_discount_egp ?? '')}"><span>${currency()}</span></div></div>
        <p class="muted" style="font-size:13px;margin:0">A discount over either limit has to be rung up by a manager (managers have no limit). Leave the amount box empty for no money limit.</p></div>
      <div class="card set-col2"><h3 style="margin-bottom:10px">🧾 Tax (VAT)</h3>
        <div class="field"><label>Tax</label><div class="row"><input name="tax_rate" type="number" min="0" max="100" step="0.01" value="${esc(s.tax_rate ?? '0')}"><span>%</span></div></div>
        <label class="check" style="margin-bottom:6px"><input type="checkbox" name="tax_inclusive" ${s.tax_inclusive === '1' ? 'checked' : ''}> <span>Menu prices already include the tax</span></label>
        <p class="muted" style="font-size:13px;margin:0">0 = no tax. Reports show sales without the tax.</p></div>
      <div class="card"><h3 style="margin-bottom:10px">🧾 E-invoice</h3>
        <label class="check" style="margin-bottom:6px"><input type="checkbox" name="zatca_on" ${s.zatca_on === '1' ? 'checked' : ''}> <span>Print every receipt as a simplified tax invoice</span></label>
        <div id="zatca-box" ${s.zatca_on === '1' ? '' : 'hidden'}>
          <div class="field"><label>VAT number</label><input name="vat_number" maxlength="15" inputmode="numeric" placeholder="3xxxxxxxxxxxxx3" value="${esc(s.vat_number || '')}"></div>
          <div class="field"><label>Registered business name</label><input name="seller_name" maxlength="80" placeholder="${esc(s.cafe_name || '')}" value="${esc(s.seller_name || '')}"></div>
          <div class="field"><label>Commercial registration (optional)</label><input name="cr_number" maxlength="15" inputmode="numeric" value="${esc(s.cr_number || '')}"></div></div>
        <p class="muted" style="font-size:13px;margin:0">The receipt shows the VAT number, an invoice number, the VAT and a QR code the tax authority’s app can scan. In Saudi Arabia: 15% VAT, included in the prices.</p></div>
      </div></div>

      <div class="set-page" data-spage="receipts" hidden><div class="set-grid">
      <div class="card"><h3>Receipt design</h3>
        <div class="field"><label>Message at the bottom of the customer's receipt</label><textarea name="receipt_footer" rows="2" maxlength="200" placeholder="e.g. Thank you for visiting!">${esc(s.receipt_footer ?? '')}</textarea><small class="muted">Up to two lines, e.g. thanks, opening hours or Instagram. Leave empty for no message.</small></div>
        <div class="field"><label>Logo on receipts</label>
          <div class="row wrap" style="align-items:center;gap:12px">
            <img id="logo-prev" alt="Receipt logo" style="max-width:220px;max-height:110px;padding:8px;background:#fff;border-radius:6px" ${s.receipt_logo ? `src="${s.receipt_logo}"` : 'hidden'}>
            <span id="logo-none" class="muted" ${s.receipt_logo ? 'hidden' : ''}>No logo — slips start with the café name.</span>
            <label class="btn small">Choose picture…<input type="file" id="logo-file" accept="image/*" hidden></label>
            <button class="btn small" id="logo-rm" ${s.receipt_logo ? '' : 'hidden'}>Remove</button>
          </div>
          <small class="muted">Shown here in black and white, exactly as the receipt printer prints it. Saved straight away.</small></div>
        <div class="field"><label>QR code or picture at the bottom of the receipt</label>
          <div class="row wrap" style="align-items:center;gap:12px">
            <img id="bottom-prev" alt="Picture at the bottom of the receipt" style="max-width:160px;max-height:160px;padding:8px;background:#fff;border-radius:6px" ${s.receipt_bottom_image ? `src="${s.receipt_bottom_image}"` : 'hidden'}>
            <span id="bottom-none" class="muted" ${s.receipt_bottom_image ? 'hidden' : ''}>Nothing at the bottom yet.</span>
            <label class="btn small">Choose picture…<input type="file" id="bottom-file" accept="image/*" hidden></label>
            <button class="btn small" id="bottom-rm" ${s.receipt_bottom_image ? '' : 'hidden'}>Remove</button>
          </div>
          <input name="receipt_bottom_qr" maxlength="400" dir="ltr" style="margin-top:8px" placeholder="…or paste a link to make a QR code, e.g. your Instagram or Google reviews" value="${esc(s.receipt_bottom_qr || '')}">
          <small class="muted">Choose a picture (a QR code you already have works too), or paste a link and the QR code is made for you. Printed under the message at the bottom of every customer receipt.</small></div>
        <div class="field"><label>Message with the picture</label><input name="receipt_bottom_text" maxlength="100" placeholder="e.g. Scan to follow us on Instagram" value="${esc(s.receipt_bottom_text || '')}"><small class="muted">Printed just above the picture. Leave empty for none.</small></div></div>
      <div class="card" id="stations-card"></div>
      <div class="card set-col2"><h3 style="margin-bottom:10px">🖨 Receipt printer</h3>
        <div id="receipt-preferences">
          <label class="check"><input type="checkbox" name="auto_print" ${s.auto_print === '1' ? 'checked' : ''}> Print automatically after every sale</label>
          <label class="check"><input type="checkbox" name="ask_receipt" aria-describedby="ask-receipt-help" ${s.ask_receipt === '1' ? 'checked' : ''}> Ask before printing a customer receipt</label>
          <p class="muted" id="ask-receipt-help">At checkout, choose Print receipt or No receipt. This overrides automatic printing for the customer copy only.</p>
        </div>
        ${
          desktop
            ? ui`<label class="check" style="margin-bottom:6px"><input type="checkbox" name="open_drawer_on_cash" ${s.open_drawer_on_cash !== '0' ? 'checked' : ''}> Open the cash drawer by itself when a payment is taken in cash</label>
        <p class="muted" style="font-size:13px;margin:0 0 12px">The drawer must be plugged into the receipt printer chosen below. The <b>🗄 Open drawer</b> button in the POS opens it without a sale (and is recorded).</p>
        <div class="grid2"><div class="field"><label>Printer</label><select name="printer"><option value="">Loading printers…</option></select></div>
          <div class="field"><label>Paper roll width</label><select name="paper"><option value="80" ${s.paper !== '58' ? 'selected' : ''}>80 mm (standard)</option><option value="58" ${s.paper === '58' ? 'selected' : ''}>58 mm (small)</option></select></div></div>
          <div class="field"><label>Barista ticket printer</label><select name="ticket_printer"><option value="">Same as the receipt printer</option></select>
            <small class="muted">Choose a second printer (e.g. at the bar) to print barista tickets there; customer receipts stay on the printer above.</small></div>
          <div class="field"><label>How to print</label><select name="print_mode"><option value="direct" ${s.print_mode !== 'driver' ? 'selected' : ''}>Straight to the receipt printer (recommended)</option><option value="driver" ${s.print_mode === 'driver' ? 'selected' : ''}>Through the Windows printer driver</option></select>
            <small class="muted">If slips come out as Chinese letters or strange symbols, use "Straight to the receipt printer". Use the Windows driver only for a printer that is not a receipt printer.</small></div>
          <button class="btn" id="test-print">Print a test (receipt + ticket)</button>`
            : ui(
                '<p class="muted" style="margin:0">Choosing a printer is available in the crft Play desktop app.</p>'
              )
        }</div>
      </div></div>

      <div class="set-page" data-spage="online" hidden><div class="set-grid">
      <div class="card set-wide" id="online-card"><h3 style="margin-bottom:10px">🌐 Online menu</h3><div class="muted">Loading…</div></div>
      </div></div>

      <div class="set-page" data-spage="alerts" hidden><div class="set-grid">
      <div class="card set-wide" id="wa-card"><h3 style="margin-bottom:10px">✈️ Telegram — alerts and the owners' bot</h3><div class="muted">Loading…</div></div>
        ${planOk('max') ? ui`<div class="card set-wide"><div class="field"><label for="waste-alert-min">Telegram waste alert from (${currency()})</label><input id="waste-alert-min" type="number" min="0" step="${moneyStep()}" value="${esc(s.waste_alert_min)}"><small class="muted">Applies when important alerts are on. Enter 0 for every loss.</small></div></div>` : ''}
      <div class="card set-wide" id="tg-log"><h3 style="margin-bottom:10px">📝 Changes made from Telegram</h3><div class="muted">Loading…</div></div>
      </div></div>

      <div class="set-page" data-spage="devices" hidden><div class="set-grid">
      <div class="card"><div id="network-card"></div><div id="devices-card"><h3>🔗 Linked devices</h3></div></div>
      </div></div>
      <div class="set-page" data-spage="data" hidden><div class="set-grid">
      <div class="card set-col2"><h3 style="margin-bottom:10px">💾 Data &amp; backup</h3><div id="bk" class="muted" style="margin-bottom:10px">Checking…</div>
        <div class="row wrap"><button class="btn" id="bk-now">Back up now</button>${desktop ? ui('<button class="btn" id="bk-open">Open backup folder</button><button class="btn" id="bk-import">📂 Open a data file…</button>') : ''}</div>
        <div id="bk-copy" class="existing" style="margin-top:14px"></div>
        ${desktop ? '<div id="prot" class="existing" style="margin-top:14px"></div>' : ''}
        <p class="muted" style="font-size:13px;margin:12px 0 0">Your data is backed up automatically every hour and each time crft Play closes (the last 30 days are kept). To use data from another PC or go back to a backup, press “📂 Open a data file…” and choose the file. By hand: close crft Play, <b>delete</b> the files <b>play.db-wal</b> and <b>play.db-shm</b> in the data folder (if they are there), then copy the backup file into the data folder and rename it <b>play.db</b>.</p></div>
      </div></div>
      ${
        isOwner()
          ? ui`<div class="set-page" data-spage="account" hidden><div class="set-grid"><div class="card set-wide" id="crft-account"></div></div></div>
      <div class="set-page" data-spage="owner" hidden><div class="set-grid">
      <div class="card set-wide" id="tab-prices"></div>
      <div class="card set-wide" style="border:2px solid var(--accent, #ff5a1f)" id="own-card"><h3>👑 Owner — what managers can do</h3><div class="muted">Loading…</div></div>
      </div></div>`
          : ''
      }`;
    // Keep all existing controls mounted so their save handlers and permission checks stay in place.
    const save = saveSettingsPatch;
    cafeUI.settings(el, save);
    ExpenseUI.settings(el);
    cafeSettingsHome(el, activePart);
    roomSetup.bindPage(el, save);
    if (state.settings.business_type === 'lounge') {
      $('[name=service]', el).closest('.field').hidden = true; // a lounge always has its rooms
      $('#tables-setup', el).hidden = true; // Settings → Rooms & time
    }
    if (isSupermarket()) {
      const card = $('#shop-card', el);
      card.insertAdjacentHTML(
        'beforeend',
        mkInput(
          mt('Scale prefix (optional, two digits)', 'بادئة الميزان (اختياري، رقمين)'),
          'scale_prefix',
          'text',
          s.scale_prefix || '',
          'maxlength="2" inputmode="numeric"'
        ) +
          '<small class="muted">' +
          mt(
            'EAN-13 · prefix + 5 product digits + 5 grams digits + check digit',
            'EAN-13 · البادئة + ٥ أرقام للمنتج + ٥ للوزن بالجرام + رقم التحقق'
          ) +
          '</small>'
      );
      $('[name=scale_prefix]', card).onchange = safe(async (e) => {
        try {
          await save({ scale_prefix: e.target.value });
          toast(tr('Saved'));
        } finally {
          e.target.value = state.settings.scale_prefix || '';
        }
      });
    }
    // a supermarket always sells at the till; with a café corner it can serve tables too
    const marketService = () => {
      if (!isSupermarket()) return;
      const on = state.settings.tables_on === '1';
      $('#svc-counter', el).hidden = true;
      $('#service-rate', el).closest('.field').hidden = !on;
      const ticket = el.querySelector('[name=ticket_printer]')?.closest('.field');
      if (ticket) ticket.hidden = !on;
    };
    $$('[name=service]', el).forEach(
      (r) =>
        (r.onchange = safe(async (e) => {
          const on = e.target.value === 'tables';
          try {
            await save(on ? { tables_on: '1' } : { tables_on: '0', waiters_on: '0' });
          } finally {
            $$('[name=service]', el).forEach((x) => {
              x.checked = (x.value === 'tables') === (state.settings.tables_on === '1');
            });
          }
          drawNav();
          $('#svc-counter', el).hidden = on;
          marketService();
          $('#svc-tables', el).hidden = !on;
          el.querySelector('[name=waiters_on]').checked = state.settings.waiters_on === '1';
          waiterCount($('#waiter-count', el));
          toast(
            on
              ? tr('Table service is on — set up your tables, then choose one in the POS')
              : tr('Self service — every order is paid at the counter')
          );
          if (on && !(await api('/api/tables')).length) tablesSetupModal();
        }))
    );
    el.querySelector('[name=waiters_on]').onchange = safe(async (e) => {
      await save({ waiters_on: e.target.checked ? '1' : '0' });
      waiterCount($('#waiter-count', el));
      toast(
        e.target.checked
          ? tr('Waiters can sign in on their tablets now')
          : tr('Waiters can no longer sign in')
      );
    });
    waiterCount($('#waiter-count', el));
    $('#tables-setup', el).onclick = () => tablesSetupModal();
    $('#counter-type', el).onchange = safe(async (e) => {
      try {
        await save({ counter_type: e.target.value });
        toast(tr('Saved'));
      } finally {
        e.target.value = state.settings.counter_type;
      }
    });
    el.querySelector('[name=service_charge]').onchange = safe(async (e) => {
      await save({ service_charge: e.target.value || '0' });
      e.target.value = state.settings.service_charge;
      toast(
        Number(state.settings.service_charge)
          ? ui`A ${state.settings.service_charge}% service charge is added to dine-in orders`
          : tr('No service charge')
      );
    });
    $('#work-display', el).onchange = safe(async (e) => {
      try {
        await save({ work_display: e.target.value });
        toast(tr('Saved'));
      } finally {
        e.target.value = state.settings.work_display;
      }
    });
    $$('[name=business_type]', el).forEach(
      (r) =>
        (r.onchange = safe(async (e) => {
          try {
            await save({ business_type: e.target.value });
            drawNav();
            toast(tr('Saved'));
          } finally {
            await views.settings.render(el);
          }
        }))
    );
    $$('[name=barcode_sales]', el).forEach(
      (box) =>
        (box.onchange = safe(async () => {
          try {
            await save({ barcode_sales: box.checked ? '1' : '0' });
            toast(tr('Saved'));
          } finally {
            box.checked = barcodeSalesOn();
          }
        }))
    );
    if (isSupermarket()) {
      marketService();
      $('#stations-card', el).hidden = true;
    } else stationsCard($('#stations-card', el));
    el.querySelector('[name=block_when_out]').onchange = safe(async (e) => {
      await save({ block_when_out: e.target.checked ? '1' : '0' });
      toast(
        e.target.checked
          ? tr('Sales will be refused when stock runs out')
          : tr('Sales can take stock below zero')
      );
    });
    for (const input of $$('#receipt-preferences input', el))
      input.onchange = safe(async () => {
        const options = $('#receipt-preferences', el);
        for (const control of $$('input', options)) control.disabled = true;
        try {
          await save({ [input.name]: input.checked ? '1' : '0' });
          toast(tr('Saved'));
        } finally {
          for (const control of $$('input', options)) {
            control.checked = state.settings[control.name] === '1';
            control.disabled = false;
          }
        }
      });
    if (desktop)
      el.querySelector('[name=open_drawer_on_cash]').onchange = safe(async (e) => {
        await save({ open_drawer_on_cash: e.target.checked ? '1' : '0' });
        toast(
          e.target.checked
            ? tr('The drawer will open on cash payments')
            : tr('The drawer will only open with the button')
        );
      });
    el.querySelector('[name=receipt_footer]').onchange = safe(async (e) => {
      await save({ receipt_footer: e.target.value });
      toast(tr('Receipt message saved'));
    });
    el.querySelector('[name=cafe_name]').onchange = safe(async (e) => {
      await save({ cafe_name: e.target.value });
      e.target.value = state.settings.cafe_name;
      toast(tr('Café name saved'));
    });
    const showLogo = (src) => {
      const p = $('#logo-prev', el);
      p.hidden = !src;
      if (src) p.src = src;
      $('#logo-none', el).hidden = !!src;
      $('#logo-rm', el).hidden = !src;
    };
    $('#logo-file', el).onchange = safe(async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      await save({ receipt_logo: await printableLogo(file) });
      showLogo(state.settings.receipt_logo);
      toast(tr('Logo saved — it prints on every slip'));
    });
    $('#logo-rm', el).onclick = safe(async () => {
      await save({ receipt_logo: '' });
      showLogo('');
      toast(tr('Logo removed'));
    });
    // the QR code or picture at the bottom of the receipt: a chosen picture, or a QR code the server makes from a link
    const showBottom = () => {
      const src = state.settings.receipt_bottom_image || '',
        p = $('#bottom-prev', el);
      p.hidden = !src;
      if (src) p.src = src;
      $('#bottom-none', el).hidden = !!src;
      $('#bottom-rm', el).hidden = !src;
      el.querySelector('[name=receipt_bottom_qr]').value = state.settings.receipt_bottom_qr || '';
    };
    $('#bottom-file', el).onchange = safe(async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      await save({ receipt_bottom_image: await printableLogo(file, 384) });
      showBottom();
      toast(tr('Picture saved — it prints at the bottom of every receipt'));
    });
    $('#bottom-rm', el).onclick = safe(async () => {
      await save({ receipt_bottom_image: '' });
      showBottom();
      toast(tr('Picture removed'));
    });
    el.querySelector('[name=receipt_bottom_qr]').onchange = safe(async (e) => {
      await save({ receipt_bottom_qr: e.target.value });
      showBottom();
      toast(
        tr(
          state.settings.receipt_bottom_qr
            ? 'QR code made — it prints at the bottom of every receipt'
            : 'Picture removed'
        )
      );
    });
    el.querySelector('[name=receipt_bottom_text]').onchange = safe(async (e) => {
      await save({ receipt_bottom_text: e.target.value });
      e.target.value = state.settings.receipt_bottom_text || '';
      toast(tr('Message saved'));
    });
    el.querySelector('[name=max_discount_egp]').onchange = safe(async (e) => {
      const v = e.target.value.trim(),
        n = Number(v);
      if (v !== '' && !(n >= 0)) {
        e.target.value = state.settings.max_discount_egp ?? '';
        throw new Error(tr('Enter an amount, or leave it empty'));
      }
      await save({ max_discount_egp: v === '' ? '' : String(n) });
      toast(
        v === ''
          ? tr('No amount limit on discounts')
          : ui`Cashiers can give at most ${money(n)} off one order`
      );
    });
    const collect = $('[name=ask_customer_info]', el);
    if (collect)
      collect.onchange = safe(async () => {
        collect.disabled = true;
        try {
          await save({ ask_customer_info: collect.checked ? '1' : '0' });
          drawNav();
          toast(tr('Saved'));
        } finally {
          collect.checked = state.settings.ask_customer_info === '1';
          collect.disabled = false;
        }
      });
    if ($('#open-customers', el)) $('#open-customers', el).onclick = () => go('customers');
    el.querySelector('[name=tabs_on]').onchange = safe(async (e) => {
      try {
        await save({ tabs_on: e.target.checked ? '1' : '0' });
        toast(tabsOn() ? tr('Tabs are on') : tr('Tabs are off'));
      } finally {
        e.target.checked = tabsOn();
        drawNav();
      }
    });
    el.querySelector('[name=staff_drinks_on]').onchange = safe(async (e) => {
      try {
        await save({ staff_drinks_on: e.target.checked ? '1' : '0' });
        state.menu = null;
        toast(tr(state.settings.staff_drinks_on === '1' ? 'Free drinks are on' : 'Free drinks are off'));
      } finally {
        e.target.checked = state.settings.staff_drinks_on === '1';
      }
    });
    el.querySelector('[name=weight_sales]').onchange = safe(async (e) => {
      await save({ weight_sales: e.target.checked ? '1' : '0' });
      toast(
        e.target.checked
          ? tr('Now tick “Sold by weight” on the items in Menu')
          : tr('Items are sold by the piece')
      );
    });
    paymentEditor($('.pm-editor', el), save);
    $$('[name=shift_naming]', el).forEach(
      (r) =>
        (r.onchange = safe(async (e) => {
          await save({ shift_naming: e.target.value });
          $('#shift-times', el).hidden = e.target.value !== 'period';
          toast(
            e.target.value === 'period'
              ? tr('New shifts are named by their time — set the names and times below')
              : tr('New shifts are named after the cashier')
          );
        }))
    );
    // ⏱ the named shifts: as many as the place works (a name, and from when to when — a shift may run past midnight)
    const shiftRows = $('#shift-rows', el);
    const drawShifts = (list) => {
      shiftRows.innerHTML = list
        .map(
          (x, i) => ui`<div class="existing" style="margin-bottom:6px;padding:8px 10px" data-row="${i}">
        <div class="row" style="gap:6px;align-items:center"><input name="sh_name" maxlength="30" value="${esc(x.name)}" placeholder="Shift name" style="flex:1;min-width:0"><button type="button" class="btn small danger" data-del="${i}" title="Remove" aria-label="Remove">✕</button></div>
        <div class="row wrap" style="gap:6px;align-items:center;margin-top:6px;font-size:13px"><span>From</span><input name="sh_from" type="time" value="${esc(x.from)}" style="width:auto"><span>to</span><input name="sh_to" type="time" value="${esc(x.to)}" style="width:auto"></div></div>`
        )
        .join('');
    };
    const readShifts = () =>
      $$('[data-row]', shiftRows).map((r) => ({
        name: r.querySelector('[name=sh_name]').value.trim(),
        from: r.querySelector('[name=sh_from]').value,
        to: r.querySelector('[name=sh_to]').value,
      }));
    drawShifts(state.settings.shifts || []);
    shiftRows.onclick = (e) => {
      const b = e.target.closest('[data-del]');
      if (!b) return;
      const l = readShifts();
      l.splice(Number(b.dataset.del), 1);
      drawShifts(l);
    };
    $('#shift-add', el).onclick = () => {
      const l = readShifts();
      l.push({ name: '', from: l.length ? l[l.length - 1].to : '06:00', to: l.length ? l[0].from : '14:00' });
      drawShifts(l);
      const n = $$('[name=sh_name]', shiftRows).pop();
      n?.focus();
    };
    $('#shift-save', el).onclick = safe(async () => {
      await save({ shift_list: readShifts() });
      drawShifts(state.settings.shifts);
      numHint();
      toast(tr('Shifts saved'));
    });
    // 🔢 when order numbers start again: at midnight, or once all the shifts are over (with the first named shift, or every N shifts)
    const numHint = () => {
      const box = $('#num-hint', el),
        st = state.settings;
      if (st.number_reset !== 'shifts') {
        box.textContent = tr('A night shift that goes past midnight starts again from #001 at 12.');
        return;
      }
      if (st.shift_naming === 'period') {
        box.innerHTML = ui`They start again when <b>${esc(st.shifts?.[0]?.name || '')}</b> starts (the first shift in the list) — a night shift past midnight keeps counting.`;
        return;
      }
      box.innerHTML = ui`After every <input name="number_reset_shifts" type="number" min="1" max="10" value="${esc(st.number_reset_shifts || '2')}" style="width:64px;display:inline-block"> shifts.`;
      box.querySelector('input').onchange = safe(async (e) => {
        try {
          await save({ number_reset_shifts: e.target.value });
        } finally {
          e.target.value = state.settings.number_reset_shifts;
        }
      });
    };
    numHint();
    $$('[name=number_reset]', el).forEach(
      (r) =>
        (r.onchange = safe(async (e) => {
          await save({ number_reset: e.target.value });
          numHint();
        }))
    );
    $$('[name=shift_naming]', el).forEach((r) =>
      r.addEventListener('change', () => setTimeout(numHint, 300))
    );
    const taxBox = $('#tax-card', el),
      taxVal = (n) => taxBox.querySelector(`[name=${n}]`);
    taxVal('tax_rate').onchange = safe(async (e) => {
      try {
        await save({ tax_rate: e.target.value || '0' });
      } finally {
        e.target.value = state.settings.tax_rate;
      }
      toast(
        Number(state.settings.tax_rate)
          ? ui`Tax ${state.settings.tax_rate}% on the next orders`
          : tr('No tax')
      );
    });
    taxVal('tax_inclusive').onchange = safe(async (e) => {
      await save({ tax_inclusive: e.target.checked ? '1' : '0' });
      toast(
        e.target.checked
          ? tr('Menu prices include the tax')
          : tr('The tax is added on top of the menu prices')
      );
    });
    for (const k of ['vat_number', 'seller_name', 'cr_number'])
      taxVal(k).onchange = safe(async (e) => {
        try {
          await save({ [k]: e.target.value });
          toast(tr('Saved'));
        } finally {
          e.target.value = state.settings[k] ?? '';
        }
      });
    taxVal('zatca_on').onchange = safe(async (e) => {
      const on = e.target.checked;
      try {
        // the invoice needs a VAT %: a café that had none gets Saudi Arabia's 15%, included in the prices
        const patch = on
          ? {
              zatca_on: '1',
              vat_number: taxVal('vat_number').value,
              ...(Number(state.settings.tax_rate) ? {} : { tax_rate: '15', tax_inclusive: '1' }),
            }
          : { zatca_on: '0' };
        if (on && !/^3\d{13}3$/.test(taxVal('vat_number').value.replace(/\s/g, ''))) {
          $('#zatca-box', el).hidden = false;
          taxVal('vat_number').focus();
          throw new Error(tr('Enter the VAT number first (15 digits, starts and ends with 3)'));
        }
        await save(patch);
      } finally {
        e.target.checked = state.settings.zatca_on === '1';
        $('#zatca-box', el).hidden = !e.target.checked && !on;
        taxVal('tax_rate').value = state.settings.tax_rate;
        taxVal('tax_inclusive').checked = state.settings.tax_inclusive === '1';
      }
      toast(
        on
          ? tr('Receipts are now simplified tax invoices with the e-invoice QR code')
          : tr('E-invoice switched off')
      );
    });
    el.querySelector('[name=max_discount]').onchange = safe(async (e) => {
      const n = Number(e.target.value);
      if (!(n >= 0 && n <= 100)) {
        e.target.value = state.settings.max_discount ?? 20;
        throw new Error(tr('Enter a percentage from 0 to 100'));
      }
      await save({ max_discount: String(n) });
      toast(ui`Cashiers can give discounts up to ${n}%`);
    });
    const editPlatform = async (id) => {
      await platformModal(
        platforms().find((p) => p.id === id),
        async () => {
          state.settings = (await api('/api/me')).settings;
          await this.render(el);
        }
      );
    };
    if ($('#add-platform', el)) $('#add-platform', el).onclick = safe(() => editPlatform(null));
    $$('[data-edit-platform]', el).forEach(
      (b) => (b.onclick = safe(() => editPlatform(Number(b.dataset.editPlatform))))
    );
    const threshold = $('#waste-alert-min', el);
    if (threshold)
      threshold.onchange = safe(async () => {
        await save({ waste_alert_min: threshold.value });
        threshold.value = state.settings.waste_alert_min;
      });
    $('#cafe-language', el).onchange = safe(async (e) => {
      await save({ language: e.target.value });
      reloadLanguage();
    });
    const cur = el.querySelector('[name=currency]');
    cur.onchange = safe(async () => {
      try {
        await save({ currency: cur.value });
        await this.render(el);
      } catch (error) {
        cur.value = currency();
        throw error;
      }
    });

    // backups
    const showBackups = safe(async () => {
      const b = await api('/api/backup/info'),
        last = b.files[0];
      $('#bk', el).innerHTML =
        ui`${b.integrity !== 'ok' ? ui`<div style="color:var(--bad);font-weight:700;margin-bottom:6px">⚠ The database check reported a problem (${esc(b.integrity)}). Restore the latest backup.</div>` : ''}
        ${last ? ui`Last backup: <b>${esc(fmtDT(last.mtime.slice(0, 19).replace('T', ' ')))}</b> · ${b.files.length} backup file${b.files.length === 1 ? '' : 's'} kept` : tr('No backup yet')}<br><small>Folder: ${esc(b.dir)}</small>`;
      $('#bk-open', el) && ($('#bk-open', el).onclick = () => window.kurDesktop.openFolder(b.dir));
      drawCopy(b.copy);
    });
    // the second copy of the backups (USB stick / other disk / OneDrive or Google Drive folder): set up, status, copy now, stop
    const isoDT = (iso) => fmtDT(String(iso).slice(0, 19).replace('T', ' '));
    const drawCopy = (c) => {
      const box = $('#bk-copy', el);
      if (!box) return;
      const pickBtn = (label) =>
        desktop
          ? `<button class="btn small ${c ? '' : 'primary'}" id="bk-pick">${label}</button>`
          : ui`<input id="bk-path" placeholder="Folder, e.g. E:\\" style="width:220px"> <button class="btn small" id="bk-pick">Save</button>`;
      box.innerHTML = !c
        ? ui`<b>📀 Second copy — not set up</b><div class="muted" style="font-size:13px;margin:4px 0 8px">Right now every backup is on this computer’s own disk: if the disk breaks or the laptop is stolen, the backups go with it. Choose a <b>USB stick</b>, an <b>external disk</b> or your <b>OneDrive / Google Drive</b> folder and crft Play copies each backup there too, by itself.</div>${pickBtn(tr('Choose folder…'))}`
        : ui`<b>📀 Second copy</b> <span class="muted">→</span> <span class="selectable" dir="ltr">${esc(c.folder)}</span>
          <div style="margin:4px 0 8px;font-size:13px">${!c.last ? ui('<span class="muted">Not copied yet.</span>') : c.last.ok ? ui`<span style="color:var(--ok)">✓ Last copied ${esc(isoDT(c.last.at))}</span> <span class="muted">· ${c.copies} day${c.copies === 1 ? '' : 's'} kept there</span>` : ui`<span style="color:var(--bad);font-weight:700" role="alert">⚠ Could not copy (${esc(isoDT(c.last.at))}): ${esc(c.last.error)}</span>`}
          ${c.same_disk ? ui('<br><small class="muted">This folder is on the same disk as crft Play. That only protects you if it is a OneDrive / Google Drive folder that uploads to the internet — a USB stick or another disk is safer.</small>') : ''}</div>
          <div class="row wrap"><button class="btn small" id="bk-copynow">Copy now</button>${pickBtn(tr('Choose another folder…'))}<button class="btn small danger" id="bk-stop">Stop copying</button></div>`;
      const setDir = async (dir) => {
        const r = await api('/api/backup/copy', 'PUT', { dir });
        drawCopy(r.copy);
        if (r.copy?.last)
          toast(
            r.copy.last.ok ? tr('Backup copied ✔') : tr('Could not copy: ') + r.copy.last.error,
            r.copy.last.ok ? '' : 'err'
          );
      };
      $('#bk-pick', box).onclick = safe(async () => {
        const dir = desktop ? await window.kurDesktop.pickFolder() : $('#bk-path', box).value.trim();
        if (dir) {
          toast(tr('Copying the backup…'));
          await setDir(dir);
        }
      });
      if ($('#bk-copynow', box))
        $('#bk-copynow', box).onclick = safe(async () => {
          toast(tr('Copying the backup…'));
          const r = await api('/api/backup/copy', 'POST');
          drawCopy(r.copy);
          if (r.copy?.last)
            toast(
              r.copy.last.ok ? tr('Backup copied ✔') : tr('Could not copy: ') + r.copy.last.error,
              r.copy.last.ok ? '' : 'err'
            );
        });
      if ($('#bk-stop', box))
        $('#bk-stop', box).onclick = safe(async () => {
          if (
            !(await confirmBox(
              tr('Stop copying the backups to the second place? The copies already there are kept.'),
              tr('Stop copying')
            ))
          )
            return;
          await setDir('');
          toast(tr('Backups are no longer copied'));
        });
    };
    if (desktop) drawProtection($('#prot', el));
    $('#bk-now', el).onclick = safe(async () => {
      await api('/api/backup', 'POST');
      toast(tr('Backup saved ✔'));
      await showBackups();
    });
    // open a play.db (or a backup) brought from another PC: checked first, shown next to what is here now, and only used after "Open this data"
    if ($('#bk-import', el))
      $('#bk-import', el).onclick = safe(async () => {
        const file = await window.kurDesktop.pickDatabase();
        if (!file) return;
        toast(tr('Checking the file…'));
        const r = await api('/api/data/import', 'POST', { file });
        const when = (s) =>
          s.last_order ? esc(fmtDT(String(s.last_order).slice(0, 19).replace('T', ' '))) : tr('none');
        const col = (title, s) =>
          ui`<div class="existing" style="flex:1;min-width:200px"><b>${title}</b><div style="font-size:13px;margin-top:6px">${esc(s.cafe_name || '—')}<br>Sales: <b>${s.orders}</b><br>Last sale: <b>${when(s)}</b><br>Menu items: <b>${s.items}</b><br>Staff: <b>${s.users}</b></div></div>`;
        const go = await new Promise((res) => {
          const m = modal({
            title: tr('Open this data?'),
            body: ui`<div class="muted selectable" dir="ltr" style="font-size:12px;margin-bottom:10px">${esc(r.file)}</div>
          <div class="row wrap" style="gap:10px;align-items:stretch">${col(tr('The chosen file'), r.theirs)}${col(tr('On this PC now'), r.ours)}</div>
          <p style="font-size:13px;margin:12px 0 0">crft Play will restart and use the chosen file. What is on this PC now is saved first in the backups folder (before-import-…), so nothing is lost.</p>
          <p style="font-size:13px;margin:6px 0 0;font-weight:600">After it opens, sign in with the names and passwords from that data.</p>
          <p style="font-size:13px;margin:6px 0 0">Stop using crft Play on the old PC, or both will answer the Telegram bot and take online orders.</p>`,
            footer: ui`<button class="btn" data-close>Cancel</button><button class="btn primary" id="imp-ok">Open this data</button>`,
          });
          $('#imp-ok', m.el).onclick = () => {
            m.close();
            res(true);
          };
          m.el.addEventListener('click', (e) => {
            if (e.target.closest('[data-close]')) res(false);
          });
        });
        if (!go) {
          api('/api/data/import', 'DELETE').catch(() => {});
          return;
        }
        await api('/api/data/import/apply', 'POST');
        toast(tr('crft Play is restarting with the chosen data…'));
      });
    showBackups();
    if ($('#own-card', el)) ownerCard($('#own-card', el));
    // Telegram, the online menu and the QR phone pages are in Max: below it the card says so instead (settings kept for an upgrade)
    const maxCard = (card, fill, title) => {
      if (!card) return;
      if (planOk('max')) return fill(card);
      card.innerHTML = ui`<h3 style="margin-bottom:6px">${title}</h3><div class="existing">🔒 In the <b>Max</b> bundle — ask crft to upgrade and it works here straight away.</div>`;
    };
    maxCard($('#wa-card', el), waCard, tr('✈️ Telegram — alerts and the owners’ bot'));
    maxCard($('#tg-log', el), tgLogCard, tr('📝 Changes made from Telegram'));
    if (window.kurDesktop?.autostart) startupCard($('#startup-card', el));
    networkCard($('#network-card', el));
    devicesCard($('#devices-card', el));
    maxCard(
      $('#online-card', el),
      onlineCard,
      tr('🌐 Online menu, phone orders & order tracking — crft.live/m/…')
    );
    if (!desktop) return;
    el.querySelector('[name=paper]').onchange = safe(async (e) => {
      await save({ paper: e.target.value });
      toast(tr('Saved'));
    });
    el.querySelector('[name=print_mode]').onchange = safe(async (e) => {
      await save({ print_mode: e.target.value });
      toast(tr('Saved — press "Print a test" to check'));
    });
    el.querySelector('[name=printer]').onchange = safe(async (e) => {
      await save({ printer: e.target.value });
      toast(tr('Printer saved'));
    });
    el.querySelector('[name=ticket_printer]').onchange = safe(async (e) => {
      await save({ ticket_printer: e.target.value });
      toast(
        e.target.value
          ? tr('Barista tickets will print on their own printer')
          : tr('Barista tickets will print with the receipts')
      );
    });
    safe(async () => {
      const list = await window.kurDesktop.printers();
      const cur = state.settings.printer || '';
      el.querySelector('[name=printer]').innerHTML =
        ui`<option value="" ${cur === '' ? 'selected' : ''}>Windows default printer${list.find((p) => p.isDefault) ? ' — ' + esc(list.find((p) => p.isDefault).label) : ''}</option>
        <option value="__ask" ${cur === '__ask' ? 'selected' : ''}>Ask me each time (show the print window)</option>
        ${list.map((p) => `<option value="${esc(p.name)}" ${cur === p.name ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}`;
      const tk = state.settings.ticket_printer || ''; // a chosen printer that is no longer installed still shows, so it is clear why tickets do not print
      el.querySelector('[name=ticket_printer]').innerHTML =
        ui('<option value="">Same as the receipt printer</option>') +
        (tk && !list.some((p) => p.name === tk)
          ? `<option value="${esc(tk)}" selected>${esc(tk)} ${tr('(not found)')}</option>`
          : '') +
        list
          .map(
            (p) =>
              `<option value="${esc(p.name)}" ${tk === p.name ? 'selected' : ''}>${esc(p.label)}</option>`
          )
          .join('');
    })();
    $('#test-print').onclick = safe(async () => {
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
      await printSale({
        number: 7,
        items: [
          { qty: 2, name: 'Latte', unit_price: 85, options: [{ name: 'Extra shot' }], note: tr('extra hot') },
          { qty: 1, name: 'Butter Croissant', unit_price: 55, options: [], note: '' },
        ],
        subtotal: 225,
        discount: 0,
        tax: 0,
        total: 225,
        paid_total: 225,
        payment_method: 'cash',
        tendered: 250,
        change_given: 25,
        staff_name: state.user.name,
        paid_at: now,
        created_at: now,
        note: '',
      });
      toast(tr('Test sent to the printer'));
    });
  },
};
