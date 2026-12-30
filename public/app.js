'use strict';

// Coordinate navigation, plan restrictions, phone orders and startup after the views register.
const NAV_ORDER = [
  'tables',
  'reservations',
  'pos',
  'dashboard',
  'clock',
  'shift',
  'board',
  'orders',
  'tabs',
  'menu',
  'inventory',
  'customers',
  'reports',
  'expenses',
  'team',
  'settings',
];
/* 📦 bundles (Starter / Pro / Max, from the crft account — server.js currentPlan). A screen the bundle doesn't include stays in the
   menu with a 🔒 and opens a short note instead; the server refuses its data too. Nothing is deleted: it opens again after an upgrade. */
const PLAN_RANK = { starter: 1, pro: 2, max: 3 },
  PLAN_NAMES = { starter: 'Starter', pro: 'Pro', max: 'Max' };
const VIEW_PLAN = {
  reservations: 'pro',
  dashboard: 'pro',
  clock: 'pro',
  inventory: 'pro',
  customers: 'pro',
  reports: 'pro',
  expenses: 'pro',
  attendance: 'pro',
  payroll: 'pro',
};
const planOk = (need) => !need || (PLAN_RANK[state.plan] || 3) >= PLAN_RANK[need];
function lockedNote(el, title, need) {
  el.innerHTML = ui`<div class="page-head"><h2>${esc(title)}</h2></div><div class="card" style="max-width:560px">
    <h3 style="margin-bottom:6px">🔒 ${esc(title)} is in the ${PLAN_NAMES[need]} bundle</h3>
    <p class="muted" style="margin:0 0 10px">This crft Play is on the <b>${PLAN_NAMES[state.plan] || 'Starter'}</b> bundle. Ask crft to move you to <b>${PLAN_NAMES[need]}</b> and it opens straight away — nothing is lost: anything already saved here is kept.</p>
    <p class="muted" style="margin:0;font-size:13px">What each bundle includes: <b class="selectable">crft.live/buy</b></p></div>`;
}
async function boot() {
  if (!state.token && !state.kitchen) return showLogin();
  let me;
  try {
    me = await api('/api/me');
    state.user = me.user;
    state.settings = me.settings;
    state.device = me.device || null; // 🔗 a linked device, and what it is for (configuration/devices.js)
    state.plan = me.plan || 'max';
    state.twin = !!me.twin; // ☁️ the lounge's copy on crft's server (cloud/twin.js)
    const draft = sessionStorage.getItem('language-cart');
    if (draft) {
      sessionStorage.removeItem('language-cart');
      try {
        const saved = JSON.parse(draft);
        if (saved.user === me.user.id && Array.isArray(saved.pos?.cart)) Object.assign(pos, saved.pos);
      } catch {
        /* invalid draft */
      }
    }
    for (const a of me.alerts || []) toast('⚠ ' + tr(a), 'err', 15000); // data-safety problems, told to the manager at sign-in
  } catch {
    if (state.kitchen) setTimeout(boot, 5000); // nobody stands at it to try again
    return;
  }
  if (state.user.role === 'kitchen') return kitchenScreen(me);
  DeviceUI.watch();
  document.title = state.settings.cafe_name + tr(' — crft Play');
  $('#root').innerHTML = ui`<div id="app"><aside class="side">
    <div class="brand"><img src="/crft-icon.png" alt=""><div><b>${esc(state.settings.cafe_name.toUpperCase())}</b><small>crft Play</small></div></div>
    <nav class="nav"></nav>
    <div class="me"><span class="conn"></span><b>${esc(state.user.name)}</b> <small>· ${esc(tr(state.user.title || state.user.role))}</small><br><div id="me-shift" style="font-size:11px;color:var(--tan);margin:3px 0 8px"></div><button class="btn small block" id="clockbtn">⏰ Clock in / out</button><button class="btn small block" id="chpin">Change my password</button><button class="btn small block" id="logout">Sign out</button></div>
  </aside><main class="main" id="main"></main></div>`;
  drawNav();
  if (!planOk('pro') || state.twin) $('#clockbtn').style.display = 'none'; // clocking in and out (attendance) is in Pro, and done at the lounge
  $('.nav').onclick = (e) => {
    const a = e.target.closest('a');
    if (a) {
      e.preventDefault();
      if (a.dataset.view === 'pos') leaveRoom();
      go(a.dataset.view);
    }
  };
  $('#logout').onclick = async () => {
    try {
      await api('/api/logout', 'POST');
    } catch {
      /* ignore */
    }
    localLogout();
  };
  $('#chpin').onclick = () => pinChangeModal(false);
  $('#clockbtn').onclick = () => go('clock');
  startSSE();
  if (isOwner() && state.settings.old_play_failed === '1')
    toast(
      say(
        'The data of the old crft Play could not be brought over. It is still safe on this PC: contact crft before adding anything here.',
        'بيانات crft Play القديم متنقلتش. هي لسه محفوظة على الجهاز: كلّم crft قبل ما تضيف أي حاجة هنا.'
      ),
      'err',
      20000
    );
  clearInterval(phoneCheck.timer);
  if (state.twin) Twin.bar();
  else {
    loungeUI.watch();
    refreshShiftTag?.();
    phoneCheck();
    phoneCheck.timer = setInterval(phoneCheck, 60000); // in case a live update was missed
    Till.take(me);
  }
  const first = location.hash.slice(1);
  let landing = state.twin ? Twin.first() : tablesOn() ? 'tables' : 'pos';
  if (can(['cashier']) && !state.twin) {
    try {
      const cur = (await api('/api/shifts/current')).shift;
      if (!cur) landing = 'shift';
      else if (cur.stale) {
        landing = 'shift';
        toast(tr('⚠ Your shift from an earlier day is still open — count the drawer and end it.'), 'err');
      }
    } catch {
      /* ignore */
    }
  }
  go(views[first] && canView(views[first]) ? first : landing);
  if (isOwner() && state.settings.choose_currency && !state.user.must_change_pin) {
    const m = modal({
      title: tr('Choose your lounge currency'),
      body: ui`<div class="field"><label for="setup-currency">Currency for prices, receipts and reports</label><select id="setup-currency">${currencyOptions()}</select></div><p>Choose before adding prices or financial records.</p>`,
      footer: ui('<button class="btn primary" id="save-currency">Save currency</button>'),
    });
    $('#save-currency', m.el).onclick = safe(async () => {
      state.settings = await api('/api/settings', 'PUT', { currency: $('#setup-currency', m.el).value });
      m.close();
      go(state.view ? Object.keys(views).find((k) => views[k] === state.view) : landing);
    });
  }
  if (state.user.must_change_pin)
    pinChangeModal(true); // factory / reset PINs must be replaced before working
  else if (me.cloud_ask && !state.settings.choose_currency) CloudPage.ask();
}

// the side menu: the screens this person may open (a screen can also hide itself, e.g. the Orders board while QR tracking is off).
// Drawn again when Settings change, so switching QR tracking on shows the board at once.
function drawNav() {
  const el = $('.nav');
  if (!el) return;
  el.innerHTML = NAV_ORDER.filter(
    (k) => views[k] && canView(views[k]) && !views[k].hidden?.() && !Twin.hides(k)
  )
    .map(
      (k) =>
        `<a href="#${k}" data-view="${k}" class="${state.view === views[k] ? 'active' : ''}"><span class="ic" aria-hidden="true">${views[k].icon}</span>${views[k].title}${planOk(VIEW_PLAN[k]) ? '' : ui` <small style="opacity:.6" title="In the ${PLAN_NAMES[VIEW_PLAN[k]]} bundle">🔒</small>`}</a>`
    )
    .join(''); // href: reachable with Tab, opened with Enter
  ExpenseUI.reminder();
}
/* 🛒 phone orders: customers order from the 📋 phone menu; each order waits here for the cashier. A 📱 button (with a sound when a new one
   arrives) stays on every screen while any are waiting. "Load into the cart" puts it in the POS to charge when the customer pays at the counter. */
async function phoneCheck() {
  let fab = $('#phone-fab');
  if (
    !state.user ||
    !can(['cashier']) ||
    state.settings.phone_orders !== '1' ||
    state.settings.online_menu !== '1'
  ) {
    fab?.remove();
    state.phone = [];
    return;
  }
  let list;
  try {
    list = await api('/api/phone-orders');
  } catch {
    return;
  }
  const seen = new Set((state.phone || []).map((p) => p.id)),
    fresh = list.filter((p) => !seen.has(p.id));
  state.phone = list;
  if (!list.length) {
    fab?.remove();
    if ($('#phone-list')) phoneModal.m?.close(); // the last one was handled
    return;
  }
  if (!fab) {
    fab = document.createElement('button');
    fab.id = 'phone-fab';
    fab.type = 'button';
    fab.onclick = () => phoneModal();
    const side = $('.side');
    if (side) side.insertBefore(fab, $('.me', side));
    else document.body.appendChild(fab);
  } // in the side menu, above the signed-in person: on every screen, covering nothing
  fab.innerHTML = ui`📱 <b>${list.length}</b> phone order${list.length > 1 ? 's' : ''} waiting`;
  if (fresh.length && phoneCheck.ready) {
    phoneBeep();
    toast(
      ui`📱 New phone order — ${fresh.map((p) => (p.table_id ? p.tbl + ' · ' : '') + p.name).join(', ')}`
    );
    fab.classList.remove('ping');
    void fab.offsetWidth;
    fab.classList.add('ping');
  }
  phoneCheck.ready = true; // the orders already waiting at sign-in don't beep
  if ($('#phone-list')) drawPhoneList();
}
function phoneBeep() {
  try {
    const ctx = (phoneBeep.ctx = phoneBeep.ctx || new AudioContext());
    [0, 0.18, 0.36].forEach((t, i) => {
      const o = ctx.createOscillator(),
        g = ctx.createGain();
      o.frequency.value = [880, 1175, 1568][i];
      o.connect(g);
      g.connect(ctx.destination);
      const at = ctx.currentTime + t;
      g.gain.setValueAtTime(0.001, at);
      g.gain.exponentialRampToValueAtTime(0.25, at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.16);
      o.start(at);
      o.stop(at + 0.18);
    });
  } catch {
    /* no sound: the toast and the button still show */
  }
}
function phoneModal() {
  const m = modal({
    title: tr('📱 Phone orders waiting'),
    wide: true,
    body: '<div id="phone-list"></div>',
    footer: ui('<button class="btn" data-close>Close</button>'),
  });
  phoneModal.m = m;
  drawPhoneList();
}
function drawPhoneList() {
  const box = $('#phone-list');
  if (!box) return;
  const list = state.phone || [];
  if (!list.length) {
    box.innerHTML = ui('<div class="empty">No phone orders waiting ✔</div>');
    return;
  }
  const mins = minutesSinceUtc;
  const t = say;
  box.innerHTML =
    (list.some((p) => p.table_id)
      ? `<p class="muted" style="margin:0 0 10px;font-size:13px">${t('Accept an order from a room and it goes straight to the buffet and onto the room’s bill.', 'اقبل طلب الأوضة ويروح على طول للبوفيه ويتضاف على حساب الأوضة.')}</p>`
      : '') +
    (list.every((p) => p.table_id)
      ? ''
      : ui`<p class="muted" style="margin:0 0 10px;font-size:13px">Press <b>Load into the cart</b>, check it, then <b>Send to the buffet</b>. The customer pays when they collect it: on the Orders board, <b>💳 Take payment</b> before handing it over.</p>`) +
    list
      .map(
        (p) => ui`<div class="card" style="margin-bottom:10px;padding:12px 14px">
      <div class="row spread wrap" style="gap:6px"><b style="font-size:17px">📱 ${p.id} — ${esc(p.name)} ${p.table_id ? `<span class="pill new" style="font-size:15px">🎮 ${esc(p.tbl)}</span>` : p.type ? kindPill(p) : ''}${p.phone ? ` <a href="tel:${esc(p.phone)}" dir="ltr" style="font-size:14px;font-weight:600">📞 ${esc(p.phone)}</a>` : ''}</b><span class="muted" style="font-size:13px">${p.tbl && !p.table_id ? ui`Room ${esc(p.tbl)} · ` : ''}${mins(p.created_at) < 1 ? tr('just now') : mins(p.created_at) + tr(' min ago')}</span></div>
      <ul style="margin:6px 0;padding-inline-start:18px">${p.items.map((l) => `<li><b>${l.qty}×</b> ${esc(l.name)}${l.options.length ? ` <small class="muted">+ ${esc(l.options.join(', '))}</small>` : ''}${l.note ? ` <small>“${esc(l.note)}”</small>` : ''}</li>`).join('')}</ul>
      ${p.note ? `<div style="font-size:13px">📝 ${esc(p.note)}</div>` : ''}
      ${p.clock_off ? `<div style="font-size:13px;color:var(--bad)">⚠ ${t('No clock is running in this room. Check that they are there.', 'مفيش وقت شغال في الأوضة دي. اتأكد إنهم موجودين.')}</div>` : ''}
      ${isLounge() && !p.table_id ? `<div style="font-size:13px;color:var(--bad)">⚠ ${t('Not in a room, so there is no code. Check they are at the counter first.', 'مش في أوضة، يعني من غير كود. اتأكد إنه عند الكاونتر الأول.')}</div>` : ''}
      <div class="row spread wrap" style="gap:8px;margin-top:8px"><b>${money(p.total)}</b><div class="row" style="gap:6px"><button class="btn small" data-rej="${p.id}">Reject</button>${p.table_id ? `<button class="btn small" data-load="${p.id}">✏️ ${t('Change it', 'عدّل')}</button><button class="btn primary" data-accept="${p.id}">✔ ${t('Accept', 'اقبل')}</button>` : ui`<button class="btn primary" data-load="${p.id}">🛒 Load into the cart</button>`}</div></div></div>`
      )
      .join('');
  box.onclick = safe(async (e) => {
    const rej = e.target.closest('[data-rej]'),
      load = e.target.closest('[data-load]'),
      yes = e.target.closest('[data-accept]');
    if (yes) {
      yes.disabled = true;
      try {
        await phoneAccept(state.phone.find((p) => p.id === Number(yes.dataset.accept)));
      } finally {
        yes.disabled = false;
      }
      return;
    }
    if (rej) {
      if (
        !(await confirmBox(
          tr('Reject this phone order? The customer’s phone will say it was not accepted.'),
          tr('Reject')
        ))
      )
        return;
      await api(`/api/phone-orders/${rej.dataset.rej}/reject`, 'POST');
      toast(tr('Rejected'));
      return phoneCheck();
    }
    if (load) await phoneLoad(state.phone.find((p) => p.id === Number(load.dataset.load)));
  });
}
// the order's lines with today's prices, and the names of what is no longer on the menu
function phoneCart(p) {
  const gone = [],
    lines = [];
  let changed = false;
  for (const l of p.items) {
    const it = state.menu.items.find((x) => x.id === l.item_id);
    if (!it) {
      gone.push(l.name);
      continue;
    }
    const opts = l.options.filter((n) => it.options.some((o) => o.name === n));
    const size = it.sizes?.length ? (sizeOf(it, l.size) || it.sizes[0]).name : ''; // a size no longer on the menu: the first size, checked by the cashier
    lines.push(cartLine(it, opts, l.note || '', l.qty, size, false));
    changed ||= size !== (l.size || '');
  }
  return { lines, gone, changed: changed || !!gone.length };
}
// 🎮 an order from a room, as it is: made now, paid with the room's time. Anything that needs a look goes through the cart instead.
async function phoneAccept(p) {
  if (!p) return;
  await Promise.all([loadMenu(true), loadTables()]);
  const { lines, changed } = phoneCart(p);
  if (changed || !state.tables.some((x) => x.id === p.table_id)) return phoneLoad(p);
  const o = await api('/api/orders', 'POST', {
    type: 'dine_in',
    table_id: p.table_id,
    phone_order_id: p.id,
    guest_name: p.name,
    note: p.note,
    items: lines.map(serializePosItem),
    client_ref: newSaleReference(),
    ...(state.settings.ask_customer_info === '1'
      ? { customer_contact: { name: p.name, phone: p.phone } }
      : {}),
  });
  await phoneSent(o, p);
}
async function phoneSent(o, p) {
  toast(
    say(
      `${p.tbl}: order ${orderNo(o.number)} accepted ✔ It is on the room’s bill`,
      `${p.tbl}: طلب ${orderNo(o.number)} اتقبل ✔ واتضاف على حساب الأوضة`
    )
  );
  await phoneCheck();
  autoPrintCopy(o, 'ticket');
  showStockWarnings(o);
}
async function phoneLoad(p) {
  if (!p) return;
  if (pos.edit) throw new Error(tr('Finish or stop editing the order in Quick sale first'));
  if (
    pos.cart.length &&
    !pos.phone &&
    !(await confirmBox(
      tr('Quick sale already has items in the cart. Replace them with this phone order?'),
      tr('Replace')
    ))
  )
    return;
  await Promise.all([loadMenu(true), loadTables()]);
  posReset();
  pos.type = p.type || (p.tbl ? 'dine_in' : '');
  pos.phone = { type: p.type, id: p.id, name: p.name, tbl: p.tbl, phone: p.phone };
  if (state.tables.some((x) => x.id === p.table_id)) pos.table = p.table_id; // on the room's bill
  pos.note = [p.tbl && !pos.table ? tr('Room ') + p.tbl : '', p.note]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 300);
  const { lines, gone } = phoneCart(p);
  pos.cart.push(...lines);
  phoneModal.m?.close();
  if (gone.length) toast(tr('⚠ No longer on the menu, left out: ') + gone.join(', '), 'err', 8000);
  if (state.view === views.pos) {
    drawItems();
    drawCart();
  } else go('pos');
}
// change your own PIN. When forced (first sign-in with a factory or manager-set PIN) the window can't be closed until it is done.
function pinChangeModal(forced) {
  const m = modal({
    title: forced ? tr('Choose your own password') : tr('Change my password'),
    body: ui`
    ${forced ? ui('<p class="muted" style="margin-top:0">For safety, replace the password you were given with one only you know (at least 4 letters or numbers).</p>') : ''}
    <div class="field"><label>Current password</label><input name="cur" type="password" maxlength="40" autocomplete="off"></div>
    <div class="grid2"><div class="field"><label>New password (at least 4 characters)</label><input name="n1" type="password" maxlength="40" autocomplete="off"></div>
      <div class="field"><label>New password again</label><input name="n2" type="password" maxlength="40" autocomplete="off"></div></div>`,
    footer: ui`${forced ? '' : ui('<button class="btn" data-close>Cancel</button>')}<button class="btn primary" id="save">Save new password</button>`,
  });
  if (forced) {
    m.el.dataset.locked = '1';
    m.el.querySelector('.x').classList.add('hidden');
  }
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('#save', m.el).click();
  });
  $('#save', m.el).onclick = safe(async () => {
    const n1 = val(m.el, 'n1');
    if (n1.length < 4 || n1.length > 40 || n1 !== n1.trim())
      throw new Error(
        tr('The new password must be at least 4 characters, with no space at the start or end')
      );
    if (val(m.el, 'n1') !== val(m.el, 'n2')) throw new Error(tr('The two new passwords are different'));
    await api('/api/me/pin', 'POST', { current_pin: val(m.el, 'cur'), new_pin: val(m.el, 'n1') });
    state.user.must_change_pin = 0;
    m.close();
    toast(tr('Password changed ✔'));
  });
}
async function go(name) {
  if (views.team?.anyOf.includes(name) && canView(views[name])) {
    views.team.part = name;
    name = 'team';
  } // Staff, Attendance and Payroll are parts of the one Staff tab
  if (Twin.hides(name)) name = Twin.first(); // selling is at the café, not in its cloud copy
  if (state.settings.language && state.settings.language !== document.documentElement.lang) {
    location.hash = name;
    return reloadLanguage();
  }
  state.view?.stop?.();
  state.view = views[name];
  location.hash = name;
  $$('.nav a').forEach((a) => {
    a.classList.toggle('active', a.dataset.view === name);
    if (a.dataset.view === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const main = $('#main');
  if (!main) return; // signed out while this was starting
  // every screen is drawn into its OWN container. If the user clicks another tab while this one is still loading, the late result lands in a container
  // that is no longer on the page, so it can never overwrite (or blame its error on) the screen they are looking at now.
  const seq = (go.seq = (go.seq || 0) + 1),
    box = document.createElement('div');
  box.innerHTML = ui('<div class="empty">Loading…</div>');
  main.replaceChildren(box);
  if (!planOk(VIEW_PLAN[name])) return lockedNote(box, views[name].title, VIEW_PLAN[name]); // not in this bundle
  try {
    await views[name].render(box);
  } catch (e) {
    if (seq !== go.seq || !box.isConnected) return; // no longer the current screen: drop it silently
    box.innerHTML = ui`<div class="empty">Something went wrong: ${esc(e.message)}</div>`;
  }
}
async function loadMenu(force) {
  if (!state.menu || force) state.menu = await api('/api/menu');
  return state.menu;
}

addEventListener('DOMContentLoaded', () => boot());
