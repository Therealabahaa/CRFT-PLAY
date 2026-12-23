'use strict';

// Advances, additions, deductions and salary confirmation.
// an advance (سلفة): money the employee took during the month. Recorded on the day it was taken; it comes off that month's pay.
function advanceModal(uid, name, done) {
  const today = new Date().toLocaleDateString('sv');
  const m = modal({
    title: ui`Advance (سلفة) — ${name}`,
    body: ui`<p class="muted" style="margin-top:0">Money ${esc(name)} took during the month. It is taken off that month's pay automatically.</p>
    <div class="grid2"><div class="field"><label>Amount (${currency()})</label><input name="amount" type="number" min="0" step="${moneyStep()}" inputmode="decimal"></div>
      <div class="field"><label>Day it was taken</label><input name="date" type="date" value="${pay.month === today.slice(0, 7) ? today : pay.month + '-01'}"></div></div>
    <div class="field"><label>Note <small class="muted">(optional)</small></label><input name="label" maxlength="80" placeholder="e.g. for rent"></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="av-save">Record advance</button>'
    ),
  });
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#av-save', m.el).click();
  });
  $('#av-save', m.el).onclick = safe(async () => {
    const date = val(m.el, 'date');
    await api('/api/payroll/items', 'POST', {
      user_id: uid,
      kind: 'advance',
      amount: val(m.el, 'amount'),
      label: val(m.el, 'label'),
      date: date || undefined,
      month: pay.month,
    });
    m.close();
    toast(tr('Advance recorded ✔'));
    await done();
  });
}
function payItemModal(uid, kinds, first, title, again, refreshList) {
  const m = modal({
    title,
    body: ui`<div class="field"><label>What is it?</label><select name="kind">${Object.entries(kinds)
      .map(([k, l]) => `<option value="${k}" ${k === first ? 'selected' : ''}>${esc(l)}</option>`)
      .join('')}</select></div>
    <div class="field"><label>Amount (${currency()})</label><input name="amount" type="number" min="0" step="${moneyStep()}" inputmode="decimal"></div>
    <div class="field"><label>Note <small class="muted">(optional — shows on the payslip)</small></label><input name="label" maxlength="80" placeholder="e.g. Best barista of the month"></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="pi-save">Add</button>'
    ),
  });
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#pi-save', m.el).click();
  });
  $('#pi-save', m.el).onclick = safe(async () => {
    await api('/api/payroll/items', 'POST', {
      user_id: uid,
      month: pay.month,
      kind: val(m.el, 'kind'),
      amount: val(m.el, 'amount'),
      label: val(m.el, 'label'),
    });
    m.close();
    await again();
    refreshList();
  });
}
function payConfirm(d, again, refreshList) {
  const m = modal({
    title: ui`Pay ${d.name}`,
    body: ui`<div class="row spread" style="margin-bottom:12px"><span class="muted">Net pay for ${esc(payMonthLabel(pay.month))}</span><b style="font-size:30px;color:var(--maroon)">${money(d.net)}</b></div>
    <div class="field"><label>Paid by</label><div class="chips" id="pc-m"><div class="chip on" data-m="cash">💵 Cash</div><div class="chip" data-m="transfer">🏦 Bank / wallet transfer</div></div></div>
    <p class="muted" style="font-size:13px;margin:0">This freezes the month (a later change of rate won't alter it) and records ${money(d.net)} as a “Salaries” expense. You can reopen it if you made a mistake.</p>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary big" id="pc-go">Confirm payment</button>'
    ),
  });
  let method = 'cash';
  $('#pc-m', m.el).onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    method = c.dataset.m;
    $$('.chip', m.el).forEach((x) => x.classList.toggle('on', x === c));
  };
  $('#pc-go', m.el).onclick = safe(async () => {
    await api('/api/payroll/pay', 'POST', { user_id: d.id, month: pay.month, method });
    m.close();
    toast(ui`${d.name} paid ${money(d.net)} ✔`);
    await again();
    refreshList();
  });
}
