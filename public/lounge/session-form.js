'use strict';

/* One window for what is agreed with a group: who they are, how long, when they came in and any discount. It starts a room, and the same window
   corrects it while they play. The discount boxes are also used when the clock stops (clock.js). */
(() => {
  const { t, icon, kindName, short, time, perHour, now, guestFields, guestSearch } = loungeUI;
  const chip = (attr, on, text) => `<button type="button" class="chip ${on ? 'on' : ''}" ${attr} aria-pressed="${!!on}">${text}</button>`;

  // ---- 🏷 a discount: % or money ----
  // off = { type: 'percent' | 'amount', value }; the cashier's limit is Settings → Sales (the server checks it too)
  const mostPercent = () => (hasPerm('discounts') ? 100 : Math.min(100, Math.max(0, Number(state.settings.max_discount ?? 20))));
  const mostMoney = () => (hasPerm('discounts') || state.settings.max_discount_egp === '' || state.settings.max_discount_egp == null ? Infinity : Number(state.settings.max_discount_egp));
  const discountOf = s => ({ type: s?.discount_type === 'amount' ? 'amount' : 'percent', value: Number(s?.discount_value) || 0 });
  const discountText = o => (!o.value ? '' : o.type === 'percent' && o.value >= 100 ? t('Free', 'مجاني') : (off => t('−' + off, off))(o.type === 'amount' ? money(o.value) : o.value + '%'));
  function discountBox() {
    const most = mostPercent(), quick = [...new Set([10, 25, 50, 100].filter(n => n <= most).concat(most < 100 && most > 0 ? most : []))].sort((a, b) => a - b);
    return `<div class="lg-off"><div class="chips">${[0, ...quick].map(n => chip(`data-off="${n}"`, false, n === 0 ? t('None', 'من غير') : n === 100 ? t('Free', 'مجاني') : n + '%')).join('')}</div>
      <div class="lg-offin"><input name="off" type="number" inputmode="decimal" min="0" step="any" placeholder="0" aria-label="${t('Discount', 'الخصم')}"><div class="seg"><button type="button" data-unit="percent">%</button><button type="button" data-unit="amount">${currency()}</button></div></div>
      <small class="lg-warn" role="alert" hidden></small></div>`;
  }
  // full() = the price it comes off, when that is already known
  function bindDiscount(root, off, { full = () => null, onChange }) {
    const input = $('[name=off]', root), warn = $('.lg-warn', root);
    const paint = () => {
      $$('[data-off]', root).forEach(c => { const on = +c.dataset.off === off.value && (off.type === 'percent' || !off.value); c.classList.toggle('on', on); c.setAttribute('aria-pressed', on); });
      $$('[data-unit]', root).forEach(b => b.classList.toggle('on', b.dataset.unit === off.type));
      const price = full(), over = off.type === 'percent' ? off.value > mostPercent() : off.value > mostMoney() || (price && off.value > (price * mostPercent()) / 100 + 0.01);
      warn.hidden = !over;
      warn.textContent = !over ? '' : off.type === 'percent' && off.value > 100 ? t('A discount is 100% at most.', 'الخصم ١٠٠٪ بالكتير.') : t(`Over your limit (${mostPercent()}%${mostMoney() < Infinity ? ' / ' + money(mostMoney()) : ''}). A manager has to give this discount.`, `أكتر من المسموح لك (${mostPercent()}%${mostMoney() < Infinity ? ' / ' + money(mostMoney()) : ''}). لازم مدير يعمل الخصم ده.`);
      onChange();
    };
    if (off.value) input.value = off.value;
    root.addEventListener('click', e => {
      const c = e.target.closest('[data-off],[data-unit]');
      if (!c) return;
      if (c.dataset.unit) off.type = c.dataset.unit; else { off.type = 'percent'; off.value = +c.dataset.off; input.value = off.value || ''; }
      paint();
    });
    input.addEventListener('input', () => { off.value = Math.max(0, Number(input.value) || 0); paint(); });
    paint();
  }

  // ---- the window ----
  // r = the room as the floor knows it; s = the session being corrected, or null to start one
  function sessionForm(r, s, { unpaid = false, after = () => {} } = {}) {
    const pro = planOk('pro'), search = pro && !s?.customer_id; // saved customers come with Pro; below it a room has only a name
    const booked = !s && r.reservation && r.reservation.start_at - now() < 45 * 60000 ? r.reservation : null;
    const packs = loungeUI.data.packages.filter(p => (!p.kind || p.kind === r.kind) && p.id !== s?.package_id);
    if (s?.package_id) packs.unshift({ id: s.package_id, name: s.package_name, minutes: s.package_minutes, price: s.package_price }); // the one they have, at the price it was sold
    const began = s?.segments[0].start_at, rate = s ? s.segments.at(-1).rate : r.rate, played = s ? loungeUI.price(s).minutes : 0;
    const f = { mode: s?.package_id ? 'pack' : s?.planned_minutes ? 'fixed' : 'open', minutes: s?.planned_minutes || Math.max(60, Math.ceil((played + 1) / 30) * 30), pack: packs[0]?.id, at: null, off: discountOf(s) };
    const was = JSON.stringify(f.off), mayDiscount = able('give_discounts');
    const row = (id, label, body) => `<div class="lg-fold"><button type="button" class="lg-row" data-fold="${id}" aria-expanded="false" aria-controls="lg-${id}"><span>${label}</span><b id="lg-${id}-now"></b><i aria-hidden="true"></i></button><div id="lg-${id}" hidden>${body}</div></div>`;
    const m = modal({
      title: s ? t(`Edit — ${r.name}`, `تعديل — ${r.name}`) : `${icon(r.kind)} ${r.name}`,
      returnTo: () => $(`[data-room="${r.id}"]`),
      onClose: () => clearInterval(ticking),
      body: `<div class="lg-form">
        ${booked ? `<div class="existing">📅 ${t('Reserved for', 'محجوزة لـ')} <b>${esc(booked.customer_name)}</b> · ${time(booked.start_at)}–${time(booked.end_at)}</div>`
          : !s && r.reservation ? `<div class="existing">📅 ${t('Reserved from', 'محجوزة من')} <b>${time(r.reservation.start_at)}</b> (${esc(r.reservation.customer_name)})</div>` : ''}
        ${search ? guestFields(s ? s.customer_name : booked?.customer_name, booked?.phone) : `<div class="field"><label for="lg-name">${t('Customer’s name', 'اسم العميل')}</label><input id="lg-name" name="who" maxlength="60" dir="auto" autocomplete="off" value="${esc(s?.customer_name || '')}"></div>`}
        <div class="lg-opts" id="lg-mode" role="group" aria-label="${t('How long', 'المدة')}">
          ${[['open', '∞', t('Open time', 'وقت مفتوح'), t('Until you stop it', 'لحد ما توقفه')], ['fixed', '⏱', t('Set time', 'وقت محدد'), t('Tells you when it ends', 'بينبهك لما يخلص')], ...(packs.length ? [['pack', '🎁', t('Package', 'باقة'), t('One price', 'سعر واحد')]] : [])]
            .map(([id, ic, name, note]) => `<button type="button" data-m="${id}"><span aria-hidden="true">${ic}</span><b>${name}</b><small>${note}</small></button>`).join('')}</div>
        <div id="lg-what"></div>
        <div class="lg-folds">${row('came', t('Started at', 'بدأوا الساعة'), `<div class="chips">${[0, 5, 15, 30].map(n => chip(`data-ago="${n}"`, false, n ? t('−' + short(n), `بدري ${short(n)}`) : s ? time(began) : t('Now', 'دلوقتي'))).join('')}<input name="at" type="time" aria-label="${t('The exact time', 'الوقت بالظبط')}"></div><small class="muted" id="lg-at-note"></small>`)}
          ${mayDiscount ? row('off', t('Discount on the time', 'خصم على الوقت'), discountBox()) : ''}</div></div>`,
      footer: `<div class="lg-sum"><span id="lg-sum-what"></span><span id="lg-sum-money"></span></div>` + (s ? `<button class="btn" data-close>${tr('Cancel')}</button><button class="btn primary big" id="lt-ok">${tr('Save')}</button>`
        : `${pro ? `<button class="btn big" id="lg-anon">${t('Start without details', 'ابدأ بدون بيانات')}</button>` : ''}<button class="btn primary big" id="lg-start">▶ ${t('Start', 'ابدأ')}</button>`),
    });
    if (!s) $('.modal-h h3', m.el).insertAdjacentHTML('beforeend', `<small class="lg-sub">${kindName(r.kind)} · ${perHour(r.rate)}</small>`);
    const what = $('#lg-what', m.el), at = $('[name=at]', m.el), pack = () => packs.find(p => p.id === f.pack);

    // what it would cost as the window stands now
    function look() {
      const from = f.at ?? began ?? now(), p = f.mode === 'pack' ? pack() : null;
      const deal = { discount_type: f.off.type, discount_value: f.off.value, package_minutes: p?.minutes, package_price: p?.price };
      const cost = segments => { const c = Pricing.compute({ ...deal, segments }, loungeUI.data.pricing, now()); return { minutes: c.minutes, full: c.amount, net: roundMoney(Pricing.afterDiscount(deal, c.amount)) }; };
      return { from, p, far: cost(s ? s.segments.map((g, i) => (i ? g : { ...g, start_at: from })) : [{ start_at: from, end_at: null, rate }]), all: f.mode === 'open' ? null : cost([{ start_at: 0, end_at: f.minutes * 60000, rate }]) };
    }
    function paint() {
      if (!m.el.isConnected) return;
      const { from, far, all } = look(), moved = f.at !== null, price = c => `${c.full > c.net ? `<s>${money(c.full)}</s> ` : ''}<b>${money(c.net)}</b>`;
      const day = new Date(from).toDateString() === new Date(now()).toDateString() ? '' : ' · ' + t('yesterday', 'امبارح');
      $('#lg-came-now', m.el).textContent = s || moved ? time(from) + day : t('Now', 'دلوقتي');
      $('#lg-came-now', m.el).classList.toggle('on', moved);
      $('#lg-at-note', m.el).textContent = moved ? (from < (began ?? Infinity) ? t(`They have already played ${short(far.minutes)}, and it is charged.`, `لعبوا ${short(far.minutes)} لحد دلوقتي، ومحسوبين.`) : t('Charged less than now. The owner is told.', 'هيتحسب أقل من دلوقتي. المالك بيوصله تنبيه.')) : '';
      $$('[data-ago]', m.el).forEach(c => { const on = moved ? +c.dataset.ago === f.ago : c.dataset.ago === '0'; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on); });
      if (mayDiscount) { $('#lg-off-now', m.el).textContent = discountText(f.off) || t('None', 'من غير'); $('#lg-off-now', m.el).classList.toggle('on', !!f.off.value); }
      const ends = f.mode === 'open' ? null : now() + (f.minutes - far.minutes) * 60000;
      const sofar = s || (moved && f.mode === 'open');
      $('#lg-sum-what', m.el).innerHTML = `${sofar ? `${t('So far', 'لحد دلوقتي')} ${short(far.minutes)}` : all ? short(f.minutes) : t('Per hour', 'في الساعة')}${ends && s?.status !== 'paused' ? `<small>${ends > now() ? t('Ends at', 'بيخلص الساعة') : t('Ended at', 'خلص الساعة')} ${time(ends)}</small>` : ''}`;
      $('#lg-sum-money', m.el).innerHTML = sofar ? price(far) : all ? price(all) : f.off.type === 'amount' && f.off.value ? `<b>${money(rate)}</b> <small>${discountText(f.off)} ${t('at the end', 'في الآخر')}</small>` : price({ full: rate, net: roundMoney(Pricing.afterDiscount({ discount_type: 'percent', discount_value: f.off.value }, rate)) });
    }
    function drawWhat() {
      $$('#lg-mode button', m.el).forEach(b => { b.classList.toggle('on', b.dataset.m === f.mode); b.setAttribute('aria-pressed', b.dataset.m === f.mode); });
      const total = `<label class="lg-min"><input id="lg-min" type="number" inputmode="numeric" min="5" max="1440" step="5" value="${f.minutes}"> ${t('min in all', 'دقيقة كلها')}</label>`;
      const more = [15, 30, 60].map(n => chip(`data-more="${n}"`, false, '+ ' + short(n))).join('');
      what.innerHTML = f.mode === 'open' ? '' : f.mode === 'fixed' ? `<div class="chips">${s ? more : [30, 60, 90, 120, 180].map(n => chip(`data-min="${n}"`, n === f.minutes, short(n))).join('')}${total}</div>`
        : `<div class="chips">${packs.map(p => chip(`data-pack="${p.id}"`, p.id === f.pack, `${esc(p.name)} · ${money(p.price)}`)).join('')}</div>${s ? `<div class="chips">${more}${total}</div>` : ''}<small class="muted">${t('Time after the package is at the hour price.', 'أي وقت بعد الباقة بسعر الساعة.')}</small>`;
      paint();
    }
    const setMinutes = n => { f.minutes = Math.min(1440, Math.max(0, Math.round(n))); $$('[data-min]', m.el).forEach(c => c.classList.toggle('on', +c.dataset.min === f.minutes)); paint(); };
    const startAt = (ms, ago = null) => { f.at = ms; f.ago = ago; const d = new Date(ms ?? began ?? now()); at.value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; paint(); };

    m.el.addEventListener('click', e => {
      const b = e.target.closest('[data-m],[data-min],[data-more],[data-pack],[data-ago],[data-fold]');
      if (!b) return;
      const d = b.dataset;
      if (d.m) { if (f.mode !== d.m) { f.mode = d.m; if (d.m === 'pack') f.minutes = pack().minutes; else if (d.m === 'fixed') f.minutes = Math.max(60, Math.ceil((played + 1) / 30) * 30); } drawWhat(); }
      else if (d.min) { setMinutes(+d.min); $('#lg-min', m.el).value = f.minutes; }
      else if (d.more) { setMinutes(f.minutes + +d.more); $('#lg-min', m.el).value = f.minutes; }
      else if (d.pack) { f.pack = +d.pack; f.minutes = pack().minutes; drawWhat(); }
      else if (d.ago) startAt(+d.ago ? (began ?? now()) - d.ago * 60000 : null, +d.ago);
      else {
        const open = $('#lg-' + d.fold, m.el).hidden; // one at a time, so the window stays short
        for (const x of $$('[data-fold]', m.el)) { const on = x === b && open; $('#lg-' + x.dataset.fold, m.el).hidden = !on; x.setAttribute('aria-expanded', on); }
      }
    });
    m.el.addEventListener('input', e => { if (e.target.id === 'lg-min') setMinutes(parseInt(e.target.value) || 0); });
    at.addEventListener('input', () => { // a time still to come today was yesterday: a night that went past twelve
      if (!at.value) return;
      const [h, min] = at.value.split(':').map(Number), d = new Date(now());
      d.setHours(h, min, 0, 0);
      if (d > now()) d.setDate(d.getDate() - 1);
      f.at = +d; f.ago = null; paint();
    });
    const ticking = setInterval(paint, 5000);
    startAt(null);
    if (mayDiscount) bindDiscount($('#lg-off', m.el), f.off, { full: () => look().all?.full, onChange: paint });
    drawWhat();

    if (search) guestSearch(m, () => $('#lg-start,#lt-ok', m.el).focus());
    if (!TOUCH()) $(s ? '#lt-ok' : pro && !booked ? '[name=who]' : '#lg-start', m.el).focus();
    const check = () => { if (f.mode === 'fixed' && f.minutes < 1) throw new Error(t('Enter how many minutes', 'اكتب عدد الدقايق')); };
    const agreed = () => ({ ...(f.at === null ? {} : { started_at: f.at }), ...(mayDiscount && JSON.stringify(f.off) !== was ? { discount_type: f.off.type, discount_value: f.off.value } : {}) });

    if (s) {
      $('#lt-ok', m.el).onclick = safe(async () => {
        check();
        await api(`/api/rooms/${r.id}/change`, 'POST', { ...agreed(), planned_minutes: f.mode === 'open' ? 0 : f.minutes, package_id: f.mode === 'pack' ? f.pack : null, customer_name: val(m.el, 'who'), ...(search ? { customer_phone: val(m.el, 'phone') } : {}) });
        m.close();
        toast(t('Saved ✔', 'اتحفظ ✔'));
        await loungeUI.watch();
        await after();
      });
    } else {
      const start = async anonymous => {
        if (pro && !anonymous && !val(m.el, 'who').trim() && !val(m.el, 'phone').trim()) {
          $('[name=who]', m.el).focus();
          throw new Error(t('Write the customer’s name or mobile, or press “Start without details”.', 'اكتب اسم العميل أو موبايله، أو اضغط «ابدأ بدون بيانات».'));
        }
        check();
        const { session } = await api(`/api/rooms/${r.id}/start`, 'POST', { ...agreed(), ...(anonymous ? { customer_declined: true } : { customer_name: val(m.el, 'who'), ...(pro ? { customer_phone: val(m.el, 'phone') } : {}) }),
          ...(f.mode === 'fixed' ? { planned_minutes: f.minutes } : f.mode === 'pack' ? { package_id: f.pack } : {}), ...(booked ? { reservation_id: booked.id } : {}), ...(unpaid ? { same_bill: true } : {}) });
        m.close();
        toast(t(`${r.name} started ✔`, `${r.name} بدأت ✔`) + (session?.code ? ` · ${t('room code', 'كود الأوضة')} ${session.code}` : ''));
        await loungeUI.watch();
      };
      $('#lg-start', m.el).onclick = safe(() => start(false));
      if (pro) $('#lg-anon', m.el).onclick = safe(() => start(true));
    }
    for (const x of $$('[name=who],[name=phone]', m.el))
      x.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#lg-start,#lt-ok', m.el).click(); } });
  }

  Object.assign(loungeUI, { startModal: (r, options) => sessionForm(r, null, options), editModal: sessionForm, discountBox, bindDiscount, discountOf, discountText });
})();
