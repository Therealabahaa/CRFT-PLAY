'use strict';

// ☁️🖥 The lounge's copy running on crft's server (twin.js on the server side): opened from crft.live/owner, with the lounge PC on or off.
// Selling happens at the lounge, so its screens are not here; a bar on top says how fresh the data is and what happened to each change.
const Twin = (() => {
  const t = (en, ar) => loungeUI.t(en, ar);
  const HIDDEN = new Set(['clock', 'shift', 'pos', 'tables', 'board']);
  const PAGES = new Set(['data', 'devices', 'consoles', 'cloud']); // Settings pages about the lounge PC itself
  let last = { recent: [] },
    told = null,
    timer = null;
  const hides = (view) => state.twin && HIDDEN.has(view);
  const first = () =>
    ['dashboard', ...NAV_ORDER].find((k) => views[k] && canView(views[k]) && !HIDDEN.has(k) && !views[k].hidden?.()) ||
    'settings';

  function changes() {
    const ar = state.settings.language === 'ar';
    modal({
      title: t('Changes made from here', 'التغييرات اللي اتعملت من هنا'),
      body: `<p class="muted" style="margin-top:0">${t(
        'Each change goes to the lounge PC. If the same thing was changed there meanwhile, yours is refused and nothing is overwritten. Make it again here on the latest data.',
        'كل تغيير بيروح لجهاز المحل. لو نفس الحاجة اتغيرت هناك في الوقت ده، تغييرك بيترفض ومفيش حاجة بتتمسح. اعمله تاني هنا على آخر بيانات.'
      )}</p>${
        last.recent.length
          ? `<div class="tbl-wrap"><table><tbody>${last.recent
              .map(
                (r) =>
                  `<tr><td>${esc(ar ? r.label_ar : r.label_en)}<br><small class="muted">${esc(fmtDT(r.created_at))} · ${esc(r.user_name || '')}</small></td><td>${
                    r.state !== 'done'
                      ? t('Waiting for the lounge PC', 'مستني جهاز المحل')
                      : r.result?.ok
                        ? t('Done', 'اتنفّذ')
                        : `<span style="color:var(--bad)">${esc((ar ? r.result?.message_ar : r.result?.message_en) || '')}</span>`
                  }</td></tr>`
              )
              .join('')}</tbody></table></div>`
          : `<div class="empty">${t('No changes yet', 'مفيش تغييرات لسه')}</div>`
      }`,
      footer: `<button class="btn primary" data-close>${t('Close', 'إغلاق')}</button>`,
    });
  }

  async function bar() {
    if (!state.twin) return;
    let el = $('#twin-bar');
    if (!el) {
      el = document.createElement('div');
      el.id = 'twin-bar';
      el.setAttribute('role', 'status');
      document.body.prepend(el);
      el.onclick = (e) => e.target.closest('button') && changes();
    }
    clearTimeout(timer);
    timer = setTimeout(bar, 30000);
    let s;
    try {
      const r = await fetch('/host/api/status', { cache: 'no-store' });
      if (!r.ok) return;
      s = await r.json();
    } catch {
      return; // no answer: what the bar said before stays
    }
    last = s;
    const on = s.pc_seen_at && s.now - s.pc_seen_at < 5 * 60000,
      ago = (at) => CloudPage.ago(Date.now() - (s.now - at));
    el.className = on ? 'on' : '';
    el.innerHTML = `<b>${t('Cloud copy', 'النسخة السحابية')}</b> · ${s.copy_at ? t(`data from ${ago(s.copy_at)}`, `بيانات ${ago(s.copy_at)}`) : ''} · ${
      on
        ? t(
            'the lounge PC is on, changes reach it in about 2 minutes',
            'جهاز المحل شغال، التغييرات بتوصله في حوالي دقيقتين'
          )
        : t('the lounge PC is off, changes wait for it', 'جهاز المحل مقفول، التغييرات مستنياه')
    }${s.waiting ? ` · <b>${t(`${s.waiting} waiting`, `${s.waiting} مستني`)}</b>` : ''} <button type="button">${t('Changes', 'التغييرات')}</button>`;
    const answered = s.recent.filter((r) => r.state === 'done');
    if (!told) told = new Set(answered.map((r) => r.id)); // answered before this page opened: not news
    for (const r of answered) {
      if (told.has(r.id)) continue;
      told.add(r.id);
      if (!r.result?.ok)
        toast(
          (state.settings.language === 'ar' ? r.result?.message_ar : r.result?.message_en) || '',
          'err',
          12000
        );
    }
    document.body.classList.add('twin');
    document.body.style.setProperty('--twin-bar', el.offsetHeight + 'px');
  }
  return { hides, first, bar, hidesPage: (key) => state.twin && PAGES.has(key) };
})();
