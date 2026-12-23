'use strict';

// Coordinate payroll periods, staff totals and payslip selection.
/* crft Play Café — payroll (manager only): hours worked from shifts, pay settings, bonuses & deductions, payslips. */

const pay = { month: new Date().toLocaleDateString('sv').slice(0, 7) };
const payHrs = (m) => ui`${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
const payMonthLabel = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(document.documentElement.lang, {
    month: 'long',
    year: 'numeric',
  });
};
const payShift = (ym, d) => {
  const [y, m] = ym.split('-').map(Number),
    n = new Date(y, m - 1 + d, 1);
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`;
};
const payRoleName = (r) =>
  tr(
    r === 'admin'
      ? 'Manager'
      : r === 'staff'
        ? 'Employee'
        : r === 'owner'
          ? 'Owner'
          : r === 'waiter'
            ? 'Waiter'
            : 'Cashier'
  );
// the kinds of pay lines (Bonus, Salary advance…) and a drink's "(20% off)" come from the server in English: shown in the app's language
const payKinds = (k) => ({
  add: Object.fromEntries(Object.entries(k.add).map(([a, b]) => [a, tr(b)])),
  ded: Object.fromEntries(Object.entries(k.ded).map(([a, b]) => [a, tr(b)])),
});
const payLabel = (l) => String(l || '').replace(/\((\d+(?:\.\d+)?)% off\)$/, (_, n) => ui`(${n}% off)`);

function payrollRow(e) {
  const setup = !e.paid && !e.rate;
  const status = e.paid
    ? pill('paid', tr('Paid'))
    : setup
      ? pill('unpaid', tr('No rate set'))
      : e.net < 0
        ? pill('low', tr('Needs review'))
        : pill('completed', tr('Not paid yet'));
  const notes = [];
  if (!e.active) notes.push(tr('Inactive'));
  if (!e.paid && e.open_shift) notes.push(tr('Open till shift'));
  if (e.capped) notes.push(tr('Hours capped at 16'));
  if (e.tab_owed > 0) notes.push(tr('Drinks on tab') + ' · ' + money(e.tab_owed));
  const action = e.paid ? tr('View payslip') : tr('Review pay');
  return `<tr data-id="${e.id}">
    <td><b dir="auto">${esc(e.name)}</b>${notes.length ? '<br><small class="muted">' + esc(notes.join(' · ')) + '</small>' : ''}</td>
    <td>${status}</td>
    <td data-label="${workLabel()}">${workTotal([e], payHrs)}</td>
    <td data-label="${tr('Net pay')}"><b class="nowrap" ${e.net < 0 ? 'style="color:var(--bad)"' : ''}>${setup && !e.net ? '—' : money(e.net)}</b></td>
    <td><div class="row wrap salary-actions">
      ${e.paid ? '' : `<button class="btn small" data-adv="${e.id}" data-name="${esc(e.name)}">＋ ${tr('Advance')}</button>`}
      <button class="btn small" data-pay-profile="${e.id}">${setup ? tr('Set pay') : tr('Edit pay')}</button>
      <button class="btn small" aria-label="${action} · ${esc(e.name)}">${action}</button>
    </div></td></tr>`;
}
views.payroll = {
  title: tr('Payroll'),
  icon: '💼',
  roles: [],
  perm: 'payroll',
  async render(el) {
    el.innerHTML = `<section class="salary-panel">
      <div class="page-head">
        <div class="row salary-month">
          <button class="btn" id="pm-prev" aria-label="${tr('Previous month')}">‹</button>
          <b id="pm-label" aria-live="polite"></b>
          <button class="btn" id="pm-next" aria-label="${tr('Next month')}">›</button>
        </div>
        <div class="row wrap salary-tools">
          <button class="btn" id="pm-csv">${tr('⬇ Excel')}</button>
          <button class="btn" id="pm-print">${tr('Print sheet')}</button>
        </div>
      </div>
      <div id="pm-body"></div></section>`;
    for (const [id, delta] of [
      ['prev', -1],
      ['next', 1],
    ])
      $('#pm-' + id).onclick = safe(async () => {
        pay.month = payShift(pay.month, delta);
        await this.refresh();
      });
    $('#pm-csv').onclick = () => payCSV();
    $('#pm-print').onclick = () => paySheet();
    $('#pm-body').onclick = safe(async (event) => {
      const profile = event.target.closest('[data-pay-profile]');
      if (profile) return editPayProfile(profile.dataset.payProfile);
      const advance = event.target.closest('[data-adv]');
      if (advance) return advanceModal(advance.dataset.adv, advance.dataset.name, () => this.refresh());
      const row = event.target.closest('tr[data-id]');
      if (row) await payDetail(row.dataset.id);
    });
    await this.refresh();
  },
  async refresh() {
    const box = $('#pm-body');
    if (!box) return;
    const month = pay.month,
      request = (this.request = {});
    $('#pm-label').textContent = payMonthLabel(month);
    if (box.dataset.month !== month) {
      box.innerHTML = '<div class="empty">' + tr('Loading…') + '</div>';
      $('#pm-csv').disabled = $('#pm-print').disabled = true;
    }
    const d = await api('/api/payroll?month=' + month);
    if (!box.isConnected || request !== this.request || month !== pay.month) return;
    pay.data = d;
    box.dataset.month = month;
    $('#pm-csv').disabled = $('#pm-print').disabled = false;
    const due = d.employees.reduce((sum, e) => sum + (e.paid ? 0 : Math.max(0, e.net)), 0);
    box.innerHTML = `<div class="card tbl-wrap">
      <div class="row wrap spread salary-total">
        <h3>${tr('Still to pay')} · <bdi>${money(roundMoney(due))}</bdi></h3>
        <span class="muted">${tr('Paid')} · <bdi>${money(d.totals.paid_net)}</bdi></span>
      </div>
      ${
        d.employees.length
          ? `<table><thead><tr><th>${tr('Name')}</th><th>${tr('Status')}</th><th>${workLabel()}</th><th>${tr('Net pay')}</th><th></th></tr></thead>
        <tbody>${d.employees.map(payrollRow).join('')}</tbody></table>`
          : '<div class="empty">' + tr('No staff yet') + '</div>'
      }
    </div>
    ${
      d.employees.length
        ? `<details class="pd-sec salary-summary"><summary>${tr('Monthly totals')}</summary>
      ${[
        [workHeading(), workTotal(d.employees, payHrs)],
        [tr('Base pay'), money(roundMoney(d.employees.reduce((n, e) => n + e.base, 0)))],
        [tr('Bonuses & additions'), money(payAdditions(d))],
        [tr('Deductions'), money(d.totals.deductions)],
        [tr('Net payroll'), money(d.totals.net)],
      ]
        .map(([l, v]) => '<div class="pd-sum"><span>' + l + '</span><bdi>' + v + '</bdi></div>')
        .join('')}
    </details>`
        : ''
    }`;
  },
};
