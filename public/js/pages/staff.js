import { t } from '../i18n.js';
import { state, get, post, esc, icon, field, opt, formBox, toast, toastErr, delegate, fmtDateTime } from '../core.js';

// Staff: everyone who uses the till, their role and what they may do, and who signed in when.
// Its own page in the side menu, as in crft Café (it used to be a part of Settings).
const PERMS = ['discount', 'refund', 'inventory', 'expenses', 'reports'];

export async function render(root) {
  let list = [];
  async function draw() {
    const [users, log] = await Promise.all([get('/users'), get('/login-log')]);
    list = users;
    if (!root.isConnected) return;
    root.innerHTML = `<div class="page-head"><h1>${t('nav.staff')}</h1><span class="spacer"></span>
        <button class="btn btn-primary" data-act="user">${icon('plus')} ${t('add_staff')}</button></div>
      <div class="card stack">
        <div class="table-wrap"><table><thead><tr><th>${t('name')}</th><th>${t('role')}</th><th>${t('permissions')}</th><th>${t('status')}</th><th></th></tr></thead>
        <tbody>${users.map((u) => `<tr><td><b>${esc(u.name)}</b>${u.id === state.user.id ? ` <span class="pill info">${t('you')}</span>` : ''}</td>
          <td>${u.role === 'owner' ? '👑 ' : ''}${t('role.' + u.role)}</td>
          <td class="small">${u.role === 'owner' ? t('all_permissions') : u.role === 'manager' ? t('manager_perms') : u.perms.map((p) => t('perm.' + p)).join('، ') || `<span class="muted">${t('cashier_basics')}</span>`}</td>
          <td>${u.active ? `<span class="pill good"><span class="dot"></span>${t('active')}</span>` : `<span class="pill"><span class="dot"></span>${t('disabled')}</span>`}</td>
          <td style="text-align:end"><button class="btn btn-sm" data-act="user" data-id="${u.id}">${icon('edit')} ${t('edit')}</button></td></tr>`).join('')}</tbody></table></div>
        <p class="muted small" style="margin:0">${t('staff_hint')}</p></div>
      <div class="card stack" style="margin-top:16px"><h2>🔑 ${t('tab.signins')}</h2>
        <div class="table-wrap set-scroll"><table><thead><tr><th>${t('time')}</th><th>${t('user')}</th><th>${t('action')}</th><th>${t('result')}</th><th>${t('details')}</th></tr></thead>
        <tbody>${log.map((l) => `<tr><td class="num">${fmtDateTime(l.created_at)}</td><td>${esc(l.user_name || '—')}</td><td>${t('login.' + l.action)}</td>
          <td>${l.success ? `<span class="pill good">${icon('check')} ${t('success')}</span>` : `<span class="pill crit">${icon('x')} ${t('failed')}</span>`}</td>
          <td class="muted small">${l.reason ? esc(t('reason.' + l.reason) === 'reason.' + l.reason ? l.reason : t('reason.' + l.reason)) : ''}</td></tr>`).join('')
          || `<tr><td colspan="5" class="empty">${t('no_records')}</td></tr>`}</tbody></table></div></div>`;
  }

  delegate(root, {
    user: async (b) => {
      const u = b.dataset.id ? list.find((x) => x.id === Number(b.dataset.id)) : null;
      const v = await formBox(u ? t('edit_staff') : t('add_staff'),
        field(t('name'), `<input name="name" value="${esc(u?.name || '')}" required>`) +
        field(t('role'), `<select name="role">${opt('cashier', t('role.cashier'), u?.role)}${state.user.role === 'owner' ? opt('manager', t('role.manager'), u?.role) + opt('owner', '👑 ' + t('role.owner'), u?.role) : ''}</select>`) +
        field(u ? t('new_password_keep') : t('starting_password'), '<input name="password" type="password" maxlength="40" autocomplete="new-password">', 'span-2') +
        `<div style="grid-column:1/-1" class="stack"><b class="small">${t('permissions')} <span class="muted">(${t('perms_hint')})</span></b><div class="row">
          ${PERMS.map((p) => `<label class="check"><input type="checkbox" name="perms" value="${p}" data-multi="1" ${u?.role === 'cashier' && u.perms.includes(p) ? 'checked' : ''}> ${t('perm.' + p)}</label>`).join('')}</div></div>` +
        (u ? `<label class="check" style="grid-column:1/-1"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> ${t('active_can_sign_in')}</label>` : ''),
        { wide: true, validate: (x) => (!x.name.trim() ? t('err.name_required') : (!u && x.password.length < 4) || (x.password && x.password.length < 4) ? t('err.password_too_short') : null) });
      if (!v) return;
      try {
        await post('/users', { ...v, perms: v.perms || [], id: u?.id, username: u?.username, active: u ? v.active : true });
        toast(t('saved')); draw();
      } catch (err) { toastErr(err); }
    },
  });
  await draw();
}
