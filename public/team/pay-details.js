'use strict';

// Pay profiles and detailed pay breakdowns.
const payAdditions = (d) => roundMoney(d.employees.reduce((n, e) => n + e.additions + (e.allowance || 0), 0));

async function editPayProfile(uid, onSaved) {
  const box = $('#pm-body');
  const d = await api('/api/payroll/profile/' + uid);
  if (!box?.isConnected) return;
  const m = modal({
    title: tr('Edit salary and allowance') + ' · ' + d.name,
    body: ui`<div id="pd-profile">
      <div class="grid2" style="margin-top:10px"><div class="field"><label>Pay type</label><select name="pay_type"><option value="monthly" ${d.pay_type === 'monthly' ? 'selected' : ''}>Monthly salary</option><option value="hourly" ${d.pay_type === 'hourly' ? 'selected' : ''}>Hourly rate</option></select></div>
        <div class="field"><label id="pd-ratelbl">${d.pay_type === 'hourly' ? tr('Rate per hour') : tr('Monthly salary')} (${currency()})</label><input name="rate" type="number" min="0" step="${moneyStep()}" inputmode="decimal" required value="${d.rate || ''}"></div></div>
      <div class="grid2"><div class="field"><label>Monthly allowance</label><input name="allowance" required type="number" min="0" step="${moneyStep()}" value="${d.allowance || 0}"></div>
        <div class="field"><label>Insurance / tax</label><input name="insurance" required type="number" min="0" step="${moneyStep()}" value="${d.insurance || 0}"></div></div>
      <small class="muted">${tr('Changes apply to all unpaid months. Paid payslips stay unchanged.')}</small></div>`,
    footer: ui`<button class="btn" data-close>Cancel</button><button class="btn primary" id="pd-save">${tr('Save pay settings')}</button>`,
  });
  $('[name=pay_type]', m.el).onchange = (e) => {
    $('#pd-ratelbl', m.el).textContent =
      (e.target.value === 'hourly' ? tr('Rate per hour') : tr('Monthly salary')) + ' (' + currency() + ')';
  };
  $('#pd-save', m.el).onclick = safe(async () => {
    if (!$$('#pd-profile input', m.el).every((input) => input.reportValidity())) return;
    await api('/api/payroll/profile/' + uid, 'PUT', {
      pay_type: val(m.el, 'pay_type'),
      rate: val(m.el, 'rate') || 0,
      allowance: val(m.el, 'allowance'),
      insurance: val(m.el, 'insurance'),
    });
    m.close();
    toast(tr('Pay settings saved ✔'));
    await onSaved?.();
    await views.payroll.refresh();
  });
}

async function payDetail(uid, keep) {
  const month = pay.month,
    box = $('#pm-body');
  const d = await api(`/api/payroll/detail?user_id=${uid}&month=${month}`),
    paid = !!d.paid;
  if (month !== pay.month || !box?.isConnected) return;
  const kinds = (d.kinds = payKinds(d.kinds)),
    dShort = (s) =>
      s
        ? new Date(s + 'T00:00').toLocaleDateString(document.documentElement.lang, {
            day: 'numeric',
            month: 'short',
          })
        : '';
  const adds = d.items.filter((i) => i.kind in kinds.add),
    advances = d.items.filter((i) => i.kind === 'advance'),
    other = d.items.filter((i) => i.kind in kinds.ded && i.kind !== 'advance');
  const pendingClock = !paid && d.att_list?.some((a) => a.open && a.ends);
  const hasShortage = d.items.some((i) => i.kind === 'shortage');
  const tab = !paid && d.tab && d.tab.drinks.length ? d.tab : null;
  const m = keep && keep.close ? keep : modal({ title: ' ', body: ' ', footer: '<span></span>' });
  m.el.querySelector('.modal-h h3').textContent = `${d.name} — ${payMonthLabel(pay.month)}`;
  // one entry in a list: date · what it is (any language) · amount · remove
  const line = (i, sign) => {
    const kind = kinds.add[i.kind] || kinds.ded[i.kind] || i.kind;
    return `<div class="pd-row"><span class="pd-t">${esc(kind)}${i.on_date ? ' · ' + esc(dShort(i.on_date)) : ''}${i.label && i.label !== kind ? '<br><small class="muted" dir="auto">' + esc(payLabel(i.label)) + '</small>' : ''}</span>
      <bdi class="pd-a" dir="ltr" style="color:var(--${sign > 0 ? 'ok' : 'bad'})">${sign > 0 ? '+' : '−'}${money(i.amount)}</bdi>
      ${paid ? '' : '<button class="btn small pd-x" data-del="' + i.id + '" aria-label="' + tr('Remove') + ' · ' + esc(kind) + '">×</button>'}</div>`;
  };
  const sum = (l, v, cls = '') =>
    `<div class="pd-sum ${cls}"><span>${l}</span><bdi class="nowrap">${v}</bdi></div>`;
  m.el.querySelector('.modal-b').innerHTML = ui`
    <div class="row wrap spread" style="margin-bottom:6px"><span class="muted">${esc(payRoleName(d.role))} · ${d.pay_type === 'hourly' ? ui`hourly ${money(d.rate)}/h` : ui`monthly salary ${money(d.rate)}`}</span>
      ${paid ? ui`<span class="pill paid">Paid ✔ ${esc(fmtDT(d.paid.at))} · ${esc(d.paid.method === 'transfer' ? tr('🏦 Bank / wallet transfer').replace(/^\S+\s/, '') : tr(d.paid.method || ''))}</span>` : ui('<span class="pill completed">Not paid yet</span>')}</div>
    <button class="btn small" id="pd-edit">${tr('Edit salary and allowance')}</button>
    <div class="pd-card">
      ${sum(d.pay_type === 'hourly' ? ui`Base pay <small class="muted">${payHrs(d.regular_minutes ?? d.minutes)} × <bdi class="nowrap">${money(d.rate)}/h</bdi></small>` : tr('Base salary'), money(d.base))}
      ${d.allowance ? sum(tr('Monthly allowance'), '+' + money(d.allowance)) : ''}
      ${d.captain_pay ? sum(tr('Captain commission'), '+' + money(d.captain_pay)) : ''}
      ${d.overtime_pay ? sum(tr('Overtime') + ' · ' + payHrs(d.overtime_minutes), '+' + money(d.overtime_pay)) : ''}
      ${adds.map((i) => line(i, 1)).join('')}
      ${d.late_minutes ? sum(tr('Late deduction') + ' · ' + payHrs(d.late_minutes), '−' + money(d.late_deduction)) : ''}
      ${d.insurance ? sum(tr('Insurance / tax'), '−' + money(d.insurance)) : ''}
      ${[...advances, ...other].map((i) => line(i, -1)).join('')}
      <div class="pd-net ${d.net < 0 ? 'neg' : ''}"><span>Net pay</span><span>${money(d.net)}</span></div>
      ${d.net < 0 ? ui('<div class="pd-warn">The advances and deductions are more than the pay.</div>') : ''}
      ${pendingClock ? '<div class="pd-warn">' + tr('Clock out before paying so overtime can be calculated') + '</div>' : ''}
      ${!paid && d.open_shift ? '<div class="pd-warn">' + tr('Close the till shift before paying.') + '</div>' : ''}
    </div>
    ${
      paid
        ? ''
        : ui`<div class="row wrap salary-adjust">
      <button class="btn small" id="pd-adv">＋ ${tr('Advance')}</button>
      <button class="btn small" id="pd-add">＋ ${tr('Bonus')}</button>
      <button class="btn small" id="pd-ded">− ${tr('Deduction')}</button>
    </div>`
    }
    ${!paid && d.cash_short > 0 && !hasShortage ? ui`<div class="pd-hint">Cash was <b>${money(d.cash_short)}</b> short on ${d.short_shifts} closed shift${d.short_shifts === 1 ? '' : 's'}. <button class="btn small" id="pd-short">Deduct it</button></div>` : ''}

    ${
      tab
        ? ui`<div class="pd-sec" id="pd-tab"><div class="pd-h"><span>Drinks on tab 🧾</span><button class="btn small primary" id="pd-tabgo">Take off pay</button></div>
      <p class="muted">${tab.pricing.mode === 'cost' ? tr('Cost only') : tab.pricing.mode === 'full' ? tr('Full price') : tr('Discount (%)') + ' ' + tab.pricing.pct}</p>
      ${tab.drinks
        .map(
          (
            o
          ) => `<label class="pd-row"><span class="pd-d"><input type="checkbox" data-tab="${o.id}" ${o.pay_parts ? 'disabled' : 'checked'}></span>
        <span dir="auto">${orderNo(o.number)} · ${esc(o.summary || '')} ${o.pay_parts ? tr('Settle the remainder in Tabs') : ''}${tab.pricing.mode === 'cost' && o.uncosted ? tr('⚠ no cost') : ''}</span>
        <span class="pd-a">${money(o.charge)} ${o.charge !== o.total ? '<small class="muted"><s>' + money(o.total) + '</s></small>' : ''}</span></label>`
        )
        .join('')}
      <div class="pd-hint" id="pd-tabsum"></div></div>`
        : ''
    }

    ${
      d.hours_from === 'attendance'
        ? ui`<details class="pd-sec"><summary>${tr('Time worked')} <span class="muted">${workLabel()} · ${workTotal([d], payHrs)}</span></summary>
      <div class="tbl-wrap" style="max-height:200px;overflow:auto;margin-top:8px"><table><thead><tr><th>Date</th><th>Arrived – left</th><th class="right">Hours</th></tr></thead><tbody>
        ${d.att_list.map((a) => `<tr><td class="nowrap">${esc(fmtDT(a.clock_in).split(',')[0])}</td><td class="nowrap">${esc(fmtTime(a.clock_in))} – ${a.clock_out ? esc(fmtTime(a.clock_out)) : ui('<b>still here</b>')}</td><td class="right nowrap">${payHrs(a.minutes)}${attendanceFlags(a)}${a.capped ? ' ⚠' : ''}</td></tr>`).join('')}</tbody></table></div>
      ${d.capped ? ui('<div class="pd-hint">⚠ A clock-out was forgotten — it counts at most 16 hours. Fix the time on the ⏰ Attendance page.</div>') : ''}</details>`
        : ''
    }
    <details class="pd-sec" ${d.hours_from === 'attendance' && !d.shifts && !d.sales ? 'hidden' : ''}><summary>${d.hours_from === 'attendance' ? tr('Shifts at the till') : workHeading()} <span class="muted">${d.hours_from === 'attendance' ? '' : workTotal([d], payHrs) + ' · '}${d.shifts} shift${d.shifts === 1 ? '' : 's'} · sales handled ${money(d.sales)}</span></summary>
      ${
        d.shift_list && d.shift_list.length
          ? ui`<div class="tbl-wrap" style="max-height:200px;overflow:auto;margin-top:8px"><table><thead><tr><th>Date</th><th>In – out</th><th class="right">Hours</th><th class="right">Sales</th><th class="right">Cash</th></tr></thead><tbody>
        ${d.shift_list
          .map(
            (
              s
            ) => `<tr><td class="nowrap">${esc(fmtDT(s.opened_at).split(',')[0])}</td><td class="nowrap">${esc(fmtTime(s.opened_at))} – ${s.closed_at ? esc(fmtTime(s.closed_at)) : ui('<b>open</b>')}</td><td class="right nowrap">${payHrs(s.minutes)}${s.capped ? ' ⚠' : ''}</td><td class="right nowrap">${money(s.sales)}</td>
          <td class="right nowrap" style="color:${s.difference < 0 ? 'var(--bad)' : ''}">${s.closed_at ? (s.difference === null || s.difference === undefined ? '—' : roundMoney(s.difference) === 0 ? '✓' : signed(s.difference)) : '—'}</td></tr>`
          )
          .join('')}</tbody></table></div>`
          : `<div class="pd-none">${paid ? tr('The shift list is not kept with a paid month.') : tr('No shifts this month')}</div>`
      }</details>

    `;
  $('#pd-edit', m.el).onclick = safe(() => editPayProfile(uid, () => payDetail(uid, m)));
  m.el.querySelector('.modal-f').innerHTML =
    ui`<button class="btn" data-close>Close</button><span class="grow"></span><button class="btn" id="pd-print">🖨 Payslip</button>
    ${paid ? ui('<button class="btn danger" id="pd-reopen">Reopen month</button>') : ui('<button class="btn primary big" id="pd-pay">Mark as paid</button>')}`;
  const again = () => payDetail(uid, m),
    refreshList = () => views.payroll.refresh();
  m.el.querySelectorAll('[data-del]').forEach(
    (a) =>
      (a.onclick = safe(async (e) => {
        e.preventDefault();
        if (!(await confirmBox(tr('Remove this pay adjustment?'), tr('Remove')))) return;
        await api('/api/payroll/items/' + a.dataset.del, 'DELETE');
        await again();
        refreshList();
      }))
  );
  $('#pd-print', m.el).onclick = () => payslip(d);
  if (paid)
    return ($('#pd-reopen', m.el).onclick = safe(async () => {
      if (
        !(await confirmBox(
          ui`Reopen ${d.name}'s ${payMonthLabel(pay.month)}? The “Salaries” expense recorded for it is removed, and you can change it and pay again.`,
          tr('Reopen')
        ))
      )
        return;
      await api('/api/payroll/reopen', 'POST', { user_id: uid, month: pay.month });
      await again();
      refreshList();
    }));
  $('#pd-adv', m.el).onclick = () =>
    advanceModal(uid, d.name, async () => {
      await again();
      refreshList();
    });
  $('#pd-add', m.el).onclick = () =>
    payItemModal(uid, kinds.add, 'bonus', tr('Bonus / addition'), again, refreshList);
  $('#pd-ded', m.el).onclick = () =>
    payItemModal(
      uid,
      Object.fromEntries(
        Object.entries(kinds.ded).filter(([k]) => !['advance', 'insurance', 'tab'].includes(k))
      ),
      'penalty',
      tr('Other deduction'),
      again,
      refreshList
    );
  if (tab) {
    const picked = () => tab.drinks.filter((o) => $(`[data-tab="${o.id}"]`, m.el).checked);
    const upd = () => {
      const p = picked(),
        full = roundMoney(p.reduce((s, o) => s + o.total, 0)),
        due = roundMoney(p.reduce((s, o) => s + o.charge, 0));
      $('#pd-tabsum', m.el).innerHTML = p.length
        ? ui`${p.length} drink${p.length > 1 ? 's' : ''} · menu price ${money(full)} → <b>${money(due)}</b> comes off ${esc(d.name)}'s pay`
        : tr('Nothing ticked');
      $('#pd-tabgo', m.el).disabled = !p.length;
    };
    $('#pd-tab', m.el).addEventListener('input', upd);
    $('#pd-tab', m.el).addEventListener('change', upd);
    upd();
    $('#pd-tabgo', m.el).onclick = safe(async () => {
      const p = picked();
      if (!p.length) return;
      const r = await api('/api/payroll/tab', 'POST', {
        user_id: uid,
        month: pay.month,
        order_ids: p.map((o) => o.id),
      });
      toast(ui`${money(r.amount)} taken off ${d.name}'s pay ✔`);
      await again();
      views.payroll.render(teamBox());
    });
  }
  if ($('#pd-short', m.el))
    $('#pd-short', m.el).onclick = safe(async () => {
      await api('/api/payroll/items', 'POST', {
        user_id: uid,
        month: pay.month,
        kind: 'shortage',
        amount: d.cash_short,
        label: ui`Cash short on ${d.short_shifts} shift${d.short_shifts === 1 ? '' : 's'}`,
      });
      await again();
      refreshList();
    });
  const payButton = $('#pd-pay', m.el);
  payButton.disabled = !!(pendingClock || d.open_shift || d.net < 0);

  payButton.onclick = () => payConfirm(d, again, refreshList);
}
