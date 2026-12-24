'use strict';

/* ------------------------------ staff ------------------------------ */
views.staff = {
  title: tr('Staff'),
  icon: '👥',
  roles: [],
  perm: 'staff',
  async render(el) {
    el.innerHTML = ui`<div class="page-head"><h2>Staff</h2><div class="row wrap"><button class="btn" id="s-drinks">Free drinks</button><button class="btn primary" id="s-add">＋ Staff member</button></div></div><div class="card tbl-wrap" id="st"></div>
      ${isLounge() ? `<p class="muted">${say('Staff sign in by tapping their name and typing their password. What each role may do: Settings → Owner.', 'كل واحد بيدخل باسمه وكلمة السر. صلاحيات كل دور من الإعدادات ← المالك.')}</p>` : ''}
      <p class="muted" ${isLounge() ? 'hidden' : ''}>Staff sign in by tapping their name and typing their password. <b>Owner</b> = everything, and decides what managers can do (Settings → 👑 Owner) · <b>Manager</b> = what the owner allows · <b>Cashier</b> = Quick sale, shift and sales · <b>Attendant</b> = on a tablet, only sends orders to the rooms (Settings → Sales → Service) · <b>Employee</b> = only clocks in and out (⏰), for anyone who doesn’t use the till.</p>`;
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
          ) => `<tr><td><b>${esc(u.name)}</b></td><td>${u.role_name ? esc(u.role_name) : u.role === 'owner' ? tr('👑 owner') : u.role === 'staff' ? tr('employee') : u.role === 'waiter' ? tr('🎮 attendant') : esc(tr(u.role === 'admin' ? 'manager' : u.role))}</td><td class="right nowrap">${u.rate ? money(u.rate) + tr(u.pay_type === 'hourly' ? '/h' : '/month') : '<span class="muted">—</span>'}</td><td>${u.active ? pill('okk', tr('Active')) : pill('cancelled', tr('Disabled'))}</td>
      <td class="right">${u.role === 'owner' && !isOwner() ? '' : ui`<button class="btn small" data-e="${u.id}">Edit</button>`}</td></tr>`
        )
        .join('')}</tbody></table>`;
    $('#st').onclick = (e) => {
      const b = e.target.closest('[data-e]');
      if (b) staffModal(list.find((u) => u.id == b.dataset.e));
    };
  },
};
// 🎮 what each role does in a lounge, shown under the choice (a role the owner made: by what it works like)
const loungeRole = (key, mine) => {
  const t = say,
    own = mine.find((r) => r.key === key);
  const about = {
    owner: t('Everything, always.', 'كل حاجة.'),
    admin: t('Runs the place: what the owner allows.', 'بيدير المكان: اللي المالك يسمح بيه.'),
    cashier: t('Rooms, quick sale, taking money and the shift.', 'الأوض والبيع السريع والتحصيل والوردية.'),
    waiter: t(
      'Starts and pauses rooms and sends them drinks. Takes no money.',
      'بيبدأ ويوقف وقت الأوض ويبعت لها الطلبات. من غير تحصيل.'
    ),
    staff: t('Technician, cleaner… only clocks in and out.', 'فني، نضافة… حضور وانصراف بس.'),
    'Shift supervisor': t(
      'A cashier who can also refund, give big discounts and see the shift’s money.',
      'كاشير يقدر كمان يعمل مرتجع وخصم كبير ويشوف فلوس الوردية.'
    ),
    Buffet: t(
      'Makes the drinks: marks them ready on the Orders board.',
      'بيحضّر الطلبات ويعلّم عليها جاهزة من لوحة الطلبات.'
    ),
  };
  return about[own?.ready] || about[own ? own.base : key] || '';
};
async function staffModal(u) {
  const mine = await api('/api/roles').catch(() => []); // the roles the owner made (only the owner gives them out)
  const cur = u?.custom_role_id ? 'c' + u.custom_role_id : u?.role || 'cashier'; // someone new is never an owner by accident
  const m = modal({
    title: u ? tr('Edit staff') : tr('New staff member'),
    body: ui`${fieldHTML(tr('Name'), 'name', u?.name)}
    <div class="field"><label>Role</label><select name="role">${[...(isOwner() ? [['owner', tr('👑 Owner')]] : []), ['admin', tr('Manager')], ['cashier', tr('Cashier')], ['waiter', isLounge() ? say('Attendant', 'عامل الصالة') : tr('Attendant — sends room orders from a tablet (no payments)')], ['staff', isLounge() ? say('Employee', 'موظف') : tr('Employee — only clocks in / out (no till)')], ...mine.filter((r) => isOwner() || cur === r.key).map((r) => [r.key, `👑 ${esc(r.name)}`])].map(([k, l]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${isLounge() ? '<small class="muted" id="s-about"></small>' : ''}</div>
    ${fieldHTML(u ? tr('New password (leave empty to keep) — they must choose their own at next sign-in') : tr('Starting password (at least 4 characters) — they will choose their own at first sign-in'), 'pin', '', 'maxlength="40" autocomplete="off"')}
    <div class="grid2"><div class="field"><label>Paid</label><select name="pay_type"><option value="monthly" ${u?.pay_type !== 'hourly' ? 'selected' : ''}>Monthly salary</option><option value="hourly" ${u?.pay_type === 'hourly' ? 'selected' : ''}>By the hour</option></select></div>
      <div class="field"><label id="s-ratelbl">${u?.pay_type === 'hourly' ? tr('Rate per hour') : tr('Base salary')} (${currency()})</label><input name="rate" type="number" min="0" step="${moneyStep()}" inputmode="decimal" value="${u?.rate || ''}" placeholder="optional — can be set later in Payroll"></div></div>
    ${u ? ui`<label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Active (can sign in)</label>` : ''}`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>'
    ),
  });
  if (isLounge()) {
    const pick = $('[name=role]', m.el);
    (pick.onchange = () => {
      $('#s-about', m.el).textContent = loungeRole(pick.value, mine);
    })();
  }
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
