'use strict';

// Tables share the same numeric values on screen, on paper and in the workbook.
const SalesBreakdown = (() => {
  const t = say;
  const net = () => t('Net item sales', 'صافي مبيعات الأصناف');
  const stock = () => t('Stock cost', 'تكلفة المخزون');
  const before = () => t('Before discounts', 'قبل الخصومات');
  const promo = () => t('Menu offers', 'عروض المنيو');
  const saving = () => t('Taken off', 'قيمة الخصم');
  const title = () => t('Income and profit', 'الإيراد والربح');
  const kind = (k) => MIX_LABEL[k] || k;
  const status = (k) =>
    ({
      cancelled: tr('Cancelled'),
      unpaid: tr('Unpaid'),
      paid: tr('Paid'),
      voided: t('Voided', 'ملغي'),
      refunded: t('Refunded', 'مرتجع'),
      edit: t('Order edit', 'تعديل الطلب'),
      cancel: tr('Cancelled'),
      refund: t('Refund', 'مرتجع'),
      partial_return: t('Partial return', 'مرتجع جزئي'),
    })[k] || k;
  const cash = (v) => (v == null ? '—' : money(roundMoney(v)));
  function sources(c) {
    return [
      [promo(), c.offer_saving],
      [t('Manual discounts', 'خصومات يدوية'), c.manual_saving],
      [t('Loyalty points', 'نقاط الولاء'), c.points_saving],
    ].filter(([, v]) => v);
  }
  // the cost of what was sold, without what the stock counts found (that has a line of its own; minus = missing)
  const goods = (c) => roundMoney(c.cogs + (c.variance || 0));
  const countLine = () => t('Stock count difference', 'فرق الجرد');
  function statement(c) {
    return [
      [t('Playtime', 'وقت اللعب'), c.playtime],
      [t('Drinks & snacks', 'المشروبات والسناكس'), c.drinks],
      [t('Total income', 'إجمالي الإيراد'), c.sales, true],
      [t('Cost of drinks & snacks', 'تكلفة المشروبات والسناكس'), -goods(c)],
      [countLine(), c.variance],
      [tr('Gross profit'), c.gross, true],
      [tr('Waste'), -c.waste],
      [tr('Free drinks'), -c.staff_drink_cost],
      [t('Payment fees', 'رسوم وسائل الدفع'), -c.payment_fees],
      [tr('Operating expenses'), -roundMoney(c.op_expenses - (c.monthly_share || 0))],
      [t('Daily share of monthly bills', 'نصيب الفترة من الفواتير الشهرية'), -c.monthly_share],
      [tr('Manual cash out'), -c.manual_cash_out],
      [tr('Net profit'), c.net, true],
    ].filter(([, v, sum], i) => v || sum || i < 2);
  }
  function profit(c, pdf = false) {
    const rows = statement(c);
    const markup = rows
      .map(([name, v, sum]) => {
        const value = (v < 0 ? '−' : '') + cash(Math.abs(v));
        if (pdf)
          return `<tr class="${sum ? 'b' : ''}"><td>${esc(name)}</td><td class="right">${esc(value)}</td></tr>`;
        const last = name === tr('Net profit');
        return `<div class="pl ${sum ? 'sum' : ''} ${last ? 'net' : ''} ${last && v < 0 ? 'loss' : ''}"><span>${esc(name)}</span><span><b>${esc(value)}</b>${sum && c.sales > 0 && name !== t('Total income', 'إجمالي الإيراد') ? `<small class="muted">${Math.round((v * 1000) / c.sales) / 10}%</small>` : ''}</span></div>`;
      })
      .join('');
    const info = [
      [tr('Discounts given'), c.discounts],
      [tr('Service charge'), c.service],
      [t('Payment adjustments', 'تسويات الدفع'), c.payment_adjustment],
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
  const dataset = (name, headers, rows, amounts = [], sheet = name) => ({
    name,
    headers,
    rows,
    amounts,
    sheet,
  });
  const stockItem = () => t('Stock item', 'صنف المخزون');
  const bought = () => t('Qty bought', 'الكمية المشتراة');
  const spend = () => t('Purchase cost', 'تكلفة الشراء');
  const used = () => t('Used in sales', 'المستخدم في المبيعات');
  const linkedCost = () => t('Full item cost', 'تكلفة الأصناف كاملة');
  const linkedProfit = () => t('Gross profit on sales', 'مجمل ربح المبيعات');
  const supplier = () => t('Supplier', 'المورد');
  const stockNote = () =>
    t(
      'Gross profit is what the paid items brought in after discounts and tax, less everything used to make them. An item made from two stock items appears under both, so do not add the rows together.',
      'مجمل الربح هو صافي المبيعات المدفوعة بعد الخصومات والضريبة ناقص تكلفة كل اللي اتستخدم فيها. الصنف اللي بيستخدم صنفين من المخزون بيظهر مع الاتنين، فمتجمعش الصفوف على بعض.'
    );
  function stockQty(x, n) {
    if (n == null) return '—';
    const big = Math.abs(n) >= 1000 && x.price_unit !== x.unit;
    return (
      (big ? n / 1000 : n).toLocaleString(document.documentElement.lang, {
        maximumFractionDigits: big ? 7 : 4,
      }) +
      ' ' +
      tr(big ? x.price_unit : x.unit)
    );
  }
  function stockSummary(items) {
    return dataset(
      t('Purchases and related sales', 'المشتريات والمبيعات المرتبطة بها'),
      [stockItem(), bought(), spend(), used(), net(), linkedCost(), linkedProfit()],
      items.map((x) => [
        x.name,
        stockQty(x, x.bought),
        x.spend,
        stockQty(x, x.used),
        x.units ? x.sales : null,
        x.units ? x.cost : null,
        x.profit,
      ]),
      [2, 4, 5, 6],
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
      x.products.map((p) => [
        p.name,
        p.units,
        qty(p.used),
        p.used_cost,
        p.discount,
        p.sales,
        p.cost,
        p.profit,
      ]),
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
        [p.purchase_qty, p.purchase_unit ? tr(p.purchase_unit) : '', '×', qty(p.size)]
          .filter(Boolean)
          .join(' '),
        qty(p.base_qty),
        p.total_cost,
        supplierPaid(p, false),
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
    if (x.prep) stockFacts.push([t('Used in prepared batches', 'المستخدم في دفعات التحضير'), qty(x.prep)]);
    if (x.staff_drinks) stockFacts.push([tr('Free drinks'), qty(x.staff_drinks)]);
    if (x.produced) stockFacts.push([t('Produced in batches', 'الناتج من التحضير'), qty(x.produced)]);
    if (x.adjustments) stockFacts.push([t('Other adjustments', 'تسويات أخرى'), qty(x.adjustments)]);
    if (x.issued !== x.used) stockFacts.push([t('Issued to orders', 'المنصرف للطلبات'), qty(x.issued)]);
    if (x.waste) stockFacts.push([tr('Waste'), qty(x.waste) + ' · ' + cash(x.waste_cost)]);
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
    if (!x.units)
      tips.push(
        t(
          'No paid sales are linked to this item in this period.',
          'مفيش مبيعات مدفوعة مرتبطة بالصنف ده في الفترة.'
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
  const played = (x) => Math.round((x.minutes / 60) * 10) / 10 + ' ' + t('h', 'س');
  function groups(r) {
    const c = r.current,
      order = tr('Orders'),
      units = t('Units', 'الكمية'),
      cost = stock(),
      item = tr('Item'),
      at = t('Date & time', 'التاريخ والوقت'),
      profit = t('Item profit', 'ربح الأصناف'),
      type = tr('Order type'),
      play = r.play,
      number = t('Order #', 'رقم الطلب'),
      discounts = tr('Discounts'),
      stage = t('Status', 'الحالة'),
      hours = t('Time', 'الوقت');
    const paidHeaders = [order, units, before(), saving(), net(), cost, profit];
    const vals = (v) => [v.orders, v.qty, v.before, v.saving, v.sales, v.cost, v.profit];
    const sums = sources(c);
    const partial = r.events.filter((x) => x.action === 'partial_return');
    const returned = roundMoney(partial.reduce((n, e) => n + e.before_value - e.after_value, 0));
    const panels = [];
    function section(key, name, subtitle, tables, note, show = false) {
      const valid = tables.filter((x) => x.rows.length);
      if (valid.length || show) panels.push({ key, name, subtitle, tables: valid, note });
    }
    const groupsCol = t('Groups', 'المجموعات'),
      income = t('Playtime', 'وقت اللعب'),
      hour = t('Earned per hour', 'دخل الساعة');
    section(
      'rooms',
      t('Rooms and time', 'الأوض والوقت'),
      loungeUI.short(play.minutes) + ' · ' + cash(play.revenue),
      [
        dataset(
          t('Rooms', 'الأوض'),
          [
            t('Room', 'الأوضة'),
            groupsCol,
            hours,
            t('In use %', 'الإشغال %'),
            income,
            hour,
            t('Drinks & snacks', 'المشروبات والسناكس'),
          ],
          play.rooms.map((x) => [x.name, x.sessions, played(x), x.used_pct, x.revenue, x.per_hour, x.drinks]),
          [4, 5, 6],
          'Rooms'
        ),
        dataset(
          t('Packages', 'الباقات'),
          [tr('Name'), t('Sold', 'اتباعت'), hours, income],
          play.packages.map((x) => [x.name, x.sessions, played(x), x.revenue]),
          [3],
          'Packages'
        ),
        dataset(
          t('Customers', 'العملاء'),
          [tr('Name'), tr('Phone'), t('Visits', 'الزيارات'), hours, tr('Total spent')],
          play.customers.top.map((x) => [x.name, x.phone, x.visits, played(x), x.spent]),
          [4],
          'Customers'
        ),
      ],
      t(
        'Time counts on the day the clock was stopped, money on the day it was paid.',
        'الوقت محسوب بيوم ما الأوضة اتقفلت، والفلوس بيوم ما اتدفعت.'
      )
    );
    if (r.staff_drink_items?.length) {
      section(
        'staff-drinks',
        t('Free drinks by employee', 'المشروبات المجانية لكل موظف'),
        tr('Free drinks') + ' · ' + c.staff_drinks + ' · ' + cash(c.staff_drink_cost),
        [
          dataset(
            t('What each employee took', 'ما حصل عليه كل موظف'),
            [tr('Employee'), tr('Drink'), order, tr('Quantity'), t('Ingredient cost', 'تكلفة المكونات')],
            r.staff_drink_items.map((x) => [x.employee, x.drink, x.orders, x.qty, x.cost]),
            [4],
            'Free drinks'
          ),
        ],
        t(
          'Free drinks count as orders. Only paid orders contribute to sales and average order value.',
          'تُحتسب المشروبات المجانية ضمن عدد الطلبات. تُحسب المبيعات ومتوسط قيمة الطلب من الطلبات المدفوعة فقط.'
        )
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
      c.offer_orders
        ? t(
            'Each offer counts a bill once. The same bill can include several offers. Net item sales reflect points redeemed and exclude tax and charges.',
            'يُحسب الطلب مرة واحدة لكل عرض وقد يحتوي على عدة عروض. المبيعات بعد خصم النقاط وبدون الضريبة والرسوم.'
          )
        : t(
            'No menu offers redeemed on paid sales in this period.',
            'لم تُستخدم عروض المنيو في مبيعات مدفوعة خلال الفترة.'
          ),
      settingOn('offers_on')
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
        [
          stockSummary(
            s.items.filter((x) => x.receipts.length || x.used || x.waste || x.prep || x.staff_drinks)
          ),
        ],
        s.items.length
          ? stockNote()
          : t('No stock activity for these dates.', 'لا توجد حركة مخزون في الفترة.'),
        true
      );
    }
    section(
      'places',
      t('Where drinks and snacks were sold', 'المشروبات والسناكس اتباعت فين'),
      cash(c.drinks),
      [
        dataset(
          t('Sales by place', 'المبيعات حسب المكان'),
          [type, order, units, before(), discounts, net(), cost, profit],
          r.modes.map((v) => [
            kind(v.mode),
            v.orders,
            v.qty,
            v.before,
            v.discount,
            v.sales,
            v.cost,
            v.profit,
          ]),
          [3, 4, 5, 6, 7],
          'Places'
        ),
      ],
      t('A dash means the cost was not recorded.', 'الشرطة معناها إن التكلفة مش متسجلة.')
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
            t('Room', 'الأوضة'),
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
        'What is owed now, across all dates. It enters the reports when it is paid.',
        'المبالغ اللي لسه مدفعتش دلوقتي من كل التواريخ. بتدخل في التقارير لما تتدفع.'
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
          t(
            'Refunded and cancelled orders by original date',
            'الطلبات المرتجعة والملغاة بتاريخ الطلب الأصلي'
          ),
          [
            at,
            number,
            stage,
            tr('Amount'),
            t('Reversed offers', 'العروض الملغاة'),
            t('By', 'بواسطة'),
            tr('Reason'),
          ],
          r.exceptions.map((v) => [
            v.at,
            v.number,
            v.payment_status === 'unpaid' ? status('cancelled') : status(v.payment_status),
            v.amount,
            v.promo_saving,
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
          r.events.map((v) => [
            v.at,
            v.number,
            status(v.action),
            v.actor,
            v.before_value,
            v.after_value,
            v.detail,
          ]),
          [4, 5],
          'Order changes'
        ),
      ],
      t(
        'Refunds are already left out of the income. A partial return lowers the original sale.',
        'المرتجعات متشالة من الإيراد، والمرتجع الجزئي بيقلل الطلب الأصلي.'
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
        stock(),
        t('Item profit', 'ربح الأصناف'),
        tr('Cashier'),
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
        v.cost,
        v.profit,
        v.cashier,
      ]),
      [6, 7, 8, 9, 10, 11],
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
      ${[['all', tr('All')], ['offer', promo()], ['discount', tr('Discounts')], ['play', t('Playtime', 'وقت اللعب')], ...r.modes.map((v) => [v.mode, kind(v.mode)])].map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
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
            (key === 'play' && l.play) ||
            (!l.play && l.mode === key)) &&
          (!q ||
            [l.name, l.offer, l.number, l.cashier, orderNo(l.number)].join(' ').toLowerCase().includes(q))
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
        supplierPaid(p, false),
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
        [tr('Cost of goods sold'), goods(c)],
        ...(c.variance ? [[countLine(), c.variance]] : []),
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
        [t('Hours played', 'ساعات اللعب'), Math.round((r.play.minutes / 60) * 10) / 10],
        [t('Playtime', 'وقت اللعب'), c.playtime],
        [t('Drinks & snacks', 'المشروبات والسناكس'), c.drinks],
        [t('Total income', 'إجمالي الإيراد'), c.sales],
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
  return { draw, profit, drill, sheets, sources, bindStock, goods, countLine };
})();
