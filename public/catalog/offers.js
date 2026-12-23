'use strict';

// 🏷 Menu offers: the list, the form, and what they take off the order on the screen.
const offersUI = (() => {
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
    `<button type="button" class="btn ${kind}" data-offer="${key}">${label}</button>`;
  const form = (title, body, save, caption = tr('Save')) => {
    const m = modal({
      title,
      wide: true,
      body: `<div class="offer-form">${body}</div>`,
      footer: `<button class="btn" data-close>${tr('Cancel')}</button>${button('submit', caption, 'primary')}`,
    });
    const submit = $('[data-offer=submit]', m.el);
    submit.onclick = safe(async () => {
      if ((await save(m.el)) !== false) m.close();
    });
    return m.el;
  };
  const title = () => say('Offers', 'العروض');
  const refresh = async () => {
    await loadMenu(true);
    if (state.view === views.menu) await state.view.refresh();
  };
  // The switch in Settings → Sales.
  function settings(anchor, save) {
    anchor.insertAdjacentHTML('afterend', '<section class="card offer-options"></section>');
    const box = anchor.nextElementSibling;
    const render = () =>
      (box.innerHTML = `<h3>${say('Order options', 'خيارات الطلبات')}</h3>
        <div>${check('offers_on', say('Scheduled menu offers', 'عروض المنيو المجدولة'), settingOn('offers_on'))}
        <small class="muted">${say('Create automatic discounts from Menu → Offers.', 'أنشئ خصومات تلقائية من المنيو ← العروض.')}</small></div>`);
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
        $('input', box).focus();
      }
    });
  }

  async function offerList() {
    const rules = await api('/api/items/offers');
    const m = modal({
      title: title(),
      body: `<p class="muted">${say('Local time. Offers apply automatically to menu items before tax and service. Extras and staff prices are excluded. Manual discounts do not stack.', 'بتوقيت المكان. العروض تلقائية قبل الضريبة والخدمة ولا تشمل الإضافات أو أسعار العاملين ولا تجمع مع الخصومات اليدوية.')}</p>
      ${button('add', say('+ New offer', '+ عرض جديد'), 'primary')}
      ${rules.map((r, i) => `<div class="offer-row"><div><b>${esc(r.name)}</b><br>${r.enabled ? tr('On') : tr('Off')} · ${esc([r.from, r.to, r.start, r.end].filter(Boolean).join(' · '))}</div>${button(i, tr('Edit'))}</div>`).join('')}`,
    });
    $('.modal-b', m.el).onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      m.close();
      offerForm(rules[+b.dataset.offer] || { items: [], days: [], types: ['dine_in', 'takeaway'] });
    };
  }
  function offerForm(r) {
    const kinds = [
      ['percent', say('Percentage off', 'نسبة خصم')],
      ['fixed', say('Amount off per item', 'خصم مبلغ لكل صنف')],
      ['basket', say('Amount off once per order', 'خصم مرة واحدة للطلب')],
      ['price', say('Special price', 'سعر خاص')],
      ['free', say('Buy N, get one free', 'اشتر عدد وخذ واحد هدية')],
      ['combo', say('Combo price', 'سعر الكومبو')],
    ];
    const save = async (body) => {
      await api('/api/items/offers', 'POST', body);
      await refresh();
      await offerList();
    };
    const el = form(
      title(),
      `<div class="grid2">${field('name', tr('Name'), r.name)}${select('kind', tr('Type'), kinds.map(([k, v]) => option(k, v, r.kind)).join(''))}
      ${field('value', say('Value or N', 'القيمة أو العدد'), r.value, numeric())}${field('min', say('Minimum eligible spend', 'الحد الأدنى لقيمة الأصناف المختارة'), r.min || 0, numeric())}
      ${field('from', tr('From'), r.from, 'type="date"')}${field('to', tr('To'), r.to, 'type="date"')}
      ${field('start', say('Start time', 'وقت البداية'), r.start, 'type="time"')}${field('end', say('End time', 'وقت النهاية'), r.end, 'type="time"')}</div>
      <div class="row wrap">${Array.from({ length: 7 }, (_, i) => check('day', new Date(2024, 0, 7 + i).toLocaleDateString(state.settings.language, { weekday: 'short' }), r.days.includes(i), i)).join('')}</div>
      <small class="muted">${say('Leave days empty for every day. Both dates are included.', 'اترك الأيام فارغة لكل الأيام. يشمل تاريخ البداية والنهاية.')}</small>
      <div class="row wrap">${[
        ['dine_in', say('Rooms', 'الأوض')],
        ['takeaway', tr('Quick sale')],
      ]
        .map(([k, v]) => check('type', v, r.types.includes(k), k))
        .join('')}</div>
      <p id="offer-help" class="muted"></p>${field('search', tr('Search'), '', 'type="search"')}
      <div class="offer-items">${views.menu.data.items.map((i) => check('item', i.name, r.items.includes(i.id), i.id)).join('')}</div>
      <div class="row spread">${check('enabled', say('Enabled', 'مفعّل'), r.enabled !== false)}${r.id ? button('delete', tr('Delete'), 'danger') : ''}</div>`,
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
          ? say('One of each selected item makes a combo.', 'صنف واحد من كل اختيار لتكوين الكومبو.')
          : val(el, 'kind') === 'free'
            ? say(
                'Add all items including the free one. The cheapest qualifying item is free.',
                'أضف كل الأصناف بما فيها الهدية. أرخص صنف مؤهل مجاناً.'
              )
            : say('Choose eligible items.', 'اختر الأصناف.'));
    $('[name=kind]', el).onchange = help;
    help();
    $('[name=search]', el).oninput = (e) =>
      $$('.offer-items label', el).forEach(
        (l) => (l.hidden = !l.textContent.toLowerCase().includes(e.target.value.toLowerCase()))
      );
    if (r.id)
      $('[data-offer=delete]', el).onclick = safe(async () => {
        if (await confirmBox(r.name, tr('Delete'))) {
          await save({ id: r.id, remove: true });
          el._close();
        }
      });
  }

  const availableRules = () => (pos.edit ? pos.edit.rules : state.menu?.offers || []);
  function promos(manual) {
    const rules = availableRules();
    if (!rules?.length) return { saving: 0, lines: [] };
    return OfferPricing.evaluate(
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
  return { title, settings, offerList, promos };
})();
