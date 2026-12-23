'use strict';

// Drawer explanation, historical detail tables and payment labels.
// the second half of the report PDF: every line behind the totals, person by person (advances, tabs), then shifts, expenses, deliveries, waste…
// The drawer total includes movements that already affect sales or expenses.
const drawerWhy = (x) =>
  x.amount < 0 && (x.cash_kind === 'owner' || x.cash_kind === 'safe')
    ? ExpenseUI.label(x.cash_kind) + ' · ' + x.reason
    : x.reason
      ? x.is_refund
        ? tr('Refund paid back in cash') + ' (' + x.reason.replace(/^Refund of order /, '') + ')'
        : x.expense
          ? x.reason
              .split(' · ')
              .map((w, i) => (i ? w : tr(w)))
              .join(' · ')
          : x.reason
      : x.amount < 0
        ? tr('Cash out')
        : tr('Cash in'); // an expense: its category in the shop's language
function drawerSummary(list, c) {
  const out = list.filter((x) => x.amount < 0),
    inn = list.filter((x) => x.amount > 0),
    s = (l) => roundMoney(l.reduce((a, x) => a + Math.abs(x.amount), 0));
  const row = summaryAmountRow;
  const parts = [
    ['Manual cash out', c.manual_cash_out],
    ['Expenses paid from drawer', c.drawer_expenses],
    ['Stock purchases', c.drawer_stock],
    ['Cash refunds', c.drawer_refunds],
    [ExpenseUI.label('owner'), c.owner_draw],
    [ExpenseUI.label('safe'), c.safe_transfer],
  ];
  return ui`<h2>Cash in / out of the drawer</h2><table>${row(tr('Cash taken out of the drawer'), esc(repFmt(s(out))), 1)}${parts.map(([key, value]) => row(tr(key), esc(repFmt(value)))).join('')}${row(tr('Cash put in the drawer'), esc(repFmt(s(inn))))}</table>`;
}
function reportDetails(d) {
  const payments = d.overview?.expense_entries || [];
  const m = (n) => esc(repFmt(n)),
    t = (s) =>
      s
        ? esc(
            new Date(s.replace(' ', 'T')).toLocaleString(document.documentElement.lang, {
              day: 'numeric',
              month: 'short',
              hour: 'numeric',
              minute: '2-digit',
            })
          )
        : '—';
  const dd = (s) =>
    esc(
      new Date(s + 'T12:00').toLocaleDateString(document.documentElement.lang, {
        day: 'numeric',
        month: 'short',
      })
    );
  const table = (head, rows, empty, cls = '') =>
    rows.length
      ? `<table class="${cls}"><tr>${head.map((h) => `<th${h[0] === '>' ? ' class="right"' : ''}>${esc(h.replace(/^>/, ''))}</th>`).join('')}</tr>${rows.join('')}</table>`
      : `<p class="muted">${empty}</p>`;
  const reportRow = (cells, b) =>
    `<tr${b ? ' class="b"' : ''}>${cells.map((c) => (Array.isArray(c) ? `<td class="right nowrap">${c[0]}</td>` : `<td>${c}</td>`)).join('')}</tr>`;
  const by = (list, key) =>
    list.reduce((g, x) => {
      (g[x[key]] = g[x[key]] || []).push(x);
      return g;
    }, {});
  const sum = (list, k) => list.reduce((a, x) => a + (x[k] || 0), 0);
  // advances (سلف), person by person
  const adv = by(d.advances, 'name'),
    advRows = Object.entries(adv).flatMap(([name, list]) => [
      ...list.map((a) => reportRow([esc(name), dd(a.day), esc(a.label || ''), [m(a.amount)]])),
      reportRow(
        [
          ui`${esc(name)} — total`,
          '',
          ui`${list.length} advance${list.length === 1 ? '' : 's'}`,
          [m(sum(list, 'amount'))],
        ],
        1
      ),
    ]);
  if (d.advances.length > 1 && Object.keys(adv).length > 1)
    advRows.push(reportRow([tr('Everyone'), '', '', [m(sum(d.advances, 'amount'))]], 1));
  // drinks on tabs, person by person, and what happened to each
  const tabStatus = (o) =>
    o.payment_status === 'unpaid'
      ? ui('<b>Not paid yet</b>')
      : o.payroll_item_id || o.payment_method === 'payroll'
        ? tr('Taken off salary')
        : ui`Paid ${esc(METHOD_LABEL[o.payment_method] || paymentName(o.payment_method) || '')}${o.paid_at ? ' · ' + t(o.paid_at) : ''}`;
  const tabs = by(d.tabs, 'name'),
    tabRows = Object.entries(tabs).flatMap(([name, list]) => [
      ...list.map((o) =>
        reportRow([
          esc(name),
          t(o.at),
          `#${String(o.number).padStart(3, '0')} ${esc(o.items || '')}`,
          tabStatus(o),
          [m(o.total)],
        ])
      ),
      reportRow(
        [
          ui`${esc(name)} — total`,
          '',
          ui`${list.length} order${list.length === 1 ? '' : 's'}`,
          ui`not paid: ${m(
            sum(
              list.filter((o) => o.payment_status === 'unpaid'),
              'total'
            )
          )}`,
          [m(sum(list, 'total'))],
        ],
        1
      ),
    ]);
  const hrs = (n) => ui`${Math.floor(n / 60)}h ${String(Math.round(n % 60)).padStart(2, '0')}m`;
  return ui`<h1 style="margin-top:24px;page-break-before:always">Details</h1><p class="muted">Every line behind the totals above, for the same dates.</p>
    <h2>Salary advances (سلف)</h2>${table([tr('Person'), tr('Day'), tr('Note'), tr('>Amount')], advRows, tr('No advances in these dates.'))}
    ${
      d.pay_other.length
        ? ui`<h2>Bonuses &amp; deductions</h2>${table(
            [tr('Person'), tr('Day'), tr('What'), tr('Note'), tr('>Amount')],
            d.pay_other.map((p) =>
              reportRow([
                esc(p.name),
                dd(p.day),
                esc(p.kind_label),
                esc(p.label || ''),
                [(p.adds ? '+' : '−') + m(p.amount)],
              ])
            ),
            ''
          )}`
        : ''
    }
    ${
      d.staff_lines.length
        ? `<h2>${tr('Taken by staff')}</h2>${table(
            [tr('When'), tr('Order'), tr('Item'), tr('By'), '>' + tr('How many'), '>' + tr('Staff paid')],
            [
              ...d.staff_lines.map((x) =>
                reportRow([
                  t(x.at),
                  '#' + String(x.number).padStart(3, '0'),
                  esc(x.name),
                  esc(x.by_name || ''),
                  [x.qty],
                  [m(x.paid)],
                ])
              ),
              reportRow(
                [tr('Total'), '', '', '', [sum(d.staff_lines, 'qty')], [m(sum(d.staff_lines, 'paid'))]],
                1
              ),
            ],
            ''
          )}`
        : ''
    }
    <h2>Drinks on tabs</h2>${table([tr('Person'), tr('When'), tr('Order'), tr('Paid?'), tr('>Amount')], tabRows, tr('Nothing was put on a tab in these dates.'))}
    ${d.tabs_owed.length ? ui`<h2>Still owed on tabs (today, all dates)</h2>${table([tr('Person'), tr('>Orders'), tr('>Owes')], [...d.tabs_owed.map((a) => reportRow([esc(a.name), [a.n], [m(a.amount)]])), reportRow([tr('Everyone'), [sum(d.tabs_owed, 'n')], [m(sum(d.tabs_owed, 'amount'))]], 1)], '')}` : ''}
    <h2>Shifts</h2>${table(
      [
        'Shift',
        tr('Cashier'),
        tr('Started'),
        tr('Ended'),
        tr('>Orders'),
        tr('>Takings'),
        '>' + tr('Food cost'),
        '>' + tr('Gross profit'),
        tr('>Cash out'),
        tr('>Drawer'),
        tr('>Counted'),
        tr('>Over / short'),
      ],
      d.shifts.map((s) =>
        reportRow([
          `#${s.id}`,
          esc(s.user_name),
          `<span class="nowrap">${esc(fmtDT(s.opened_at))}</span>`,
          s.closed_at ? `<span class="nowrap">${esc(fmtDT(s.closed_at))}</span>` : ui('<b>open</b>'),
          [s.orders],
          [m(s.revenue)],
          [m(s.cogs)],
          [m(s.gross) + (s.missing_costs ? ' ⚠' : '')],
          [s.cash_out ? m(s.cash_out) : '—'],
          [m(s.expected)],
          [s.counted === null ? '—' : m(s.counted)],
          [
            s.difference === null || !s.closed_at
              ? '—'
              : roundMoney(s.difference) === 0
                ? '✓'
                : (s.difference > 0 ? '+' : '−') + m(Math.abs(s.difference)),
          ],
        ])
      ),
      tr('No shifts in these dates.'),
      'small'
    )}
    <h2>Cash in / out of the drawer, one by one</h2>${table(
      [tr('When'), tr('Shift'), tr('Why'), tr('By'), tr('>Amount')],
      [
        ...d.drawer.map((x) =>
          reportRow([
            t(x.at),
            `#${x.shift_id}`,
            esc(drawerWhy(x)),
            esc(x.by_name || ''),
            [(x.amount < 0 ? '−' : '+') + m(Math.abs(x.amount))],
          ])
        ),
        ...(d.drawer.length
          ? [
              reportRow(
                [
                  tr('Taken out'),
                  '',
                  '',
                  '',
                  [
                    '−' +
                      m(
                        -sum(
                          d.drawer.filter((x) => x.amount < 0),
                          'amount'
                        )
                      ),
                  ],
                ],
                1
              ),
              reportRow(
                [
                  tr('Put in'),
                  '',
                  '',
                  '',
                  [
                    '+' +
                      m(
                        sum(
                          d.drawer.filter((x) => x.amount > 0),
                          'amount'
                        )
                      ),
                  ],
                ],
                1
              ),
            ]
          : []),
      ],
      tr('No cash was put in or taken out of the drawer in these dates.')
    )}
    <h2>Hours worked</h2>${table(
      [tr('Person'), tr('>Times clocked in'), tr('>Hours')],
      d.hours
        .sort((a, b) => b.minutes - a.minutes)
        .map((h) => reportRow([esc(h.name), [h.entries], [hrs(h.minutes) + (h.flagged ? ' ⚠' : '')]])),
      tr('Nobody clocked in.')
    )}
    ${d.hours.some((h) => h.flagged) ? ui('<p class="muted">⚠ includes a forgotten clock-out, counted as 16 hours until it is fixed on the Attendance page.</p>') : ''}
    <h2>${cafeUI.t('Payments and cash out by payment date', 'المدفوعات والسحب حسب تاريخ السداد')}</h2>${table(
      [tr('Day'), tr('Category'), tr('Note'), tr('Paid from'), ExpenseUI.recorder(), tr('>Amount')],
      [
        ...payments.map((e) =>
          reportRow([
            dd(e.date),
            esc(ExpenseUI.heading(e)),
            esc(e.note || ''),
            esc(ExpenseUI.source(e.method)),
            esc(e.staff || ExpenseUI.missing()) +
              '<br><small>' +
              esc(ExpenseUI.stamp(e.recorded_at)) +
              '</small>',
            [m(e.amount)],
          ])
        ),
        ...(payments.length
          ? [reportRow([tr('Total'), '', '', '', '', [m(sum(payments, 'amount'))]], 1)]
          : []),
      ],
      tr('No expenses in these dates.')
    )}
    <p class="muted">${cafeUI.t('This list includes stock payments, transfers, withdrawals and refunds. See Profit & loss for the costs charged to this period.', 'تشمل القائمة سداد المشتريات والتحويلات والسحوبات والمرتجعات. راجع الأرباح والخسائر لتكاليف الفترة.')}</p>
    <h2>Stock deliveries</h2>${table(
      [tr('Day'), tr('Supplier'), tr('Items'), tr('Paid?'), tr('>Cost')],
      d.deliveries.map((p) =>
        reportRow([
          dd(p.date),
          esc(p.supplier || '—'),
          esc(p.items || ''),
          p.paid ? tr('Paid') : ui('<b>Owed to supplier</b>'),
          [m(p.total_cost)],
        ])
      ),
      tr('No deliveries in these dates.')
    )}
    <h2>Waste</h2>${table(
      [tr('When'), tr('Item'), tr('Why'), tr('By'), tr('>Amount'), tr('>Cost')],
      d.waste.map((w) =>
        reportRow([
          t(w.at),
          esc(w.name),
          esc([WASTE_LABEL[w.category] ?? w.category, wasteNote(w)].filter(Boolean).join(' — ')),
          esc(w.by_name || ''),
          [`${Math.round(w.qty * 100) / 100} ${esc(w.unit)}`],
          [m(w.cost)],
        ])
      ),
      tr('Nothing was wasted.')
    )}
    <h2>Refunds</h2>${table(
      [tr('When'), tr('Order'), tr('Why'), tr('By'), tr('>Amount')],
      d.refunds.map((o) =>
        reportRow([
          t(o.at),
          `#${String(o.number).padStart(3, '0')} ${esc(o.items || '')}`,
          esc(o.refund_note || ''),
          esc((o.refunded_by || '').replace(/ \(approved by (.+)\)$/, (_, n) => ui` (approved by ${n})`)),
          [m(o.paid_total)],
        ])
      ),
      tr('No refunds.')
    )}
    <h2>Remakes</h2>${table(
      [tr('When'), tr('Order'), tr('Drink'), tr('Why'), tr('By')],
      d.remakes.map((x) =>
        reportRow([
          t(x.at),
          x.number ? `#${String(x.number).padStart(3, '0')}` : '',
          `${x.qty}× ${esc(x.item_name || '')}`,
          esc([tr(x.reason || ''), x.note].filter(Boolean).join(' — ')),
          esc(x.by_name || ''),
        ])
      ),
      tr('No remakes.')
    )}`;
}

const METHOD_LABEL = {
  instapay: tr('InstaPay'),
  vodafone: tr('Vodafone Cash'),
  cash: tr('Cash'),
  card: tr('Card'),
  get other() {
    return transferLabel();
  },
  talabat: tr('Delivery (collected by platform)'),
  talabat_cash: tr('Delivery (cash)'),
  talabat_online: tr('Delivery (online — bank transfer / wallet)'),
  payroll: tr('Staff tab (off salary)'),
  mixed: tr('Split (cash + card…)'),
};
