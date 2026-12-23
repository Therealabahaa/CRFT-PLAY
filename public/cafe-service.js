'use strict';

const cafeUI = (() => {
  const t = (en, ar) => (state.settings.language === 'ar' ? ar : en);
  const on = (key) => state.settings[key] === '1';
  const labels = () => ({
    packaging_on: t('Takeaway prices & packaging', 'تسعير وتغليف السفري'),
    own_delivery_on: t('Own delivery', 'التوصيل الخاص'),
    captains_on: t('Assign a captain at the till', 'اختيار الكابتن من الكاشير'),
    variance_on: t('Check remaining stock & adjust profit', 'جرد المتبقي وتسوية الربح'),
    offers_on: t('Scheduled menu offers', 'عروض المنيو المجدولة'),
  });
  const field = (name, label, value = '', attrs = '') =>
    `<label class="field"><span>${label}</span><input name="${name}" value="${esc(value ?? '')}" ${attrs}></label>`;
  const numeric = () => `type="number" min="0" step="${moneyStep()}"`;
  const option = (key, name, selected) =>
    `<option value="${esc(key)}" ${String(key) === String(selected) ? 'selected' : ''}>${esc(name)}</option>`;
  const select = (name, label, opts) =>
    `<label class="field"><span>${label}</span><select name="${name}">${opts}</select></label>`;
  const check = (name, label, yes, value = 1) =>
    `<label class="check"><input type="checkbox" name="${name}" value="${value}" ${yes ? 'checked' : ''}> <span>${esc(label)}</span></label>`;
  const chosen = (el, name) => $$(`[name="${name}"]:checked`, el).map((x) => x.value);
  const button = (key, label, kind = '') =>
    `<button type="button" class="btn ${kind}" data-cafe="${key}">${label}</button>`;
  const form = (title, body, save, caption = tr('Save'), wide = true) => {
    const m = modal({
      title,
      wide,
      body: `<div class="cafe-form">${body}</div>`,
      footer: `<button class="btn" data-close>${tr('Cancel')}</button>${button('submit', caption, 'primary')}`,
    });
    const submit = $('[data-cafe=submit]', m.el);
    submit.onclick = safe(async () => {
      if ((await save(m.el)) !== false) m.close();
    });
    return m.el;
  };
  const configure = () => t('Configure', 'إعداد');
  const stockTitle = () => t('Check remaining stock', 'جرد الكمية المتبقية');
  const captain = () => t('Captain', 'الكابتن');
  const offers = () => t('Offers', 'العروض');
  const packaging = () => t('Packaging', 'التغليف');
  const fee = () => t('Delivery fee', 'رسوم التوصيل');
  const driver = () => t('Driver', 'الطيار');
  const address = () => t('Address, building, floor & apartment', 'العنوان والعمارة والدور والشقة');
  const zone = () => t('Delivery area', 'منطقة التوصيل');
  const own = () => labels().own_delivery_on;
  const refresh = async () => {
    await loadMenu(true);
    if (state.view === views.menu) await state.view.refresh();
  };
  const delivery = createDeliveryUI({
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
  });
  function settings(el, save) {
    if (isSupermarket()) return;
    delivery.deliverySettings(el, save);
    const hints = {
      packaging_on: t(
        'Choose cups, lids, bags and prices in Menu per item.',
        'حدد الأكواب والأغطية والأكياس والأسعار لكل صنف في المنيو.'
      ),
      captains_on: t(
        'Credit the waiter separately from the cashier. Tablets are optional.',
        'احسب مبيعات الكابتن بشكل منفصل عن الكاشير حتى بدون تابلت.'
      ),
      variance_on: t(
        'Managers can confirm actual quantities in Inventory. Choose any required shift counts below.',
        'المدير يراجع الكميات الفعلية في المخزون. حدد الأصناف المطلوبة عند إغلاق الوردية.'
      ),
      offers_on: t(
        'Create automatic discounts from Menu → Offers.',
        'أنشئ خصومات تلقائية من المنيو ← العروض.'
      ),
    };
    addTools($('#svc-card', el), t('Order options', 'خيارات الطلبات'), ['captains_on', 'offers_on']);
    if (planOk('pro'))
      addTools($('#inventory-settings', el), t('Packaging & stock checks', 'التغليف والجرد'), [
        'packaging_on',
        'variance_on',
      ]);
    function addTools(anchor, title, keys) {
      anchor.insertAdjacentHTML('afterend', '<section class="card cafe-options"></section>');
      const box = anchor.nextElementSibling;
      render();
      box.onchange = safe(async (e) => {
        const input = e.target;
        input.disabled = true;
        try {
          await save({ [input.name]: input.checked ? '1' : '0' });
          state.menu = null;
          drawNav();
        } finally {
          render();
          $(`[name="${input.name}"]`, box)?.focus();
        }
      });
      box.onclick = safe(configureTool);
      function render() {
        box.innerHTML =
          `<h3>${title}</h3>` +
          keys
            .map(
              (k) =>
                `<div><div class="row spread wrap">${check(k, labels()[k], on(k))}${on(k) && ['captains_on', 'variance_on'].includes(k) ? button(k, configure(), 'small') : ''}</div><small class="muted">${hints[k]}</small></div>`
            )
            .join('');
      }
    }
    async function configureTool(e) {
      const key = e.target.closest('[data-cafe]')?.dataset.cafe;
      if (!key) return;
      const cfg = await api('/api/service-options');
      if (key === 'captains_on') {
        const staff = await api('/api/staff');
        form(
          labels()[key],
          `${check('required', t('Require for dine-in orders', 'إلزامي للطلبات داخل المكان'), on('captain_required'))}
          ${check('remember', t('Remember the captain until the table closes', 'تذكر الكابتن حتى إغلاق الطاولة'), on('captain_remember'))}
          ${cfg.rate === undefined ? '' : field('rate', t('Payroll commission on new orders, % of net sales excluding service (0 turns it off)', 'عمولة الرواتب للطلبات الجديدة كنسبة من صافي المبيعات بدون خدمة (صفر للإيقاف)'), cfg.rate, 'type="number" min="0" max="100" step="0.01"')}
          <p>${t('All active waiters are included. Add other staff if needed.', 'كل الجرسونات النشطين متاحين تلقائيا. اختر موظفين إضافيين عند الحاجة.')}</p>
          <div class="cafe-list">${staff
            .filter((u) => u.role !== 'waiter')
            .map((u) => check('extra', u.name, cfg.captains.includes(u.id), u.id))
            .join('')}</div>`,
          (root) =>
            save({
              captain_required: checked(root, 'required') ? '1' : '0',
              captain_remember: checked(root, 'remember') ? '1' : '0',
              captain_staff: chosen(root, 'extra'),
              ...(cfg.rate === undefined ? {} : { captain_percent: val(root, 'rate') }),
            })
        );
      } else {
        const stock = await api('/api/inventory/portions');
        form(
          stockTitle(),
          `<p>${t('Require a manager to check selected ingredients after their last movement before every shift closes. Leave all clear for optional counts.', 'اشترط جرد الأصناف المختارة بعد آخر حركة وقبل إغلاق كل وردية. اترك الكل بدون تحديد ليكون الجرد اختياري.')}</p>
          <div class="cafe-list">${stock.map((g) => check('count', g.name, cfg.counts.includes(g.id), g.id)).join('')}</div>`,
          (root) => save({ count_at_close: chosen(root, 'count') })
        );
      }
    }
  }
  async function portions(done) {
    const rows = await api('/api/inventory/portions');
    rows.sort((a, b) => Number(b.required && !b.verified) - Number(a.required && !a.verified));
    const el = form(
      stockTitle(),
      `<p>${t('Weigh what is left before adding new stock. Enter only the items you checked. This corrects recipe cost. Record spills as waste and typing mistakes under Fix instead.', 'زن المتبقي قبل إضافة مخزون جديد. اكتب فقط ما تم جرده لتسوية تكلفة الوصفة. سجل الهالك وأخطاء الإدخال كل على حدة.')}</p>
      ${field('search', tr('Search'), '', 'type="search"')}
      <div class="tbl-wrap"><table><thead><tr><th>${tr('Item')}</th><th>${tr('System says')}</th><th>${t('Actually left', 'المتبقي الفعلي')}</th><th>${t('Profit change', 'تغير الربح')}</th></tr></thead>
      <tbody>${rows
        .map(
          (
            g,
            i
          ) => `<tr data-row="${i}"><td>${esc(g.name)} ${g.required ? (g.verified ? '✓' : t('• Required', '• مطلوب')) : ''}</td>
      <td>${fmtQty(g.stock, g.unit)}</td><td><input type="number" min="0" step="any" inputmode="decimal" aria-label="${esc(g.name + ' · ' + g.unit)}" style="max-width:130px"> ${esc(g.unit)}</td><td aria-live="polite">—</td></tr>`
        )
        .join('')}</tbody></table></div>
      ${field('note', tr('Note'))}<p class="existing" id="portion-summary" aria-live="polite"></p>`,
      async (root) => {
        const lines = values();
        if (!lines.length) throw Error(t('Enter at least one amount.', 'أدخل كمية واحدة على الأقل.'));
        if (!(await confirmBox($('#portion-summary', root).textContent, tr('Confirm')))) return false;
        await api('/api/inventory/portions', 'POST', { lines, note: val(root, 'note') });
        toast(t('Remaining stock confirmed', 'تم تسجيل المتبقي'));
        await loadMenu(true);
        if (state.view === views.inventory) await afterChange();
        else if (state.view === views.pos) drawItems();
        else await state.view?.refresh?.();
        if (typeof done === 'function') await done();
      }
    );
    const values = () => {
      const lines = [];
      let effect = 0;
      for (const row of $$('[data-row]', el)) {
        const g = rows[+row.dataset.row],
          raw = $('input', row).value;
        row.hidden = !g.name.toLowerCase().includes(val(el, 'search').toLowerCase());
        const diff = (+raw - g.stock) * g.cost;
        row.lastElementChild.textContent = raw === '' ? '—' : money(diff);
        if (raw === '') continue;
        lines.push({ id: g.id, log: g.log, expected: g.stock, cost: g.cost, counted: raw });
        effect += diff;
      }
      $('#portion-summary', el).textContent =
        t('Items checked', 'الأصناف المجرودة') +
        ' ' +
        lines.length +
        ' · ' +
        t('Profit change', 'تغير الربح') +
        ' ' +
        money(effect);
      return lines;
    };
    el.oninput = values;
    values();
  }
  async function packing(it) {
    await loadIngs();
    const stock = stockedIngs().filter((g) => !g.product_id);
    const el = form(
      packaging() + ' · ' + it.name,
      `${field('price', t('Takeaway and own delivery price for the first size (blank keeps menu price)', 'سعر السفري والتوصيل الخاص لأول حجم (فارغ لنفس سعر المنيو)'), it.takeaway_price, numeric())}
      <p class="muted">${t('Delivery includes platforms. Use once per order for shared bags. Choose a specific size for cups.', 'التوصيل يشمل المنصات. اختر مرة لكل طلب للأكياس المشتركة وحجم محدد للأكواب.')}</p>
      <div id="packs"></div>${button('add', t('+ Packaging item', '+ صنف تغليف'))}<div class="existing" id="pack-cost"></div>`,
      async (root) => {
        await api('/api/items/' + it.id + '/packaging', 'PUT', {
          price: val(root, 'price'),
          rules: values(),
        });
        await refresh();
        toast(tr('Saved'));
      }
    );
    const add = (r) =>
      $('#packs', el).insertAdjacentHTML(
        'beforeend',
        `<div class="cafe-fields">
      ${select('ing', packaging(), ingOptions(stock, r.ingredient_id))}
      ${field('qty', tr('Quantity'), r.qty ?? 1, 'type="number" step="any" min="0"')}
      ${select(
        'use',
        tr('Order type'),
        [
          ['both', t('Takeaway & delivery', 'سفري وتوصيل')],
          ['takeaway', tr('Takeaway')],
          ['delivery', tr('Delivery')],
        ]
          .map(([k, v]) => option(k, v, r.use))
          .join('')
      )}
      ${select('size', tr('Size'), option('', t('All sizes', 'كل الأحجام'), r.size) + it.sizes.map((z) => option(z.name, z.name, r.size)).join(''))}
      ${check('once', t('Once per order', 'مرة لكل طلب'), r.once)}${button('remove', tr('Remove'), 'small')}</div>`
      );
    const values = () =>
      $$('#packs > div', el).map((r) => ({
        ingredient_id: +val(r, 'ing'),
        qty: val(r, 'qty'),
        use: val(r, 'use'),
        size: val(r, 'size'),
        once: checked(r, 'once'),
      }));
    const cost = () =>
      ($('#pack-cost', el).innerHTML = (it.sizes.length ? it.sizes : [{ name: '' }])
        .map(
          (size) =>
            `<div>${esc(size.name)} ${['takeaway', 'delivery']
              .map(
                (kind) =>
                  tr(kind === 'takeaway' ? 'Takeaway' : 'Delivery') +
                  ' +' +
                  money(
                    values()
                      .filter((r) => (!r.size || r.size === size.name) && [kind, 'both'].includes(r.use))
                      .reduce(
                        (a, r) => a + (stock.find((g) => g.id === r.ingredient_id)?.cost || 0) * r.qty,
                        0
                      )
                  )
              )
              .join(' · ')}</div>`
        )
        .join(''));
    (it.packaging || []).forEach(add);
    cost();
    el.oninput = cost;
    $('[data-cafe=add]', el).onclick = () => {
      add({});
      cost();
    };
    $('#packs', el).onclick = (e) => {
      e.target.closest('button')?.parentElement.remove();
      cost();
    };
  }

  async function offerList() {
    const rules = await api('/api/items/offers');
    const m = modal({
      title: offers(),
      body: `<p class="muted">${t('Local café time. Offers apply automatically to menu items before tax and service. Extras, staff prices and platforms are excluded. Manual discounts do not stack.', 'بتوقيت المكان. العروض تلقائية قبل الضريبة والخدمة ولا تشمل الإضافات أو أسعار العاملين أو المنصات ولا تجمع مع الخصومات اليدوية.')}</p>
      ${button('add', t('+ New offer', '+ عرض جديد'), 'primary')}
      ${rules.map((r, i) => `<div class="cafe-fields"><div><b>${esc(r.name)}</b><br>${r.enabled ? tr('On') : tr('Off')} · ${esc([r.from, r.to, r.start, r.end].filter(Boolean).join(' · '))}</div>${button(i, tr('Edit'))}</div>`).join('')}`,
    });
    $('.modal-b', m.el).onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      m.close();
      offerForm(rules[+b.dataset.cafe] || { items: [], days: [], types: ['dine_in', 'takeaway'] });
    };
  }
  function offerForm(r) {
    const kinds = [
      ['percent', t('Percentage off', 'نسبة خصم')],
      ['fixed', t('Amount off per item', 'خصم مبلغ لكل صنف')],
      ['basket', t('Amount off once per order', 'خصم مرة واحدة للطلب')],
      ['price', t('Special price', 'سعر خاص')],
      ['free', t('Buy N, get one free', 'اشتر عدد وخذ واحد هدية')],
      ['combo', t('Combo price', 'سعر الكومبو')],
    ];
    const save = async (body) => {
      await api('/api/items/offers', 'POST', body);
      await refresh();
      await offerList();
    };
    const el = form(
      offers(),
      `<div class="grid2">${field('name', tr('Name'), r.name)}${select('kind', tr('Type'), kinds.map(([k, v]) => option(k, v, r.kind)).join(''))}
      ${field('value', t('Value or N', 'القيمة أو العدد'), r.value, numeric())}${field('min', t('Minimum eligible spend', 'الحد الأدنى لقيمة الأصناف المختارة'), r.min || 0, numeric())}
      ${field('from', tr('From'), r.from, 'type="date"')}${field('to', tr('To'), r.to, 'type="date"')}
      ${field('start', t('Start time', 'وقت البداية'), r.start, 'type="time"')}${field('end', t('End time', 'وقت النهاية'), r.end, 'type="time"')}</div>
      <div class="row wrap">${Array.from({ length: 7 }, (_, i) => check('day', new Date(2024, 0, 7 + i).toLocaleDateString(state.settings.language, { weekday: 'short' }), r.days.includes(i), i)).join('')}</div>
      <small class="muted">${t('Leave days empty for every day. Both dates are included.', 'اترك الأيام فارغة لكل الأيام. يشمل تاريخ البداية والنهاية.')}</small>
      <div class="row wrap">${[
        ['dine_in', tr('Dine in')],
        ['takeaway', tr('Takeaway')],
        ['delivery', own()],
      ]
        .map(([k, v]) => check('type', v, r.types.includes(k), k))
        .join('')}</div>
      <p id="offer-help" class="muted"></p>${field('search', tr('Search'), '', 'type="search"')}
      <div class="cafe-list">${views.menu.data.items.map((i) => check('item', i.name, r.items.includes(i.id), i.id)).join('')}</div>
      <div class="row spread">${check('enabled', t('Enabled', 'مفعّل'), r.enabled !== false)}${r.id ? button('delete', tr('Delete'), 'danger') : ''}</div>`,
      (root) =>
        save({
          ...Object.fromEntries(
            ['name', 'kind', 'value', 'min', 'from', 'to', 'start', 'end'].map((k) => [k, val(root, k)])
          ),
          id: r.id,
          enabled: checked(root, 'enabled'),
          items: chosen(root, 'item'),
          days: chosen(root, 'day'),
          types: chosen(root, 'type'),
        })
    );
    const help = () =>
      ($('#offer-help', el).textContent =
        val(el, 'kind') === 'combo'
          ? t('One of each selected item makes a combo.', 'صنف واحد من كل اختيار لتكوين الكومبو.')
          : val(el, 'kind') === 'free'
            ? t(
                'Add all items including the free one. The cheapest qualifying item is free.',
                'أضف كل الأصناف بما فيها الهدية. أرخص صنف مؤهل مجاناً.'
              )
            : t('Choose eligible items.', 'اختر الأصناف.'));
    $('[name=kind]', el).onchange = help;
    help();
    $('[name=search]', el).oninput = (e) =>
      $$('.cafe-list label', el).forEach(
        (l) => (l.hidden = !l.textContent.toLowerCase().includes(e.target.value.toLowerCase()))
      );
    if (r.id)
      $('[data-cafe=delete]', el).onclick = safe(async () => {
        if (await confirmBox(r.name, tr('Delete'))) {
          await save({ id: r.id, remove: true });
          el._close();
        }
      });
  }

  const currentCaptain = () => {
    const id = pos.captain ?? (on('captain_remember') ? posTable()?.captain_id : null);
    return state.settings.captains?.some((u) => u.id === id) ? id : pos.captain === 0 ? 0 : null;
  };
  const canAssign = () =>
    on('captains_on') && !isWaiter() && !pos.edit && pos.channel !== 'talabat' && counterType() === 'dine_in';
  function captainSelect(selected) {
    return select(
      'captain',
      captain() + (on('captain_required') ? ' *' : ''),
      option('', t('Choose a captain', 'اختر الكابتن'), selected) +
        (state.settings.captains || []).map((u) => option(u.id, u.name, selected)).join('')
    );
  }
  function captainEdit(o, after) {
    form(
      captain(),
      captainSelect(o.captain_id),
      async (el) => {
        await api('/api/orders/' + o.id + '/captain', 'POST', { id: val(el, 'captain') });
        await after();
      },
      tr('Save'),
      false
    );
  }
  const direct = () => pos.type === 'delivery' && pos.channel !== 'talabat';
  const toGo = () =>
    !direct() && counterType() === 'dine_in' && pos.channel !== 'talabat' && on('packaging_on');
  const availableRules = () => (pos.edit ? pos.edit.rules : state.menu?.offers || []);
  function promos(manual) {
    const rules = availableRules();
    if (!rules?.length || pos.channel === 'talabat') return { saving: 0, lines: [] };
    return CafePricing.evaluate(
      rules,
      pos.cart.map((l) => {
        const it = state.menu.items.find((it) => it.id === l.item_id);
        const extras = it?.options.filter((o) => l.options.includes(o.name)).reduce((n, o) => n + o.price, 0);
        return { ...l, extras };
      }),
      counterType(),
      roundMoney,
      manual
    );
  }
  function reprice() {
    if (pos.channel === 'talabat' || isSupermarket()) return;
    for (const l of pos.cart) {
      const item = state.menu.items.find((i) => i.id === l.item_id);
      if (!item) continue;
      if (!toGo()) l.to_go = false;
      if (on('packaging_on') || l.repriced) {
        const unit = lineUnit(item, l.options, l.size, l.grams, l.staff, l.to_go);
        l.unit = roundMoney(unit);
        l.repriced = true;
      }
    }
  }
  function cartHeader() {
    if (direct()) return delivery.cartSummary();
    return canAssign() ? captainSelect(currentCaptain()) : '';
  }
  function cartHandlers(el) {
    const picker = $('[name=captain]', el);
    if (picker)
      picker.onchange = () => {
        pos.captain = +picker.value;
        pos.attempt = '';
      };
    const edit = $('[data-cafe=address]', el);
    if (edit) edit.onclick = delivery.deliveryForm;
    for (const b of $$('[data-pack]', el))
      b.onclick = () => {
        const l = pos.cart[+b.dataset.pack];
        if (l.qty > 1) {
          l.qty--;
          pos.cart.splice(+b.dataset.pack + 1, 0, { ...l, to_go: !l.to_go, qty: 1 });
        } else l.to_go = !l.to_go;
        pos.attempt = '';
        drawCart();
      };
  }
  function line(l, i) {
    return toGo()
      ? `<button type="button" class="btn small" data-pack="${i}" aria-pressed="${!!l.to_go}">${l.to_go ? '✓ ' : '＋ '}${tr('Takeaway')}${l.qty > 1 ? ' ×1' : ''}</button>`
      : '';
  }
  async function kitchenAlerts() {
    const box = $('#b-cancellations');
    if (!box) return;
    const request = (box.sequence || 0) + 1;
    box.sequence = request;
    const alerts = await api('/api/prep/cancellations');
    if (!box.isConnected || request !== box.sequence) return;
    if (alerts.some((a) => !box.querySelector('[data-ack="' + a.id + '"]'))) beep();
    if (box.dataset.list === alerts.map((a) => a.id).join(',')) return;
    box.dataset.list = alerts.map((a) => a.id).join(',');
    box.innerHTML = alerts
      .map((a) => {
        const label =
          a.cancellation === 'partial'
            ? t('Cancel listed items only', 'إلغاء الأصناف التالية فقط')
            : t('Order cancelled', 'تم إلغاء الطلب');
        const heading = [
          label,
          orderNo(a.number),
          a.parent ? t('Original order ', 'الطلب الأصلي ') + orderNo(a.parent) : '',
          a.table_name,
          fmtDT(a.created_at),
        ]
          .filter(Boolean)
          .join(' · ');
        return `<section class="card kitchen-alert"><div class="row spread wrap"><strong>${esc(heading)}</strong>
        <button class="btn small" data-ack="${a.id}">${t('Acknowledge', 'تأكيد الاستلام')}</button></div>
        <ul>${a.items.map((i) => `<li><b>${i.qty} × ${esc(i.name)}</b>${i.to_go ? ' · ' + tr('Takeaway') : ''}${i.options.length ? ' + ' + esc(i.options.map((x) => x.name).join(', ')) : ''}${i.note ? ' · ' + esc(i.note) : ''}</li>`).join('')}</ul></section>`;
      })
      .join('');
    box.onclick = safe(async (e) => {
      const b = e.target.closest('[data-ack]');
      if (!b) return;
      await api('/api/prep/cancellations/' + b.dataset.ack + '/ack', 'POST', {});
      await kitchenAlerts();
    });
  }
  function checkChangePrinting(o) {
    if (!o.print_jobs?.length) return;
    const warn = () =>
      toast(
        t(
          'Check the printers and confirm staff received the change for order',
          'راجع الطابعات وتأكد أن العاملين استلموا التعديل على الطلب'
        ) +
          ' ' +
          orderNo(o.number),
        'err',
        10000
      );
    const check = async (remaining) => {
      try {
        const jobs = await api('/api/orders/' + o.id + '/print?jobs=' + o.print_jobs.join(','));
        if (
          jobs.length !== o.print_jobs.length ||
          jobs.some((j) => ['uncertain', 'failed'].includes(j.status))
        )
          return warn();
        if (jobs.some((j) => ['queued', 'sending'].includes(j.status))) {
          if (!remaining) return warn();
          setTimeout(() => check(remaining - 1), 1500);
        }
      } catch {
        warn();
      }
    };
    setTimeout(() => check(12), 1000);
  }
  return {
    t,
    on,
    kitchenAlerts,
    checkChangePrinting,
    settings,
    portions,
    stockTitle,
    packing,
    packaging,
    offers,
    offerList,
    canAssign,
    currentCaptain,
    captain,
    captainEdit,
    cartHeader,
    cartHandlers,
    direct,
    own,
    driver,
    fee,
    line,
    deliveryInfo: delivery.deliveryInfo,
    deliveryForm: delivery.deliveryForm,
    refreshDeliveryPayments: delivery.refreshDeliveryPayments,
    refreshCollections: delivery.refreshCollections,
    submit: delivery.submit,
    promos,
    reprice,
  };
})();
