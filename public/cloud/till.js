'use strict';

// ☁️ A lounge that runs from crft's server ("Always on"): the bar on top when something is off, what the owner should look at after the lounge sold with
// no internet, and the two cards in Settings → Cloud & branches (switching it on, and the tablets that sell with a link).
const Till = (() => {
  const t = (en, ar) => loungeUI.t(en, ar);
  let told = false;

  function bar() {
    const s = state.till || {},
      say = s.joining
        ? t(
            'Connecting to your lounge on crft’s server… It needs the internet',
            'بنوصل للمحل بتاعك على سيرفر crft… محتاج إنترنت'
          )
        : s.problem
          ? esc(s.problem)
          : s.main && s.pc && !s.pc_on
            ? state.settings?.ps_control === '1'
              ? t(
                  'The lounge PC is off or has no internet. Rooms and selling work, but nothing prints and PlayStations don’t switch by themselves',
                  'جهاز المحل مقفول أو من غير نت. الأوض والبيع شغالين، بس مفيش طباعة والبلايستيشن مش بيفتح ويقفل لوحده'
                )
              : t(
                  'The lounge PC is off or has no internet. Rooms and selling work, but nothing prints at the lounge',
                  'جهاز المحل مقفول أو من غير نت. الأوض والبيع شغالين، بس مفيش طباعة في المحل'
                )
            : s.on && !s.main && !s.online
              ? t(
                  'No internet. Keep selling: it all goes up by itself when it is back',
                  'مفيش نت. كمّل بيع عادي: كل حاجة هتترفع لوحدها لما يرجع'
                )
              : '';
    let el = $('#till-bar');
    if (!say) {
      if (!el) return;
      el.remove();
      document.body.classList.remove('twin');
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.id = 'till-bar';
      el.setAttribute('role', 'status');
      document.body.prepend(el);
    }
    el.innerHTML = `<b>${say}</b>`;
    document.body.classList.add('twin');
    document.body.style.setProperty('--twin-bar', el.offsetHeight + 'px');
  }

  function notes(list) {
    if (!isOwner() || !list?.length || told) return;
    told = true;
    modal({
      title: t('Please check these', 'راجع الحاجات دي'),
      body: `<p class="muted" style="margin-top:0">${t(
        'The lounge worked with no internet while something was also done online.',
        'المحل اشتغل من غير نت وفي نفس الوقت اتعملت حاجات أونلاين.'
      )}</p><ul class="cx-do">${list.map((n) => `<li>${esc(n.text)}</li>`).join('')}</ul>`,
      footer: `<button class="btn primary" data-close>${t('I checked', 'راجعتها')}</button>`,
      onClose: safe(async () => {
        told = false;
        await api('/api/till-notes/seen', 'POST', {});
      }),
    });
  }

  // from /api/me: when the app opens, and whenever the server says something changed
  function take(me) {
    state.till = me.till;
    bar();
    notes(me.till_notes);
  }
  const refresh = async () => take(await api('/api/me'));

  // ---- Settings → Cloud & branches
  const GAINS = () => [
    t('Start rooms and sell from any tablet, no app', 'شغّل الأوض وبيع من أي تابلت بلينك، من غير برنامج'),
    t('Online menu and booking 24/7', 'المنيو والحجز الأونلاين شغالين 24 ساعة'),
    t('No internet? This PC goes on with the rooms', 'النت قطع؟ الجهاز ده بيكمّل بالأوض والبيع'),
  ];
  async function card(el, head, again) {
    if (!el.innerHTML) el.innerHTML = `<p class="muted" style="margin:0">${t('Loading…', 'لحظة…')}</p>`;
    const s = await api('/api/cloud/main');
    if (!el.isConnected) return;
    const noPc = !s.here && !s.pc,
      title = noPc
        ? t('No PC needed', 'من غير كمبيوتر')
        : t('Always on, even when this PC is off', 'شغال على طول، حتى والجهاز ده مقفول'),
      about = noPc
        ? t(
            'Your lounge runs from crft’s server. Tablets need the internet to sell.',
            'المحل بيشتغل من سيرفر crft. التابلت محتاج نت عشان يبيع.'
          )
        : t('Your lounge runs from crft’s server.', 'المحل بيشتغل من سيرفر crft.');
    const move = async (on, button) => {
      button.disabled = true;
      toast(
        on
          ? t('Moving the lounge… Do not close this', 'بننقل المحل… ماتقفلش البرنامج')
          : t('Bringing the lounge back…', 'بنرجّع المحل…')
      );
      try {
        await api('/api/cloud/main', 'POST', { on });
        toast(on ? t('Your lounge is always on ✔', 'المحل شغال على طول ✔') : t('Done', 'تم'));
        await refresh();
      } finally {
        await again();
      }
    };
    if (!s.on) {
      el.innerHTML =
        head('server', title, ['', t('Off', 'مقفول')], about) +
        `<div class="cx-need" style="margin-top:16px"><ul>${GAINS()
          .map((x) => `<li>${x}</li>`)
          .join('')}</ul><button class="btn primary" type="button" id="cl-main">${t(
          'Switch it on',
          'شغّلها'
        )}</button></div>
        <details class="cx-more"><summary>${t('Good to know', 'مهم تعرف')}</summary><ul class="cx-do" style="margin:0"><li>${t(
          'The lounge’s printers work through this PC. When it is off, nothing prints.',
          'طابعات المحل شغالة من الجهاز ده. لو مقفول مفيش طباعة.'
        )}</li>${
          state.settings.ps_control === '1'
            ? `<li>${t(
                'Only this PC can turn the PlayStations on and off. When it is off, the rooms’ clocks go on and you switch the PlayStations by hand.',
                'الجهاز ده بس اللي يقدر يفتح ويقفل البلايستيشن. لو مقفول، وقت الأوض شغال عادي وانت بتفتح وتقفل البلايستيشن بإيدك.'
              )}</li>`
            : ''
        }<li>${t(
          'The lounge’s data is then kept on crft’s server, and crft is able to open it.',
          'بيانات المحل بتبقى محفوظة على سيرفر crft، وcrft يقدر يفتحها.'
        )}</li></ul></details>`;
      $('#cl-main', el).onclick = safe((e) => move(true, e.target));
      return;
    }
    const st =
      s.here && !s.online ? ['wait', t('No internet now', 'مفيش نت دلوقتي')] : ['on', t('On', 'شغال')];
    el.innerHTML =
      head(
        'server',
        title,
        st,
        about,
        s.here
          ? `<input type="checkbox" role="switch" class="cx-switch" id="cl-main-off" checked aria-label="${esc(title)}">`
          : ''
      ) + '<div id="cl-tablets"></div>';
    if (s.here)
      $('#cl-main-off', el).onchange = safe(async (e) => {
        e.target.checked = true; // it stays on until the lounge is really back
        const yes = await confirmBox(
          t(
            'Run the lounge from this PC again? Tablets with a link stop working, and the online menu takes orders only while this PC is on.',
            'ترجّع المحل يشتغل من الجهاز ده؟ التابلتس اللي بلينك هتقف، والمنيو الأونلاين هياخد طلبات بس والجهاز شغال.'
          ),
          t('Run it from this PC', 'شغّله من الجهاز ده')
        );
        if (yes) await move(false, e.target);
      });
    await tablets($('#cl-tablets', el));
  }

  async function tablets(el) {
    let list;
    try {
      list = (await api('/api/tablets')).tablets;
    } catch (e) {
      el.innerHTML = `<div class="cx-note wait">${esc(e.message)}</div>`;
      return;
    }
    const again = () => el.isConnected && tablets(el),
      create = async (what) => show(await api('/api/tablets', 'POST', what), what, again);
    el.innerHTML = `<p class="cx-kind">${t('Linked devices', 'الأجهزة المتوصلة')}</p><div id="cl-devices"></div>
      <div class="cx-actions"><button class="btn primary" type="button" id="cl-tablet">${t('Link a device', 'وصّل جهاز')}</button></div>`;
    DeviceUI.list(
      $('#cl-devices', el),
      list.map((x) => ({
        ...x,
        self: x.this,
        about: [esc(x.device || ''), ...DeviceUI.used(x.created_at, x.last_at || x.created_at)],
      })),
      {
        create,
        change: (id, what) => api('/api/tablets/' + id, 'PUT', what),
        remove: (id) => api('/api/tablets/' + id, 'DELETE'),
      },
      again
    );
    $('#cl-tablet', el).onclick = () => DeviceUI.add(create);
  }
  function show(link, { replaces }, onClose) {
    const m = modal({
      title: t('Link a device', 'وصّل جهاز'),
      body: `<div class="row wrap" style="gap:18px;align-items:center"><img src="${esc(link.qr)}" width="200" height="200" alt="${t('QR code of the link', 'كود QR للينك')}" style="background:#fff;border-radius:10px;padding:6px">
        <ol class="cx-do grow" style="margin:0;min-width:200px"><li>${t('Scan this with the new device', 'امسح الكود بالجهاز الجديد')}</li>${replaces ? '' : `<li>${t('Give it a name', 'اكتب اسم للجهاز')}</li>`}<li>${t('Type this PIN on it', 'اكتب عليه الرقم السري ده')}</li></ol></div>
        <div id="cl-pin" dir="ltr" class="selectable" style="font-size:36px;font-weight:800;letter-spacing:8px;text-align:center;padding:10px;margin-top:16px;background:var(--bg);border-radius:10px">${esc(link.pin)}</div>
        <div class="row" style="margin-top:16px"><input class="grow" readonly dir="ltr" value="${esc(link.url)}" aria-label="${t('The link', 'اللينك')}"><button class="btn" type="button" id="cl-copy">${t('Copy the link', 'انسخ اللينك')}</button></div>
        <p class="muted" style="font-size:13px;margin:10px 0 0">${t(
          `For one device, for ${link.minutes} minutes. The link does nothing without the PIN.`,
          `لجهاز واحد، ولمدة ${link.minutes} دقيقة. اللينك مش بيفتح حاجة من غير الرقم السري.`
        )}${replaces ? ' ' + t('The old device works until the new one is linked.', 'الجهاز القديم شغال لحد ما الجديد يتوصل.') : ''}</p>`,
      footer: `<button class="btn primary" data-close>${t('Done', 'تم')}</button>`,
      onClose,
    });
    $('#cl-copy', m.el).onclick = safe(async () => {
      await copyText(link.url);
      toast(t('Copied', 'اتنسخ'));
    });
  }
  return { take, refresh, card };
})();
