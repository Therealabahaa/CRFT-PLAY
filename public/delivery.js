'use strict';

// Delivery settings, the locked cart and collection use the same payment choices.
function createDeliveryUI({
  t,
  on,
  button,
  field,
  form,
  numeric,
  option,
  select,
  check,
  own,
  zone,
  fee,
  address,
}) {
  function deliverySettings(el, save) {
    const page = $('[data-spage=delivery]', el);
    const areas = $('#delivery-areas', page);
    const title = t('Delivery areas', 'مناطق التوصيل');
    const add = t('Add area', 'إضافة منطقة');
    const price = t('Customer fee', 'رسوم العميل');
    const cost = t('Your cost', 'تكلفتك');
    const only = t('Deliver only to listed areas', 'التوصيل للمناطق المحددة فقط');
    const enabled = $('#delivery-settings', page);
    enabled.innerHTML = `${check('own_delivery_on', t('Accept delivery orders at the POS', 'قبول طلبات التوصيل من شاشة البيع'), on('own_delivery_on'))}
      <small class="muted">${t('Cashiers choose an area and the fee is added to the order. Turning delivery off keeps your areas and open orders.', 'يختار الكاشير المنطقة فتضاف رسومها للطلب. عند إيقاف التوصيل تظل المناطق والطلبات المفتوحة محفوظة.')}</small>`;
    let zones = [],
      version = 0;
    function draw() {
      areas.innerHTML = `<div class="row spread wrap"><h3>${title}</h3>${button('add-area', '＋ ' + add, 'primary small')}</div>
        ${
          zones.length
            ? `<div class="tbl-wrap"><table>
          <thead><tr><th>${zone()}</th><th>${price}</th><th>${cost}</th><th></th></tr></thead>
          <tbody>${zones
            .map(
              (
                z,
                i
              ) => `<tr><td><bdi>${esc(z.name)}</bdi></td><td>${money(z.fee)}</td><td>${money(z.cost)}</td>
            <td><div class="row wrap">${button('edit-' + i, tr('Edit'), 'small')}${button('remove-' + i, tr('Remove'), 'small danger')}</div></td></tr>`
            )
            .join('')}</tbody></table></div>
          ${check('delivery_zones_only', only, on('delivery_zones_only'))}
          <small class="muted">${t('When off, cashiers can enter a fee for other addresses.', 'عند الإيقاف يمكن للكاشير إدخال رسوم يدوية لعناوين أخرى.')}</small>`
            : `<p class="muted">${t('Add the neighborhoods you serve and set a fee for each. Use zero for free delivery.', 'أضف المناطق التي توصل إليها وحدد رسوم كل منطقة. اكتب صفرًا للتوصيل المجاني.')}</p>`
        }`;
    }
    async function loadAreas() {
      const request = ++version;
      areas.textContent = tr('Loading…');
      try {
        const data = await api('/api/service-options');
        if (request !== version) return;
        zones = data.zones;
        draw();
      } catch (error) {
        areas.innerHTML = `<p role="alert">${esc(error.message)}</p>${button('retry', tr('Refresh'))}`;
      }
    }
    page.addEventListener('settings-open', () => {
      $('[name=own_delivery_on]', enabled).checked = on('own_delivery_on');
      refreshDeliveryPayments();
      loadAreas();
    });
    const toggle = safe(async (e) => {
      const input = e.target;
      input.disabled = true;
      try {
        await save({ [input.name]: input.checked ? '1' : '0' });
        state.menu = null;
        drawNav();
        toast(tr('Saved'));
      } finally {
        input.checked = on(input.name);
        input.disabled = false;
      }
    });
    enabled.onchange = areas.onchange = toggle;
    async function persist(next) {
      try {
        await save({ delivery_zones: next, previous_zones: zones });
        await loadAreas();
        toast(tr('Saved'));
      } catch (error) {
        if (error.status === 409) await loadAreas();
        throw error;
      }
    }
    areas.onclick = safe(async (e) => {
      const action = e.target.closest('[data-cafe]')?.dataset.cafe;
      if (!action) return;
      if (action === 'retry') return loadAreas();
      const index = action === 'add-area' ? zones.length : Number(action.split('-')[1]);
      const z = zones[index];
      if (action.startsWith('remove-')) {
        if (zones.length === 1 && on('delivery_zones_only'))
          throw Error(
            t(
              'Turn off “Deliver only to listed areas” before removing the last area.',
              'أوقف التوصيل للمناطق المحددة فقط قبل حذف آخر منطقة.'
            )
          );
        if (
          await confirmBox(
            t('Remove delivery area', 'حذف منطقة التوصيل') + ' · ' + z.name + '?',
            tr('Remove')
          )
        )
          await persist(zones.filter((_, i) => i !== index));
        return;
      }
      const original = zones;
      const modalEl = form(
        z ? t('Edit area', 'تعديل المنطقة') : add,
        field('zone', t('Area name', 'اسم المنطقة'), z?.name, 'required maxlength="60" dir="auto"') +
          `<div class="grid2">${field('fee', price + ' · ' + currency(), z?.fee ?? 0, numeric() + ' required')}
        ${field('cost', cost + ' · ' + currency(), z?.cost ?? 0, numeric() + ' required')}</div>
        <small class="muted">${t('Your cost is deducted from profit for each paid delivery. Leave it at zero if already included in payroll or expenses.', 'تُخصم التكلفة من الربح لكل طلب توصيل مدفوع. اتركها صفرًا لو كانت محسوبة في الرواتب أو المصروفات.')}</small>`,
        async (root) => {
          if (original !== zones) throw Error(tr('Delivery areas changed. Reopen Settings and try again.'));
          if ($$('input', root).some((input) => !input.reportValidity())) return false;
          const next = zones.slice();
          next[index] = { name: val(root, 'zone').trim(), fee: +val(root, 'fee'), cost: +val(root, 'cost') };
          await persist(next);
        },
        tr('Save'),
        false
      );
      $('[name=zone]', modalEl).focus();
    });
  }

  function cartSummary() {
    const method = pos.delivery?.method;
    const payment = method ? tr('Paid now') + ' · ' + deliveryMethodLabel(method) : tr('Collect later');
    const d = pos.delivery || {};
    return `<section class="delivery-summary">
        <div class="row spread"><b>🛵 ${own()} · 🔒 ${t('Locked', 'مقفل')}</b>
          ${button('address', t('Edit details', 'تعديل البيانات'), 'small')}</div>
        <div><bdi>${esc(d.name)}</bdi> · <bdi dir="ltr">${esc(d.phone)}</bdi></div>
        <div class="delivery-location" dir="auto">${esc([d.zone, d.address].filter(Boolean).join(' · '))}</div>
        <bdi class="delivery-payment-label">${esc(payment)}</bdi>
      </section>`;
  }

  const deliveryMethodLabel = (id, label = paymentChoices(false).find(([key]) => key === id)?.[1]) => {
    if (!label) return tr('Choose a payment method');
    if (id === 'card' || id === 'cash') return label;
    const icon = { instapay: '⚡', vodafone: '📱', other: '🏦' }[id] || '👛';
    return icon + ' ' + label;
  };
  function deliveryPayments(selected, timing = selected === '' ? 'later' : selected ? 'now' : '') {
    const choice = (id, label) => `<label class="delivery-choice"><input type="radio" name="delivery_method"
      value="${esc(id)}" ${id === selected ? 'checked' : ''}><bdi>${esc(label)}</bdi></label>`;
    return `<legend>${tr('Payment')}</legend>
      <div class="delivery-timing">${[
        ['now', tr('Paid now')],
        ['later', tr('Collect later')],
      ]
        .map(
          ([id, label]) =>
            `<label class="delivery-choice"><input type="radio" name="delivery_timing" value="${id}" ${timing === id ? 'checked' : ''}>${label}</label>`
        )
        .join('')}</div>
      <small class="muted" data-later-help ${timing === 'later' ? '' : 'hidden'}>${t('This order stays unpaid. Use Collect payment in POS when the money arrives.', 'سيظل الطلب غير مسدد. اختر تحصيل الدفع من شاشة البيع عند استلام المبلغ.')}</small>
      <span data-method-label>${tr('Payment method')} · ${tr('Paid now')}</span>
      <div class="chips">${paymentChoices(false)
        .map(([id, label]) => choice(id, deliveryMethodLabel(id, label)))
        .join('')}</div>`;
  }
  function refreshDeliveryPayments() {
    const summary = $('#delivery-payments');
    if (summary)
      summary.textContent =
        tr('Collect later') +
        ' · ' +
        tr('Paid now') +
        ' (' +
        paymentChoices(false)
          .map(([, name]) => name)
          .join(t(', ', '، ')) +
        ')';
    const group = $('#delivery-methods');
    if (!group) return;
    const selected = $('[name=delivery_method]:checked', group)?.value;
    const timing = $('[name=delivery_timing]:checked', group)?.value;
    const focused = group.contains(document.activeElement) ? document.activeElement.value : null;
    group.innerHTML = deliveryPayments(selected, timing);
    if (focused != null)
      $$('input', group)
        .find((i) => i.value === focused)
        ?.focus();
    const hint = $('#delivery-cash-hint');
    if (hint) hint.hidden = paymentChoices(false).length > 1;
  }
  function addDeliveryPayment(group) {
    const common = ['Card', 'InstaPay', 'Vodafone Cash', 'Bank transfer'].filter(
      (name) => !paymentChoices(false).some(([id]) => paymentName(id) === tr(name))
    );
    const el = form(
      t('Add payment method', 'إضافة طريقة دفع'),
      `<p class="muted">${t('This method will be available for all sales.', 'ستتاح طريقة الدفع هذه لكل المبيعات.')}</p>
       <div class="row wrap">${common.map((name, i) => button('method-' + i, esc(tr(name)), 'small')).join('')}</div>
       ${field('new_method', tr('Payment method'), '', 'maxlength="40" dir="auto" autocomplete="off"')}`,
      async (root) => {
        const name = val(root, 'new_method').trim();
        if (!name) throw Error(tr('Choose a payment method'));
        const before = new Set(paymentChoices(false).map(([id]) => id));
        state.settings = await api('/api/settings', 'PUT', { payment_method: { add: name } });
        const added = paymentChoices(false).find(([id]) => !before.has(id));
        group.innerHTML = deliveryPayments(added?.[0] ?? $('[name=delivery_method]:checked', group)?.value);
      },
      tr('Add'),
      false
    );
    const input = $('[name=new_method]', el);
    common.forEach((name, i) => {
      $(`[data-cafe=method-${i}]`, el).onclick = () => {
        input.value = tr(name);
        input.focus();
      };
    });
  }
  function deliveryForm() {
    const d = pos.delivery || {};
    const zones = state.settings.delivery_zones || [];
    const listed = on('delivery_zones_only');
    const areaOptions =
      option('', listed ? t('Choose an area', 'اختر منطقة') : t('Manual fee', 'رسوم يدوية'), d.zone) +
      zones.map((z) => option(z.name, z.name + ' · ' + money(z.fee), d.zone)).join('');
    const el = form(
      own(),
      `<div class="delivery-layout">
        <div class="delivery-contact">
          <section>
            <h3>${t('Customer', 'العميل')}</h3>
            <div class="delivery-customer">
              ${field('phone', tr('Phone'), d.phone, 'type="tel" dir="ltr" maxlength="30" autocomplete="off" placeholder="01… "')}
              <button type="button" id="delivery-fill" class="btn small" disabled>${t('Fill details', 'ملء البيانات')}</button>
              ${field('name', t('Customer name', 'اسم العميل'), d.name, 'maxlength="70" dir="auto" autocomplete="off"')}
            </div>
            ${on('ask_customer_info') ? ui`<div id="delivery-options" class="customer-options" role="listbox" aria-label="Customers" hidden></div>` : ''}
            <div id="saved-addresses" aria-live="polite"></div>
            ${on('ask_customer_info') ? ui`<label class="check"><input type="checkbox" name="delivery_only" ${d.customer_declined ? 'checked' : ''}><span>Use these details for delivery only. Skip the customer profile.</span></label>` : ''}
          </section>
          <section>
            <h3>${t('Delivery address', 'عنوان التوصيل')}</h3>
            <div class="delivery-pair delivery-rate">
              ${zones.length ? select('zone', zone(), areaOptions) : ''}
              ${field('fee', fee() + ' (' + esc(currency()) + ')', d.fee ?? 0, numeric() + ' max="10000000" placeholder="—"')}
            </div>
            ${field('address', address(), d.address, 'maxlength="300" dir="auto" autocomplete="off"')}
            ${field('instructions', t('Landmark or instructions (optional)', 'علامة مميزة أو تعليمات (اختياري)'), d.instructions, 'dir="auto" autocomplete="off"')}
          </section>
        </div>
        <div class="delivery-tender">
          <fieldset id="delivery-methods" class="field">${deliveryPayments(d.method)}</fieldset>
          ${
            hasPerm('settings')
              ? button('add-method', '＋ ' + t('Add payment method', 'إضافة طريقة دفع'), 'small')
              : `<small id="delivery-cash-hint" class="muted" ${paymentChoices(false).length > 1 ? 'hidden' : ''}>${t('Only cash is enabled. More methods can be added in Settings → Payments & tax.', 'الدفع النقدي فقط مفعّل. يمكن إضافة طرق أخرى من الإعدادات ← الدفع والضرائب.')}</small>`
          }
        </div>
      </div>
      <div class="delivery-lock-note">🔒 ${t('Confirming locks this order to delivery. You can still edit the details.', 'بعد التأكيد سيظل الطلب توصيلًا ويمكنك تعديل بياناته.')}</div>`,
      (root) => {
        const data = Object.fromEntries(
          ['name', 'phone', 'address', 'zone', 'fee', 'instructions'].map((k) => [k, val(root, k).trim()])
        );
        const timing = $('[name=delivery_timing]:checked', root)?.value;
        data.method = timing === 'later' ? '' : $('[name=delivery_method]:checked', root)?.value;
        function invalid(key, message) {
          $(`[name="${key}"]`, root)?.focus();
          throw Error(message);
        }
        if (!validPhone()) invalid('phone', t('Enter a valid phone number.', 'أدخل رقم هاتف صحيحًا.'));
        if (!data.name) invalid('name', t('Enter the customer name.', 'أدخل اسم العميل.'));
        if (listed && !data.zone) invalid('zone', tr('Choose a listed delivery area.'));
        if (!data.fee || !feeInput.checkValidity())
          invalid('fee', t('Check the delivery fee.', 'راجع رسوم التوصيل.'));
        if (!data.address) invalid('address', t('Enter the delivery address.', 'أدخل عنوان التوصيل.'));
        if (!timing)
          invalid(
            'delivery_timing',
            t('Choose Paid now or Collect later.', 'اختر مدفوع الآن أو التحصيل لاحقًا.')
          );
        if (data.method == null) invalid('delivery_method', tr('Choose a payment method'));
        if ($('[name=delivery_only]', root)?.checked) data.customer_declined = true;
        pos.delivery = data;
        pos.channel = 'store';
        pos.type = 'delivery';
        pos.table = null;
        pos.attempt = '';
        drawCart();
        drawItems();
      },
      pos.delivery ? tr('Save') : t('Confirm delivery', 'تأكيد التوصيل')
    );
    const phone = $('[name=phone]', el),
      area = $('[name=zone]', el),
      feeInput = $('[name=fee]', el);
    const methods = $('#delivery-methods', el);
    methods.onchange = (e) => {
      if (e.target.name === 'delivery_method') $('[name=delivery_timing][value=now]', methods).checked = true;
      const later = $('[name=delivery_timing][value=later]', methods).checked;
      if (later) for (const input of $$('[name=delivery_method]', methods)) input.checked = false;
      $('[data-later-help]', methods).hidden = !later;
    };
    const saved = $('#saved-addresses', el),
      fill = $('#delivery-fill', el),
      customerName = $('[name=name]', el),
      street = $('[name=address]', el),
      deliveryOnly = $('[name=delivery_only]', el);
    let manualFee = d.zone ? 0 : (d.fee ?? 0);
    feeInput.oninput = () => {
      manualFee = feeInput.value;
    };
    feeInput.onfocus = () => {
      if (!feeInput.readOnly) feeInput.select();
    };
    function rate() {
      const z = zones.find((v) => v.name === area?.value);
      feeInput.readOnly = listed || !!z;
      feeInput.tabIndex = feeInput.readOnly ? -1 : 0;
      feeInput.value = z ? z.fee : listed ? '' : manualFee;
    }
    if (area) area.onchange = rate;
    rate();

    // Suggest exact phone matches without overwriting the address being typed.
    const digits = () => phone.value.replace(/[\s()+-]/g, '');
    const validPhone = () => /^\d{5,20}$/.test(digits());
    let timer, lookup, filled;
    function useDetails(row) {
      closeSuggestions?.();
      customerName.value = row.name;
      if (row.address) {
        street.value = row.address;
        if (area) area.value = zones.some((z) => z.name === row.zone) ? row.zone : '';
        rate();
      }
      filled = { number: digits(), name: row.name, address: row.address, zone: area?.value };
      saved.replaceChildren();
      if (!row.address) {
        saved.textContent = t(
          'Name filled. Enter the delivery address.',
          'تم ملء الاسم. أدخل عنوان التوصيل.'
        );
      } else if (lookup.rows.length > 1) {
        showAddresses(
          lookup.rows.filter((r) => r !== row),
          t('Other saved addresses', 'عناوين أخرى محفوظة')
        );
      }
      if (area && !area.value) area.focus();
      else if (!row.address) street.focus();
      else $('[name=instructions]', el).focus();
    }
    function showAddresses(rows, title) {
      saved.replaceChildren();
      const heading = document.createElement('strong');
      heading.textContent = title;
      saved.append(heading);
      for (const row of rows) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn small';
        b.dataset.saved = '1';
        b.dir = 'auto';
        b.textContent = [row.name, row.zone, row.address].filter(Boolean).join(' · ');
        b.onclick = () => useDetails(row);
        saved.append(b);
      }
    }
    // The preview and Fill details share one lookup. Only an explicit choice changes the form.
    async function loadDetails(apply) {
      clearTimeout(timer);
      if (!validPhone() || !el.isConnected) return;
      const current = lookup,
        number = digits();
      const stale = () => !el.isConnected || lookup !== current || digits() !== number;
      if (apply) {
        closeSuggestions?.();
        fill.disabled = true;
        fill.setAttribute('aria-busy', 'true');
      }
      try {
        current.pending ??= api('/api/dispatch/addresses?phone=' + encodeURIComponent(number));
        const rows = await current.pending;
        if (stale()) return;
        current.rows = rows;
        if (!apply) {
          if (rows.length) {
            if (document.activeElement === phone && !phone.hasAttribute('aria-activedescendant'))
              closeSuggestions?.();
            showAddresses(rows, t('Saved addresses', 'العناوين المحفوظة'));
          }
          return;
        }
        if (rows.length) return useDetails(rows[0]);
        if (deliveryOnly && !deliveryOnly.checked) {
          const profile = await api('/api/pos/customer-match', 'POST', { phone: number });
          if (stale()) return;
          if (profile.name && !deliveryOnly.checked) return useDetails(profile);
        }
        saved.textContent = t('No saved details for this number.', 'لا توجد بيانات محفوظة لهذا الرقم.');
        customerName.focus();
      } catch {
        if (stale()) return;
        current.pending = null;
        saved.textContent = t(
          'Could not load saved details. Try again or enter them manually.',
          'تعذر تحميل البيانات. حاول مرة أخرى أو أدخلها يدويًا.'
        );
      } finally {
        if (apply && !stale()) {
          fill.disabled = false;
          fill.removeAttribute('aria-busy');
        }
      }
    }
    function suggest(picked = false) {
      clearTimeout(timer);
      lookup = {};
      saved.replaceChildren();
      fill.disabled = !validPhone();
      fill.removeAttribute('aria-busy');
      if (filled && filled.number !== digits()) {
        // Remove only values filled for the previous number. Keep manual edits.
        if (!picked && customerName.value === filled.name) customerName.value = '';
        if (filled.address && street.value === filled.address) street.value = '';
        if (filled.address && area && area.value === filled.zone) {
          area.value = '';
          rate();
        }
        filled = null;
      }
      if (picked) filled = { number: digits(), name: customerName.value };
      if (validPhone()) timer = setTimeout(() => loadDetails(false), 300);
    }
    phone.oninput = () => {
      phone.value = phone.value.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15));
      suggest();
    };
    fill.onclick = () => loadDetails(true);
    const closeSuggestions = customerInfo.suggest({
      phone,
      name: customerName,
      list: $('#delivery-options', el),
      declined: deliveryOnly,
      onPick: () => suggest(true),
    });
    suggest();
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing || !e.target.matches('.delivery-contact input')) return;
      e.preventDefault();
      const fields = $$('.delivery-contact input:not([readonly]), .delivery-contact select', el);
      fields.push($('[name=delivery_timing]:checked', el) || $('[name=delivery_timing]', el));
      const next = e.target === phone && lookup.rows?.length && !fill.disabled ? fill : null;
      (next || fields[fields.indexOf(e.target) + 1])?.focus();
    });
    const add = $('[data-cafe=add-method]', el);
    if (add) add.onclick = () => addDeliveryPayment(methods);
  }
  async function submit(payload) {
    const method = pos.delivery?.method;
    const o = await sendCart({
      ...payload,
      delivery: pos.delivery,
      pay: method ? { method } : undefined,
    });
    posReset();
    drawCart();
    await loadMenu(true);
    drawItems();
    if (method === 'cash') kickDrawer();
    autoPrintCopy(o, 'both');
    if (asksForReceipt(o))
      receiptChoice({
        title: own() + ' · ' + orderNo(o.number),
        body: deliveryInfo(o),
        order: o,
      });
    toast(
      own() +
        ' ' +
        orderNo(o.number) +
        ' · ' +
        (o.payment_status === 'paid'
          ? tr('Paid') + ' · ' + paymentName(o.payment_method)
          : tr('Collect later') + ' · ' + money(o.owed))
    );
    refreshCollections();
    if (o.warnings?.length) toast(o.warnings.join(' · '), 'err');
  }

  function deliveryInfo(o) {
    const d = o.delivery;
    return !d
      ? ''
      : `<div class="existing"><b>${esc(d.name)}</b> · <bdi>${esc(d.phone)}</bdi>
      <div>${esc([d.zone, d.address, d.instructions].filter(Boolean).join(' · '))}</div>
      <div>${d.driver ? esc(d.driver) + ' · ' : ''}${
        o.status === 'cancelled'
          ? tr('Cancelled')
          : o.payment_status === 'unpaid'
            ? tr('Amount due') + ' · ' + money(o.owed)
            : tr('Paid') +
              ' · ' +
              esc(o.payments?.length > 1 ? paymentsText(o.payments) : paymentName(o.payment_method))
      }</div></div>`;
  }
  async function refreshCollections() {
    const btn = $('#pos-collect');
    if (!btn) return;
    const request = (btn.sequence = (btn.sequence || 0) + 1);
    const label = t('Collect payment', 'تحصيل الدفع');
    btn.onclick = safe(openCollections);
    try {
      const { count } = await api('/api/delivery/unpaid?count=1');
      if (!btn.isConnected || request !== btn.sequence) return;
      btn.hidden = !count;
      btn.innerHTML = `<span>🛵 ${t('Unpaid deliveries', 'طلبات توصيل غير مسددة')} (${count})</span><b>${label}</b>`;
    } catch {
      if (
        btn.isConnected &&
        request === btn.sequence &&
        (on('own_delivery_on') || state.settings.delivery_pending)
      ) {
        btn.hidden = false;
        btn.textContent = own() + ' · ' + label;
      }
    }
  }
  async function openCollections() {
    const orders = await api('/api/delivery/unpaid');
    if (!orders.length) {
      refreshCollections();
      return toast(t('No unpaid deliveries', 'لا توجد طلبات توصيل غير مسددة'));
    }
    const m = modal({
      title: t('Collect delivery payment', 'تحصيل طلب توصيل'),
      body: `<div class="delivery-collections">
        ${orders.length > 3 ? field('find_delivery', t('Order number, name or phone', 'رقم الطلب أو الاسم أو الهاتف'), '', 'autocomplete="off"') : ''}
        <div data-delivery-list></div></div>`,
      footer: `<button class="btn" data-close>${tr('Cancel')}</button>`,
    });
    const list = $('[data-delivery-list]', m.el);
    const search = $('[name=find_delivery]', m.el);
    function draw() {
      const query = (search?.value || '').trim().toLowerCase();
      const matches = orders.filter((o) =>
        [orderNo(o.number), o.name, o.phone].join(' ').toLowerCase().includes(query)
      );
      list.innerHTML =
        matches
          .map(
            (o) => `<button type="button" class="btn" data-collect="${o.id}">
        <span><b>${orderNo(o.number)} · <bdi>${esc(o.name)}</bdi></b>
        <small><bdi dir="ltr">${esc(o.phone)}</bdi>${o.zone ? ' · ' + esc(o.zone) : ''} · ${fmtDT(o.created_at)}</small></span>
        <strong>${money(o.owed)}</strong></button>`
          )
          .join('') || `<p class="muted">${t('No matching deliveries', 'لا توجد طلبات مطابقة')}</p>`;
    }
    if (search) search.oninput = draw;
    draw();
    list.onclick = safe(async (e) => {
      const b = e.target.closest('[data-collect]');
      if (!b || list.inFlight) return;
      list.inFlight = true;
      try {
        const order = await api('/api/orders/' + b.dataset.collect);
        if (!m.el.isConnected) return;
        m.close();
        if (!order.delivery || !toPay(order)) {
          refreshCollections();
          return toast(t('This delivery is no longer unpaid.', 'هذا الطلب لم يعد مستحق الدفع.'));
        }
        payModal(order.owed, null, refreshCollections, order);
      } finally {
        list.inFlight = false;
      }
    });
  }

  return {
    deliverySettings,
    cartSummary,
    deliveryForm,
    deliveryInfo,
    submit,
    refreshDeliveryPayments,
    refreshCollections,
  };
}
