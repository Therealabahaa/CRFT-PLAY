'use strict';

// Coordinate report filters, requests, guarded refresh and download actions.
views.reports = {
  title: tr('Reports'),
  icon: '📈',
  roles: [],
  perm: 'reports',
  async render(el) {
    if (rep.day !== today()) {
      rep.day = today();
      if (rep.preset !== 'custom') [rep.from, rep.to] = presetRange(rep.preset);
    } // a new day: Today / Last 7 days move with the calendar
    const t = say;
    const sections = [
      ['overview', t('Summary', 'الملخص')],
      ['rooms', t('Rooms & time', 'الأوض والوقت')],
      ['products', t('Drinks & snacks', 'المشروبات والسناكس')],
      ['customers', t('Customers', 'العملاء')],
      ['payments', t('Money', 'الفلوس')],
      ['profit', t('Profit & costs', 'الربح والتكاليف')],
      ['staff', t('Staff', 'الموظفون')],
    ];
    rep.section = this.openSection || 'overview';
    this.openSection = null;
    rep.method = '';
    rep.search = '';
    rep.all = false;
    rep.trend = 'main';
    el.className = 'rp report-hub';
    el.innerHTML = `<div class="page-head"><h2>${tr('Reports')}</h2>
      <div class="row wrap rp-actions">
        <button class="btn" id="report-check">${t('Profit check', 'مراجعة الربح')}</button>
        <details id="rp-export"><summary class="btn primary">${t('Export', 'تصدير')} <span aria-hidden="true">⌄</span></summary>
          <div class="card"><strong id="rp-export-label"></strong>
          <button class="btn" id="rp-print">${t('Print or save PDF', 'طباعة أو حفظ PDF')}</button>
          <small id="rp-share-note" class="muted">${t('The full PDF also goes to Telegram if connected.', 'يُرسل التقرير الكامل أيضًا إلى تيليجرام عند ربطه.')}</small>
          <button class="btn" id="rp-csv">${t('Download Excel', 'تنزيل Excel')}</button></div>
        </details>
      </div></div>
      <nav class="rp-sections" aria-label="${t('Report sections', 'أقسام التقارير')}">${sections.map(([id, label]) => `<button data-section="${id}" aria-controls="rep-body">${label}</button>`).join('')}</nav>
      <div class="rp-filters"><div class="seg" id="rp-presets">${REP_PRESETS.map(([k, l]) => `<button data-p="${k}">${l}</button>`).join('')}</div>
        <select id="rp-compact-period" aria-label="${t('Period', 'الفترة')}">${REP_PRESETS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
        <span class="row wrap" id="rp-custom"><input type="date" id="rp-from" aria-label="${t('Start date', 'من تاريخ')}"><span>–</span><input type="date" id="rp-to" aria-label="${t('End date', 'إلى تاريخ')}"></span>
        <select aria-label="${tr('Payment method')}" id="rp-method">${salesMethodOptions('')}</select></div>
      <div class="rp-sub" id="rp-sub"></div><div id="rep-body" role="region" aria-label="${t('Report results', 'نتائج التقرير')}"></div>`;
    bindTips(el);
    const check = $('#report-check', el);
    check.onclick = safe(() => ownerTools.check(rep.from, rep.to));
    const exports = $('#rp-export', el);
    const dismiss = (e) => {
      if (!exports.contains(e.target)) exports.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    this.stop = () => {
      document.removeEventListener('pointerdown', dismiss);
      $('#rp-tip')?.classList.add('hidden');
      this.request = null;
    };
    exports.onkeydown = (e) => {
      if (e.key === 'Escape') {
        exports.open = false;
        $('summary', exports).focus();
      }
    };
    exports.onclick = (e) => {
      if (e.target.closest('button')) exports.open = false;
    };
    const method = $('#rp-method', el),
      compact = $('#rp-compact-period', el);
    const mark = () => {
      for (const b of $$('.rp-sections button', el))
        b.setAttribute('aria-pressed', String(b.dataset.section === rep.section));
      for (const b of $$('#rp-presets button', el)) {
        b.classList.toggle('on', b.dataset.p === rep.preset);
        b.setAttribute('aria-pressed', String(b.dataset.p === rep.preset));
      }
      compact.value = rep.preset;
      $('#rp-custom', el).hidden = rep.preset !== 'custom';
      $('#rp-from', el).value = rep.from;
      $('#rp-to', el).value = rep.to;
      method.hidden = rep.section !== 'payments';
      const all = rep.section === 'branches';
      check.hidden = !!rep.method || all;
      exports.hidden = all;
      $('#rp-share-note', el).hidden = !!rep.method || !planOk('max');
      $('#rp-export-label', el).textContent = rep.method
        ? salesMethodName(rep.method)
        : t('Full report', 'التقرير الكامل');
    };
    $('.rp-sections', el).onclick = (e) => {
      const section = e.target.closest('[data-section]')?.dataset.section;
      if (!section || section === rep.section) return;
      if (section === 'branches' || rep.section === 'branches') rep.data = null; // those numbers come from crft.live
      rep.section = section;
      const reload = !!rep.method || !rep.data || $('#rep-body', el).getAttribute('aria-busy') === 'true';
      method.value = rep.method = '';
      mark();
      if (reload) return this.refresh();
      drawReport();
    };
    const setPeriod = (preset) => {
      rep.preset = preset;
      if (preset !== 'custom') [rep.from, rep.to] = presetRange(preset);
      mark();
      this.refresh();
    };
    $('#rp-presets', el).onclick = (e) => {
      const b = e.target.closest('button');
      if (b) setPeriod(b.dataset.p);
    };
    compact.onchange = () => setPeriod(compact.value);
    for (const key of ['from', 'to']) {
      $('#rp-' + key, el).onchange = (e) => {
        if (!e.target.value || !e.target.validity.valid) return mark();
        rep[key] = e.target.value;
        if (rep.from > rep.to) rep.from = rep.to = e.target.value;
        mark();
        this.refresh();
      };
    }
    method.onchange = safe(() => {
      rep.method = method.value;
      mark();
      return this.refresh();
    });
    $('#rp-csv').onclick = safe(async () => {
      if (rep.method) {
        const x = methodSheet(rep.data);
        return downloadExcel(
          'sales-' + x.title.replace(/[^\p{L}\p{N} -]/gu, '_') + '-' + rep.from + '-' + rep.to,
          x.headers,
          x.rows
        );
      }
      const snapshot = rep.data;
      const x = await api(`/api/reports/export?from=${rep.from}&to=${rep.to}&format=json&details=1`);
      downloadBlob(
        xlsxBlob(x.headers, x.rows, SalesBreakdown.sheets(x.overview, x.lines)),
        `crft-play-report-${snapshot.from}_${snapshot.to}.xlsx`
      );
    });
    $('#rp-print').onclick = safe(() =>
      rep.method ? printA4(methodReport(rep.data, true), 'sales-report') : printReport()
    );
    const branches = () => {
      const b = document.createElement('button');
      b.dataset.section = 'branches';
      b.setAttribute('aria-controls', 'rep-body');
      b.textContent = t('All branches', 'كل الفروع');
      $('.rp-sections', el).append(b);
      mark();
    };
    if (rep.section === 'branches') branches();
    else Branches.many().then((yes) => yes && el.isConnected && branches());
    mark();
    await this.refresh();
  },
  // reloading keeps the layout: the previous numbers stay (dimmed) until the new ones arrive
  async refresh() {
    const body = $('#rep-body');
    if (!body) return;
    body.style.opacity = '.5';
    body.setAttribute('aria-busy', 'true');
    body.inert = true;
    const request = (this.request = {});
    $('#rp-csv').disabled = $('#rp-print').disabled = true;
    try {
      const path = rep.method ? 'payments' : 'overview';
      const all = rep.section === 'branches';
      const data = await (all
        ? Branches.load()
        : api(
            '/api/reports/' +
              path +
              '?from=' +
              rep.from +
              '&to=' +
              rep.to +
              '&method=' +
              encodeURIComponent(rep.method)
          ));
      if (!body.isConnected || request !== this.request) return;
      if (all) {
        $('#rp-sub').textContent = '';
        return Branches.draw(data, body);
      }
      rep.data = data;
      if (rep.method) {
        $('#rp-sub').innerHTML = '';
        body.innerHTML = methodReport(data);
        $('.tbl-wrap', body).tabIndex = 0;
      } else drawReport();
      $('#rp-csv').disabled = $('#rp-print').disabled = false;
    } catch (e) {
      if (request !== this.request || !body.isConnected) return;
      rep.data = null;
      $('#rp-sub').textContent = '';
      body.innerHTML = `<div class="card" role="alert">${esc(e.message)} <button class="btn" id="rp-retry">${tr('Refresh')}</button></div>`;
      $('#rp-retry', body).onclick = () => this.refresh();
    } finally {
      if (request === this.request) {
        body.style.opacity = '';
        body.inert = false;
        body.setAttribute('aria-busy', 'false');
      }
    }
  },
};
