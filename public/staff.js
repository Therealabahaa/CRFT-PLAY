'use strict';

/* ------------------------------ staff ------------------------------ */
views.staff = {
  title: tr('Staff'),
  icon: '👥',
  roles: [],
  perm: 'staff',
  async render(el) {
    el.innerHTML = ui`<div class="page-head"><h2>Staff</h2><div class="row wrap"><button class="btn" id="s-drinks">Free drinks</button><button class="btn primary" id="s-add">＋ Staff member</button></div></div><div class="card tbl-wrap" id="st"></div>
      <p class="muted">Staff sign in by tapping their name and typing their password. <b>Owner</b> = everything, and decides what managers can do (Settings → 👑 Owner) · <b>Manager</b> = what the owner allows · <b>Cashier</b> = POS, shift and sales · <b>Waiter</b> = on a tablet, only sends orders to the tables (Settings → Sales → Service) · <b>Employee</b> = only clocks in and out (⏰), for anyone who doesn’t use the till.</p>`;
    $('#s-add').onclick = () => staffModal();
    $('#s-drinks').hidden = state.settings.staff_drinks_on === '0';
    $('#s-drinks').onclick = safe(staffDrinks.manage);
    await this.refresh();
  },
  async refresh() {
    if (!$('#st')) return;
    const list = await api('/api/users');
    $('#st').innerHTML =
      ui`<table><thead><tr><th>Name</th><th>Role</th><th class="right">Pay</th><th>Status</th><th></th></tr></thead><tbody>${list
        .map(
          (
            u
          ) => `<tr><td><b>${esc(u.name)}</b></td><td>${u.role_name ? esc(u.role_name) : u.role === 'owner' ? tr('👑 owner') : u.role === 'staff' ? tr('employee') : u.role === 'waiter' ? tr('🍽 waiter') : esc(tr(u.role === 'admin' ? 'manager' : u.role))}</td><td class="right nowrap">${u.rate ? money(u.rate) + tr(u.pay_type === 'hourly' ? '/h' : '/month') : '<span class="muted">—</span>'}</td><td>${u.active ? pill('okk', tr('Active')) : pill('cancelled', tr('Disabled'))}</td>
      <td class="right">${u.role === 'owner' && !isOwner() ? '' : ui`<button class="btn small" data-e="${u.id}">Edit</button>`}</td></tr>`
        )
        .join('')}</tbody></table>`;
    $('#st').onclick = (e) => {
      const b = e.target.closest('[data-e]');
      if (b) staffModal(list.find((u) => u.id == b.dataset.e));
    };
  },
};
async function staffModal(u) {
  const mine = await api('/api/roles').catch(() => []); // the roles the owner made (only the owner gives them out)
  const cur = u?.custom_role_id ? 'c' + u.custom_role_id : u?.role;
  const m = modal({
    title: u ? tr('Edit staff') : tr('New staff member'),
    body: ui`${fieldHTML(tr('Name'), 'name', u?.name)}
    <div class="field"><label>Role</label><select name="role">${[...(isOwner() ? [['owner', tr('👑 Owner')]] : []), ['admin', tr('Manager')], ['cashier', tr('Cashier')], ['waiter', tr('Waiter — sends table orders from a tablet (no payments)')], ['staff', tr('Employee — only clocks in / out (no till)')], ...mine.filter((r) => isOwner() || cur === r.key).map((r) => [r.key, `👑 ${esc(r.name)}`])].map(([k, l]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    ${fieldHTML(u ? tr('New password (leave empty to keep) — they must choose their own at next sign-in') : tr('Starting password (at least 4 characters) — they will choose their own at first sign-in'), 'pin', '', 'maxlength="40" autocomplete="off"')}
    <div class="grid2"><div class="field"><label>Paid</label><select name="pay_type"><option value="monthly" ${u?.pay_type !== 'hourly' ? 'selected' : ''}>Monthly salary</option><option value="hourly" ${u?.pay_type === 'hourly' ? 'selected' : ''}>By the hour</option></select></div>
      <div class="field"><label id="s-ratelbl">${u?.pay_type === 'hourly' ? tr('Rate per hour') : tr('Base salary')} (${currency()})</label><input name="rate" type="number" min="0" step="${moneyStep()}" inputmode="decimal" value="${u?.rate || ''}" placeholder="optional — can be set later in Payroll"></div></div>
    ${u ? ui`<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Active (can sign in)</label>` : ''}`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>'
    ),
  });
  $('[name=pay_type]', m.el).onchange = (e) => {
    $('#s-ratelbl', m.el).textContent =
      (e.target.value === 'hourly' ? tr('Rate per hour') : tr('Base salary')) + ' (' + currency() + ')';
  };
  $('#save', m.el).onclick = safe(async () => {
    const b = {
      name: val(m.el, 'name'),
      role: val(m.el, 'role'),
      pin: val(m.el, 'pin') || undefined,
      pay_type: val(m.el, 'pay_type'),
      rate: val(m.el, 'rate'),
    };
    if (u) b.active = checked(m.el, 'active');
    await api(u ? '/api/users/' + u.id : '/api/users', u ? 'PUT' : 'POST', b);
    m.close();
    toast(tr('Saved'));
    views.staff.refresh();
  });
}
