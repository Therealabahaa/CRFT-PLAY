'use strict';

/* 📅 Reservations: the coming week, and the rooms customers asked for from their phones. */
views.reservations = {
  get title() { return loungeUI.t('Reservations', 'الحجوزات'); },
  icon: '📅',
  roles: ['cashier', 'waiter'],
  hidden: () => !tablesOn(),
  day: null,
  async render(el) {
    const { t } = loungeUI;
    this.day = new Date().setHours(0, 0, 0, 0);
    el.innerHTML = `<div class="page-head"><h2>${t('Reservations', 'الحجوزات')}</h2><button class="btn primary" id="rv-new">＋ ${t('New reservation', 'حجز جديد')}</button></div>
      <div id="rv-asks"></div><div class="row wrap" style="margin-bottom:12px"><div class="chips" id="rv-days"></div><input type="date" id="rv-date" style="width:160px" aria-label="${t('Day', 'اليوم')}"></div><div id="rv-list"></div>`;
    $('#rv-new', el).onclick = safe(() => this.edit());
    $('#rv-days', el).onclick = safe(e => { const c = e.target.closest('[data-d]'); if (c) { this.day = +c.dataset.d; return this.refresh(); } });
    $('#rv-date', el).onchange = safe(e => { const [y, m, d] = e.target.value.split('-').map(Number); if (y) { this.day = new Date(y, m - 1, d).getTime(); return this.refresh(); } });
    el.addEventListener('click', safe(async e => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const id = +b.dataset.id, act = b.dataset.act, r = this.list?.reservations.find(x => x.id === id);
      if (act === 'edit') return this.edit(r);
      if (act === 'start') return loungeUI.startModal({ ...loungeUI.byId(r.table_id), reservation: { ...r, start_at: Math.min(r.start_at, loungeUI.now()) } });
      if (act === 'accept' || act === 'reject') {
        await api('/api/booking-requests/' + id, 'POST', { decision: act === 'accept' ? 'accepted' : 'rejected' });
        toast(act === 'accept' ? t('Booked ✔ The customer sees it on their phone.', 'اتحجز ✔ العميل هيشوفها على موبايله.') : t('Declined', 'اترفض'));
      } else await api(`/api/reservations/${id}/status`, 'POST', { status: act });
      await loungeUI.watch(); await this.refresh();
    }));
    await this.refresh();
  },
  async refresh(type) {
    if (!$('#rv-list') || (type && type !== 'tables')) return;
    const { t, time, icon, short } = loungeUI, lang = document.documentElement.lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', DAY = 86400000;
    const next = new Date(this.day); next.setDate(next.getDate() + 1);
    const list = (this.list = await api(`/api/reservations?from=${this.day}&to=${next.getTime()}`)), today = new Date().setHours(0, 0, 0, 0);
    if (!$('#rv-list')) return;
    const days = [...Array(7)].map((_, i) => { const d = new Date(today); d.setDate(d.getDate() + i); return d.getTime(); });
    $('#rv-days').innerHTML = days.map((d, i) => `<div class="chip ${d === this.day ? 'on' : ''}" data-d="${d}">${i === 0 ? t('Today', 'النهارده') : i === 1 ? t('Tomorrow', 'بكرة') : new Date(d).toLocaleDateString(lang, { weekday: 'short', day: 'numeric' })}</div>`).join('');
    $('#rv-date').value = new Date(this.day).toLocaleDateString('sv');
    $('#rv-asks').innerHTML = list.requests.length ? `<div class="card lg-asks"><h3>${t('Asked for from the phone', 'طلبات من الموبايل')}</h3>${list.requests.map(b => `<div class="row spread wrap"><span><b>${esc(b.name)}</b> · <span dir="ltr">${esc(b.phone)}</span><br><small class="muted">${esc(b.room)} · ${new Date(b.start_at).toLocaleDateString(lang, { weekday: 'short', day: 'numeric', month: 'short' })} ${time(b.start_at)}–${time(b.end_at)}${b.notes ? ' · ' + esc(b.notes) : ''}</small></span>
      <span class="row"><button class="btn small danger" data-act="reject" data-id="${b.id}">${t('Decline', 'رفض')}</button><button class="btn small primary" data-act="accept" data-id="${b.id}">${t('Confirm', 'تأكيد')}</button></span></div>`).join('')}</div>` : '';
    const STATUS = { booked: ['Booked', 'محجوز', 'new'], arrived: ['Arrived', 'وصل', 'okk'], cancelled: ['Cancelled', 'ملغي', 'cancelled'], no_show: ['Did not come', 'مجاش', 'cancelled'] };
    $('#rv-list').innerHTML = list.reservations.length ? `<div class="card tbl-wrap" style="padding:4px 8px"><table><thead><tr><th>${t('Time', 'الوقت')}</th><th>${t('Room', 'الأوضة')}</th><th>${t('Customer', 'العميل')}</th><th></th><th></th></tr></thead><tbody>${list.reservations.map(r => `<tr>
        <td class="nowrap"><b>${time(r.start_at)}</b> – ${time(r.end_at)}<br><small class="muted">${short((r.end_at - r.start_at) / 60000)}</small></td><td>${icon(r.kind)} ${esc(r.room)}</td><td>${esc(r.customer_name)}${r.phone ? `<br><small class="muted" dir="ltr">${esc(r.phone)}</small>` : ''}${r.notes ? `<br><small class="muted">${esc(r.notes)}</small>` : ''}</td>
        <td><span class="pill ${STATUS[r.status][2]}">${t(...STATUS[r.status])}</span></td><td class="right nowrap">${r.status === 'booked' ? `${loungeUI.byId(r.table_id) && loungeUI.status(loungeUI.byId(r.table_id)) === 'free' && Math.abs(r.start_at - loungeUI.now()) < 6 * 3600000 ? `<button class="btn small primary" data-act="start" data-id="${r.id}">▶ ${t('Arrived', 'وصل')}</button> ` : ''}<button class="btn small" data-act="edit" data-id="${r.id}">${tr('Edit')}</button> <button class="btn small" data-act="no_show" data-id="${r.id}">${t('Did not come', 'مجاش')}</button> <button class="btn small danger" data-act="cancelled" data-id="${r.id}">${tr('Cancel')}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="card empty">${t('No reservations on this day', 'مفيش حجوزات في اليوم ده')}</div>`;
  },
  async edit(r) {
    const { t, icon, short } = loungeUI, rooms = this.list?.rooms || [];
    if (!rooms.length) throw new Error(t('Add your rooms first', 'ضيف الأوض الأول'));
    const start = new Date(r ? r.start_at : Math.max(this.day, Math.ceil(Date.now() / 1800000) * 1800000)), length = r ? (r.end_at - r.start_at) / 60000 : 60;
    const LENGTHS = [...new Set([30, 60, 90, 120, 180, 240, 300, 360, 480, length])].sort((a, b) => a - b);
    const m = modal({
      title: r ? t('Change the reservation', 'تعديل الحجز') : t('New reservation', 'حجز جديد'),
      body: `<div class="grid2"><div class="field"><label>${t('Customer’s name', 'اسم العميل')}</label><input name="who" maxlength="60" value="${esc(r?.customer_name || '')}"></div><div class="field"><label>${t('Mobile', 'الموبايل')}</label><input name="phone" maxlength="30" inputmode="tel" value="${esc(r?.phone || '')}"></div>
        <div class="field"><label>${t('Room', 'الأوضة')}</label><select name="room">${rooms.map(x => `<option value="${x.id}" ${x.id === r?.table_id ? 'selected' : ''}>${icon(x.kind)} ${esc(x.name)}</option>`).join('')}</select></div><div class="field"><label>${t('How long', 'المدة')}</label><select name="len">${LENGTHS.map(n => `<option value="${n}" ${n === length ? 'selected' : ''}>${short(n)}</option>`).join('')}</select></div>
        <div class="field"><label>${t('Day', 'اليوم')}</label><input name="day" type="date" value="${start.toLocaleDateString('sv')}"></div><div class="field"><label>${t('Time', 'الوقت')}</label><input name="time" type="time" value="${start.toTimeString().slice(0, 5)}"></div></div>
        <div class="field"><label>${t('Note (optional)', 'ملاحظة (اختياري)')}</label><input name="notes" maxlength="200" value="${esc(r?.notes || '')}"></div>`,
      footer: `<button class="btn" data-close>${tr('Cancel')}</button><button class="btn primary" id="rv-ok">${tr('Save')}</button>`,
    });
    $('#rv-ok', m.el).onclick = safe(async () => {
      const at = new Date(val(m.el, 'day') + 'T' + val(m.el, 'time')).getTime();
      if (!at) throw new Error(t('Choose the day and time', 'اختار اليوم والوقت'));
      await api('/api/reservations' + (r ? '/' + r.id : ''), r ? 'PUT' : 'POST', { table_id: +val(m.el, 'room'), customer_name: val(m.el, 'who'), phone: val(m.el, 'phone'), start_at: at, end_at: at + val(m.el, 'len') * 60000, notes: val(m.el, 'notes') });
      m.close(); toast(tr('Saved'));
      this.day = new Date(at).setHours(0, 0, 0, 0);
      await this.refresh();
    });
  },
};
