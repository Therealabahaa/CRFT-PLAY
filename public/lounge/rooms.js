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
  const price = (s, pricing = data.pricing) => Pricing.compute(s, pricing, now());
  const left = s => (s.planned_minutes ? s.planned_minutes - price(s).minutes : null);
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
  function tick() {
    if (!state.user) return stopWatch();
    for (const r of data.rooms) {
      const s = r.session;
      if (!s) continue;
      if (isUp(s) && !told.has(s.id + ':' + s.planned_minutes)) {
        told.add(s.id + ':' + s.planned_minutes);
        if (left(s) > -10) { // just now — not every room that ran over before this screen was opened
          if (state.settings.play_sound !== '0') { beep(); setTimeout(beep, 500); setTimeout(beep, 1000); }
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
  const leftText = s => { const l = left(s); return l === null ? t('Open time', 'وقت مفتوح') : l > 0 ? t(`${short(l)} left`, `باقي ${short(l)}`) : t(`${short(-l)} over`, `زيادة ${short(-l)}`); };
  const byId = id => data.rooms.find(r => r.id === id);

  // ---- one card ----
  const status = r => (r.status === 'maintenance' ? 'closed' : r.session ? (isUp(r.session) ? 'up' : r.session.status === 'paused' ? 'paused' : 'playing') : r.open_orders ? 'bill' : 'free');
  const STATUS = { free: ['Free', 'فاضية'], playing: ['Playing', 'شغالة'], paused: ['Paused', 'متوقفة'], up: ['Time is up', 'الوقت خلص'], bill: ['Not paid', 'لم تُدفع'], closed: ['Maintenance', 'صيانة'] };
  function card(r) {
    const st = status(r), s = r.session, p = s && price(s);
    const who = s?.customer_name || (r.reservation && !s ? '' : '');
    return `<button class="card lg-card" data-room="${r.id}" data-status="${st}">
      <span class="lg-top"><b>${icon(r.kind)} ${esc(r.name)}</b><span class="lg-state">${t(...STATUS[st])}</span></span>
      ${s ? `<span class="lg-clock" data-clock="${r.id}">${long(p.minutes)}</span>
        <span class="lg-line"><b data-amount="${r.id}" data-plus="${r.total}">${money(p.amount + r.total)}</b><span data-left="${r.id}">${leftText(s)}</span></span>
        ${s.planned_minutes ? `<span class="lg-bar"><i data-bar="${r.id}" style="width:${Math.min(100, (p.minutes / s.planned_minutes) * 100)}%"></i></span>` : ''}
        ${who || s.package_name ? `<small>${esc([who, s.package_name].filter(Boolean).join(' · '))}</small>` : ''}
        ${s.code ? `<small class="lg-code">📱 ${t('Room code', 'كود الأوضة')} <b>${s.code}</b></small>` : ''}`
        : r.open_orders ? `<span class="lg-due">${money(r.total)}</span><small>${t(`${r.open_orders} order${r.open_orders > 1 ? 's' : ''}`, `${r.open_orders} طلب`)} · ${tableAge(r.since)}</small>`
          : `<span class="lg-rate">${r.kind ? perHour(r.rate) : `${r.seats} ${tr('seats')}`}</span><small>${r.kind ? kindName(r.kind) : ''}</small>`}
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
          : t('Type a name or mobile and saved customers show up.', 'اكتب الاسم أو الموبايل والعملاء المحفوظين هيظهروا.');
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

  // ---- starting a room ----
  function startModal(r, { unpaid = false } = {}) {
    const booked = r.reservation && r.reservation.start_at - now() < 45 * 60000 ? r.reservation : null;
    const packs = data.packages.filter(p => !p.kind || p.kind === r.kind);
    let mode = 'open', minutes = 60, pack = packs[0]?.id;
    const pro = planOk('pro'); // saved customers come with Pro; below it a room has only a name
    const m = modal({
      title: `${icon(r.kind)} ${r.name}`,
      returnTo: () => $(`[data-room="${r.id}"]`),
      body: `<div class="row spread" style="margin-bottom:12px"><span class="muted">${kindName(r.kind)}</span><b>${perHour(r.rate)}</b></div>
        ${booked ? `<div class="existing" style="margin-bottom:12px">📅 ${t('Reserved for', 'محجوزة لـ')} <b>${esc(booked.customer_name)}</b> · ${time(booked.start_at)}–${time(booked.end_at)}</div>`
          : r.reservation ? `<div class="existing" style="margin-bottom:12px">📅 ${t('Reserved from', 'محجوزة من')} <b>${time(r.reservation.start_at)}</b> (${esc(r.reservation.customer_name)})</div>` : ''}
        ${pro ? guestFields(booked?.customer_name, booked?.phone) : `<div class="field"><label>${t('Name (optional)', 'الاسم (اختياري)')}</label><input name="who" maxlength="60" autocomplete="off"></div>`}
        <div class="seg" id="lg-mode" style="margin-bottom:12px"><button data-m="open" class="on">${t('Open time', 'وقت مفتوح')}</button><button data-m="fixed">${t('Set time', 'وقت محدد')}</button>${packs.length ? `<button data-m="pack">${t('Package', 'باقة')}</button>` : ''}</div>
        <div id="lg-what"></div>`,
      footer: `<button class="btn" data-close>${tr('Cancel')}</button>${pro ? `<button class="btn" id="lg-anon">${t('Start without details', 'ابدأ بدون بيانات')}</button>` : ''}<button class="btn primary big" id="lg-start">▶ ${t('Start', 'ابدأ')}</button>`,
    });
    const draw = () => {
      $$('#lg-mode button', m.el).forEach(b => b.classList.toggle('on', b.dataset.m === mode));
      $('#lg-what', m.el).innerHTML = mode === 'open' ? `<p class="muted" style="margin:0 0 12px">${t('The clock runs until you stop it.', 'الوقت شغال لحد ما توقفه.')}</p>`
        : mode === 'fixed' ? `<div class="chips" style="margin-bottom:12px">${[30, 60, 90, 120, 180, 240].map(n => `<div class="chip ${n === minutes ? 'on' : ''}" data-min="${n}">${short(n)}</div>`).join('')}
            <input id="lg-min" type="number" min="5" max="1440" step="5" value="${minutes}" style="width:90px" aria-label="${t('Minutes', 'الدقايق')}"></div>
            <p class="muted" style="margin:0 0 12px" id="lg-sum">${sum()}</p>`
          : `<div class="chips" style="margin-bottom:12px">${packs.map(p => `<div class="chip ${p.id === pack ? 'on' : ''}" data-pack="${p.id}">${esc(p.name)} · ${money(p.price)}</div>`).join('')}</div>
            <p class="muted" style="margin:0 0 12px">${t('Time after the package is at the hour price.', 'أي وقت بعد الباقة بسعر الساعة.')}</p>`;
    };
    const sum = () => t(`${short(minutes)} is about ${money(Pricing.compute({ segments: [{ start_at: 0, end_at: minutes * 60000, rate: r.rate }] }, data.pricing, 0).amount)}. The till says when the time is up.`,
      `${short(minutes)} بحوالي ${money(Pricing.compute({ segments: [{ start_at: 0, end_at: minutes * 60000, rate: r.rate }] }, data.pricing, 0).amount)}. البرنامج هينبهك لما الوقت يخلص.`);
    draw();
    m.el.addEventListener('click', e => {
      const b = e.target.closest('[data-m],[data-min],[data-pack]');
      if (!b) return;
      if (b.dataset.m) mode = b.dataset.m; else if (b.dataset.min) minutes = +b.dataset.min; else pack = +b.dataset.pack;
      draw();
    });
    m.el.addEventListener('input', e => {
      if (e.target.id !== 'lg-min') return;
      minutes = Math.max(0, parseInt(e.target.value) || 0);
      $$('[data-min]', m.el).forEach(c => c.classList.toggle('on', +c.dataset.min === minutes));
      $('#lg-sum', m.el).textContent = sum();
    });
    if (pro) guestSearch(m, () => $('#lg-start', m.el).focus());
    if (!TOUCH()) $(pro && !booked ? '[name=who]' : '#lg-start', m.el).focus();
    for (const x of $$('[name=who],[name=phone]', m.el))
      x.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#lg-start', m.el).click(); } });
    const start = async anonymous => {
      if (pro && !anonymous && !val(m.el, 'who').trim() && !val(m.el, 'phone').trim()) {
        $('[name=who]', m.el).focus();
        throw new Error(t('Write the customer’s name or mobile, or press “Start without details”.', 'اكتب اسم العميل أو موبايله، أو اضغط «ابدأ بدون بيانات».'));
      }
      if (mode === 'fixed' && minutes < 1) throw new Error(t('Enter how many minutes', 'اكتب عدد الدقايق'));
      const body = { ...(anonymous ? { customer_declined: true } : { customer_name: val(m.el, 'who'), ...(pro ? { customer_phone: val(m.el, 'phone') } : {}) }), ...(mode === 'fixed' ? { planned_minutes: minutes } : mode === 'pack' ? { package_id: pack } : {}), ...(booked ? { reservation_id: booked.id } : {}), ...(unpaid ? { same_bill: true } : {}) };
      const { session } = await api(`/api/rooms/${r.id}/start`, 'POST', body);
      m.close();
      toast(t(`${r.name} started ✔`, `${r.name} بدأت ✔`) + (session?.code ? ` · ${t('room code', 'كود الأوضة')} ${session.code}` : ''));
      await watch();
    };
    $('#lg-start', m.el).onclick = safe(() => start(false));
    if (pro) $('#lg-anon', m.el).onclick = safe(() => start(true));
  }

  function open(id) {
    const r = byId(id);
    if (!r) return;
    if (r.status === 'maintenance') return toast(t('This room is under maintenance (Set up rooms)', 'الأوضة دي في الصيانة (إعداد الأوض)'), 'err');
    if (r.kind && !r.session && !r.open_orders && able('rooms_clock')) return startModal(r);
    return tableModal(id);
  }
  return { t, KINDS, icon, kindName, long, short, time, perHour, data, now, price, left, isUp, leftText, watch, card, status, STATUS, visits, guestFields, guestSearch, startModal, open, byId };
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
Object.defineProperty(views.pos, 'title', { get: () => (!isLounge() ? tr('POS') : isWaiter() ? loungeUI.t('New order', 'طلب جديد') : loungeUI.t('Quick sale', 'بيع سريع')) });
Object.defineProperty(views.pos, 'icon', { get: () => (isLounge() ? '🛒' : '🧾') });
