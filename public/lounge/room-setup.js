'use strict';

/* ⚙️ Rooms, their price per hour, and packages: opened from the Rooms screen and from Settings → Rooms & time. */
const roomSetup = (() => {
  const { t, KINDS, icon, kindName, perHour, short } = loungeUI;
  const kindOptions = (value, none) => `<option value="">${none}</option>` + Object.keys(KINDS).map(k => `<option value="${k}" ${k === value ? 'selected' : ''}>${icon(k)} ${kindName(k)}</option>`).join('');
  let tab = 'rooms';
  async function open(first = 'rooms') {
    tab = first;
    const m = modal({ wide: true, title: t('Set up rooms', 'إعداد الأوض'), body: `<div class="seg" id="rs-tabs" style="max-width:340px;margin-bottom:14px"><button data-t="rooms">${t('Rooms and tables', 'الأوض والترابيزات')}</button><button data-t="packs">${t('Packages', 'الباقات')}</button></div><div id="rs-body"></div>`,
      footer: `<button class="btn" data-close>${tr('Done')}</button>`, onClose: () => { loungeUI.watch(); loadTables(); } });
    const draw = async () => {
      $$('#rs-tabs button', m.el).forEach(b => b.classList.toggle('on', b.dataset.t === tab));
      if (tab === 'rooms') {
        await loungeUI.watch();
        const list = loungeUI.data.rooms;
        $('#rs-body', m.el).innerHTML = `${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>${tr('Name')}</th><th>${t('Kind', 'النوع')}</th><th>${t('Price per hour', 'سعر الساعة')}</th><th></th></tr></thead><tbody>${list.map(r => `<tr><td><b>${icon(r.kind)} ${esc(r.name)}</b>${r.notes ? `<br><small class="muted">${esc(r.notes)}</small>` : ''}</td>
            <td>${kindName(r.kind)}${r.status === 'maintenance' ? ` <span class="pill low">${t('Maintenance', 'صيانة')}</span>` : ''}</td><td>${r.kind ? money(r.rate) : '—'}</td><td class="right nowrap"><button class="btn small" data-room-edit="${r.id}">${tr('Edit')}</button></td></tr>`).join('')}</tbody></table></div>`
          : `<p class="muted" style="margin-top:0">${t('Add each room or table with its price per hour. A table with no clock is for drinks only.', 'ضيف كل أوضة أو ترابيزة بسعر الساعة. الترابيزة من غير وقت للمشروبات بس.')}</p>`}
          <button class="btn primary" data-room-edit="0" style="margin-top:12px">＋ ${t('Add a room', 'ضيف أوضة')}</button>`;
      } else {
        const list = await api('/api/play-packages');
        $('#rs-body', m.el).innerHTML = `${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>${tr('Name')}</th><th>${t('For', 'لـ')}</th><th>${t('Time', 'الوقت')}</th><th>${tr('Price')}</th><th></th></tr></thead><tbody>${list.map(p => `<tr style="${p.active ? '' : 'opacity:.5'}"><td><b>${esc(p.name)}</b></td><td>${p.kind ? kindName(p.kind) : t('Any room', 'أي أوضة')}</td><td>${short(p.minutes)}</td><td>${money(p.price)}</td>
            <td class="right nowrap"><button class="btn small" data-pack-edit="${p.id}">${tr('Edit')}</button></td></tr>`).join('')}</tbody></table></div>` : `<p class="muted" style="margin-top:0">${t('A package is a fixed price for some time, like 3 hours for 100. Extra time is at the hour price.', 'الباقة سعر ثابت لوقت معين، زي ٣ ساعات بـ ١٠٠. أي وقت زيادة بسعر الساعة.')}</p>`}
          <button class="btn primary" data-pack-edit="0" style="margin-top:12px">＋ ${t('Add a package', 'ضيف باقة')}</button>`;
        m.packs = list;
      }
    };
    m.el.addEventListener('click', safe(async e => {
      const b = e.target.closest('[data-t],[data-room-edit],[data-pack-edit]');
      if (!b) return;
      if (b.dataset.t) { tab = b.dataset.t; return draw(); }
      if (b.dataset.roomEdit !== undefined) return editRoom(loungeUI.byId(+b.dataset.roomEdit), draw);
      return editPack(m.packs.find(p => p.id === +b.dataset.packEdit), draw);
    }));
    await draw();
  }
  function editRoom(r, done) {
    const last = loungeUI.data.rooms.filter(x => x.kind).at(-1);
    const m = modal({
      title: r ? r.name : t('Add a room', 'ضيف أوضة'),
      body: `<div class="field"><label>${tr('Name')}</label><input name="name" maxlength="40" value="${esc(r?.name || '')}" placeholder="${t('e.g. Room 1', 'مثلًا: أوضة 1')}"></div>
        <div class="grid2"><div class="field"><label>${t('Kind', 'النوع')}</label><select name="kind">${kindOptions(r ? r.kind : last?.kind || 'PS5', t('Table (no clock)', 'ترابيزة (من غير وقت)'))}</select></div>
        <div class="field" data-timed><label>${t('Price per hour', 'سعر الساعة')} (${esc(currency())})</label><input name="rate" type="number" min="0" step="any" value="${r?.rate || last?.rate || ''}"></div></div>
        <div class="field"><label>${t('Note (optional)', 'ملاحظة (اختياري)')}</label><input name="notes" maxlength="120" value="${esc(r?.notes || '')}"></div>
        ${r ? `<label class="check" data-timed><input type="checkbox" name="off" ${r.status === 'maintenance' ? 'checked' : ''}> ${t('Under maintenance: it can’t be started', 'في الصيانة: متتفتحش')}</label>` : ''}`,
      footer: `${r ? `<button class="btn danger" id="re-del" style="margin-inline-end:auto">${tr('Remove')}</button>` : ''}<button class="btn" data-close>${tr('Cancel')}</button><button class="btn primary" id="re-ok">${tr('Save')}</button>`,
    });
    const kind = $('[name=kind]', m.el), show = () => $$('[data-timed]', m.el).forEach(x => (x.hidden = !kind.value));
    kind.onchange = show; show();
    $('#re-ok', m.el).onclick = safe(async () => {
      await api('/api/rooms' + (r ? '/' + r.id : ''), r ? 'PUT' : 'POST', { name: val(m.el, 'name'), kind: kind.value, rate: val(m.el, 'rate'), notes: val(m.el, 'notes'), status: checked(m.el, 'off') && kind.value ? 'maintenance' : 'active' });
      m.close(); toast(tr('Saved')); await done();
    });
    if (r) $('#re-del', m.el).onclick = safe(async () => {
      if (!(await confirmBox(t(`Remove ${r.name}? Its old bills and reports stay.`, `تشيل ${r.name}؟ الفواتير والتقارير القديمة بتفضل.`), tr('Remove')))) return;
      await api('/api/rooms/' + r.id, 'DELETE'); m.close(); await done();
    });
  }
  function editPack(p, done) {
    const m = modal({
      title: p ? p.name : t('Add a package', 'ضيف باقة'),
      body: `<div class="grid2"><div class="field"><label>${tr('Name')}</label><input name="name" maxlength="40" value="${esc(p?.name || '')}" placeholder="${t('e.g. 3 hours', 'مثلًا: ٣ ساعات')}"></div>
        <div class="field"><label>${t('For', 'لـ')}</label><select name="kind">${kindOptions(p?.kind || '', t('Any room', 'أي أوضة'))}</select></div>
        <div class="field"><label>${t('Minutes', 'الدقايق')}</label><input name="minutes" type="number" min="1" max="1440" step="5" value="${p?.minutes || 180}"></div>
        <div class="field"><label>${tr('Price')} (${esc(currency())})</label><input name="price" type="number" min="0" step="any" value="${p?.price ?? ''}"></div></div>
        ${p ? `<label class="check"><input type="checkbox" name="on" ${p.active ? 'checked' : ''}> ${t('Offer it at the till', 'تظهر في الكاشير')}</label>` : ''}`,
      footer: `${p ? `<button class="btn danger" id="pe-del" style="margin-inline-end:auto">${tr('Remove')}</button>` : ''}<button class="btn" data-close>${tr('Cancel')}</button><button class="btn primary" id="pe-ok">${tr('Save')}</button>`,
    });
    $('#pe-ok', m.el).onclick = safe(async () => {
      await api('/api/play-packages' + (p ? '/' + p.id : ''), p ? 'PUT' : 'POST', { name: val(m.el, 'name'), kind: val(m.el, 'kind'), minutes: val(m.el, 'minutes'), price: val(m.el, 'price'), active: !p || checked(m.el, 'on') });
      m.close(); toast(tr('Saved')); await done();
    });
    if (p) $('#pe-del', m.el).onclick = safe(async () => { await api('/api/play-packages/' + p.id, 'DELETE'); m.close(); await done(); });
  }

  // Settings → Rooms & time: what the hour costs is per room; here is how the time is counted
  const page = () => `<div class="set-page" data-spage="rooms" hidden><div class="set-grid"><section class="card"><h3>${t('Rooms and packages', 'الأوض والباقات')}</h3><p class="muted">${t('Each room’s kind and price per hour, and fixed-price packages.', 'نوع كل أوضة وسعر الساعة، والباقات بسعر ثابت.')}</p>
      <div class="row wrap"><button class="btn" id="sr-rooms">🎮 ${t('Set up rooms', 'إعداد الأوض')}</button><button class="btn" id="sr-packs">${t('Packages', 'الباقات')}</button></div></section>
    <section class="card"><h3>${t('How the time is charged', 'حساب الوقت')}</h3>${[['play_round_to', t('Round up to', 'تقريب لأعلى لـ') + ` (${esc(currency())})`], ['play_min_minutes', t('Least time charged (minutes)', 'أقل وقت يتحسب (دقايق)')], ['play_grace_minutes', t('Free minutes at the start', 'دقايق مجانية في الأول')]]
      .map(([k, l]) => `<div class="row spread field"><label for="${k}" style="margin:0">${l}</label><input id="${k}" data-play="${k}" type="number" min="0" step="any" value="${esc(state.settings[k] ?? '0')}" style="width:90px"></div>`).join('')}
      <small class="muted">${t('Free minutes: a game shorter than this costs nothing.', 'الدقايق المجانية: اللعب الأقصر من كده ببلاش.')}</small></section>
    <section class="card"><h3>${t('Alerts and bookings', 'التنبيه والحجز')}</h3><label class="check field"><input type="checkbox" data-play="play_sound" ${state.settings.play_sound !== '0' ? 'checked' : ''}> ${t('A sound when a room’s time is up', 'صوت لما وقت الأوضة يخلص')}</label>
      <label class="check"><input type="checkbox" data-play="online_booking" ${state.settings.online_booking !== '0' ? 'checked' : ''} ${planOk('max') ? '' : 'disabled'}> ${t('Customers can ask for a room from the online menu', 'العملاء يطلبوا أوضة من القائمة الإلكترونية')}${planOk('max') ? '' : ' 🔒 Max'}</label></section></div></div>`;
  function bindPage(el, save) {
    $('#sr-rooms', el).onclick = () => open('rooms');
    $('#sr-packs', el).onclick = () => open('packs');
    for (const box of $$('[data-play]', el)) box.onchange = safe(async () => {
      try { await save({ [box.dataset.play]: box.type === 'checkbox' ? (box.checked ? '1' : '0') : box.value || '0' }); toast(tr('Saved')); }
      finally { if (box.type === 'number') box.value = state.settings[box.dataset.play]; }
    });
  }
  return { open, page, bindPage };
})();
tablesSetupModal = () => roomSetup.open(); // every "set up tables" button of the till opens the rooms
