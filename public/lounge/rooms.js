'use strict';

/* 🎮 The rooms: which are free, who is playing, how long and how much. A room is one of the till's tables with a clock, so its bill opens in the
   same window as any table (tables.js); this file adds the floor, the clock at the top of that window, and starting a room. */
const loungeUI = (() => {
  const t = (en, ar) => (document.documentElement.lang === 'ar' ? ar : en);
  const KINDS = {
    PS5: ['🎮', 'PlayStation 5', 'بلايستيشن 5'], PS4: ['🎮', 'PlayStation 4', 'بلايستيشن 4'], xbox: ['🎮', 'Xbox', 'إكس بوكس'], pc: ['🖥', 'PC', 'كمبيوتر'], vr: ['🥽', 'VR', 'واقع افتراضي'],
    billiards: ['🎱', 'Billiards', 'بلياردو'], pingpong: ['🏓', 'Ping-pong', 'بينج بونج'], foosball: ['⚽', 'Foosball', 'بيبي فوت'], airhockey: ['🏒', 'Air hockey', 'إير هوكي'], other: ['🕹', 'Other', 'حاجة تانية'],
  };
  const icon = k => (k ? KINDS[k] || KINDS.other : ['🪑'])[0];
  const kindName = k => (k ? t(...(KINDS[k] || KINDS.other).slice(1)) : t('No clock (drinks only)', 'من غير وقت (مشروبات بس)'));
  const pad = n => String(n).padStart(2, '0');
  const long = m => { const s = Math.max(0, Math.floor(m * 60)); return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`; };
  const short = m => { const n = Math.max(0, Math.round(m)); return n < 60 ? t(`${n} min`, `${n} د`) : t(`${Math.floor(n / 60)}h${n % 60 ? ' ' + pad(n % 60) + 'm' : ''}`, `${Math.floor(n / 60)} س${n % 60 ? ' ' + (n % 60) + ' د' : ''}`); };
  const time = ms => new Date(ms).toLocaleTimeString(document.documentElement.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  const perHour = r => `${money(r)} ${t('/ hour', '/ ساعة')}`;

  // ---- the clocks: worked out here every second with the same rules the server charges by (pricing.js) ----
  const data = { rooms: [], packages: [], requests: 0, pricing: {}, skew: 0 };
  const now = () => Date.now() + data.skew;
  // amount = after the discount agreed with them; full = before it
  const price = s => { const p = Pricing.compute(s, data.pricing, now()); return { ...p, full: p.amount, amount: roundMoney(Pricing.afterDiscount(s, p.amount)) }; };
  const ended = s => s.status === 'paused' && !!s.time_up && s.time_up === s.planned_minutes; // its PlayStation went off with the agreed time, and the clock waits there
  const left = s => (!s.planned_minutes ? null : ended(s) ? 0 : s.planned_minutes - price(s).minutes);
  const isUp = s => s.planned_minutes && left(s) <= 0;
  const told = new Set(); // sessions whose time was already announced on this screen
  let watching = null;
  async function watch() {
    if (!state.user || !tablesOn() || !can(['cashier', 'waiter'])) return stopWatch();
    try {
      const f = await api('/api/rooms');
      Object.assign(data, f, { skew: f.now - Date.now() });
    } catch { return; }
    const link = $('.nav a[data-view="reservations"]');
    if (link) { $('.badge-dot', link)?.remove(); if (data.requests) link.insertAdjacentHTML('beforeend', `<span class="badge-dot">${data.requests}</span>`); }
    watching ??= setInterval(tick, 1000);
    if (state.view === views.tables && $('#lg-grid')) views.tables.draw();
  }
  function stopWatch() { clearInterval(watching); watching = null; }
  const ring = () => { if (state.settings.play_sound !== '0') { beep(); setTimeout(beep, 500); setTimeout(beep, 1000); } };
  // 🎮 what the till has to know about a room's PlayStation, said once (backend/lounge/consoles.js)
  const ABOUT = {
    not_on: n => t(`${n}: the PlayStation didn’t turn on. Turn it on by hand.`, `${n}: البلايستيشن مشتغلش. شغّله بإيدك.`),
    not_off: n => t(`${n}: the PlayStation didn’t turn off. Turn it off by hand.`, `${n}: البلايستيشن مقفلش. اقفله بإيدك.`),
    no_clock: n => t(`${n}: the PlayStation was on with no clock. It was turned off.`, `${n}: البلايستيشن كان شغال من غير وقت واتقفل.`),
    time_up: n => t(`${n}: the PlayStation is off and the clock stopped. Add time or take the payment.`, `${n}: البلايستيشن اتقفل والوقت وقف. زوّد وقت أو حصّل الحساب.`),
  };
  function consoleNews(r) {
    const a = r.console?.alert, s = r.session;
    if (a && !told.has('ps' + a.id + ':' + a.at)) {
      told.add('ps' + a.id + ':' + a.at);
      if (a.kind === 'time_up' && s) told.add(s.id + ':' + s.planned_minutes); // this says it all
      if (now() - a.at < 60000) { ring(); toast(ABOUT[a.kind](r.name), 'err', 9000); }
    }
    if (!r.console || !s || s.status !== 'active' || state.settings.ps_time_up_off === '0' || !(s.planned_minutes > 5)) return;
    const rest = left(s), key = s.id + ':soon:' + s.planned_minutes;
    if (rest <= 5 && rest > 0 && !told.has(key)) {
      told.add(key);
      if (rest > 4) { ring(); toast(t(`${r.name}: 5 minutes left, then the PlayStation turns off`, `${r.name}: باقي ٥ دقايق والبلايستيشن هيقفل`), '', 9000); }
    }
  }
  function tick() {
    if (!state.user) return stopWatch();
    for (const r of data.rooms) {
      consoleNews(r);
      const s = r.session;
      if (!s) continue;
      const goingOff = r.console?.on && s.status === 'active' && state.settings.ps_time_up_off !== '0' && left(s) > -1; // it is told when its PlayStation is off
      if (isUp(s) && !goingOff && !told.has(s.id + ':' + s.planned_minutes)) {
        told.add(s.id + ':' + s.planned_minutes);
        if (left(s) > -10) { // just now — not every room that ran over before this screen was opened
          ring();
          toast(t(`${r.name}: time is up`, `${r.name}: الوقت خلص`), 'err', 8000);
        }
        if (state.view === views.tables) views.tables.draw();
      }
      for (const el of $$(`[data-clock="${r.id}"]`)) el.textContent = long(price(s).minutes);
      for (const el of $$(`[data-amount="${r.id}"]`)) el.textContent = money(price(s).amount + (+el.dataset.plus || 0));
      for (const el of $$(`[data-left="${r.id}"]`)) el.textContent = leftText(s);
      for (const el of $$(`[data-bar="${r.id}"]`)) el.style.width = Math.min(100, (price(s).minutes / s.planned_minutes) * 100) + '%';
    }
  }
  const leftText = s => { const l = left(s); return l === null ? t('Open time', 'وقت مفتوح') : l > 0 ? t(`${short(l)} left`, `باقي ${short(l)}`) : ended(s) ? t('Time is up', 'الوقت خلص') : t(`${short(-l)} over`, `زيادة ${short(-l)}`); };
  const byId = id => data.rooms.find(r => r.id === id);

  // ---- one card ----
  const status = r => (r.status === 'maintenance' ? 'closed' : r.session ? (isUp(r.session) ? 'up' : r.session.status === 'paused' ? 'paused' : 'playing') : r.open_orders ? 'bill' : 'free');
  const STATUS = { free: ['Free', 'فاضية'], playing: ['Playing', 'شغالة'], paused: ['Paused', 'متوقفة'], up: ['Time is up', 'الوقت خلص'], bill: ['Not paid', 'لم تُدفع'], closed: ['Maintenance', 'صيانة'] };
  const consoleLine = r => consoleSetup.says(r.console, r.session?.status === 'active');
  function card(r) {
    const st = status(r), s = r.session, p = s && price(s);
    const about = s ? [s.customer_name, s.package_name, loungeUI.discountText(loungeUI.discountOf(s))].filter(Boolean).join(' · ') : '';
    return `<button class="card lg-card" data-room="${r.id}" data-status="${st}">
      <span class="lg-top"><b>${icon(r.kind)} ${esc(r.name)}</b><span class="lg-state">${t(...STATUS[st])}</span></span>
      ${s ? `<span class="lg-clock" data-clock="${r.id}">${long(p.minutes)}</span>
        <span class="lg-line"><b data-amount="${r.id}" data-plus="${r.total}">${money(p.amount + r.total)}</b><span data-left="${r.id}">${leftText(s)}</span></span>
        ${s.planned_minutes ? `<span class="lg-bar"><i data-bar="${r.id}" style="width:${Math.min(100, (p.minutes / s.planned_minutes) * 100)}%"></i></span>` : ''}
        ${about ? `<small>${esc(about)}</small>` : ''}
        ${s.code ? `<small class="lg-code">📱 ${t('Room code', 'كود الأوضة')} <b>${s.code}</b></small>` : ''}`
        : r.open_orders ? `<span class="lg-due">${money(r.total)}</span><small>${t(`${r.open_orders} order${r.open_orders > 1 ? 's' : ''}`, `${r.open_orders} طلب`)} · ${tableAge(r.since)}</small>`
          : `<span class="lg-rate">${r.kind ? perHour(r.rate) : `${r.seats} ${tr('seats')}`}</span><small>${r.kind ? kindName(r.kind) : ''}</small>`}
      ${consoleLine(r) ? `<small class="lg-ps">🎮 ${consoleLine(r)}</small>` : ''}
      ${r.reservation ? `<span class="lg-res">📅 ${time(r.reservation.start_at)} · ${esc(r.reservation.customer_name)}</span>` : ''}</button>`;
  }

  // ---- who is playing: a name or number finds a saved customer; a new number is saved with the name ----
  const ago = s => {
    const d = Math.round((new Date().setHours(0, 0, 0, 0) - utc(s).setHours(0, 0, 0, 0)) / 86400000);
    return d <= 0 ? t('today', 'النهارده') : d === 1 ? t('yesterday', 'امبارح') : d < 30 ? t(`${d} days ago`, `من ${d} يوم`)
      : utc(s).toLocaleDateString(document.documentElement.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const visits = c => (c.visits ? `${t(`${c.visits} visit${c.visits > 1 ? 's' : ''}`, `${c.visits} ${c.visits > 1 && c.visits < 11 ? 'زيارات' : 'زيارة'}`)} · ${t('last', 'آخرها')} ${ago(c.last_visit)}` : t('No visits yet', 'مزارش لسه'));
  const guestFields = (name = '', phone = '') => `<div class="lg-who"><div class="grid2">
      <div class="field"><label for="lg-name">${t('Customer’s name', 'اسم العميل')}</label><input id="lg-name" name="who" maxlength="60" dir="auto" autocomplete="off" value="${esc(name)}"></div>
      <div class="field"><label for="lg-phone">${t('Mobile', 'الموبايل')}</label><input id="lg-phone" name="phone" maxlength="30" type="tel" inputmode="tel" dir="ltr" autocomplete="off" value="${esc(phone)}"></div></div>
      <div id="lg-found" class="customer-options" role="listbox" aria-label="${t('Saved customers', 'العملاء المحفوظين')}" hidden></div>
      <small id="lg-known" role="status"></small></div>`;
  function guestSearch(m, onPick = () => {}) {
    const name = $('[name=who]', m.el), phone = $('[name=phone]', m.el), known = $('#lg-known', m.el);
    const hint = () => {
      known.className = '';
      known.textContent = phone.value.trim() ? t('A new number is saved for next time.', 'الرقم الجديد بيتحفظ للمرة الجاية.')
        : name.value.trim() ? t('Add the mobile to save this customer for next time.', 'اكتب الموبايل عشان العميل يتحفظ للمرة الجاية.')
          : t('Saved customers show up as you type.', 'العملاء المحفوظين بيظهروا وانت بتكتب.');
    };
    phone.addEventListener('input', () => { phone.value = phone.value.replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15)); });
    for (const x of [name, phone]) x.addEventListener('input', hint);
    hint();
    customerInfo.suggest({ phone, name, list: $('#lg-found', m.el), room: true, autoFill: true, onPick: c => {
      known.className = 'ok';
      known.textContent = '✔ ' + t('Saved customer', 'عميل محفوظ') + ' · ' + visits(c);
      onPick(c);
    } });
  }

  function open(id) {
    const r = byId(id);
    if (!r) return;
    if (r.status === 'maintenance') return toast(t('This room is under maintenance (Set up rooms)', 'الأوضة دي في الصيانة (إعداد الأوض)'), 'err');
    if (r.kind && !r.session && !r.open_orders && able('rooms_clock')) return loungeUI.startModal(r); // session-form.js
    return tableModal(id);
  }
  return { t, KINDS, icon, kindName, long, short, time, perHour, data, now, price, left, isUp, ended, leftText, watch, card, status, STATUS, visits, guestFields, guestSearch, open, byId };
})();

// the Tables screen of the till becomes the floor: the rooms first, then any plain tables
Object.assign(views.tables, {
  icon: '🎮',
  async render(el) {
    const t = loungeUI.t;
    this.filter = 'all';
    el.innerHTML = `<div class="page-head"><div><h2>${t('Rooms', 'الأوض')}</h2><div class="muted" id="lg-sum"></div></div>
      ${hasPerm('settings') ? `<button class="btn" id="lg-setup">⚙️ ${t('Set up rooms', 'إعداد الأوض')}</button>` : ''}</div><div class="chips lg-filters" id="lg-filters"></div><div id="lg-grid"><div class="empty">${tr('Loading…')}</div></div>`;
    if ($('#lg-setup', el)) $('#lg-setup', el).onclick = () => roomSetup.open();
    $('#lg-grid', el).onclick = safe(async e => {
      const c = e.target.closest('[data-room]');
      if (c) await loungeUI.open(Number(c.dataset.room));
      else if (e.target.closest('#lg-first')) roomSetup.open();
    });
    $('#lg-filters', el).onclick = e => { const c = e.target.closest('[data-f]'); if (c) { this.filter = c.dataset.f; this.draw(); } };
    clearInterval(this.timer);
    this.timer = setInterval(() => { if ($('#lg-grid')) this.draw(); }, 60000);
    await this.refresh();
  },
  async refresh(type) {
    if (!$('#lg-grid') || (type && !['orders', 'tables', 'settings'].includes(type))) return;
    if (!tablesOn()) return go('pos');
    await Promise.all([loadTables(), type === 'tables' ? null : loungeUI.watch()]); // 'tables' news: watch() is already on its way (live.js)
    this.draw();
  },
  draw() {
    const box = $('#lg-grid'), { t, data, card, status, STATUS, kindName, icon } = loungeUI;
    if (!box) return;
    const list = data.rooms, live = list.filter(r => r.session), count = f => list.filter(match(f)).length;
    function match(f) { return r => f === 'all' || (f === 'free' ? status(r) === 'free' : f === 'busy' ? !!r.session : f === 'bill' ? !r.session && r.open_orders > 0 : r.kind === f.slice(2)); }
    $('#lg-sum').textContent = list.length ? t(`${live.length} playing · ${count('free')} free`, `${live.length} شغالة · ${count('free')} فاضية`) : '';
    const kinds = [...new Set(list.map(r => r.kind).filter(Boolean))];
    const filters = [['all', t('All', 'الكل')], ['free', t(...STATUS.free)], ['busy', t(...STATUS.playing)], ...(count('bill') ? [['bill', t(...STATUS.bill)]] : []), ...(kinds.length > 1 ? kinds.map(k => ['k:' + k, `${icon(k)} ${kindName(k)}`]) : [])];
    if (!filters.some(([f]) => f === this.filter)) this.filter = 'all';
    $('#lg-filters').innerHTML = list.length > 4 ? filters.map(([f, l]) => `<div class="chip ${f === this.filter ? 'on' : ''}" data-f="${esc(f)}">${l} <small>${count(f)}</small></div>`).join('') : '';
    const shown = list.filter(match(this.filter)), focus = document.activeElement?.dataset?.room;
    box.innerHTML = !list.length ? `<div class="card empty"><b>${t('No rooms yet', 'مفيش أوض لسه')}</b><br><br>${hasPerm('settings') ? `<button class="btn primary" id="lg-first">＋ ${t('Add your rooms', 'ضيف الأوض')}</button>` : t('Ask the manager to add the rooms.', 'اطلب من المدير يضيف الأوض.')}</div>`
      : shown.length ? `<div class="lg-grid">${shown.map(card).join('')}</div>` : `<div class="card empty">${t('Nothing here right now', 'مفيش حاجة هنا دلوقتي')}</div>`;
    if (focus) $(`[data-room="${focus}"]`, box)?.focus({ preventScroll: true });
  },
});
Object.defineProperty(views.tables, 'title', { get: () => loungeUI.t('Rooms', 'الأوض') });
// …and the till's selling screen is for whoever is not in a room (an attendant takes no money, so theirs is always an order for a room)
Object.defineProperty(views.pos, 'title', { get: () => (!isLounge() ? tr('Quick sale') : isWaiter() ? loungeUI.t('New order', 'طلب جديد') : loungeUI.t('Quick sale', 'بيع سريع')) });
Object.defineProperty(views.pos, 'icon', { get: () => (isLounge() ? '🛒' : '🧾') });
