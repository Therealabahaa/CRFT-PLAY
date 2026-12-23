'use strict';

// Payslips, pay sheets and CSV export.
function payPrint(html) {
  printA4(html, 'payroll').catch((e) => toast(e.message, 'err'));
}
function payslip(d) {
  const adds = d.items.filter((i) => i.kind in d.kinds.add),
    deds = d.items.filter((i) => i.kind in d.kinds.ded),
    r = summaryAmountRow;
  payPrint(ui`<h1>${esc(state.settings.cafe_name)} — Payslip</h1><p><b>${esc(d.name)}</b> (${esc(payRoleName(d.role))}) · ${esc(payMonthLabel(pay.month))}${d.paid ? ui` · paid ${esc(fmtDT(d.paid.at))} (${esc(d.paid.method)})` : ui(' · <i>not paid yet</i>')}</p>
    <h2>Time worked</h2><table>${r(workHeading(), workTotal([d], payHrs))}${r(tr('Shifts at the till'), d.shifts)}${r(tr('Sales handled'), esc(money(d.sales)))}</table>
    <h2>Earnings</h2><table>${r(d.pay_type === 'hourly' ? ui`Base — ${payHrs(d.regular_minutes ?? d.minutes)} × ${esc(money(d.rate))}/h` : tr('Base salary'), esc(money(d.base)))}${d.allowance ? r(tr('Monthly allowance'), esc(money(d.allowance))) : ''}${d.overtime_pay ? r(tr('Overtime') + ' · ' + payHrs(d.overtime_minutes), esc(money(d.overtime_pay))) : ''}${adds.map((i) => r(esc(i.label || d.kinds.add[i.kind]) + ' <small>(' + esc(d.kinds.add[i.kind]) + ')</small>', esc(money(i.amount)))).join('')}${r(tr('Gross'), esc(money(d.gross)), 1)}</table>
    <h2>Deductions</h2><table>${d.late_deduction ? r(tr('Late deduction') + ' · ' + payHrs(d.late_minutes), esc(money(d.late_deduction))) : ''}${d.insurance ? r(tr('Insurance / tax'), esc(money(d.insurance))) : ''}${deds.map((i) => r(esc(i.label || d.kinds.ded[i.kind]) + ' <small>(' + esc(d.kinds.ded[i.kind]) + ')</small>', esc(money(i.amount)))).join('')}${!d.insurance && !d.late_deduction && !deds.length ? r(tr('None'), '—') : ''}</table>
    <h2>Net pay</h2><table>${r(tr('NET PAY'), esc(money(d.net)), 1)}</table>
    <p style="margin-top:40px">Employee signature: ______________________ &nbsp;&nbsp;&nbsp; Manager: ______________________</p><p class="muted">Printed ${new Date().toLocaleString(document.documentElement.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' })} by ${esc(state.user.name)}</p>`);
}
function paySheet() {
  const d = pay.data;
  if (!d) return;
  const t = d.totals;
  payPrint(ui`<h1>${esc(state.settings.cafe_name)} — Payroll ${esc(payMonthLabel(pay.month))}</h1>
    <table><tr><th>Employee</th><th class="right">${workLabel()}</th><th class="right">Base</th><th class="right">Additions</th><th class="right">Deductions</th><th class="right">Net</th><th>Status</th></tr>
    ${d.employees.map((e) => `<tr><td>${esc(e.name)}</td><td class="right">${workTotal([e], payHrs)}</td><td class="right">${esc(money(e.base))}</td><td class="right">${esc(money(e.additions + e.allowance))}</td><td class="right">${esc(money(e.deductions + e.insurance))}</td><td class="right"><b>${esc(money(e.net))}</b></td><td>${e.paid ? tr('Paid') : tr('Draft')}</td></tr>`).join('')}
    <tr class="b"><td>Total</td><td class="right">${workTotal(d.employees, payHrs)}</td><td></td><td class="right">${esc(money(payAdditions(d)))}</td><td class="right">${esc(money(t.deductions))}</td><td class="right">${esc(money(t.net))}</td><td></td></tr></table>
    <p class="muted">Printed ${new Date().toLocaleString(document.documentElement.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' })} by ${esc(state.user.name)}</p>`);
}
function payCSV() {
  const d = pay.data;
  if (!d) return;
  downloadExcel(
    `payroll-${pay.month}`,
    [
      tr('Employee'),
      tr('Role'),
      tr('Shifts at the till'),
      tr('Hours worked'),
      tr('Shifts worked'),
      tr('Days worked'),
      tr('Sales handled'),
      tr('Base pay'),
      tr('Allowance'),
      tr('Bonuses/additions'),
      tr('Insurance/tax'),
      tr('Deductions'),
      tr('Late minutes'),
      tr('Late deduction'),
      tr('Overtime minutes'),
      tr('Overtime'),
      tr('Net pay'),
      tr('Status'),
    ],
    d.employees.map((e) => [
      e.name,
      payRoleName(e.role),
      e.shifts,
      e.hours,
      e.work_shifts,
      e.work_days,
      e.sales,
      e.base,
      e.allowance,
      e.additions,
      e.insurance,
      e.deductions,
      e.late_minutes || 0,
      e.late_deduction || 0,
      e.overtime_minutes || 0,
      e.overtime_pay || 0,
      e.net,
      e.paid ? tr('Paid') : tr('Draft'),
    ])
  );
}
