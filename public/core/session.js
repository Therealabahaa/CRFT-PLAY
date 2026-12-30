'use strict';

// Sign-in, owner recovery, clock prompts, device linking and local logout.
/* ------------------------------ login ------------------------------ */
async function showLogin() {
  stopSSE();
  state.user = null;
  const root = $('#root');
  let info;
  try {
    info = await api('/api/login-info');
  } catch (e) {
    if (e.data?.device_link) return;
    root.innerHTML = ui`<div class="login"><div class="login-box"><h2>crft Play couldn’t start properly</h2><p>Close the app and open it again. If it keeps happening, restart the computer.</p></div></div>`;
    return;
  }
  if (info.language !== document.documentElement.lang) return location.reload();
  if (info.job === 'kitchen') {
    state.kitchen = true; // 🔗 a buffet screen: nobody signs in on it
    return boot();
  }
  const sh = info.open_shift;
  root.innerHTML = ui`<main class="signin">
    <section class="si-brand"><div class="si-grid"></div><div class="si-glow"></div>
      <div class="si-brandin"><img src="/crft-mark.png" alt="crft."><h1>crft Play</h1><p>Sales, shifts and stock — running on the counter, no network required.</p></div>
      <footer class="si-clock" id="si-clock">&nbsp;</footer></section>
    <section class="si-panel"><div class="si-inner">
      <header><h2>Sign in</h2>${info.job === 'waiter' ? `<p>${say('This device is for attendants: rooms and orders only.', 'الجهاز ده لعمال الصالة: الأوض والطلبات بس.')}</p>` : ui('<p>Select your name and type your password. Cashiers start their shift here; managers sign in to manage.</p>')}</header>
      ${
        info.job === 'waiter'
          ? ''
          : sh
            ? sh.shift_name
              ? ui`<p class="si-banner"><b>${esc(sh.shift_name)} #${sh.id}</b> is open since ${esc(fmtDT(sh.opened_at))}. Any cashier who signs in now works on this shift too (each sale under their own name).</p>`
              : ui`<p class="si-banner">Shift <b>#${sh.id}</b> is open for <b>${esc(sh.owner_name)}</b> since ${esc(fmtDT(sh.opened_at))}. Any cashier who signs in now works on this shift too (each sale under their own name).</p>`
            : ''
      }
      <label class="si-field"><span>Staff</span><select id="si-staff">${info.staff.length ? info.staff.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('') : ui('<option value="">No active staff</option>')}</select></label>
      <label class="si-field"><span>Password</span><input id="si-pw" type="password" maxlength="40" autocomplete="off" placeholder="Type your password"></label>
      <p class="si-status" id="si-status" role="status">&nbsp;</p>
      <button class="si-btn" id="si-go" disabled>Sign in</button>
      <button class="si-recovery" type="button" id="si-recover" hidden>Forgot owner password?</button>
    </div></section></main>`;
  const staffEl = $('#si-staff'),
    pw = $('#si-pw'),
    go = $('#si-go'),
    status = $('#si-status');
  let busy = false;
  const recover = $('#si-recover');
  const selected = () => info.staff.find((u) => u.id === Number(staffEl.value));
  const refresh = () => {
    go.disabled = busy || !staffEl.value || !pw.value.length;
    recover.hidden = selected()?.role !== 'owner';
  };
  const setStatus = (m, bad) => {
    status.textContent = m || ' ';
    status.className = 'si-status' + (bad ? ' bad' : '');
  };
  const tick = () => {
    const c = $('#si-clock');
    if (!c) return clearInterval(timer);
    const n = new Date();
    c.textContent = `${n.toLocaleDateString(document.documentElement.lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}  ·  ${n.toLocaleTimeString(document.documentElement.lang, { hour: '2-digit', minute: '2-digit' })}`;
  };
  tick();
  const timer = setInterval(tick, 1000);
  const submit = async () => {
    if (go.disabled) return;
    busy = true;
    refresh();
    setStatus(tr('Checking…'));
    try {
      const r = await api('/api/login', 'POST', { user_id: Number(staffEl.value), pin: pw.value });
      clearInterval(timer);
      state.token = r.token;
      sessionStorage.setItem('kurToken', r.token);
      state.shiftStarted = !!r.shift_started;
      boot();
      if (r.late_minutes) toast(tr('Late') + ' · ' + r.late_minutes + ' ' + tr('min'), '', 6000);
    } catch (err) {
      busy = false;
      setStatus(err.message, true);
      pw.value = '';
      pw.classList.remove('shake');
      void pw.offsetWidth;
      pw.classList.add('shake');
      refresh();
      pw.focus();
    }
  };
  pw.addEventListener('input', () => {
    pw.classList.remove('shake');
    refresh();
  });
  pw.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });
  staffEl.addEventListener('change', () => {
    setStatus('');
    refresh();
    pw.focus();
  });
  recover.onclick = safe(async () => {
    const owner = selected();
    if (owner?.role !== 'owner') return;
    if (info.crft) return location.assign('/start'); // on crft's server: with the crft account (cloud-host/start.js)
    if (!window.kurDesktop?.ownerRecoveryAvailable)
      return setStatus(tr('Open the desktop app on the lounge PC to recover the owner password.'), true);
    if (!(await window.kurDesktop.ownerRecoveryAvailable()))
      return setStatus(
        tr(
          'This installation has no linked crft account available for recovery. Contact crft for help with this installation.'
        ),
        true
      );
    ownerRecoveryModal(owner, () => {
      pw.value = '';
      refresh();
      setStatus(tr('Password reset. Sign in with your new owner password.'));
      pw.focus();
    });
  });
  refresh();
  go.addEventListener('click', submit);
  pw.focus();
}
// Settings → CRFT account, the owner only: the crft account this device is on, another branch, or logging out.
async function crftAccountCard(card) {
  if (!card || !isOwner()) return;
  if (state.till?.main) {
    // on crft's server (cloud-host/start.js): it asks for the crft account
    card.innerHTML = ui`<h3>crft account</h3><div class="acc-row"><div><b>Open another café on this device</b><small>With the username and password crft gave you.</small></div>
      <button class="btn" id="acc-other">Open</button></div>`;
    $('#acc-other', card).onclick = () => location.assign('/start');
    card.hidden = false;
    return;
  }
  const a = await window.kurDesktop?.account?.(state.token).catch(() => null);
  if (!a || a.kind === 'key' || !card.isConnected) return; // opened with an activation key: there is no account
  const plan = { starter: 'Starter', pro: 'Pro', max: 'Max' }[a.plan];
  const none = a.kind === 'none',
    why = {
      plan: tr('Several branches on one account are in the Max plan. Ask crft to upgrade.'),
      cloud: tr(
        'To switch branches, first switch on Settings → Cloud & branches. Your sales are saved to your account there.'
      ),
      always: tr('This branch is “Always on”. Switch that off first in Settings → Cloud & branches.'),
    }[a.no_switch];
  card.innerHTML = ui`<h3>crft account</h3>
    ${none ? ui`<p>This PC is not signed in to a crft account.</p>` : ui`<div class="acc-now"><small>Open on this PC</small><b>${esc(a.name)}</b><span>${ui`${plan} plan`}</span></div>`}
    <div class="acc-row"><div><b>${none ? tr('Sign in') : tr('Switch branch')}</b><small>${none ? tr('With the username and password crft gave you.') : why || tr('Saves today’s sales to your account, then you pick the branch to open here.')}</small></div>
      <button class="btn primary" id="acc-switch" ${why ? 'disabled' : ''}>${none ? tr('Sign in') : tr('Switch')}</button></div>
    ${
      none
        ? ''
        : ui`<div class="acc-row"><div><b>Log out</b><small>The café’s data stays on this PC. Nobody can sell here until you sign in again.</small></div>
      <button class="btn" id="acc-out">Log out</button></div>
    <form id="acc-form" hidden>
      <p>Type the crft account’s password to log out.</p>
      <div class="field"><label for="acc-user">crft account username</label><input id="acc-user" name="username" required maxlength="60" autocomplete="username"></div>
      <div class="field"><label for="acc-pass">crft account password</label><input id="acc-pass" name="password" type="password" required maxlength="1024" autocomplete="current-password"></div>
      <button class="btn danger" id="acc-yes">Log out of crft</button>
    </form>`
    }
    <p id="acc-status" class="acc-status" role="status" aria-live="polite"></p>`;
  card.hidden = false;
  const status = $('#acc-status', card),
    form = $('#acc-form', card),
    buttons = () => [...card.querySelectorAll('button')];
  // the app closes and opens again when it worked, so the buttons only come back after a refusal
  const go = async (text, work) => {
    const was = buttons().map((b) => b.disabled);
    buttons().forEach((b) => (b.disabled = true));
    status.classList.remove('bad');
    status.textContent = text;
    const r = await work().catch(() => ({ ok: false }));
    if (r.ok) return void (status.textContent = tr('crft Café & Restaurant is opening again…'));
    buttons().forEach((b, i) => (b.disabled = was[i]));
    status.classList.add('bad');
    status.textContent =
      (document.documentElement.lang === 'ar' && r.error_ar) ||
      r.error ||
      tr('That did not work. Try again.');
  };
  $('#acc-switch', card).onclick = () =>
    go(none ? '' : tr('Saving today’s sales to your account…'), () =>
      window.kurDesktop.accountSwitch(state.token)
    );
  if (none) return;
  $('#acc-out', card).onclick = () => {
    card.querySelectorAll('.acc-row').forEach((x) => (x.hidden = true));
    form.hidden = false;
    form.elements.username.focus();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const { username, password } = form.elements;
    go(tr('Checking…'), () =>
      window.kurDesktop.accountLogout(state.token, username.value, password.value)
    ).then(() => {
      password.value = '';
    });
  };
}
function ownerRecoveryModal(owner, onReset) {
  const m = modal({
    title: tr('Reset owner password'),
    body: ui`
    <p>${esc(ui`Sign in with the crft account linked to this PC to reset the lounge password for ${owner.name}.`)}</p>
    <form id="owner-recovery-form">
      <div class="field"><label for="rec-user">crft account username</label><input id="rec-user" name="username" required maxlength="60" autocomplete="username"></div>
      <div class="field"><label for="rec-password">crft account password</label><input id="rec-password" name="password" type="password" required maxlength="1024" autocomplete="current-password"></div>
      <div class="field"><label for="rec-new">New lounge owner password</label><input id="rec-new" name="newPassword" type="password" required minlength="4" maxlength="40" autocomplete="new-password"></div>
      <div class="field"><label for="rec-again">Confirm new lounge owner password</label><input id="rec-again" name="again" type="password" required minlength="4" maxlength="40" autocomplete="new-password"></div>
      <p id="rec-status" role="status" aria-live="polite"></p>
    </form>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" form="owner-recovery-form" id="rec-submit">Reset owner password</button>'
    ),
  });
  const form = $('#owner-recovery-form', m.el),
    status = $('#rec-status', m.el),
    submit = $('#rec-submit', m.el);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const { username, password, newPassword, again } = form.elements;
    if (newPassword.value !== again.value) {
      status.textContent = tr('The two new passwords are different');
      return;
    }
    if (newPassword.value.trim() !== newPassword.value) {
      status.textContent = tr(
        'The new password must be at least 4 characters, with no space at the start or end'
      );
      return;
    }
    submit.disabled = true;
    status.textContent = tr('Checking…');
    try {
      const result = await window.kurDesktop.recoverOwner({
        ownerId: owner.id,
        username: username.value,
        password: password.value,
        newPassword: newPassword.value,
      });
      if (result === 'ok') {
        form.reset();
        m.close();
        onReset();
        return;
      }
      password.value = '';
      status.textContent =
        result === 'limited'
          ? tr('Too many attempts. Try again in 15 minutes.')
          : result === 'offline'
            ? tr('Connect this PC to the internet and try again.')
            : tr('Recovery could not be verified. Check the linked crft account and try again.');
    } catch {
      status.textContent = tr('Recovery could not be verified. Check the linked crft account and try again.');
    } finally {
      submit.disabled = false;
    }
  };
}
function clockInPrompt(person) {
  return new Promise((resolve, reject) => {
    const m = modal({
      title: tr('Clock in'),
      body: ui`
      <p><b>${esc(person.name)}</b></p>
      <form id="clock-in-form">
        <div class="field"><label for="clock-in-pin">Password</label><input id="clock-in-pin" type="password" required maxlength="40" autocomplete="off" placeholder="Type your password"></div>
        <p id="clock-in-status" role="status"></p>
      </form>`,
      footer: ui`<button class="btn" data-close>Cancel</button><button class="btn primary" form="clock-in-form" id="clock-in-submit">Clock in</button>`,
      onClose: () => resolve(null),
    });
    const pin = $('#clock-in-pin', m.el),
      status = $('#clock-in-status', m.el);
    const buttons = $$('button', m.el),
      submit = $('#clock-in-submit', m.el);
    $('#clock-in-form', m.el).onsubmit = async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      m.el.dataset.locked = '1';
      for (const button of buttons) button.disabled = true;
      status.textContent = tr('Checking…');
      try {
        const result = await api('/api/clock', 'POST', { user_id: person.id, action: 'in', pin: pin.value });
        resolve(result);
        m.close();
      } catch (e) {
        if (e.status === 409 || e.status === 401) {
          reject(e);
          m.close();
          return;
        }
        pin.value = '';
        status.textContent = e.message;
        if (!TOUCH()) pin.focus();
      } finally {
        delete m.el.dataset.locked;
        for (const button of buttons) button.disabled = false;
      }
    };
  });
}

// The shared clock screen records time for Attendance and Payroll.
async function clockBoard(el) {
  const list = await api('/api/clock'),
    since = (s) => {
      const m = Math.max(0, (Date.now() - utc(s)) / 60000);
      return ui`${Math.floor(m / 60)}h ${String(Math.floor(m % 60)).padStart(2, '0')}m`;
    };
  el.innerHTML = list.length
    ? `<div class="clk-grid">${list
        .map(
          (p) => `<button class="clk${p.in_since ? ' in' : ''}" data-id="${p.id}">
      <b>${esc(p.name)}</b><span>${p.in_since ? ui`🟢 Here since ${esc(fmtTime(p.in_since))} · ${since(p.in_since)}` : tr('Not here')}</span>
      ${p.window ? `<span>${tr('Clock-in window')} <bdi>${p.window.opens} – ${p.window.due}</bdi> · ${tr('Shift ends')} <bdi>${p.window.ends}</bdi></span>` : ''}
      ${!p.in_since && p.window?.early ? `<small>${tr('Early arrival')}</small>` : !p.in_since && p.window?.late ? `<small>${tr('Late')} · ${p.window.late} ${tr('min')}</small>` : ''}
      <em>${p.in_since ? tr('👋 Tap to clock out') : tr('✅ Tap to clock in')}</em></button>`
        )
        .join('')}</div>`
    : ui('<div class="empty">No staff yet — add people in Staff.</div>');
  el.onclick = safe(async (e) => {
    const b = e.target.closest('[data-id]');
    if (!b || b.dataset.pending) return;
    const p = list.find((x) => x.id == b.dataset.id);
    b.dataset.pending = '1';
    try {
      let r;
      if (p.in_since) {
        if (
          !(await confirmBox(
            ui`Are you sure you want to clock out ${p.name}? (here since ${fmtTime(p.in_since)})`,
            tr('👋 Clock out')
          ))
        )
          return;
        r = await api('/api/clock', 'POST', { user_id: p.id, action: 'out' });
      } else {
        r = await clockInPrompt(p);
        if (!r) return;
      }
      if (r.late_minutes)
        toast(r.name + ' · ' + tr('Late') + ' ' + r.late_minutes + ' ' + tr('min'), '', 6500);
      else
        toast(
          r.state === 'in'
            ? ui`✅ ${r.name} clocked in at ${new Date().toLocaleTimeString(document.documentElement.lang, { hour: '2-digit', minute: '2-digit' })} — have a good shift!`
            : ui`👋 ${r.name} clocked out — ${r.worked} this time · ${r.today} today`,
          '',
          7000
        );
      if (el.isConnected) await clockBoard(el);
    } catch (e) {
      if (e.status === 409 && el.isConnected) await clockBoard(el);
      throw e;
    } finally {
      delete b.dataset.pending;
    }
  });
}
// 🔗 a tablet or computer on the lounge Wi-Fi that isn't linked yet: it sees only this — no names, no sign-in — until the link code from the lounge PC is typed
function linkScreen() {
  $('#modal-root').innerHTML = '';
  $('#root').innerHTML = ui`<main class="signin link-device">
    <section class="si-brand"><div class="si-grid"></div><div class="si-glow"></div>
      <div class="si-brandin"><img src="/crft-mark.png" alt="crft."><h1>crft Play</h1><p>Only devices the lounge has linked can open it.</p></div></section>
    <section class="si-panel"><div class="si-inner">
      <header><h2>🔗 Link this device</h2><p>On the main PC, the owner opens <b>Settings → Linked devices</b> and presses <b>Link a device</b>. Type the code shown there.</p></header>
      <label class="si-field"><span>Link code</span><input id="ld-code" inputmode="numeric" maxlength="7" autocomplete="off" placeholder="000000" dir="ltr" style="letter-spacing:4px;font-size:20px"></label>
      <label class="si-field"><span>Name for this device</span><input id="ld-name" maxlength="40" autocomplete="off" placeholder="e.g. Tablet 1"><small class="muted" id="ld-same"></small></label>
      <p class="si-status" id="ld-status" role="status">&nbsp;</p>
      <button class="si-btn" id="ld-go" disabled>Link this device</button>
    </div></section></main>`;
  const code = $('#ld-code'),
    name = $('#ld-name'),
    go = $('#ld-go'),
    status = $('#ld-status');
  $('#ld-same').textContent =
    document.documentElement.lang === 'ar'
      ? 'لو بياخد مكان جهاز قديم، سيب الاسم فاضي'
      : 'Leave it empty if it takes the place of an old device';
  const refresh = () => {
    go.disabled = code.value.replace(/\D/g, '').length !== 6;
  };
  const submit = async () => {
    if (go.disabled) return;
    go.disabled = true;
    status.className = 'si-status';
    status.textContent = tr('Checking…');
    try {
      const r = await api('/api/devices/link', 'POST', {
        code: code.value.replace(/\D/g, ''),
        name: name.value.trim(),
      });
      localStorage.setItem('crftDevice', r.key);
      location.reload();
    } catch (e) {
      status.className = 'si-status bad';
      status.textContent = e.message;
      if (e.data?.needs_name) name.focus();
      else {
        code.value = '';
        code.focus();
      }
      refresh();
    }
  };
  code.addEventListener('input', () => {
    code.value = code.value
      .replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) & 15))
      .replace(/\D/g, '')
      .slice(0, 6);
    refresh();
  });
  name.addEventListener('input', refresh);
  for (const el of [code, name])
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  go.addEventListener('click', submit);
  code.focus();
}
function localLogout() {
  state.view?.stop?.();
  $('#phone-fab')?.remove();
  clearInterval(phoneCheck.timer);
  state.phone = [];
  phoneCheck.ready = false;
  state.token = '';
  sessionStorage.removeItem('kurToken');
  showLogin();
}

/* ------------------------------ shell & nav ------------------------------ */
