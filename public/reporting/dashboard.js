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

  // the busiest hour of the period, from the minutes played in each hour
  function busiest(hours) {
    const most = Math.max(...hours);
    return most > 0 ? hourSpan(hours.indexOf(most)) : '';
  }
  function summary(d) {
    const c = d.current,
      prev = d.previous,
      play = d.play;
    const kpi = (label, value, sub, cls = '') =>
      `<div class="card dash-stat ${cls}"><span>${label}</span><strong>${value}</strong><small>${sub}</small></div>`;
    const change = (n, p) =>
      t('Previous', 'السابق') + ' ' + amount(p) + ' ' + (n === p ? '' : n > p ? '↗' : '↘');
    const action = (key, label, hint, count, severity = '') =>
      `<button class="dash-link ${severity}" data-jump="${key}"><span><strong>${label}</strong><small>${hint}</small></span><b>${count}</b></button>`;
    const unpriced = d.incomplete || c.missing_costs;
    const warnings = [
      d.requests &&
        action(
          'reservations',
          t('Bookings waiting for an answer', 'حجوزات مستنية رد'),
          t('Accept or refuse them', 'اقبلها أو ارفضها'),
          d.requests,
          'urgent'
        ),
      c.cash_short < 0 &&
        action(
          'staff',
          t('Cash shortage', 'عجز الدرج'),
          t('Check closed shifts by cashier', 'راجع الورديات المغلقة لكل كاشير'),
          amount(-c.cash_short),
          'urgent'
        ),
      play.owed &&
        action(
          'rooms',
          t('Played but not paid yet', 'وقت لعب لسه مدفعش'),
          t('Take the payment in Rooms', 'حصّله من شاشة الأوض'),
          amount(play.owed),
          'urgent'
        ),
      play.cancelled &&
        action(
          'time',
          t('Time cancelled without paying', 'وقت اتلغى من غير حساب'),
          loungeUI.short(play.cancelled_minutes),
          play.cancelled
        ),
      d.maintenance &&
        action(
          'rooms',
          t('Rooms under maintenance', 'أوض في الصيانة'),
          t('Not earning until they are back', 'مبتجيبش فلوس لحد ما ترجع'),
          d.maintenance
        ),
      !unpriced &&
        c.net < 0 &&
        action(
          'costs',
          t('Net loss', 'صافي الخسارة'),
          t('Review expenses and costs', 'راجع المصروفات والتكاليف'),
          amount(-c.net),
          'urgent'
        ),
      d.stock.unavailable &&
        action(
          'out',
          t('Drinks & snacks out of stock', 'مشروبات وسناكس خلصت'),
          t('See what to buy', 'شوف اللي محتاج يتشرى'),
          d.stock.unavailable
        ),
      d.stock.low &&
        action(
          'low',
          t('Drinks & snacks running low', 'مشروبات وسناكس قربت تخلص'),
          t('Open the restock list', 'افتح قائمة إعادة الشراء'),
          d.stock.low
        ),
      (unpriced || d.losses) &&
        action(
          unpriced ? 'missing' : 'loss',
          unpriced
            ? t('Drinks & snacks with no cost', 'مشروبات وسناكس من غير تكلفة')
            : t('Sold for less than they cost', 'اتباعت بأقل من تكلفتها'),
          unpriced
            ? t('The profit looks higher than it is', 'الربح باين أعلى من الحقيقي')
            : t('Review prices and discounts', 'راجع الأسعار والخصومات'),
          unpriced || d.losses
        ),
    ].filter(Boolean);
    const peak = busiest(play.hours);
    const day = (ms) =>
      new Date(ms).toDateString() === new Date().toDateString() ? '' : t('Tomorrow', 'بكرة') + ' ';
    const next = d.upcoming
      .map(
        (b) =>
          `<div class="dash-rank"><bdi>${esc(b.name)}</bdi><span class="muted">${esc(b.room)}</span><b>${day(b.start_at)}${loungeUI.time(b.start_at)}</b></div>`
      )
      .join('');
    const all = (key, label) => `<button class="btn small" data-jump="${key}">${label}</button>`;
    return `<div id="dash-now">${loungeReports.now()}</div><div class="dash-kpis">
      ${kpi(t('Total income', 'إجمالي الإيراد'), amount(c.sales), change(c.sales, prev.sales), 'dash-lead')}
      ${kpi(t('Playtime', 'وقت اللعب'), amount(play.revenue), t(`${loungeUI.short(play.minutes)} played · ${play.sessions} group${play.sessions === 1 ? '' : 's'}`, `لعبوا ${loungeUI.short(play.minutes)} · ${play.sessions} مجموعة`))}
      ${kpi(t('Rooms in use', 'إشغال الأوض'), play.used_pct === null ? '—' : play.used_pct + '%', amount(play.per_hour) + ' ' + t('earned per hour', 'دخل الساعة'))}
      ${kpi(t('Net profit', 'صافي الربح'), amount(c.net), change(c.net, prev.net), c.net < 0 ? 'dash-loss' : '')}
    </div>
    <div class="dash-grid">
      <div class="rp-stack">
        <section class="card"><div class="row spread wrap"><h3>${t('Playtime by room', 'وقت اللعب لكل أوضة')}</h3>${all('time', t('Rooms report', 'تقرير الأوض'))}</div>
          ${loungeReports.roomBars(play)}</section>
        <section class="card dash-watch">
          <div class="row spread"><h3>${t('Needs attention', 'يحتاج متابعة')}</h3>
            ${warnings.length ? `<span class="dash-badge">${warnings.length}</span>` : ''}</div>
          ${warnings.join('') || `<p class="dash-clear">✓ ${t('Everything looks fine.', 'كله تمام.')}</p>`}
        </section>
      </div>
      <div class="rp-stack">
        <section class="card"><div class="row spread wrap"><h3>${t('Busy hours', 'ساعات الزحمة')}</h3>${peak ? `<span class="muted">${t('Busiest', 'الأزحم')} ${peak}</span>` : ''}</div>
          ${loungeReports.busyChart(d)}</section>
        ${next ? `<section class="card"><div class="row spread wrap"><h3>${t('Next bookings', 'الحجوزات الجاية')}</h3>${all('reservations', t('All bookings', 'كل الحجوزات'))}</div>${next}</section>` : ''}
        <section class="card dash-best">
          <div class="row spread wrap"><h3>${t('Drinks & snacks', 'المشروبات والسناكس')} <span class="muted">${amount(play.drinks)}</span></h3>
          ${all('products', t('Details', 'التفاصيل'))}</div>
          ${d.best.map((p) => `<div class="dash-rank"><bdi>${esc(p.name)}</bdi>${span('× ' + numFmt(p.qty))}<b>${amount(p.sales)}</b></div>`).join('') || `<p class="muted">${t('Nothing sold in this period', 'مفيش حاجة اتباعت في الفترة دي')}</p>`}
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
       <button class="btn" id="dash-refresh">${tr('Refresh')}</button>
       <button class="btn primary" data-jump="reports">${tr('Reports')}</button></div></div>
       <p class="muted dash-context" id="dash-date"></p>
       <div id="dash-body"></div>`;
      bindTips(el);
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
          if (key === 'reservations') return go('reservations');
          if (key === 'missing' || key === 'loss') return check(from, to, key);
          if (['reports', 'time', 'products', 'costs', 'staff'].includes(key)) {
            views.reports.openSection = {
              reports: 'overview',
              time: 'rooms',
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
