'use strict';

// Tables share the same numeric values on screen, on paper and in the workbook.
const CafeReports = (() => {
  const t = cafeUI.t;
  const net = () => t('Net item sales', 'صافي مبيعات الأصناف');
  const stock = () => t('Stock cost', 'تكلفة المخزون');
  const pack = () => t('Packaging', 'التغليف');
  const before = () => t('Before discounts', 'قبل الخصومات');
  const promo = () => t('Menu offers', 'عروض المنيو');
  const saving = () => t('Taken off', 'قيمة الخصم');
  const title = () => t('Sales breakdown', 'تفاصيل المبيعات');
  const kind = (k) => (k === 'talabat' ? t('Delivery platforms', 'منصات التوصيل') : MIX_LABEL[k] || k);
  const status = (k) =>
    ({
      waiting: tr('New'), preparing: tr('Preparing'), ready: tr('Ready'), done: tr('👋 Handed over'),
      out: t('Dispatched', 'خرج للتوصيل'),
      delivered: t('Delivered', 'تم التوصيل'),
      failed: t('Failed', 'تعذر التوصيل'),
      cancelled: tr('Cancelled'),
      unpaid: tr('Unpaid'),
      paid: tr('Paid'),
      voided: t('Voided', 'ملغي'),
      refunded: t('Refunded', 'مرتجع'),
      edit: t('Order edit', 'تعديل الطلب'),
      cancel: tr('Cancelled'),
      refund: t('Refund', 'مرتجع'),
      partial_return: t('Partial return', 'مرتجع جزئي'),
      send: t('Dispatched', 'خرج للتوصيل'),
      retry: t('Retry', 'إعادة المحاولة'),
      deliver: t('Delivered', 'تم التوصيل'),
      captain: t('Reassigned', 'تغيير الكابتن'),
      collect: t('Driver cash received', 'تحصيل من الطيار'),
    })[k] || k;
  const cash = (v) => (v == null ? '—' : money(roundMoney(v)));
  function sources(c) {
    return [
      [promo(), c.offer_saving],
      [t('Shop offers', 'عروض المتجر'), c.market_saving],
      [t('Platform discounts', 'خصومات المنصات'), c.platform_saving],
      [t('Manual discounts', 'خصومات يدوية'), c.manual_saving],
      [t('Loyalty points', 'نقاط الولاء'), c.points_saving],
    ].filter(([, v]) => v);
  }
  function statement(c) {
    return [
      [t('Items before discounts', 'الأصناف قبل الخصومات'), c.before_discounts],
      ...sources(c).map(([label, value]) => [label, -value]),
      [tr('Service charge'), c.service],
      [cafeUI.fee(), c.delivery_fees],
      [t('Tax included in prices', 'ضريبة مشمولة في الأسعار'), -c.included_tax],
      [t('Payment adjustments', 'تسويات الدفع'), c.payment_adjustment],
      [tr('Net sales'), c.sales, true],
      [t('Ingredients and goods', 'المكونات والبضاعة'), -roundMoney(c.cogs + c.variance - c.packaging)],
      [pack(), -c.packaging],
      [t('Stock check adjustment', 'تسوية الجرد'), c.variance],
      [tr('Gross profit'), c.gross, true],
      [tr('Waste'), -c.waste],
      [tr('Free drinks'), -c.staff_drink_cost],
      [t('Driver costs', 'تكاليف الطيارين'), -c.driver_costs],
      [tr('Delivery commission'), -c.commission],
      [t('Payment fees', 'رسوم وسائل الدفع'), -c.payment_fees],
      [tr('Operating expenses'), -roundMoney(c.op_expenses - (c.monthly_share || 0))],
      [t('Daily share of monthly bills', 'نصيب الفترة من الفواتير الشهرية'), -c.monthly_share],
      [tr('Manual cash out'), -c.manual_cash_out],
      [tr('Net profit'), c.net, true],
    ].filter(([, v, sum], i) => v || sum || i === 0);
  }
  function profit(c, pdf = false) {
    const rows = statement(c);
    const markup = rows
      .map(([name, v, sum]) => {
        const value = (v < 0 ? '−' : '') + cash(Math.abs(v));
        if (pdf) return `<tr class="${sum ? 'b' : ''}"><td>${esc(name)}</td><td class="right">${esc(value)}</td></tr>`;
        const last = name === tr('Net profit');
        return `<div class="pl ${sum ? 'sum' : ''} ${last ? 'net' : ''} ${last && v < 0 ? 'loss' : ''}"><span>${esc(name)}</span><span><b>${esc(value)}</b>${sum && c.sales > 0 && name !== tr('Net sales') ? `<small class="muted">${Math.round((v * 1000) / c.sales) / 10}%</small>` : ''}</span></div>`;
      })
      .join('');
    const info = [
      [tr('Discounts given'), c.discounts],
      [tr('Cost of goods sold'), c.cogs],
      [t('Tax collected', 'الضرائب المحصلة'), c.tax],
      [t('Paid excluding tips', 'المدفوع بدون الإكراميات'), c.paid],
      [tr('Tips'), c.tips],
      [t('Wages in expenses', 'الرواتب ضمن المصروفات'), c.labour],
      ...Object.entries(feeLabels()).map(([key, label]) => [label, c[key + '_fees']]),
    ]
      .filter(([, v]) => v)
      .map(([k, v]) => esc(k) + ' ' + esc(cash(v)))
      .join(' · ');
    return (pdf ? '<table>' + markup + '</table>' : markup) + `<p class="muted rp-note">${info}</p>`;
  }
  const dataset = (name, headers, rows, amounts = [], sheet = name) => ({ name, headers, rows, amounts, sheet });
  const stockItem = () => t('Stock item', 'صنف المخزون');
  const bought = () => t('Qty bought', 'الكمية المشتراة');
  const spend = () => t('Purchase cost', 'تكلفة الشراء');
  const used = () => t('Used in sales', 'المستخدم في المبيعات');
  const linkedCost = () => t('Full item cost', 'تكلفة الأصناف كاملة');
  const linkedProfit = () => t('Gross profit on sales', 'مجمل ربح المبيعات');
  const afterCheck = () => t('After stock check', 'بعد تسوية الجرد');
  const supplier = () => t('Supplier', 'المورد');
  const stockNote = () =>
    t(
      'Gross profit uses paid sales after discounts and tax, less all recorded ingredients and packaging. Sales may use earlier stock. A latte appears under both beans and milk, so do not add profits across rows.',
      'مجمل الربح يساوي صافي المبيعات المدفوعة بعد الخصومات واستبعاد الضريبة مطروحًا منه تكلفة كل المكونات والتغليف المسجلة. قد تشمل المبيعات مخزونًا سابقًا. يظهر اللاتيه مع البن ومع الحليب، لذلك لا تجمع أرباح الصفوف.'
    );
  function stockQty(x, n) {
    if (n == null) return '—';
    const big = Math.abs(n) >= 1000 && x.price_unit !== x.unit;
    return (
      (big ? n / 1000 : n).toLocaleString(document.documentElement.lang, { maximumFractionDigits: big ? 7 : 4 }) +
      ' ' +
      tr(big ? x.price_unit : x.unit)
    );
  }
  function stockSummary(items) {
    const checked = items.some((x) => x.variance);
    return dataset(
      t('Purchases and related sales', 'المشتريات والمبيعات المرتبطة بها'),
      [stockItem(), bought(), spend(), used(), net(), linkedCost(), linkedProfit(), ...(checked ? [afterCheck()] : [])],
      items.map((x) => [
        x.name,
        stockQty(x, x.bought),
        x.spend,
        stockQty(x, x.used),
        x.units ? x.sales : null,
        x.units ? x.cost : null,
        x.profit,
        ...(checked ? [x.adjusted_profit] : []),
      ]),
      [2, 4, 5, 6, 7],
      'Stock items'
    );
  }
  function stockTools(s) {
    if (!s.items.length) return '';
    const hint = t('Search stock items or suppliers', 'ابحث عن صنف مخزون أو مورد');
    return `<div class="row wrap stock-tools"><input type="search" data-stock-search placeholder="${hint}" aria-label="${hint}">
      <select data-stock-filter aria-label="${t('Stock activity', 'حركة المخزون')}"><option value="bought">${t('Purchased in this period', 'مشتريات الفترة')}</option>
      <option value="all" ${s.bought_items ? '' : 'selected'}>${t('All stock activity', 'كل حركات المخزون')}</option></select></div>
      <p role="status" class="rp-note" data-stock-status></p><div data-stock-results></div>`;
  }
  function bindStock(body, r) {
    const el = $('[data-panel=purchases]', body);
    if (!el || !r.stock_report?.items.length) return;
    const input = $('[data-stock-search]', el),
      filter = $('[data-stock-filter]', el),
      target = $('[data-stock-results]', el);
    function refresh() {
      const needle = input.value.trim().toLowerCase();
      const rows = r.stock_report.items.filter(
        (x) =>
          (filter.value === 'all' || x.receipts.length) &&
          (!needle ||
            x.name.toLowerCase().includes(needle) ||
            x.receipts.some((p) => p.supplier?.toLowerCase().includes(needle)))
      );
      $('[data-stock-status]', el).textContent = rows.length
        ? rows.length +
          ' · ' +
          t('Choose an item to see its receipts and sales.', 'اختر صنفًا لعرض فواتير الشراء والمبيعات.')
        : t('No matching stock items.', 'لا توجد أصناف مطابقة.');
      target.innerHTML = rows.length ? renderTable(stockSummary(rows)) : '';
      $$('tbody tr', target).forEach((row, i) => {
        const button = document.createElement('button');
        button.className = 'stock-link';
        button.type = 'button';
        button.dataset.stockId = rows[i].id;
        button.textContent = rows[i].name;
        button.onclick = () => stockDetail(rows[i], r);
        row.cells[0].replaceChildren(button);
      });
    }
    input.oninput = filter.onchange = refresh;
    el.ontoggle = () => {
      if (el.open && !target.childElementCount) refresh();
    };
    if (el.open) refresh();
  }
  function stockDetail(x, r) {
    const qty = (n) => stockQty(x, n);
    const productTable = dataset(
      t('Paid menu items using this ingredient', 'أصناف المنيو المدفوعة التي استخدمت المكون'),
      [
        tr('Item'),
        t('Qty', 'الكمية'),
        used(),
        t('Ingredient cost', 'تكلفة المكون'),
        tr('Discounts'),
        net(),
        linkedCost(),
        tr('Gross profit'),
      ],
      x.products.map((p) => [p.name, p.units, qty(p.used), p.used_cost, p.discount, p.sales, p.cost, p.profit]),
      [3, 4, 5, 6, 7]
    );
    const bills = dataset(
      t('Supplier receipts', 'فواتير الشراء'),
      [
        tr('Date'),
        '#',
        supplier(),
        t('Pack size', 'حجم العبوة'),
        bought(),
        spend(),
        t('Payment status', 'حالة السداد'),
      ],
      x.receipts.map((p) => [
        p.date,
        p.id,
        p.supplier || '—',
        [p.purchase_qty, p.purchase_unit ? tr(p.purchase_unit) : '', '×', qty(p.size)].filter(Boolean).join(' '),
        qty(p.base_qty),
        p.total_cost,
        p.paid ? tr('Paid') : tr('Unpaid'),
      ]),
      [5]
    );
    const facts = (rows) =>
      `<dl class="stock-facts">${rows.map(([label, v]) => `<div><dt>${esc(label)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
    const purchase = [
      [bought(), qty(x.bought)],
      [spend(), cash(x.spend)],
      [t('Average per ', 'المتوسط لكل ') + tr(x.price_unit), cash(x.avg_price)],
      [t('Still owed', 'المتبقي للموردين'), cash(x.outstanding)],
    ];
    const sales = [
      [net(), cash(x.sales)],
      [linkedCost(), cash(x.cost)],
      [linkedProfit(), cash(x.profit)],
      [t('Gross margin', 'هامش مجمل الربح'), x.margin == null ? '—' : x.margin + '%'],
    ];
    const stockFacts = [
      [t('Opening stock', 'رصيد أول الفترة'), qty(x.opening)],
      [used(), qty(x.used)],
      [t('Cost of quantity used', 'تكلفة الكمية المستخدمة'), cash(x.used_cost)],
      [t('Closing stock', 'رصيد آخر الفترة'), qty(x.closing)],
    ];
    if (x.packed_qty) stockFacts.push([t('Of which packaging', 'منها للتغليف'), qty(x.packed_qty)]);
    if (x.prep) stockFacts.push([t('Used in prepared batches', 'المستخدم في دفعات التحضير'), qty(x.prep)]);
    if (x.staff_drinks) stockFacts.push([tr('Free drinks'), qty(x.staff_drinks)]);
    if (x.produced) stockFacts.push([t('Produced in batches', 'الناتج من التحضير'), qty(x.produced)]);
    if (x.adjustments) stockFacts.push([t('Other adjustments', 'تسويات أخرى'), qty(x.adjustments)]);
    if (x.issued !== x.used) stockFacts.push([t('Issued to orders', 'المنصرف للطلبات'), qty(x.issued)]);
    if (x.waste) stockFacts.push([tr('Waste'), qty(x.waste) + ' · ' + cash(x.waste_cost)]);
    if (x.variance || x.diff) {
      stockFacts.push([t('Stock check adjustment', 'تسوية الجرد'), qty(x.diff) + ' · ' + cash(x.variance)]);
      if (x.units) stockFacts.push([afterCheck(), cash(x.adjusted_profit)]);
    }
    const tips = [];
    if (x.issued !== x.used)
      tips.push(
        t(
          'Stock changes when an order is placed or reversed. Sales use the payment date.',
          'يتغير المخزون عند تسجيل الطلب أو عكسه وتظهر المبيعات بتاريخ السداد.'
        )
      );
    if (x.untracked)
      tips.push(
        t(
          'Tracking was off for some movements. Balances are unavailable.',
          'توقف التتبع لبعض الحركات، فلا تظهر الأرصدة.'
        )
      );
    if (x.zero_cost)
      tips.push(
        t(
          'Check the costs. At least one component has a recorded cost of zero.',
          'راجع التكاليف. يوجد مكون واحد على الأقل تكلفته المسجلة صفر.'
        )
      );
    if (x.variance && x.units)
      tips.push(
        t(
          'After stock check includes only the adjustment for this stock item.',
          'الربح بعد تسوية الجرد يشمل تسوية هذا المكون وحده.'
        )
      );
    if (!x.units)
      tips.push(
        t(
          'No paid sales directly linked to this item. Packaging and batch preparation are tracked separately.',
          'لا توجد مبيعات مدفوعة مرتبطة مباشرة بهذا الصنف. يُعرض التغليف والتحضير على دفعات بشكل منفصل.'
        )
      );
    modal({
      title: x.name,
      wide: true,
      body: `<div class="sales-drill stock-detail">
      <p class="muted" dir="ltr">${esc(r.from)} – ${esc(r.to)}</p>${facts(purchase)}
      ${x.units ? facts(sales) : ''}${facts(stockFacts)}
      ${tips.map((text) => `<p class="rp-note">${esc(text)}</p>`).join('')}
      ${x.products.length ? renderTable(productTable) : ''}
      ${x.receipts.length ? renderTable(bills) : `<p>${t('No purchases in this period.', 'لا توجد مشتريات في الفترة.')}</p>`}
      ${x.units ? `<p class="muted rp-note">${stockNote()}</p>` : ''}</div>`,
    });
  }
  function groups(r) {
    const c = r.current,
      order = tr('Orders'),
      units = t('Units', 'الكمية'),
      cost = stock(),
      item = tr('Item'),
      at = t('Date & time', 'التاريخ والوقت'),
      profit = t('Item profit', 'ربح الأصناف'),
      type = tr('Order type'),
      who = tr('Name'),
      driver = cafeUI.driver(),
      number = t('Order #', 'رقم الطلب'),
      discounts = tr('Discounts'),
      staff = cafeUI.captain(),
      diff = t('Profit change', 'تغير الربح'),
      fee = cafeUI.fee(),
      stage = t('Status', 'الحالة'),
      perUnit = t('Unit cost', 'تكلفة الوحدة'),
      delivery = cafeUI.own(),
      zone = cafeUI.t('Zone', 'المنطقة');
    const paidHeaders = [order, units, before(), saving(), net(), cost, profit];
    const vals = (v) => [v.orders, v.qty, v.before, v.saving, v.sales, v.cost, v.profit];
    const payment = (d) => (d.cod ? tr('Collect later') : tr('Paid now'));
    const tripRow = (d) => [
      d.at,
      d.number,
      d.driver || '—',
      d.zone || '—',
      status(d.stage),
      payment(d),
      status(d.payment_status),
      d.total,
    ];
    const tripHeaders = [
      at,
      number,
      driver,
      zone,
      stage,
      tr('Payment'),
      t('Payment status', 'حالة الدفع'),
      tr('Total'),
    ];
    const sums = sources(c);
    const cashByDriver = r.driverCash || [];
    const partial = r.events.filter((x) => x.action === 'partial_return');
    const returned = roundMoney(partial.reduce((n, e) => n + e.before_value - e.after_value, 0));
    const panels = [];
    function section(key, name, subtitle, tables, note, show = false) {
      const valid = tables.filter((x) => x.rows.length);
      if (valid.length || show) panels.push({ key, name, subtitle, tables: valid, note });
    }
    if (r.staff_drink_items?.length) {
      section(
        'staff-drinks',
        t('Free drinks by employee', 'المشروبات المجانية لكل موظف'),
        tr('Free drinks') + ' · ' + c.staff_drinks + ' · ' + cash(c.staff_drink_cost),
        [dataset(
          t('What each employee took', 'ما حصل عليه كل موظف'),
          [tr('Employee'), tr('Drink'), order, tr('Quantity'), t('Ingredient cost', 'تكلفة المكونات')],
          r.staff_drink_items.map(x => [x.employee, x.drink, x.orders, x.qty, x.cost]),
          [4],
          'Free drinks'
        )],
        t('Free drinks count as orders. Only paid orders contribute to sales and average order value.',
          'تُحتسب المشروبات المجانية ضمن عدد الطلبات. تُحسب المبيعات ومتوسط قيمة الطلب من الطلبات المدفوعة فقط.')
      );
    }
    section(
      'discounts',
      t('Offers and discounts', 'العروض والخصومات'),
      t('Total discounts', 'إجمالي الخصومات') +
        ' ' +
        cash(c.discounts) +
        ' · ' +
        order +
        ' ' +
        c.discounted_orders +
        ' · ' +
        promo() +
        ' ' +
        cash(c.offer_saving),
      [
        dataset(
          t('Discounts by source', 'الخصومات حسب المصدر'),
          [t('Source', 'المصدر'), saving(), t('Share of discounts', 'نسبة الخصومات')],
          sums.map(([k, v]) => [k, v, c.discounts ? Math.round((v * 1000) / c.discounts) / 10 + '%' : '—']),
          [1],
          'Discounts'
        ),
        dataset(
          t('Results by offer', 'نتائج كل عرض'),
          [tr('Name'), ...paidHeaders],
          r.offers.map((v) => [v.name, ...vals(v)]),
          [3, 4, 5, 6, 7],
          'Offers'
        ),
        dataset(
          t('Items in each offer', 'الأصناف بكل عرض'),
          [promo(), item, ...paidHeaders],
          r.offer_items.map((v) => [v.name, v.item, ...vals(v)]),
          [4, 5, 6, 7, 8],
          'Offer items'
        ),
      ],
      (c.offer_orders
        ? t(
            'Each offer counts a bill once. The same bill can include several offers. Net item sales reflect points redeemed and exclude tax and charges.',
            'يُحسب الطلب مرة واحدة لكل عرض وقد يحتوي على عدة عروض. المبيعات بعد خصم النقاط وبدون الضريبة والرسوم.'
          )
        : t(
            'No menu offers redeemed on paid sales in this period.',
            'لم تُستخدم عروض المنيو في مبيعات مدفوعة خلال الفترة.'
          )) +
        (c.legacy_market
          ? t(' Earlier shop discounts are shared by item value.', ' توزع خصومات المتجر السابقة بنسبة قيمة الصنف.')
          : ''),
      cafeUI.on('offers_on')
    );
    const s = r.stock_report;
    if (s) {
      section(
        'purchases',
        t('Purchases & profit by stock item', 'المشتريات والربح لكل صنف مخزون'),
        [
          t('Items bought', 'عدد الأصناف المشتراة') + ' ' + s.bought_items,
          spend() + ' ' + cash(s.value),
          s.outstanding ? t('Still owed', 'المتبقي للموردين') + ' ' + cash(s.outstanding) : '',
        ]
          .filter(Boolean)
          .join(' · '),
        [stockSummary(s.items.filter((x) => x.receipts.length || x.used || x.diff || x.waste || x.prep || x.staff_drinks))],
        s.items.length ? stockNote() : t('No stock activity for these dates.', 'لا توجد حركة مخزون في الفترة.'),
        true
      );
    }
    section(
      'costs',
      t('Items and packaging by order type', 'الأصناف والتغليف حسب نوع الطلب'),
      pack() + ' ' + cash(c.packaging),
      [
        dataset(
          t('Sales by item type', 'المبيعات حسب طريقة التقديم'),
          [type, order, units, before(), discounts, net(), t('Packaging in cost', 'التغليف ضمن التكلفة'), cost, profit],
          r.modes.map((v) => [
            kind(v.mode),
            v.orders,
            v.qty,
            v.before,
            v.discount,
            v.sales,
            v.packaging,
            v.cost,
            v.profit,
          ]),
          [3, 4, 5, 6, 7, 8],
          'Order types'
        ),
        dataset(
          t('Packaging used on paid sales', 'التغليف المستخدم في الطلبات المدفوعة'),
          [item, type, order, units, tr('Unit'), cost],
          r.packing.map((p) => [p.name, kind(p.mode), p.orders, p.qty, p.unit, p.cost]),
          [5],
          'Packaging'
        ),
      ],
      t(
        'Mixed bills appear under each applicable type. Stock cost includes packaging. Item profit excludes later stock checks, service and delivery fees. A dash indicates missing cost records.',
        'الطلبات المختلطة تظهر تحت كل نوع. تكلفة المخزون تشمل التغليف. ربح الأصناف قبل تسويات الجرد وبدون رسوم التوصيل والخدمة. الشرطة تعني نقص بيانات التكلفة.'
      )
    );
    section(
      'checks',
      t('Stock checks', 'جرد المخزون'),
      diff + ' ' + cash(c.variance),
      [
        dataset(
          t('Recipe usage and verified differences', 'استهلاك الوصفات وفروق الجرد'),
          [item, tr('Unit'), t('Recipe use', 'حسب الوصفة'), t('After checks', 'بعد الجرد'), tr('Difference'), diff],
          r.portions.map((v) => [
            v.name,
            v.unit,
            v.expected,
            Math.round((v.expected - v.diff) * 10000) / 10000,
            v.diff,
            v.value,
          ]),
          [5],
          'Recipe usage'
        ),
        dataset(
          t('Physical counts', 'الكميات الفعلية'),
          [
            at,
            item,
            tr('Unit'),
            t('Expected', 'المتوقع'),
            t('Counted', 'الفعلي'),
            tr('Difference'),
            perUnit,
            diff,
            t('Checked by', 'راجعه'),
            tr('Note'),
          ],
          r.checks.map((v) => [v.at, v.name, v.unit, v.expected, v.counted, v.diff, v.cost, v.value, v.actor, v.note]),
          [7],
          'Counts'
        ),
      ],
      t(
        'Each check affects profit on its date. A positive difference increases profit. Record new stock under Purchases.',
        'يؤثر الفرق على التكلفة يوم الجرد. القيمة الموجبة تزيد الربح ولا تُسجل كمشتريات.'
      )
    );
    section(
      'delivery',
      delivery,
      t('Fees', 'رسوم') +
        ' ' +
        cash(c.delivery_fees) +
        ' · ' +
        t('Driver costs', 'تكاليف الطيارين') +
        ' ' +
        cash(c.driver_costs),
      [
        dataset(
          t('Paid deliveries by driver', 'التوصيل المدفوع حسب الطيار'),
          [
            driver,
            order,
            tr('Net sales'),
            tr('Paid now'),
            tr('Collect later'),
            fee,
            t('Driver cost', 'تكلفة الطيار'),
            t('Fee less cost', 'الرسوم بعد التكلفة'),
          ],
          r.drivers.map((d) => [
            d.name || '—',
            d.orders,
            d.sales,
            d.prepaid,
            d.cash,
            d.fee,
            d.cost,
            roundMoney(d.fee - d.cost),
          ]),
          [2, 3, 4, 5, 6, 7],
          'Drivers'
        ),
        dataset(
          t('Cash handed over during this period', 'تحصيلات الطيارين في الفترة'),
          [driver, order, t('Received', 'المستلم')],
          cashByDriver.map((d) => [d.name, d.orders, d.received]),
          [2],
          'Driver handovers'
        ),
        dataset(
          t('Deliveries placed in this period', 'طلبات التوصيل المسجلة خلال الفترة'),
          tripHeaders,
          r.deliveries.map(tripRow),
          [7],
          'Deliveries'
        ),
      ],
      t(
        'Sales and driver costs count when fully paid. Handovers include partial payments on the day received.',
        'تُحسب المبيعات وتكلفة الطيار عند اكتمال السداد. يشمل التحصيل الدفعات الجزئية بتاريخ استلامها.'
      )
    );
    section(
      'open',
      t('Unpaid orders right now', 'الطلبات غير المدفوعة الآن'),
      order + ' ' + r.openBills.length + ' · ' + t('Outstanding', 'المتبقي') + ' ' + cash(r.outstanding),
      [
        dataset(
          t('All open bills', 'جميع الحسابات المفتوحة'),
          [
            at,
            number,
            type,
            tr('Table'),
            tr('Items'),
            promo(),
            discounts,
            tr('Total'),
            t('Paid so far', 'المدفوع'),
            t('Balance due', 'المتبقي'),
          ],
          r.openBills.map((v) => [
            v.at,
            v.number,
            kind(v.mode),
            v.tbl,
            v.items,
            v.offers,
            v.discount,
            v.total,
            v.received,
            v.owed,
          ]),
          [6, 7, 8, 9],
          'Open bills'
        ),
      ],
      t(
        'Live balances across all dates, including open delivery orders. Sales, offers and stock costs enter the period totals when fully paid.',
        'الأرصدة الحالية لكل التواريخ وتشمل طلبات التوصيل المفتوحة. تدخل المبيعات والعروض وتكلفة المخزون في إجمالي الفترة عند اكتمال السداد.'
      )
    );
    section(
      'pending',
      t('Open deliveries right now', 'التوصيل المفتوح الآن'),
      tr('Amount due') + ' ' + cash(r.with_driver),
      [
        dataset(
          t('All outstanding deliveries', 'كل طلبات التوصيل المفتوحة'),
          [...tripHeaders, tr('Amount due')],
          r.pipeline.map((d) => [...tripRow(d), d.owed]),
          [7, 8],
          'Open deliveries'
        ),
      ],
      t(
        'Unpaid deliveries across all dates. Open the order in Sales to take payment.',
        'طلبات التوصيل غير المسددة لكل التواريخ. افتح الطلب في المبيعات لتحصيل المبلغ.'
      )
    );
    const pay = r.captains.some((x) => x.earned);
    section(
      'captains',
      t('Captain performance', 'أداء الكباتن'),
      staff + ' · ' + r.captains.length,
      [
        dataset(
          t('Dine-in orders by captain', 'طلبات الصالة لكل كابتن'),
          [
            who,
            order,
            t('Table visits', 'زيارات الطاولات'),
            units,
            discounts,
            tr('Net sales'),
            tr('Average order'),
            tr('Refunds'),
            tr('Cancelled'),
            ...(pay ? [t('Commission earned', 'العمولات المستحقة')] : []),
          ],
          r.captains.map((v) => [
            v.name,
            v.orders,
            v.visits,
            v.items || 0,
            v.discounts || 0,
            v.sales,
            roundMoney(v.sales / (v.orders || 1)),
            v.refunds || 0,
            v.cancellations || 0,
            ...(pay ? [v.earned || 0] : []),
          ]),
          [4, 5, 6, 9],
          'Captains'
        ),
      ],
      t(
        'Each round is an order. Rounds at the same open table count as one visit. Commission only affects expenses when payroll is paid.',
        'كل إضافة للطاولة طلب مستقل. الإضافات خلال نفس الزيارة تحسب زيارة واحدة. تُحتسب العمولة ضمن المصروفات عند صرف الراتب.'
      )
    );
    section(
      'changes',
      t('Refunds, cancellations and changes', 'المرتجعات والإلغاءات والتغييرات'),
      tr('Refunds') +
        ' ' +
        cash(c.refunds_amount) +
        ' · ' +
        t('Partial returns', 'المرتجعات الجزئية') +
        ' ' +
        cash(returned),
      [
        dataset(
          t('Refunded and cancelled orders by original date', 'الطلبات المرتجعة والملغاة بتاريخ الطلب الأصلي'),
          [
            at,
            number,
            stage,
            tr('Amount'),
            t('Reversed offers', 'العروض الملغاة'),
            staff,
            t('By', 'بواسطة'),
            tr('Reason'),
          ],
          r.exceptions.map((v) => [
            v.at,
            v.number,
            v.payment_status === 'unpaid' ? status('cancelled') : status(v.payment_status),
            v.amount,
            v.promo_saving,
            v.captain_name,
            v.refunded_by,
            v.refund_note,
          ]),
          [3, 4],
          'Refunds and cancellations'
        ),
        dataset(
          t('Actions taken during this period', 'الإجراءات في الفترة'),
          [
            at,
            number,
            t('Action', 'الإجراء'),
            t('By', 'بواسطة'),
            t('Before', 'قبل'),
            t('After', 'بعد'),
            t('Details', 'التفاصيل'),
          ],
          r.events.map((v) => [v.at, v.number, status(v.action), v.actor, v.before_value, v.after_value, v.detail]),
          [4, 5],
          'Order changes'
        ),
      ],
      t(
        'Refunds are already excluded from sales. Partial returns reduce the original sale. Driver cash entries show the balance still due before and after collection.',
        'المرتجعات مستبعدة من المبيعات والمرتجع الجزئي يخفض الطلب الأصلي. تحصيلات الطيار توضح المتبقي قبل وبعد التحصيل.'
      )
    );
    if (r.monthly_shares?.length) {
      section(
        'monthly',
        t('Monthly expense allocation', 'توزيع المصروفات الشهرية'),
        cash(c.monthly_share),
        [
          dataset(
            t('Monthly bills spread over the period', 'نصيب الفترة من الفواتير الشهرية'),
            [
              t('Bill', 'الفاتورة'),
              tr('Category'),
              t('Month', 'الشهر'),
              t('Days', 'الأيام'),
              t('Full bill', 'قيمة الفاتورة'),
              t('Period cost', 'تكلفة الفترة'),
              t('Payment date', 'تاريخ السداد'),
            ],
            r.monthly_shares.map((b) => [
              b.title,
              tr(b.category),
              b.month,
              b.days,
              b.amount,
              b.cost,
              b.paid_on || tr('Unpaid'),
            ]),
            [4, 5],
            'Monthly costs'
          ),
        ],
        t(
          'Period cost is included in operating expenses. The actual payment appears once on its payment date.',
          'تكلفة الفترة محسوبة ضمن مصروفات التشغيل، وتظهر الدفعة مرة واحدة في تاريخ السداد.'
        )
      );
    }
    return panels;
  }
  function renderTable(data, pdf = false) {
    const { name, headers, rows, amounts } = data;
    const cell = (v, i) =>
      `<td class="${amounts.includes(i) ? 'right' : ''}">${esc(amounts.includes(i) ? cash(v) : (v ?? '—'))}</td>`;
    const title = pdf ? 'h3' : 'h4';
    return `<${title}>${esc(name)}</${title}><div class="tbl-wrap" ${pdf ? '' : `role="region" tabindex="0" aria-label="${esc(name)}"`}><table class="${pdf ? 'small sale-table' : ''}" aria-label="${esc(name)}"><thead><tr>${headers.map((h, i) => `<th scope="col" class="${amounts.includes(i) ? 'right' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((row) => `<tr>${row.map(cell).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  function draw(r, pdf = false, section = null) {
    if (!r.modes) return '';
    const panels = groups(r).filter((p) => !section || section.keys.includes(p.key));
    if (section && !panels.length) return '';
    if (pdf)
      return panels
        .map(
          (p) =>
            `<h2>${esc(p.name)}</h2><p>${esc(p.subtitle)}</p>${p.tables.map((d) => renderTable(d, true)).join('')}<p class="muted">${esc(p.note)}</p>`
        )
        .join('');
    const c = r.current;
    return `<section class="card sales-breakdown" aria-labelledby="sales-section"><div class="row spread wrap"><h3 id="sales-section">${section?.heading || title()}</h3>
      ${!section && (c.paid_orders ?? c.orders) ? `<button type="button" class="btn small" id="rp-lines">${t('View sold items', 'مراجعة الأصناف المباعة')}</button>` : ''}</div>
      ${panels
        .map(
          (
            p
          ) => `<details data-panel="${p.key}" ${p.key === 'staff-drinks' || (p.key === 'discounts' && c.discounts) ? 'open' : ''}><summary><strong>${esc(p.name)}</strong><span dir="auto">${esc(p.subtitle)}</span></summary>
        ${p.key === 'purchases' ? stockTools(r.stock_report) : p.tables.map((d) => renderTable(d)).join('')}<p class="rp-note muted">${esc(p.note)}</p></details>`
        )
        .join('')}
      ${!panels.length ? `<p class="muted">${t('No activity for these dates', 'لا توجد حركة في الفترة')}</p>` : ''}</section>`;
  }
  function lineTable(lines) {
    return dataset(
      t('Paid items', 'الأصناف المدفوعة'),
      [
        t('Date & time', 'التاريخ والوقت'),
        t('Order #', 'رقم الطلب'),
        tr('Item'),
        tr('Order type'),
        t('Qty', 'الكمية'),
        promo(),
        saving(),
        before(),
        tr('Discounts'),
        net(),
        pack(),
        stock(),
        t('Item profit', 'ربح الأصناف'),
        tr('Cashier'),
        cafeUI.captain(),
      ],
      lines.map((v) => [
        v.at,
        v.number,
        v.name,
        kind(v.mode),
        v.qty,
        v.offer,
        v.offer_saving,
        v.before,
        v.discount,
        v.sales,
        v.packaging,
        v.cost,
        v.profit,
        v.cashier,
        v.captain,
      ]),
      [6, 7, 8, 9, 10, 11, 12],
      'Sold items'
    );
  }
  async function drill(r) {
    const { lines } = await api('/api/reports/lines?from=' + r.from + '&to=' + r.to);
    const prompt = t('Item, offer, order number or staff', 'الصنف أو العرض أو رقم الطلب أو الموظف');
    const m = modal({
      title: title(),
      wide: true,
      body: `<div class="sales-drill">
      <div class="row wrap"><input type="search" aria-label="${prompt}" placeholder="${prompt}"><select aria-label="${t('Filter', 'تصفية')}">
      ${[['all', tr('All')], ['offer', promo()], ['discount', tr('Discounts')], ['pack', pack()], ...r.modes.map((v) => [v.mode, kind(v.mode)])].map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
      <p role="status"></p><div data-body></div><div class="row spread"><button class="btn small" data-prev>${t('Previous', 'السابق')}</button><span data-page></span><button class="btn small" data-next>${t('Next', 'التالي')}</button></div></div>`,
    });
    const el = $('.sales-drill', m.el),
      input = $('input', el),
      select = $('select', el),
      step = 30;
    let page = 0;
    const render = () => {
      const key = select.value,
        q = input.value.toLowerCase().trim().replace(/^#/, '');
      const list = lines.filter(
        (l) =>
          (key === 'all' ||
            (key === 'offer' && l.offer) ||
            (key === 'discount' && l.discount) ||
            (key === 'pack' && l.packaging) ||
            l.mode === key) &&
          (!q ||
            [l.name, l.offer, l.number, l.cashier, l.captain, orderNo(l.number)].join(' ').toLowerCase().includes(q))
      );
      const total = (k) => cash(list.reduce((s, v) => s + v[k], 0));
      $('[role=status]', el).textContent =
        t('Lines', 'بنود') +
        ' ' +
        list.length +
        ' · ' +
        promo() +
        ' ' +
        total('offer_saving') +
        ' · ' +
        tr('Discounts') +
        ' ' +
        total('discount') +
        ' · ' +
        net() +
        ' ' +
        total('sales');
      const rows = list.slice(page * step, (page + 1) * step);
      const box = $('[data-body]', el);
      box.innerHTML = renderTable(lineTable(rows));
      if (canView(views.orders))
        $$('tbody tr', box).forEach((tr, i) => {
          const b = document.createElement('button');
          b.className = 'btn small';
          b.textContent = orderNo(rows[i].number);
          b.onclick = safe(() => orderModal(rows[i].order_id));
          tr.cells[1].replaceChildren(b);
        });
      $('[data-prev]', el).disabled = !page;
      $('[data-next]', el).disabled = (page + 1) * step >= list.length;
      $('[data-page]', el).textContent = page + 1 + ' / ' + Math.max(1, Math.ceil(list.length / step));
    };
    input.oninput = select.onchange = () => {
      page = 0;
      render();
    };
    $('[data-prev]', el).onclick = () => {
      page--;
      render();
    };
    $('[data-next]', el).onclick = () => {
      page++;
      render();
    };
    render();
    input.focus();
  }
  function stockSheets(s) {
    if (!s?.items.length) return [];
    const qtyUnit = t('Base unit', 'الوحدة الأساسية'),
      avg = t('Average price', 'متوسط السعر');
    const products = s.items.flatMap((x) =>
      x.products.map((p) => [
        x.name,
        x.unit,
        p.name,
        p.units,
        p.used,
        p.used_cost,
        p.discount,
        p.sales,
        p.cost,
        p.profit,
        p.margin,
      ])
    );
    const receipts = s.items.flatMap((x) =>
      x.receipts.map((p) => [
        p.date,
        p.id,
        p.supplier,
        x.name,
        p.purchase_qty,
        p.purchase_unit,
        p.size,
        p.base_qty,
        x.unit,
        p.total_cost,
        p.paid ? tr('Paid') : tr('Unpaid'),
      ])
    );
    return [
      dataset(
        stockItem(),
        [
          stockItem(),
          qtyUnit,
          bought(),
          spend(),
          t('Still owed', 'المتبقي للموردين'),
          avg,
          t('Price unit', 'وحدة السعر'),
          t('Opening stock', 'رصيد أول الفترة'),
          t('Closing stock', 'رصيد آخر الفترة'),
          used(),
          t('Cost of quantity used', 'تكلفة الكمية المستخدمة'),
          pack(),
          t('Used in batches', 'المستخدم في التحضير'),
          t('Produced in batches', 'الناتج من التحضير'),
          t('Other adjustments', 'تسويات أخرى'),
          t('Issued to orders', 'المنصرف للطلبات'),
          tr('Free drinks'),
          tr('Waste'),
          t('Waste cost', 'تكلفة الهالك'),
          tr('Orders'),
          tr('Discounts'),
          net(),
          linkedCost(),
          linkedProfit(),
          t('Margin %', 'هامش الربح %'),
          t('Stock check qty change', 'فرق الكمية بالجرد'),
          t('Stock check adjustment', 'تسوية الجرد'),
          afterCheck(),
          t('Zero cost component', 'مكون بتكلفة صفر'),
        ],
        s.items.map((x) => [
          x.name,
          x.unit,
          x.bought,
          x.spend,
          x.outstanding,
          x.avg_price,
          x.price_unit,
          x.opening,
          x.closing,
          x.used,
          x.used_cost,
          x.packed_qty,
          x.prep,
          x.produced,
          x.adjustments,
          x.issued,
          x.staff_drinks,
          x.waste,
          x.waste_cost,
          x.orders,
          x.discount,
          x.units ? x.sales : null,
          x.units ? x.cost : null,
          x.profit,
          x.margin,
          x.diff,
          x.variance,
          x.adjusted_profit,
          x.zero_cost ? tr('Yes') : '',
        ]),
        [],
        'Stock items'
      ),
      dataset(
        supplier(),
        [
          tr('Date'),
          '#',
          supplier(),
          stockItem(),
          t('Qty', 'الكمية'),
          t('Pack', 'العبوة'),
          t('Pack size', 'حجم العبوة'),
          bought(),
          qtyUnit,
          spend(),
          t('Payment status', 'حالة السداد'),
        ],
        receipts,
        [],
        'Supplier receipts'
      ),
      dataset(
        used(),
        [
          stockItem(),
          qtyUnit,
          tr('Item'),
          t('Qty', 'الكمية'),
          used(),
          t('Ingredient cost', 'تكلفة المكون'),
          tr('Discounts'),
          net(),
          linkedCost(),
          linkedProfit(),
          t('Margin %', 'هامش الربح %'),
        ],
        products,
        [],
        'Related sales'
      ),
    ].filter((d) => d.rows.length);
  }
  function sheets(r, lines) {
    const c = r.current;
    const summary = dataset(
      t('Totals', 'الإجماليات'),
      [r.from + ' – ' + r.to, currency()],
      [
        [tr('Discounts given'), c.discounts],
        [promo(), c.offer_saving],
        [tr('Cost of goods sold'), c.cogs],
        [tr('Free drinks'), c.staff_drink_cost],
        [tr('Tax'), c.tax],
        [tr('Tips'), c.tips],
        [tr('Refunds'), c.refunds_amount],
        [tr('Total cash out'), c.cash_out],
        [ExpenseUI.label('owner'), c.owner_draw],
        [ExpenseUI.label('safe'), c.safe_transfer],
        [
          t('Business expenses including manual cash out', 'مصروفات النشاط شاملة السحب اليدوي للمصروفات'),
          c.total_expenses,
        ],
        [t('Paid to suppliers', 'المدفوع للموردين'), c.stock_purchases],
        [t('Stock received', 'قيمة المشتريات المستلمة'), r.stock_report?.value],
        [t('Stock item profit', 'ربح صنف المخزون'), stockNote()],
        [t('Paid excluding tips', 'المدفوع بدون الإكراميات'), c.paid],
        [tr('Net sales'), c.sales],
        [tr('Net profit'), c.net],
      ],
      [],
      'Totals'
    );
    return [
      dataset(
        title(),
        [r.from + ' – ' + r.to, currency()],
        statement(c).map(([label, v]) => [label, v]),
        [],
        'Profit and loss'
      ),
      summary,
      lineTable(lines),
      ...(r.expense_entries?.length
        ? [
            dataset(
              tr('Expenses'),
              [
                tr('Date'),
                tr('Category'),
                t('Type', 'النوع'),
                tr('Note'),
                tr('Paid from'),
                tr('Shift'),
                ExpenseUI.recorder(),
                tr('Amount'),
                t('Bill month', 'شهر الفاتورة'),
                t('Spread across month', 'موزعة على الشهر'),
                t('Recorded at', 'وقت التسجيل'),
                t('Scheduled by', 'أنشأ الجدول'),
                t('Stock received by', 'استلم المخزون'),
                t('Drawer entry by', 'سجّل حركة الدرج'),
                t('Last edited by', 'آخر تعديل بواسطة'),
                t('Edited at', 'وقت التعديل'),
                t('Bill edited by', 'عدّل الفاتورة'),
              ],
              r.expense_entries.map((e) => [
                e.date,
                ExpenseUI.heading(e),
                ExpenseUI.label(e.kind),
                e.note,
                ExpenseUI.source(e.method),
                e.shift_id,
                e.staff || ExpenseUI.missing(),
                e.amount,
                e.month,
                e.spread ? tr('Yes') : '',
                ExpenseUI.stamp(e.recorded_at),
                e.scheduled_by,
                e.received_by,
                e.drawer_by,
                e.edited_by,
                ExpenseUI.stamp(e.edited_at),
                e.bill_edited_by,
              ]),
              [7],
              'Payments and cash out'
            ),
          ]
        : []),
      ...stockSheets(r.stock_report),
      ...groups(r)
        .filter((g) => g.key !== 'purchases')
        .flatMap((g) => g.tables),
    ];
  }
  return { draw, profit, drill, sheets, sources, bindStock };
})();
