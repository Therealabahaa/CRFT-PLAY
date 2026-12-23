'use strict';

const ownerTools = (() => {
  const t = say;
  const marginGoal = 20;
  const period = (from, to) => (from === to ? dLong(from) : dShort(from) + ' – ' + dLong(to));
  const amount = (n) => `<bdi dir="ltr">${money(n)}</bdi>`;
  const profitLabel = () => t('Profit check', 'مراجعة الربح');
  const span = (text) => `<span class="muted">${text}</span>`;
  const missing = (r) => r.issue || r.missing || r.ingredients.length || r.cost <= 0;
  const severity = (r, goal) =>
    missing(r) ? 'missing' : r.cost > r.sales ? 'loss' : r.margin < goal ? 'low' : 'ok';
  const labels = () => ({
    missing: t('Check costs', 'راجع التكلفة'),
    loss: t('Below cost', 'أقل من التكلفة'),
    low: t('Low margin', 'هامش منخفض'),
  });
  function advice(row, kind, menu) {
    if (row.issue === 'unset')
      return t('Set up stock or a recipe for this product.', 'حدّد مخزون الصنف أو مكوّنات الوصفة.');
    if (row.issue === 'empty')
      return t(
        'No usable quantities. Check the recipe and size.',
        'لا توجد كميات صالحة. راجع الوصفة والحجم.'
      );
    if (row.issue === 'disabled') return t('Check disabled ingredients.', 'راجع المكوّنات المعطّلة.');
    if (row.missing)
      return (
        t('Units sold without a recorded cost', 'الكمية المباعة بدون تكلفة مسجلة') +
        ' · ' +
        numFmt(row.missing)
      );
    if (kind === 'missing')
      return t('Check ingredients with zero cost.', 'راجع المكونات المسجّلة بتكلفة صفر.');
    return menu
      ? t('Review the price, quantities and units.', 'راجع السعر والكميات والوحدات.')
      : t('Review discounts, selling price and stock used.', 'راجع الخصومات وسعر البيع والمخزون المستخدم.');
  }

  async function check(from, to, filter = '') {
    const m = modal({
      title: profitLabel(),
      wide: true,
      body: `<div id="profit-check">${tr('Loading…')}</div>`,
    });
    const root = $('#profit-check', m.el);
    let data;
    try {
      data = await api(`/api/reports/profit-check?from=${from}&to=${to}`);
    } catch (err) {
      root.textContent = err.message;
      return;
    }
    if (!root.isConnected) return;
    const kinds = labels();
    root.innerHTML = `<div class="row wrap spread">
      <div class="seg"><button data-scope="sales">${t('Paid sales', 'المبيعات المدفوعة')}</button>
      ${data.menu ? `<button data-scope="menu">${t('Current menu', 'القائمة الحالية')}</button>` : ''}</div>
      <label class="check-goal">${t('Flag margins under', 'نبّهني لو الهامش أقل من')} <input id="check-goal" type="number" value="${marginGoal}" step="1" min="0" max="100">%</label>
    </div>
    <p class="muted" id="check-note"></p>
    <div class="check-filters"><input id="check-search" type="search" placeholder="${t('Search products or ingredients', 'بحث بالأصناف أو المكونات')}" aria-label="${t('Search products or ingredients', 'بحث بالأصناف أو المكونات')}">
      <select id="check-kind" aria-label="${t('Filter issues', 'تصفية المشكلات')}">
        <option value="">${t('All issues', 'كل المشكلات')}</option>
        ${['missing', 'loss', 'low'].map((k) => `<option value="${k}">${kinds[k]}</option>`).join('')}
      </select>
    </div><p id="check-count" role="status"></p><div id="check-rows"></div>
    <button class="btn" id="check-more">${t('Show more', 'عرض المزيد')}</button>`;
    const search = $('#check-search', root),
      kind = $('#check-kind', root),
      goal = $('#check-goal', root),
      more = $('#check-more', root);
    let scope = 'sales',
      limit = 30;
    kind.value = filter;
    function draw() {
      const menu = scope === 'menu';
      for (const b of $$('[data-scope]', root))
        b.setAttribute('aria-pressed', String(b.classList.toggle('on', b.dataset.scope === scope)));
      $('#check-note', root).textContent = menu
        ? t(
            'Base price before tax versus current cost per size, without extras. Changes apply to future sales.',
            'سعر كل حجم قبل الضريبة مقابل التكلفة الحالية، بدون إضافات. التعديلات تنطبق على المبيعات القادمة.'
          )
        : period(from, to) +
          ' · ' +
          t(
            'All payment methods. Margin compares sales after discounts and tax removal with recorded stock cost. Missing costs can overstate profit.',
            'كل طرق الدفع. الهامش بيقارن المبيعات بعد الخصم واستبعاد الضريبة بتكلفة المخزون المسجّلة. التكلفة الناقصة ممكن ترفع الربح الظاهر.'
          );
      const q = search.value.trim().toLowerCase(),
        threshold = goal.value === '' ? marginGoal : Math.min(100, Math.max(0, Number(goal.value)));
      const flags = data[scope]
        .map((r) => ({ ...r, kind: severity(r, threshold) }))
        .filter((r) => r.kind !== 'ok');
      const filtered = flags
        .filter(
          (r) =>
            (!kind.value || r.kind === kind.value) &&
            [r.name, ...r.ingredients].some((s) => String(s).toLowerCase().includes(q))
        )
        .sort(
          (a, b) =>
            ['missing', 'loss', 'low'].indexOf(a.kind) - ['missing', 'loss', 'low'].indexOf(b.kind) ||
            b.cost - b.sales - (a.cost - a.sales)
        );
      $('#check-count', root).innerHTML =
        t('Flagged', 'تحتاج مراجعة') +
        ' <bdi dir="ltr">' +
        filtered.length +
        ' / ' +
        data[scope].length +
        '</bdi>';
      $('#check-rows', root).innerHTML =
        filtered
          .slice(0, limit)
          .map(
            (r) => `<article class="check-row">
        <div><div class="row wrap"><strong><bdi>${esc(r.name)}</bdi></strong><span class="check-tag ${r.kind}">${kinds[r.kind]}</span></div>
        <p>${advice(r, r.kind, menu)} ${esc(r.ingredients.join(' · '))}</p>
        ${menu ? '' : span(tr('Sold') + ' × ' + numFmt(r.qty))}</div>
        <div class="check-money"><span>${menu ? t('Price', 'السعر') : tr('Sales')} <b>${amount(r.sales)}</b></span>
          <span>${t('Cost', 'التكلفة')} <b>${missing(r) ? '—' : amount(r.cost)}</b></span>
          <span>${t('Margin', 'الهامش')} <bdi>${r.margin === null ? '—' : r.margin + '%'}</bdi></span></div>
        ${menu && hasPerm('menu') ? `<button class="btn small" data-edit="${r.id}">${t('Review product', 'مراجعة الصنف')}</button>` : ''}
      </article>`
          )
          .join('') ||
        `<div class="empty">${!data[scope].length ? t('No products to check.', 'لا توجد أصناف للمراجعة.') : flags.length ? tr('Nothing matches') : t('No issues at this threshold.', 'لا توجد مشكلات عند هذا الحد.')}</div>`;
      more.hidden = filtered.length <= limit;
    }
    const reset = () => {
      limit = 30;
      draw();
    };
    search.oninput = goal.oninput = kind.onchange = reset;
    more.onclick = () => {
      limit += 30;
      draw();
    };
    for (const b of $$('[data-scope]', root))
      b.onclick = () => {
        scope = b.dataset.scope;
        kind.value = search.value = '';
        reset();
      };
    $('#check-rows', root).onclick = safe(async (e) => {
      const btn = e.target.closest('[data-edit]');
      if (!btn) return;
      m.close();
      await go('menu');
      if (state.view !== views.menu) return;
      const item = views.menu.data?.items.find((i) => i.id === Number(btn.dataset.edit));
      if (item) await itemModal(item);
    });
    draw();
  }

  function summary(d) {
    const c = d.current,
      prev = d.previous,
      day = d.from === d.to;
    const kpi = (label, value, sub, cls = '') =>
      `<div class="card dash-stat ${cls}"><span>${label}</span><strong>${value}</strong><small>${sub}</small></div>`;
    const change = (n, p) =>
      t('Previous', 'السابق') + ' ' + amount(p) + ' ' + (n === p ? '' : n > p ? '↗' : '↘');
    const periods = day ? d.trend : fillDays(d.from, d.to, d.trend);
    const peak = periods.reduce((a, b) => (b.sales > a.sales ? b : a), { sales: 0 });
    const peakTime =
      peak.sales > 0 ? (day ? hLabel(peak.h) + ' – ' + hLabel((peak.h + 1) % 24) : dLong(peak.d)) : '';
    const action = (key, label, hint, count, severity = '') =>
      `<button class="dash-link ${severity}" data-jump="${key}"><span><strong>${label}</strong><small>${hint}</small></span><b>${count}</b></button>`;
    const alert = d.incomplete || c.missing_costs;
    const warnings = [
      c.cash_short < 0 &&
        action(
          'staff',
          t('Cash shortage', 'عجز الدرج'),
          t('Check closed shifts by cashier', 'راجع الورديات المغلقة لكل كاشير'),
          amount(-c.cash_short),
          'urgent'
        ),
      alert &&
        action(
          'missing',
          t('Missing product costs', 'تكاليف أصناف ناقصة'),
          t('Check costs before relying on profit', 'راجع التكاليف قبل الاعتماد على الربح'),
          alert,
          'urgent'
        ),
      d.losses &&
        action(
          'loss',
          t('Products sold below cost', 'أصناف بيعت بأقل من التكلفة'),
          t('Review prices and discounts', 'راجع الأسعار والخصومات'),
          d.losses,
          'urgent'
        ),
      !alert &&
        c.net < 0 &&
        action(
          'costs',
          t('Net loss', 'صافي الخسارة'),
          t('Review expenses and stock costs', 'راجع المصروفات وتكاليف المخزون'),
          amount(-c.net),
          'urgent'
        ),
      d.stock.unavailable &&
        action(
          'out',
          tr('Out of stock'),
          t('View unavailable stock now', 'اعرض الأصناف غير المتوفرة حاليًا'),
          d.stock.unavailable,
          'urgent'
        ),
      d.stock.low &&
        action(
          'low',
          tr('Running low'),
          t('Open the current restock list', 'افتح قائمة إعادة الشراء الحالية'),
          d.stock.low
        ),
      c.waste > prev.waste &&
        action(
          'costs',
          t('Waste cost increased', 'تكلفة الهالك زادت'),
          t('Review waste by reason', 'راجع الهالك حسب السبب'),
          '+' + amount(c.waste - prev.waste)
        ),
    ].filter(Boolean);
    return `${loungeReports.now()}<div class="dash-kpis">
      ${kpi(t('Total income', 'إجمالي الإيراد'), amount(c.sales), change(c.sales, prev.sales), 'dash-lead')}
      ${kpi(t('Net profit', 'صافي الربح'), amount(c.net), alert ? t('Costs incomplete · check profit', 'تكاليف ناقصة · راجع الربح') : change(c.net, prev.net), alert ? 'dash-warning' : c.net < 0 ? 'dash-loss' : '')}
      ${kpi(t('Playtime', 'وقت اللعب'), amount(d.play.revenue), t(`${loungeUI.short(d.play.minutes)} played · ${d.play.sessions} group${d.play.sessions === 1 ? '' : 's'}`, `لعبوا ${loungeUI.short(d.play.minutes)} · ${d.play.sessions} مجموعة`))}
      ${kpi(t('Drinks & snacks', 'المشروبات والسناكس'), amount(d.play.drinks), change(d.play.drinks, d.previous_play.drinks))}
    </div>
    <div class="dash-grid">
      <section class="card dash-watch">
        <div class="row spread"><h3>${t('Needs attention', 'يحتاج متابعة')}</h3>
          ${warnings.length ? `<span class="dash-badge">${warnings.length}</span>` : ''}</div>
        ${warnings.join('') || `<p class="dash-clear">✓ ${t('No active stock, profit or cash alerts.', 'لا توجد تنبيهات للمخزون أو الأرباح أو النقدية حاليًا.')}</p>`}
        <button class="btn small" data-jump="costs">${t('View profit & costs', 'عرض الربح والتكاليف')}</button>
      </section>
      <div class="rp-stack">
        <section class="card dash-peak">
          <div class="row spread wrap"><h3>${day ? t('Best hour', 'أعلى ساعة دخل') : t('Best day', 'أعلى يوم دخل')}</h3>
          <button class="btn small" data-jump="reports">${t('Full report', 'التقرير الكامل')}</button></div>
          ${peakTime ? `<div class="row spread wrap"><strong>${peakTime}</strong>${amount(peak.sales)}</div>` : span(tr('No sales in this period'))}
        </section>
        <section class="card dash-best">
          <div class="row spread wrap"><h3>${t('Top drinks & snacks', 'أكتر مشروبات وسناكس اتباعت')}</h3>
          <button class="btn small" data-jump="products">${t('All products', 'كل الأصناف')}</button></div>
          ${d.best.map((p) => `<div class="dash-rank"><bdi>${esc(p.name)}</bdi>${span('× ' + numFmt(p.qty))}<b>${amount(p.sales)}</b></div>`).join('') || `<p class="muted">${tr('No sales in this period')}</p>`}
        </section>
      </div>
    </div>`;
  }
  views.dashboard = {
    get title() {
      return t('Dashboard', 'لوحة المتابعة');
    },
    icon: '📊',
    perm: 'reports',
    hidden: () => !isOwner() || !planOk('pro'),
    async render(el) {
      if (!isOwner()) return go('reports');
      el.className = 'rp owner-dash';
      el.innerHTML = `<div class="page-head"><h2>${t('Owner dashboard', 'لوحة المالك')}</h2>
       <div class="row wrap">
       <select id="dash-period" aria-label="${t('Period', 'الفترة')}">${REP_PRESETS.slice(0, 4)
         .map(([key, label]) => `<option value="${key}">${label}</option>`)
         .join('')}</select>
       <button class="btn" data-jump="reports">${tr('Reports')}</button>
       <button class="btn primary" data-jump="profit">${profitLabel()}</button></div></div>
       <div class="row spread wrap dash-context"><span class="muted" id="dash-date"></span><button class="btn small" id="dash-refresh">${tr('Refresh')}</button></div>
       <div id="dash-body"></div>`;
      const picker = $('#dash-period', el),
        body = $('#dash-body', el),
        refresh = $('#dash-refresh', el);
      let timer,
        version = 0;
      const load = async () => {
        const id = ++version;
        const [from, to] = presetRange(picker.value);
        refresh.disabled = true;
        try {
          const data = await api(`/api/reports/dashboard?from=${from}&to=${to}`);
          if (id !== version || !el.isConnected) return;
          $('#dash-date', el).textContent =
            period(from, to) +
            ' · ' +
            t('Previous', 'السابق') +
            ' ' +
            (from === to ? dShort(data.prev_from) : period(data.prev_from, data.prev_to));
          const focus = body.contains(document.activeElement) ? document.activeElement.dataset.jump : null;
          body.innerHTML = summary(data);
          if (focus) $('[data-jump="' + focus + '"]', body)?.focus({ preventScroll: true });
        } catch (error) {
          if (id === version) body.textContent = error.message;
        } finally {
          if (id === version) refresh.disabled = false;
        }
      };
      picker.onchange = refresh.onclick = load;
      el.addEventListener(
        'click',
        safe(async (e) => {
          const key = e.target.closest('[data-jump]')?.dataset.jump;
          if (!key) return;
          const [from, to] = presetRange(picker.value);
          if (key === 'rooms') return go('tables');
          if (key === 'profit') return check(from, to);
          if (key === 'missing' || key === 'loss') return check(from, to, key);
          if (['reports', 'products', 'costs', 'staff'].includes(key)) {
            views.reports.openSection = {
              reports: 'overview',
              products: 'products',
              costs: 'profit',
              staff: 'staff',
            }[key];
            Object.assign(rep, { from, to, preset: picker.value, method: '' });
            return go('reports');
          }
          Object.assign(inv, {
            tab: 'stock',
            availability: key === 'out' ? 'out' : 'in',
            filter: 'all',
            q: '',
          });
          await go('inventory');
          if (key === 'low' && state.view === views.inventory) {
            const alerts = $('#stk-alert-toggle');
            if (alerts && !alerts.hidden && alerts.getAttribute('aria-expanded') !== 'true') {
              // Show the warning for this visit without changing the saved stock preference.
              alerts.setAttribute('aria-expanded', 'true');
              drawStockTop();
            }
          }
        })
      );
      this.refresh = (event) => {
        if (['prep', 'phone', 'attendance'].includes(event)) return;
        clearTimeout(timer);
        timer = setTimeout(load, 500);
      };
      this.stop = () => {
        clearTimeout(timer);
        version++;
      };
      await load();
    },
  };
  return { check, marginGoal };
})();
