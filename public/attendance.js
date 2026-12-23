'use strict';

// Coordinate attendance loading, filtering and edits.
views.attendance = {
  title: tr('Attendance'),
  icon: '📋',
  roles: [],
  perm: 'attendance',
  async render(el) {
    this.filter = '';
    this.person = '';
    this.summary = false;
    this.history = false;
    attUI.preset = 'today';
    el.innerHTML = `<section class="at-panel">
      <div class="page-head">
        <div class="row wrap">
          <button class="btn primary" id="at-clock">${tr('Clock in / out')}</button>
          <button class="btn" id="at-add" disabled>＋ ${tr('Add a missed shift')}</button>
          <button class="btn" id="at-rules" hidden>${tr('Clock-in rules')}</button>
        </div>
        <button class="btn" id="at-history">${tr('Attendance history')}</button>
      </div>
      <div id="at-tools" class="card hidden">
        <div class="row wrap">
          <select id="at-pre" aria-label="${tr('Date range')}">${[...ATT_PRESETS, ['', tr('Custom dates')]].map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
          <select id="at-person" aria-label="${tr('Employee')}"></select>
          <select id="at-filter" aria-label="${tr('Status')}">
            <option value="">${tr('All shifts')}</option><option value="open">${tr('Working now')}</option>
            <option value="late">${tr('Late arrivals')}</option><option value="review">${tr('Needs review')}</option>
          </select>
          <button class="btn" id="at-mode">${attHeading()}</button>
        </div>
        <div id="at-custom" class="row wrap hidden"><label>${tr('From')} <input type="date" id="at-from"></label><label>${tr('To')} <input type="date" id="at-to"></label></div>
      </div>
      <div id="at-body"><div class="empty">${tr('Loading…')}</div></div></section>`;
    $('#at-clock').onclick = () => go('clock');
    $('#at-add').onclick = () => this.entryModal();
    $('#at-rules').onclick = () => clockRulesModal(this.data.staff, () => this.refresh(), this.person);
    $('#at-history').onclick = safe(async () => {
      this.history = !this.history;
      this.summary = false;
      this.person = '';
      this.filter = '';
      attUI.preset = this.history ? 'week' : 'today';
      await this.refresh();
    });
    $('#at-mode').onclick = () => {
      this.summary = !this.summary;
      this.draw();
    };
    $('#at-filter').onchange = (e) => {
      this.filter = e.target.value;
      this.draw();
    };
    $('#at-person').onchange = (e) => {
      this.person = e.target.value;
      this.draw();
    };
    $('#at-pre').onchange = safe(async (e) => {
      attUI.preset = e.target.value;
      await this.refresh();
    });
    for (const key of ['from', 'to'])
      $('#at-' + key).onchange = safe(async (e) => {
        if (!e.target.value) {
          e.target.value = attUI[key];
          return;
        }
        attUI[key] = e.target.value;
        if (attUI.from > attUI.to) attUI[key === 'from' ? 'to' : 'from'] = attUI[key];
        this.filter = '';
        await this.refresh();
      });
    $('#at-body').onclick = safe(async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const { out, e: edit, missed, person } = b.dataset;
      if (missed) return this.entryModal(null, missed);
      if (out) {
        const h = this.data.rows.find((a) => a.id == out);
        if (await confirmBox(ui`Clock ${h.name} out now?`, tr('Clock out'))) {
          await api('/api/attendance/' + h.id + '/out', 'POST');
          toast(ui`${h.name} clocked out`);
          await this.refresh();
        }
      } else if (edit) this.entryModal(this.data.rows.find((a) => a.id == edit));
      else if (b.id === 'at-taps') {
        const taps = this.visible.filter(attZeroTap);
        if (
          !(await confirmBox(
            ui`Remove ${taps.length} quick tap${taps.length === 1 ? '' : 's'}? They count 0 hours.`,
            tr('Remove')
          ))
        )
          return;
        for (const a of taps) await api('/api/attendance/' + a.id, 'DELETE');
        await this.refresh();
      } else if (person) {
        this.person = person;
        $('#at-person').value = person;
        this.summary = false;
        this.draw();
      }
    });
    await this.refresh();
    if (!el.isConnected) return;
    this.timer = setInterval(() => {
      if (el.isConnected) this.refresh().catch(() => {});
      else this.stop();
    }, 60000);
  },
  stop() {
    clearInterval(this.timer);
    this.request = null;
  },
  async refresh(type) {
    const box = $('#at-body');
    if (!box || (type && type !== 'attendance' && type !== 'settings')) return;
    if (attUI.preset) [attUI.from, attUI.to] = attRange(attUI.preset);
    const request = (this.request = {});
    const d = await api('/api/attendance?from=' + attUI.from + '&to=' + attUI.to);
    if (!box.isConnected || request !== this.request) return;
    this.data = d;
    $('#at-custom').classList.toggle('hidden', !!attUI.preset);
    $('#at-from').value = d.from;
    $('#at-to').value = d.to;
    $('#at-pre').value = attUI.preset;
    $('#at-rules').hidden = !d.can_set_clock;
    $('#at-add').disabled = false;
    const people = new Map(d.staff.map((p) => [p.id, p.name]));
    d.rows.forEach((a) => people.set(a.user_id, a.name));
    if (!people.has(Number(this.person))) this.person = '';
    const select = $('#at-person');
    const options =
      '<option value="">' +
      tr('All employees') +
      '</option>' +
      [...people].map(([id, name]) => `<option value="${id}">${esc(name)}</option>`).join('');
    if (this.options !== options || !select.options.length) select.innerHTML = this.options = options;
    select.value = this.person;
    this.draw();
  },
  draw() {
    // History uses the start date like payroll. Today's live view also shows overnight staff.
    const rows = this.data.rows.filter(
      (a) =>
        (!this.person || a.user_id == this.person) &&
        (!this.history || (a.start_date || attDay(a.clock_in)) >= this.data.from)
    );
    $('#at-tools').classList.toggle('hidden', !this.history);
    $('#at-history').textContent = this.history ? tr('Back to today') : tr('Attendance history');
    $('#at-mode').textContent = this.summary ? tr('Show shifts') : attHeading();
    $('#at-filter').value = this.filter;
    const list = (this.visible = rows.filter(
      (a) =>
        !this.filter ||
        (this.filter === 'open' ? a.open : this.filter === 'late' ? a.late_minutes : attReview(a))
    ));
    const taps = list.filter(attZeroTap);
    const box = $('#at-body'),
      focus = box.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focus
      ?.getAttributeNames()
      .find((key) => ['id', 'data-e', 'data-out', 'data-person', 'data-missed'].includes(key));
    const heading = this.history ? (this.summary ? attHeading() : tr('Attendance history')) : attRangeLabel();
    const people = attPeople(list);
    const total = this.history && list.length ? workHeading() + ' · ' + workTotal(people, attHrs) : '';
    box.innerHTML = `<div class="card tbl-wrap">
      <div class="row wrap spread at-caption"><h3>${esc(heading)}</h3><span class="muted">${total}</span></div>
      ${
        this.history && !list.length
          ? `<div class="empty">${this.filter ? tr('No shifts match this filter.') : tr('No shifts recorded for these dates.')}</div>`
          : this.summary
            ? attSummary(people)
            : attShifts(list, this.data.staff, this.history)
      }
      ${taps.length && !this.summary ? `<button class="btn small" id="at-taps">${tr('Remove zero-minute taps')} (${taps.length})</button>` : ''}
    </div>`;
    if (focusKey)
      $$('button', box)
        .find((b) => b.getAttribute(focusKey) === focus.getAttribute(focusKey))
        ?.focus({ preventScroll: true });
  },
  // fix an entry (a forgotten clock-out, a wrong time) or add a day someone forgot to clock
  entryModal(a, selected = this.person) {
    const d = this.data || { staff: [] },
      [inD, inT] = attLocal(a?.clock_in),
      [outD, outT] = attLocal(a?.clock_out);
    const defaultDate = attUI.from === attUI.to ? attUI.from : attUI.to > today() ? today() : attUI.to;
    const m = modal({
      title: a ? tr('Edit times') + ' · ' + a.name : tr('Add a missed shift'),
      body: ui`
      ${a ? '' : ui`<div class="field"><label>Who</label><select name="who">${d.staff.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>`}
      <div class="grid2"><div class="field"><label>Arrived — day</label><input type="date" name="ind" value="${inD || defaultDate}"></div><div class="field"><label>Arrived — time</label><input type="time" name="int" value="${inT || '09:00'}"></div></div>
      <div class="grid2"><div class="field"><label>Left — day</label><input type="date" name="outd" value="${outD || inD || defaultDate}"></div><div class="field"><label>Left — time <small class="muted">(empty = still here)</small></label><input type="time" name="outt" value="${outT}"></div></div>
      <div class="field"><label>Note <span class="muted">(optional)</span></label><input name="note" maxlength="200" value="${esc(a?.note === 'Added by hand' ? '' : a?.note || '')}" placeholder="e.g. forgot to clock out"></div>`,
      footer: ui`${a ? ui('<button class="btn danger" id="at-del">Delete</button><span class="grow"></span>') : ''}<button class="btn" data-close>Cancel</button><button class="btn primary" id="at-save">Save</button>`,
    });
    if (!a && d.staff.some((s) => s.id == selected)) $('[name=who]', m.el).value = selected;
    const inDate = $('[name=ind]', m.el),
      outDate = $('[name=outd]', m.el);
    let previous = inDate.value;
    inDate.onchange = () => {
      if (!outDate.value || outDate.value === previous) outDate.value = inDate.value;
      previous = inDate.value;
    };
    $('#at-save', m.el).onclick = safe(async () => {
      if (val(m.el, 'outt') && !outDate.value) {
        outDate.focus();
        throw new Error(tr('Enter a date and time'));
      }
      const body = {
        clock_in: attToUtc(val(m.el, 'ind'), val(m.el, 'int')),
        clock_out: val(m.el, 'outt') ? attToUtc(val(m.el, 'outd'), val(m.el, 'outt')) : '',
        note: val(m.el, 'note'),
      };
      if (!body.clock_in) throw new Error(tr('Enter when they arrived'));
      // Keep seconds for unchanged times so editing a note cannot alter a payslip.
      if (a && inD === inDate.value && inT === val(m.el, 'int')) body.clock_in = a.clock_in;
      if (a?.clock_out && outD === outDate.value && outT === val(m.el, 'outt')) body.clock_out = a.clock_out;
      if (a) await api(`/api/attendance/${a.id}`, 'PUT', body);
      else await api('/api/attendance', 'POST', { ...body, user_id: Number(val(m.el, 'who')) });
      m.close();
      toast(tr('Saved ✔'));
      this.refresh();
    });
    if (a)
      $('#at-del', m.el).onclick = safe(async () => {
        if (!(await confirmDelete(tr('this entry')))) return;
        await api(`/api/attendance/${a.id}`, 'DELETE');
        m.close();
        toast(tr('Deleted'));
        this.refresh();
      });
  },
};
