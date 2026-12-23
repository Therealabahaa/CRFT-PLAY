'use strict';

// Payment method detail and shift tender breakdowns.
function shiftTenderReport(r) {
  if (!r.shift_tenders?.length) return '';
  return `<h3 style="margin:14px 0 6px">${tr('Recorded at shift close')}</h3>
    <small class="muted">${tr('Totals entered for shifts closed in this period. These amounts are already included in sales.')}</small>
    <table><thead><tr><th>${tr('Payment method')}</th><th>${tr('Amount')}</th><th>${tr('Payment fees')}</th></tr></thead><tbody>
    ${r.shift_tenders.map((m) => `<tr><td>${esc(salesMethodName(m.method))}</td><td>${money(m.amount)}</td><td>${money(m.fee)}</td></tr>`).join('')}
    </tbody></table><p>${tr('Payment difference')} · ${r.payment_difference > 0 ? '+' : ''}${money(r.payment_difference)}</p>`;
}
function methodSheet(r) {
  const title = salesMethodName(r.method);
  const headers = [
    tr('Order #'),
    tr('Date'),
    tr('Order type'),
    tr('Payment method'),
    tr('Method amount'),
    tr('Sales before tax'),
    tr('Tips'),
    tr('Payment fees'),
  ];
  const rows = r.rows.map((o) => [
    orderNo(o.number),
    fmtDT(o.paid_at),
    orderKind(o),
    title,
    o.amount,
    o.sales,
    o.tips,
    o.fees,
  ]);
  for (const s of r.settlements || [])
    rows.push([
      tr('Shift') + ' #' + s.shift_id,
      fmtDT(s.closed_at),
      tr('Recorded at shift close'),
      title,
      s.amount,
      null,
      null,
      s.fee,
    ]);
  return { headers, rows, title };
}
function methodReport(r, print = false) {
  const { headers, rows, title } = methodSheet(r),
    t = r.totals;
  const amounts = [
    [tr('Method amount'), t.amount],
    [tr(r.settlements?.length ? 'Individually recorded sales before tax' : 'Sales before tax'), t.sales],
    [tr('Tips'), t.tips],
    [tr('Payment fees'), t.fees],
  ];
  const summary = amounts
    .map(([k, v]) => `<div class="card kpi"><div class="l">${k}</div><div class="v">${money(v)}</div></div>`)
    .join('');
  return `<h3>${esc(title)} · ${esc(r.from)} – ${esc(r.to)}</h3>
    <p class="muted">${tr('Only completed payments are included. Split bills count only the part paid by this method.')}</p>
    <div class="cards">${summary}</div>
    <div class="card tbl-wrap" style="margin-top:12px"><h3>${tr(r.settlements?.length ? 'Payment records' : 'Orders')} · ${rows.length}</h3>
    <table><thead><tr>${headers.map((h) => '<th>' + esc(h) + '</th>').join('')}</tr></thead>
    <tbody>${(print ? rows : rows.slice(0, 500)).map((row) => '<tr>' + row.map((v, i) => '<td>' + esc(i < 4 ? v : v === null ? '—' : money(v)) + '</td>').join('') + '</tr>').join('')}</tbody></table>
    ${!print && rows.length > 500 ? tr('Showing the latest 500 orders. Export to Excel for the full list.') : ''}</div>`;
}
