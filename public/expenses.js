'use strict';

// Recurring bills, expense ledger and payments use the shared settings transport.
const ExpenseUI = (() => {
  const t = say;
  const categories = [
    'Rent',
    'Utilities',
    'Maintenance',
    'Marketing',
    'Equipment',
    'Salaries',
    'Ingredients',
    'Cleaning',
    'Transport',
    'Other',
  ];
  const cat = (c) =>
    c === 'Cleaning' ? t('Cleaning', 'نظافة') : c === 'Transport' ? t('Transport', 'نقل') : tr(c);
  // paid_with: the payment method it was made with, for money that left the bank / online balance
  const source = (v, paidWith) =>
    (paidWith && paymentName(paidWith)) ||
    {
      cash: t('Owner cash', 'نقدًا من المالك'),
      bank: tr('Bank / online'),
      drawer: t('Cash drawer', 'درج الكاشير'),
    }[v] ||
    v;
  const label = (k) =>
    ({
      manual: t('Cash out', 'سحب مصروف'),
      owner: t('Owner withdrawal', 'سحب المالك'),
      safe: t('Transfer to safe', 'تحويل للخزنة'),
      stock: t('Stock payment', 'سداد مشتريات'),
      refund: t('Cash refund', 'مرتجع نقدي'),
      monthly: t('Monthly bill', 'فاتورة شهرية'),
      payroll: tr('Payroll'),
      expense: t('Expense', 'مصروف'),
    })[k] || k;
  const heading = (e) =>
    ['safe', 'owner', 'refund', 'stock'].includes(e.kind) ? label(e.kind) : cat(e.category) || label(e.kind);
  const name = () => t('Monthly expenses', 'المصروفات الشهرية');
  const dayLabel = () => t('Due day (1–31)', 'يوم الاستحقاق (١–٣١)');
  const monthName = (m) =>
    new Date(m + '-01T12:00:00').toLocaleDateString(document.documentElement.lang, {
      month: 'long',
      year: 'numeric',
    });
  const opt = (k, v, selected) =>
    `<option value="${esc(k)}" ${k === selected ? 'selected' : ''}>${esc(v)}</option>`;
  const field = (title, control) => `<label class="field"><span>${esc(title)}</span>${control}</label>`;
  const input = (title, key, value, attrs = '') =>
    field(title, `<input name="${key}" value="${esc(value)}" ${attrs}>`);
  const select = (title, key, choices) => field(title, `<select name="${key}">${choices}</select>`);
  const category = (v = '') =>
    select(
      tr('Category'),
      'cat',
      (!v ? opt('', t('Choose category', 'اختر الفئة')) : '') +
        categories.map((c) => opt(c, cat(c), v)).join('')
    );
  const amount = (v) =>
    input(
      tr('Amount') + ' · ' + currency(),
      'amount',
      v,
      `type="number" inputmode="decimal" min="${moneyStep()}" step="${moneyStep()}" required`
    );
  const day = (d) => input(dayLabel(), 'due_day', d, 'type="number" min="1" max="31" required');
  const check = (key, text, on) =>
    `<label class="check"><input type="checkbox" name="${key}" ${on ? 'checked' : ''}><span>${text}</span></label>`;
  const spreadText = () =>
    t('Spread the cost across the days of the bill month', 'توزيع التكلفة على أيام شهر الفاتورة');
  const spreadHint = () =>
    t(
      'Daily costs affect profit even before payment. Cash moves once when you mark the bill paid.',
      'تؤثر التكلفة اليومية على الربح حتى قبل السداد. تُسجل حركة المال مرة واحدة عند السداد.'
    );
  const endpoint = '/api/expenses';
  const saveSettings = saveSettingsPatch;
  function settings(el) {
    const box = $('#expense-settings', el);
    if (!box || !planOk('pro')) return;
    function draw() {
      box.innerHTML = `<h3>${tr('Expenses')}</h3>${check('monthly_expenses_on', name(), settingOn('monthly_expenses_on'))}
      <p class="muted">${t('Create a bill each month and remind staff when it is due. Turning this off stops new bills and keeps existing ones.', 'تتجدد الفواتير شهريًا مع تذكير عند الاستحقاق. إيقاف الخيار يوقف إصدار فواتير جديدة ويحفظ الفواتير السابقة.')}</p>
      ${check('spread_expenses_on', t('Default to daily cost for new monthly bills', 'توزيع تكلفة الفواتير الجديدة يوميًا تلقائيًا'), settingOn('spread_expenses_on'))}
      <small class="muted">${spreadHint()}</small>`;
    }
    draw();
    box.onchange = safe(async (e) => {
      const i = e.target;
      i.disabled = true;
      try {
        await saveSettings({ [i.name]: i.checked ? '1' : '0' });
        toast(tr('Saved'));
      } finally {
        draw();
        $('input[name="' + i.name + '"]', box).focus();
      }
    });
  }
  function movement(mv) {
    return `<div data-x-movement class="grid2" ${mv?.amount > 0 ? 'hidden' : ''}>
      ${select(t('Cash out type', 'نوع السحب'), 'cash_kind', ['expense', 'owner', 'safe'].map((k) => opt(k, label(k), mv?.cash_kind)).join(''))}
      ${select(tr('Category'), 'cash_category', opt('', t('Uncategorized', 'بدون فئة')) + categories.map((c) => opt(c, cat(c), mv?.cash_category)).join(''))}
      </div><p data-x-info class="muted"></p>`;
  }
  function bindMove(el, mv) {
    const kind = $('[name=cash_kind]', el),
      type = $('[name=type]', el);
    function draw() {
      const out = mv ? mv.amount < 0 : type.value === 'out';
      $('[data-x-movement]', el).hidden = !out;
      $('[name=cash_category]', el).closest('label').hidden = kind.value !== 'expense';
      $('[data-x-info]', el).textContent = !out
        ? ''
        : kind.value === 'expense'
          ? t('Counts as a business expense and reduces profit.', 'يُسجل كمصروف ويقلل الربح.')
          : t('Reduces the drawer balance. Profit stays the same.', 'ينقص رصيد الدرج بدون تغيير الربح.');
    }
    if (type) type.onchange = draw;
    kind.onchange = draw;
    draw();
  }
  let badgeRequest = 0;
  async function reminder() {
    const nav = $('.nav [data-view=expenses]'),
      request = ++badgeRequest;
    clearTimeout(reminder.timer);
    if (!nav || !planOk('pro') || !hasPerm('expenses')) return;
    const now = new Date(),
      lastMonth = today().slice(0, 7);
    reminder.timer = setTimeout(
      () => {
        if (!state.token || !nav.isConnected) return;
        if (state.view === view && view.month === lastMonth) view.month = today().slice(0, 7);
        onLive('expenses');
      },
      new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1) - now
    );
    try {
      const { count } = await api(endpoint + '/reminder');
      if (!nav.isConnected || request !== badgeRequest) return;
      $('.expense-badge', nav)?.remove();
      if (count)
        nav.insertAdjacentHTML(
          'beforeend',
          `<small class="expense-badge">${count} ${t('due', 'مستحق')}</small>`
        );
    } catch {
      /* Navigation remains usable if offline. */
    }
  }
  function form(title, html, save, caption = tr('Save')) {
    const m = modal({
      title,
      body: `<form class="x-form">${html}</form>`,
      footer: `<button class="btn" data-close>${tr('Cancel')}</button><button class="btn primary" data-x-save>${caption}</button>`,
    });
    const el = $('.x-form', m.el),
      button = $('[data-x-save]', m.el);
    el.onsubmit = (e) => {
      e.preventDefault();
      button.click();
    };
    button.onclick = safe(async () => {
      if (!el.reportValidity()) return;
      if ((await save(el)) === false) return;
      m.close();
      toast(tr('Saved'));
      await view.refresh();
    });
    return el;
  }
  function pay(b) {
    const shift = view.data.shift;
    const sources =
      opt('cash', source('cash')) +
      opt('bank', source('bank')) +
      (shift ? opt('drawer', source('drawer') + ' #' + shift) : '') +
      methodSources()
        .map(([v, name]) => opt(v, name))
        .join('');
    const start = view.month >= today().slice(0, 7) ? today() : view.month + '-01';
    const el = form(
      b ? t('Record payment', 'تسجيل السداد') : tr('Add expense'),
      `
      ${b ? `<p class="x-callout"><b>${esc(b.title)} · ${esc(monthName(b.month))}</b><strong>${money(b.amount)}</strong></p>` : `<div class="grid2">${category()}${amount('')}</div>`}
      <div class="grid2">${input(t('Payment date', 'تاريخ السداد'), 'date', b ? today() : start, `type="date" required max="${today()}" ${b ? 'min="' + b.month + '-01"' : ''}`)}
      ${select(tr('Paid from'), 'method', sources)}</div>${input(tr('Note'), 'note', '', 'maxlength="200"')}
      <p class="muted" data-x-hint></p>`,
      async (box) => {
        const date = val(box, 'date');
        if (!b && !val(box, 'cat')) throw Error(t('Choose a category.', 'اختر الفئة.'));
        await api(endpoint, 'POST', {
          date,
          ...paidFrom(val(box, 'method')),
          amount: b ? b.amount : val(box, 'amount'),
          category: b?.category || val(box, 'cat'),
          bill_id: b?.id,
          note: val(box, 'note'),
        });
        view.month = date.slice(0, 7);
        view.tab = 'payments';
        view.clearFilters();
      },
      b ? t('Mark paid', 'تأكيد السداد') : tr('Add expense')
    );
    const hint = () => {
      const drawer = val(el, 'method') === 'drawer';
      $('[data-x-hint]', el).textContent = drawer
        ? t(
            'This takes cash from today’s open drawer and records one payment.',
            'سيتم سحب المبلغ من درج الوردية المفتوحة اليوم وتسجيل دفعة واحدة.'
          )
        : b?.spread
          ? spreadHint()
          : !b && val(el, 'cat') === 'Ingredients'
            ? t(
                'To increase inventory, receive the delivery in Inventory instead.',
                'لزيادة المخزون استخدم استلام توريد من شاشة المخزون.'
              )
            : '';
      if (drawer) $('[name=date]', el).value = today();
    };
    el.onchange = hint;
    hint();
  }
  function newRule() {
    const disabled = !view.data.enabled;
    if (disabled && !hasPerm('settings'))
      return toast(
        t(
          'Ask the manager to enable monthly expenses in Settings → Expenses.',
          'اطلب من المدير تفعيل المصروفات الشهرية في الإعدادات ← المصروفات.'
        ),
        'err'
      );
    form(
      t('New monthly bill', 'فاتورة شهرية جديدة'),
      `
      ${disabled ? `<p class="x-callout">${t('Saving will enable monthly expenses in Settings → Expenses.', 'الحفظ سيفعّل المصروفات الشهرية في الإعدادات ← المصروفات.')}</p>` : ''}
      ${input(t('Bill name', 'اسم الفاتورة'), 'title', '', 'maxlength="90" required')}
      <div class="grid2">${category('Rent')}${amount('')}</div>
      <div class="grid2">${input(t('First month', 'أول شهر'), 'starts', view.month, 'type="month" min="2000-01" max="2199-12" required')}${day(1)}</div>
      <small class="muted">${t('Shorter months use the last day. Earlier start dates create unpaid bills for past months.', 'الشهر الأقصر يستخدم آخر يوم فيه. تاريخ بداية سابق يُنشئ فواتير غير مدفوعة للشهور الماضية.')}</small>
      ${check('spread', spreadText(), settingOn('spread_expenses_on'))}<small class="muted">${spreadHint()}</small>`,
      async (el) => {
        const starts = val(el, 'starts'),
          title = val(el, 'title').trim();
        if (!title) throw Error(t('Enter the bill name.', 'اكتب اسم الفاتورة.'));
        if (
          starts < today().slice(0, 7) &&
          !(await confirmBox(
            t('Create outstanding bills starting in ', 'إنشاء فواتير مستحقة بدءًا من ') +
              monthName(starts) +
              '?'
          ))
        )
          return false;
        if (disabled) await saveSettings({ monthly_expenses_on: '1' });
        await api(endpoint + '/rules', 'POST', {
          title,
          category: val(el, 'cat'),
          amount: val(el, 'amount'),
          due_day: val(el, 'due_day'),
          starts,
          spread: $('[name=spread]', el).checked,
        });
        view.month = today().slice(0, 7);
        view.tab = starts > view.month ? 'rules' : 'bills';
      },
      disabled ? t('Enable and save', 'تفعيل وحفظ') : tr('Save')
    );
  }
  const action = (key, id, text, cls = '') =>
    `<button type="button" class="btn small ${cls}" data-x-action="${key}" data-id="${id}">${text}</button>`;
  const noData = (title, note) => `<div class="x-empty"><b>${title}</b><p class="muted">${note}</p></div>`;
  const table = (name, headers, rows) =>
    `<div class="tbl-wrap" role="region" aria-label="${esc(name)}" tabindex="0"><table aria-label="${esc(name)}"><thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  const tabName = (k) =>
    ({
      payments: t('Payments & cash out', 'المدفوعات والسحب'),
      bills: t('Monthly bills', 'الفواتير الشهرية'),
      rules: t('Schedules', 'الجداول'),
    })[k];
  const tag = (v, cls = '') => `<span class="x-tag ${cls}">${esc(v)}</span>`;
  const status = (b) =>
    b.expense_id
      ? tag(tr('Paid'), 'paid')
      : b.due < today()
        ? tag(t('Overdue', 'متأخرة'), 'late')
        : b.due === today()
          ? tag(t('Due today', 'تستحق اليوم'), 'today')
          : tag(tr('Unpaid'));
  const recorder = () => t('Recorded by', 'سجّله');
  const missing = () => t('Not recorded', 'غير مسجّل');
  const scheduled = () => t('Scheduled by', 'أنشأ الجدول');
  const edited = () => t('Last edited by', 'آخر تعديل بواسطة');
  const staffKey = (e) => JSON.stringify([e.staff_id, e.staff]);
  const stamp = (value) =>
    value
      ? utc(value).toLocaleString(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' })
      : '';
  const shortStamp = (e) =>
    !e.recorded_at
      ? ''
      : utc(e.recorded_at).toLocaleDateString('sv') === e.date
        ? fmtTime(e.recorded_at)
        : stamp(e.recorded_at);
  function who(title, person, at) {
    return `<small>${esc(title)} · <bdi>${esc(person || missing())}</bdi>${at ? ' · ' + esc(stamp(at)) : ''}</small>`;
  }
  // what a stock payment bought, under it in the list (the first few) and in its window (all of them)
  const ITEMS = 4;
  const itemLine = (l) =>
    `<li><span><bdi>${esc(l.name)}</bdi> <bdi>${fmtQty(l.qty, l.unit)}</bdi></span><bdi>${money(l.cost)}</bdi></li>`;
  const partOf = (e) =>
    e.items_total - e.amount > 0.004
      ? t(
          `This payment is ${money(e.amount)} of ${money(e.items_total)}`,
          `الدفعة دي ${money(e.amount)} من ${money(e.items_total)}`
        )
      : '';
  function items(e) {
    if (!e.items?.length) return '';
    const more = e.items.length - ITEMS;
    return `<ul class="x-items">${e.items.slice(0, ITEMS).map(itemLine).join('')}</ul>${more > 0 ? `<small>${t(`and ${more} more`, `و${more} كمان`)}</small>` : ''}${partOf(e) ? `<small>${partOf(e)}</small>` : ''}`;
  }
  function itemTable(e) {
    if (!e.items?.length) return '';
    return `<h3 class="x-bought">${t('What was bought', 'اتشرى إيه')}</h3><div class="tbl-wrap"><table class="rp-table stk-small" id="x-bought"><thead><tr><th>${tr('Item')}</th><th class="right">${tr('Quantity')}</th><th class="right">${t('Price', 'السعر')}</th><th class="right">${tr('Total')}</th></tr></thead><tbody>${e.items
      .map(
        (l) =>
          `<tr><td><b dir="auto">${esc(l.name)}</b></td><td class="right nowrap">${fmtQty(l.qty, l.unit)}</td><td class="right">${l.cost > 0 && l.qty > 0 ? StockPages.priceOf(l.cost / l.qty, l.unit) : '—'}</td><td class="right nowrap">${moneyN(l.cost)}</td></tr>`
      )
      .join(
        ''
      )}<tr class="b"><td colspan="3">${tr('Total')}</td><td class="right nowrap">${moneyN(e.items_total)}</td></tr></tbody></table></div>${partOf(e) ? `<p class="muted">${partOf(e)}</p>` : ''}`;
  }
  function receipt(e) {
    const row = (title, value) =>
      `<div><dt>${esc(title)}</dt><dd dir="auto">${esc(value || missing())}</dd></div>`;
    // the name and the date each keep their own direction
    const person = (title, staff, at) =>
      `<div><dt>${esc(title)}</dt><dd>${[staff || missing(), stamp(at)]
        .filter(Boolean)
        .map((x) => `<bdi>${esc(x)}</bdi>`)
        .join(' · ')}</dd></div>`;
    const m = modal({
      title: t('Payment details', 'تفاصيل الدفعة'),
      body: `<div class="x-callout"><b>${esc(heading(e))}</b><strong>${money(e.amount)}</strong></div>
      ${itemTable(e)}
      <dl class="x-facts">
        ${row(recorder(), e.staff)}${row(t('Recorded at', 'وقت التسجيل'), stamp(e.recorded_at))}
        ${row(t('Payment date', 'تاريخ السداد'), e.date)}${row(tr('Paid from'), source(e.method, e.paid_with))}
        ${e.shift_id ? row(tr('Shift'), '#' + e.shift_id) : ''}
        ${e.bill_id ? person(scheduled(), e.scheduled_by, e.scheduled_at) : ''}
        ${e.bill_edited_by ? person(t('Bill edited by', 'عدّل الفاتورة'), e.bill_edited_by, e.bill_edited_at) : ''}
        ${e.purchase_id ? person(t('Stock received by', 'استلم المخزون'), e.received_by, e.received_at) : ''}
        ${e.drawer_at ? person(t('Drawer entry by', 'سجّل حركة الدرج'), e.drawer_by, e.drawer_at) : ''}
        ${e.edited_by ? person(edited(), e.edited_by, e.edited_at) : ''}
        ${e.note ? row(tr('Note'), moveReason(e.note)) : ''}
      </dl>`,
      footer: `${e.purchase_id && hasPerm('inventory') ? `<button type="button" class="btn" id="x-delivery">${t('Open the delivery', 'افتح التوريد')}</button><span class="grow"></span>` : ''}<button type="button" class="btn" data-close>${tr('Close')}</button>`,
    });
    if ($('#x-delivery', m.el))
      $('#x-delivery', m.el).onclick = () => {
        m.close();
        DeliveryWindow.open(e.purchase_id);
      };
  }
  function bills(x) {
    if (!x.bills.length)
      return noData(
        t('No bills for this month', 'لا توجد فواتير لهذا الشهر'),
        t(
          'Add a monthly bill for regular costs such as rent or internet.',
          'أضف فاتورة شهرية لتكاليف مثل الإيجار أو الإنترنت.'
        )
      );
    return table(
      tabName('bills'),
      [
        t('Due date', 'تاريخ الاستحقاق'),
        t('Bill', 'الفاتورة'),
        t('Status', 'الحالة'),
        t('Staff', 'الموظفون'),
        tr('Amount'),
        t('Actions', 'الإجراءات'),
      ],
      x.bills.map(
        (b) => `<tr>
      <td class="nowrap">${b.due}</td><td><b>${esc(b.title)}</b><small>${esc(cat(b.category))} · ${b.spread ? t('Daily cost', 'تكلفة يومية') : t('Cost on payment', 'تكلفة عند السداد')}</small></td>
      <td>${status(b)}${b.paid_on ? `<small>${b.paid_on} · ${esc(source(b.method, b.paid_with))}</small>` : ''}</td>
      <td class="x-person">${who(scheduled(), b.scheduled_by)}${b.edited_name ? who(edited(), b.edited_name, b.edited_at) : ''}${b.expense_id ? who(t('Payment recorded by', 'سجّل السداد'), b.paid_by, b.payment_recorded_at) : ''}</td><td class="x-value">${money(b.amount)}</td>
      <td><div class="row wrap">${b.expense_id ? action('show', b.id, t('View payment', 'عرض الدفعة')) : action('pay', b.id, t('Mark paid', 'تسجيل السداد'), 'primary') + action('bill', b.id, tr('Edit')) + action('skip', b.id, t('Skip', 'تخطي'))}</div></td></tr>`
      )
    );
  }
  function rules(x) {
    if (!x.rules.length)
      return noData(
        t('No active schedules', 'لا توجد جداول نشطة'),
        t('Create a monthly bill to start a schedule.', 'أضف فاتورة شهرية لبدء جدول.')
      );
    return (
      `<p class="muted x-note">${t('Changes apply to future months. Use Monthly bills to edit or skip an unpaid bill.', 'تسري التغييرات على الشهور القادمة. لتعديل فاتورة حالية أو تخطيها افتح الفواتير الشهرية.')}</p>` +
      table(
        tabName('rules'),
        [
          t('Bill', 'الفاتورة'),
          scheduled(),
          t('Next month', 'الشهر القادم'),
          tr('Amount'),
          t('Actions', 'الإجراءات'),
        ],
        x.rules.map((r) => {
          const paused = r.status === 'paused';
          return `<tr><td><b>${esc(r.title)}</b><small>${esc(cat(r.category))} · ${r.spread ? t('Daily cost', 'تكلفة يومية') : t('Cost on payment', 'تكلفة عند السداد')}</small></td>
          <td class="x-person"><bdi>${esc(r.recorded_name || missing())}</bdi><small>${esc(stamp(r.created_at))}</small>${r.edited_name ? who(edited(), r.edited_name, r.edited_at) : ''}</td>
          <td>${paused || !x.enabled ? tag(t('Paused', 'متوقف')) : monthName(r.next_month)}<small>${t('Due day', 'يوم الاستحقاق')} ${r.due_day}</small></td><td class="x-value">${money(r.amount)}</td>
          <td><div class="row wrap">${action('edit', r.id, tr('Edit'))}${x.enabled ? action(paused ? 'active' : 'paused', r.id, paused ? t('Resume', 'استئناف') : t('Pause', 'إيقاف مؤقت')) : ''}${action('ended', r.id, t('End schedule', 'إنهاء الجدول'))}</div></td></tr>`;
        })
      )
    );
  }
  function entries(x) {
    const hint = t('Search by item, category, note or staff', 'ابحث بالصنف أو الفئة أو الملاحظة أو الموظف');
    const filter = t('Payment type', 'نوع الدفع');
    const cats = [...new Set(x.entries.map(heading))].sort();
    const staff = new Map(x.entries.map((e) => [staffKey(e), e.staff || missing()]));
    if (!staff.has(view.staff)) view.staff = '';
    const staffChoices = Array.from(staff).sort((a, b) => a[1].localeCompare(b[1]));
    return `<div class="x-filters"><input id="x-search" value="${esc(view.search)}" type="search" aria-label="${hint}" placeholder="${hint}">
    <select id="x-filter" aria-label="${filter}">${[
      ['all', t('All payments', 'كل المدفوعات')],
      ['cost', tr('Operating expenses')],
      ['drawer', t('All cash out', 'كل السحوبات')],
      ['manual', t('Manual cash out', 'السحب اليدوي')],
      ['transfers', t('Withdrawals & transfers', 'السحوبات والتحويلات')],
      ['stock', label('stock')],
      ['monthly', name()],
      ['refund', label('refund')],
    ]
      .map(([k, v]) => opt(k, v, view.filter))
      .join('')}</select>
    <select id="x-staff" aria-label="${recorder()}">${opt('', t('All staff', 'كل الموظفين')) + staffChoices.map(([key, v]) => opt(key, v, view.staff)).join('')}</select>
    <select id="x-cat" aria-label="${tr('Category')}">${opt('', t('All categories', 'كل الفئات')) + cats.map((c) => opt(c, c, view.category)).join('')}</select></div><div id="x-list"></div>`;
  }
  function drawLedger() {
    const box = $('#x-list');
    if (!box) return;
    const search = view.search.trim().toLowerCase();
    const list = view.data.entries.filter((e) => {
      const match = {
        cost: ['payroll', 'expense', 'monthly', 'manual'].includes(e.kind),
        drawer: e.method === 'drawer',
        transfers: ['owner', 'safe'].includes(e.kind),
        all: true,
      };
      return (
        (match[view.filter] ?? e.kind === view.filter) &&
        (!view.category || view.category === heading(e)) &&
        (!view.staff || view.staff === staffKey(e)) &&
        [
          heading(e),
          label(e.kind),
          e.note,
          ...(e.items || []).map((l) => l.name),
          e.staff,
          e.edited_by,
          e.scheduled_by,
          e.bill_edited_by,
          e.received_by,
          e.drawer_by,
          e.shift_id,
          source(e.method, e.paid_with),
          e.date,
          e.amount,
        ]
          .join(' ')
          .toLowerCase()
          .includes(search)
      );
    });
    if (!list.length) {
      box.innerHTML = noData(
        view.data.entries.length
          ? t('No matching payments', 'لا توجد نتائج')
          : t('No payments yet', 'لا توجد مدفوعات بعد'),
        view.data.entries.length
          ? t('Try a different search or filter.', 'جرّب بحثًا أو تصفية أخرى.')
          : t(
              'Add an expense here. Cash out from the shift also appears here.',
              'أضف مصروفًا هنا. تظهر هنا أيضًا السحوبات من الوردية.'
            )
      );
      return;
    }
    const rows = list.map((e) => {
      const locked = e.purchase_id || e.payroll_id || e.closed_at || e.move_id;
      const note = moveReason(e.note || '');
      return `<tr><td class="nowrap">${esc(e.date)}</td><td class="x-description"><b>${esc(heading(e))}</b>${note ? `<small>${esc(note)}</small>` : ''}${items(e)}</td>
        <td class="x-person"><button type="button" class="x-recorder" data-x-action="${e.move_id ? 'cash-details' : 'details'}" data-id="${e.move_id || e.id}" aria-label="${esc(t('View payment details', 'عرض تفاصيل الدفعة') + ' · ' + (e.staff || missing()) + ' · ' + heading(e))}"><bdi>${esc(e.staff || missing())}</bdi></button>
        <small>${esc(shortStamp(e))}</small>${e.edited_by ? who(edited(), e.edited_by) : ''}</td>
        <td>${tag(label(e.kind), ['owner', 'safe'].includes(e.kind) ? 'transfer' : '')}${e.spread ? `<small>${t('Daily cost', 'تكلفة يومية')}</small>` : ''}</td>
        <td>${esc(source(e.method, e.paid_with))}${e.shift_id ? ' #' + e.shift_id : ''}</td><td class="x-value">${money(e.amount)}</td>
        <td>${locked ? (e.move_id && !e.closed_at && e.kind !== 'refund' && can(['cashier']) && able('drawer_moves') ? action('move', e.move_id, tr('Edit')) : e.items?.length ? action('details', e.id, t('Details', 'التفاصيل')) : '') : action('delete', e.id, tr('Delete'), 'x-delete')}</td></tr>`;
    });
    box.innerHTML =
      table(
        tabName('payments'),
        [
          tr('Date'),
          tr('Category') + ' / ' + tr('Note'),
          recorder(),
          tr('Type'),
          tr('Paid from'),
          tr('Amount'),
          t('Actions', 'الإجراءات'),
        ],
        rows
      ) +
      `<div role="status" class="x-foot"><span>${list.length} ${t('payments shown', 'دفعة معروضة')}</span><b>${t('Total shown', 'إجمالي المعروض')} · ${money(roundMoney(list.reduce((n, e) => n + e.amount, 0)))}</b></div>`;
  }
  const view = {
    title: tr('Expenses'),
    icon: '💸',
    roles: [],
    perm: 'expenses',
    clearFilters() {
      this.search = '';
      this.staff = '';
      this.category = '';
      this.filter = 'all';
    },
    async render(el) {
      $('#main').scrollTop = 0;
      this.data = null;
      this.month = today().slice(0, 7);
      this.clearFilters();
      this.tab = 'payments';
      el.innerHTML = `<div id="x-page"><div class="page-head"><h2>${tr('Expenses')}</h2><div class="row wrap">
        <div class="x-month"><button class="btn" data-x-month="-1" aria-label="${t('Previous month', 'الشهر السابق')}">‹</button><input id="x-m" type="month" min="2000-01" max="2199-12" aria-label="${t('Month', 'الشهر')}"><button class="btn" data-x-month="1" aria-label="${t('Next month', 'الشهر التالي')}">›</button></div>
        ${action('new', 0, t('＋ Monthly bill', '＋ فاتورة شهرية'))}<button id="x-add" class="btn primary" data-x-action="expense">＋ ${tr('Add expense')}</button>
      </div></div><div id="x-content"></div></div>`;
      $('#x-m', el).onchange = safe(async (e) => {
        if (e.target.value && e.target.checkValidity()) {
          this.month = e.target.value;
          this.clearFilters();
          await this.refresh();
        } else e.target.value = this.month;
      });
      el.onclick = safe(async (e) => {
        const button = e.target.closest('button');
        if (!button || button.disabled || !this.data) return;
        const { xMonth, xAction, id, tab } = button.dataset;
        if (xMonth) {
          const [y, m] = this.month.split('-').map(Number);
          const value = new Date(y, m - 1 + Number(xMonth), 1).toLocaleDateString('sv').slice(0, 7);
          if (value >= '2000-01' && value <= '2199-12') {
            this.month = value;
            this.clearFilters();
            await this.refresh();
          }
        } else if (tab) {
          this.tab = tab;
          this.draw();
          $('[data-tab="' + tab + '"]', el)?.focus();
        } else if (xAction) {
          button.disabled = true;
          try {
            await handle(xAction, +id);
          } finally {
            button.disabled = false;
          }
        }
      });
      await this.refresh();
    },
    async refresh(type) {
      if (type && !['expenses', 'settings', 'menu'].includes(type)) return;
      const el = $('#x-content'),
        seq = (this.request = {});
      if (!el) return;
      const result = await api(endpoint + '/month?month=' + this.month);
      if (this.request !== seq || !el.isConnected) return;
      this.data = result;
      this.draw();
      reminder();
    },
    draw() {
      const x = this.data,
        el = $('#x-content');
      if (!el) return;
      const active = el.contains(document.activeElement) ? document.activeElement : null;
      const pending = x.bills.filter((b) => !b.expense_id),
        late = pending.filter((b) => b.due < today());
      const tile = (title, v, note) =>
        `<div><span>${title}</span><strong>${money(v)}</strong><small>${note}</small></div>`;
      $('#x-m').value = x.month;
      el.innerHTML = `<div class="x-stats">
        ${tile(tr('Operating expenses'), x.operating, x.daily ? t('Full month allocation', 'توزيع الشهر بالكامل') + ' · ' + money(x.daily) : t('Business costs for the month', 'تكاليف النشاط للشهر'))}
        ${tile(t('Cash out', 'السحب من الدرج'), x.drawer, t('All drawer payments', 'كل المدفوعات من الدرج'))}
        ${tile(t('Stock payments', 'مدفوعات المخزون'), x.stock, t('Cost counted when used', 'تُحسب التكلفة عند الاستخدام'))}
        ${tile(t('Outstanding bills', 'فواتير غير مسددة'), x.due, pending.length + ' ' + t('unpaid', 'غير مدفوعة') + ' · ' + late.length + ' ' + t('overdue', 'متأخرة'))}
      </div>
      ${this.tab === 'payments' && pending.length ? `<div class="x-reminder ${late.length ? 'overdue' : ''}"><div><b>${esc(pending[0].title)} · ${money(pending[0].amount)}</b> ${t('Due', 'الاستحقاق')} ${pending[0].due} ${status(pending[0])}</div><button class="btn small" data-tab="bills">${t('Review bills', 'مراجعة الفواتير')} (${pending.length})</button></div>` : ''}
      <section class="card x-ledger"><div class="x-tabs">${['payments', 'bills', 'rules'].map((tab) => `<button data-tab="${tab}" aria-pressed="${this.tab === tab}">${tabName(tab)}${tab === 'bills' && pending.length ? ` <span>${pending.length}</span>` : ''}</button>`).join('')}</div>
      ${this.tab === 'payments' ? entries(x) : this.tab === 'rules' ? rules(x) : bills(x)}</section>
      <p class="muted x-note">${this.tab === 'payments' ? t('A drawer payment can also be an expense. Each payment appears once in the list. Owner withdrawals, safe transfers and refunds are excluded from operating expenses.', 'قد يكون السحب من الدرج مصروفًا أيضًا. تظهر كل دفعة مرة واحدة. سحوبات المالك والتحويلات للخزنة والمرتجعات خارج مصروفات التشغيل.') : t('Bills appear at the start of each month. This month also shows unpaid bills carried over from earlier months.', 'تظهر الفواتير في بداية الشهر. يعرض الشهر الحالي أيضًا الفواتير السابقة غير المسددة.')}</p>`;
      if (this.tab === 'payments') {
        $('#x-search').oninput = (e) => {
          this.search = e.target.value;
          drawLedger();
        };
        $('#x-filter').onchange = (e) => {
          this.filter = e.target.value;
          drawLedger();
        };
        $('#x-staff').onchange = (e) => {
          this.staff = e.target.value;
          drawLedger();
        };
        $('#x-cat').onchange = (e) => {
          this.category = e.target.value;
          drawLedger();
        };
        drawLedger();
        if (active?.id) {
          const input = document.getElementById(active.id);
          input?.focus({ preventScroll: true });
          if (input?.type === 'search') input.setSelectionRange(input.value.length, input.value.length);
        }
      }
    },
  };
  async function handle(key, id) {
    const { bills, rules, entries } = view.data;
    const b = bills.find((v) => v.id === id),
      r = rules.find((v) => v.id === id);
    const billsPath = endpoint + '/bills/' + id,
      rulesPath = endpoint + '/rules/' + id;
    switch (key) {
      case 'details':
      case 'cash-details': {
        const item = entries.find((e) => (key === 'cash-details' ? e.move_id : e.id) === id);
        if (item) receipt(item);
        return;
      }
      case 'expense':
        return pay();
      case 'new':
        return newRule();
      case 'pay':
        return pay(b);
      case 'show':
        view.month = b.paid_on.slice(0, 7);
        view.clearFilters();
        view.search = b.title;
        view.tab = 'payments';
        break;
      case 'delete': {
        const item = entries.find((v) => v.id === id);
        if (
          !(await confirmBox(
            [
              heading(item),
              money(item.amount),
              item.bill_id
                ? t('Delete this payment and reopen the bill?', 'حذف الدفعة وإعادة فتح الفاتورة؟')
                : t('Delete this expense?', 'حذف المصروف؟'),
            ].join(' · '),
            tr('Delete')
          ))
        )
          return;
        await api(endpoint + '/' + id, 'DELETE');
        break;
      }
      case 'move': {
        const e = entries.find((v) => v.move_id === id);
        return moveModal(
          { id: e.shift_id },
          {
            id,
            amount: -e.amount,
            reason: e.note,
            cash_category: e.category,
            cash_kind: e.kind === 'manual' ? 'expense' : e.kind,
          },
          () => view.refresh()
        );
      }
      case 'skip':
        if (
          !(await confirmBox(
            t(
              'Permanently skip this bill for this month and remove its cost from reports?',
              'تخطي فاتورة هذا الشهر نهائيًا وحذف تكلفتها من التقارير؟'
            ) +
              ' ' +
              b.title +
              ' · ' +
              monthName(b.month)
          ))
        )
          return;
        await api(billsPath, 'PUT', { skip: true });
        break;
      case 'bill':
        return form(
          b.title + ' · ' + monthName(b.month),
          amount(b.amount) +
            `<p class="muted">${t('Changes this bill only.', 'التعديل لهذه الفاتورة فقط.')}</p>`,
          (el) => api(billsPath, 'PUT', { amount: val(el, 'amount') })
        );
      case 'edit':
        return form(
          r.title,
          amount(r.amount) +
            day(r.due_day) +
            `<p class="muted">${t('Applies to future bills only.', 'يسري على الفواتير القادمة فقط.')}</p>`,
          (el) => api(rulesPath, 'PUT', { amount: val(el, 'amount'), due_day: val(el, 'due_day') })
        );
      case 'ended':
      case 'paused':
      case 'active':
        if (
          key !== 'active' &&
          !(await confirmBox(
            (key === 'ended'
              ? t('End future bills permanently?', 'إنهاء الفواتير القادمة نهائيًا؟')
              : t('Pause future bills?', 'إيقاف الفواتير القادمة مؤقتًا؟')) +
              ' ' +
              r.title +
              ' · ' +
              t('Existing bills stay on file.', 'تُحفظ الفواتير الحالية.')
          ))
        )
          return;
        await api(rulesPath, 'PUT', { status: key });
        break;
    }
    await view.refresh();
  }
  views.expenses = view;
  function movementName(m) {
    const type =
      m.amount < 0 && !m.expense_id && !m.is_refund
        ? m.cash_kind === 'owner' || m.cash_kind === 'safe'
          ? label(m.cash_kind)
          : m.cash_category
            ? cat(m.cash_category)
            : ''
        : '';
    return [type, moveReason(m.reason || '')].filter(Boolean).join(' · ');
  }
  return {
    settings,
    movement,
    bindMove,
    reminder,
    heading,
    source,
    label,
    movementName,
    stamp,
    recorder,
    missing,
    category: cat,
  };
})();
