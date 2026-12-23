'use strict';

// Printable report summary and export coordination.
const summaryAmountRow = (l, v, b) =>
  `<tr${b ? ' class="b"' : ''}><td>${l}</td><td class="right">${v}</td></tr>`;

// a clean A4 summary, saved as a PDF (never the receipt printer) and sent as the same PDF to the owners' Telegram
async function buildSalesReport(range) {
  const det = await api(`/api/reports/details?from=${range.from}&to=${range.to}&summary=1`);
  const r = det.overview;
  const c = r.current,
    one = r.from === r.to,
    row = summaryAmountRow;
  const ins = insightsFor(r, rep.preset),
    period = one ? dLong(r.from) : `${dLong(r.from)} – ${dLong(r.to)}`;
  const inner = ui`<h1>${esc(state.settings.cafe_name)} — Report</h1><p>${one ? esc(dLong(r.from)) : `${esc(dLong(r.from))} – ${esc(dLong(r.to))}`}</p>
    <h2>${say('Income', 'الإيراد')}</h2><table>${row(say('Playtime', 'وقت اللعب'), esc(repFmt(r.play.revenue)))}${row(say('Drinks & snacks', 'المشروبات والسناكس'), esc(repFmt(r.play.drinks)))}${row(say('Total income', 'إجمالي الإيراد'), esc(repFmt(c.sales)), 1)}${row(say('Hours played', 'ساعات اللعب'), loungeUI.short(r.play.minutes))}${row(say('Groups', 'المجموعات'), r.play.sessions)}${row(say('Rooms in use', 'إشغال الأوض'), r.play.used_pct === null ? '—' : r.play.used_pct + '%')}${row(say('Earned per hour', 'دخل الساعة'), esc(repFmt(r.play.per_hour)))}</table>
    ${ins.length ? ui`<h2>What stands out</h2><table>${ins.map((i) => `<tr><td>${esc(i.text)}</td></tr>`).join('')}</table>` : ''}
    <h2>Profit &amp; loss</h2>${SalesBreakdown.profit(c, true)}
    ${c.missing_costs ? '<p>' + tr('Some item costs are missing. Profit may be overstated.') + '</p>' : ''}
    ${SalesBreakdown.draw(r, true)}
    <h2>Best sellers</h2><table><tr><th>Product</th><th class="right">Sold</th><th class="right">Sales</th></tr>${r.products.map((x) => `<tr><td>${esc(x.name)}</td><td class="right">${x.qty}</td><td class="right">${esc(repFmt(x.sales))}</td></tr>`).join('')}</table>
    <h2>Sales by category</h2><table>${r.categories
      .filter((x) => !x.play)
      .map((x) => row(esc(x.name === 'Other' ? tr('Other') : x.name), esc(repFmt(x.sales))))
      .join('')}</table>
    ${
      one
        ? ''
        : ui`<h2>Average sales by weekday</h2><table>${WEEK_ORDER.map((dow) => {
            const w = r.byWeekday.find((x) => x.dow === dow);
            return row(DOW_LONG[dow], w ? esc(repFmt(w.avg_sales)) : '—');
          }).join('')}</table>`
    }
    <h2>Payment methods</h2><table>${r.methods.map((x) => row(esc(METHOD_LABEL[x.m] || paymentName(x.m)), esc(repFmt(x.sales)))).join('')}</table>${shiftTenderReport(r)}
    <h2>${say('Discounts, refunds and waste', 'الخصومات والمرتجعات والهالك')}</h2><table>${row(tr('Discounts given'), esc(repFmt(c.discounts)))}${row(tr('Refunds'), esc(repFmt(c.refunds_amount)))}${row(tr('Waste'), esc(repFmt(c.waste)))}${r.wasteBy.map((w) => row('&nbsp;&nbsp;' + esc(WASTE_LABEL[w.c] ?? w.c), esc(repFmt(w.cost)))).join('')}${row(tr('Cash drawer'), c.shifts_closed ? (!c.cash_short && !c.cash_over ? tr('✓ Balanced') : (c.cash_short ? tr('Short ') + esc(repFmt(-c.cash_short)) : '') + (c.cash_over ? ' ' + tr('Over ') + esc(repFmt(c.cash_over)) : '')) : '—')}</table>
    <h2>Cashiers</h2><table><tr><th>Name</th><th class="right">Orders</th><th class="right">Sales</th><th class="right">Discounts</th><th class="right">${say('Manual only', 'اليدوي فقط')}</th></tr>${r.staff.map((s) => `<tr><td>${esc(s.name)}</td><td class="right">${s.orders}</td><td class="right">${esc(repFmt(s.sales))}</td><td class="right">${esc(repFmt(s.discounts))}</td><td class="right">${esc(repFmt(s.manual))}</td></tr>`).join('')}</table>
    <h2>Expenses</h2><table>${row(tr('Total expenses and cash out'), esc(repFmt(c.total_expenses)), 1)}${row(tr('Manual cash out'), esc(repFmt(c.manual_cash_out)))}${r.expenses
      .filter((x) => !x.stock)
      .map((x) => row(esc(tr(x.category)), esc(repFmt(x.amount))))
      .join(
        ''
      )}</table>${c.stock_purchases ? ui`<p>${say('Paid to suppliers in this period', 'المدفوع للموردين خلال الفترة')} · ${esc(repFmt(c.stock_purchases))}</p>` : ''}
    ${reportDetails(det)}
    <p class="muted">Printed ${new Date().toLocaleString(document.documentElement.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' })} by ${esc(state.user.name)}</p>`;
  const caption = ui`📊 ${state.settings.cafe_name} — Report\n${period}\n${say('Total income', 'إجمالي الإيراد')} ${repFmt(c.sales)} · ${say('Playtime', 'وقت اللعب')} ${repFmt(r.play.revenue)} (${loungeUI.short(r.play.minutes)}) · ${say('Drinks & snacks', 'المشروبات والسناكس')} ${repFmt(r.play.drinks)} · Net profit ${c.net < 0 ? '−' : ''}${repFmt(Math.abs(c.net))}`;
  return { inner, caption, one };
}
async function printReport() {
  const r = rep.data;
  if (!r) return;
  const { inner, caption, one } = await buildSalesReport(r);
  const telegram = api('/api/reports/telegram', 'POST', {
    html: a4Html(inner),
    name: `report-${r.from}${one ? '' : '_' + r.to}`,
    caption,
  }).then(
    () => toast(tr('📨 Report sent to Telegram')),
    (e) => toast(tr('Not sent to Telegram: ') + e.message, 'err', 7000)
  );
  await printA4(inner, 'report');
  await telegram;
}
