'use strict';

// ☁️ Settings → Cloud & branches (the owner only): keep this lounge on the crft account, the account's branches, and seeing it all from a phone.
// Off until the owner switches it on; they are asked once, at sign-in.
const CloudPage = (() => {
  const t = (en, ar) => loungeUI.t(en, ar);
  let page = null,
    always = null, // the “Always on” card: it stays as it is while the rest is drawn again (cloud/till.js)
    c = null, // this PC's cloud copy, as the server last said it
    account = null; // the account's branches ({ error } when crft.live did not answer)
  const noPc = () => !!state.till?.main && !state.till.pc; // 📱 a lounge that has only tablets
  const ICON = {
    cloud: 'M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 8.6 4.7 4.7 0 0 1 17.5 18z',
    shops: 'M3 21h18M5 21V10M19 21V10M3 10l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0M10 21v-6h4v6',
    server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
    phone: 'M7 2h10v20H7zM11 18.5h2',
  };
  const head = (icon, title, [kind, state], text, end = '') => `<div class="cx-head">
      <span class="cx-icon"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON[icon]}"/></svg></span>
      <div><h3>${title}${state ? ` <span class="cx-state ${kind}">${state}</span>` : ''}</h3><p>${text}</p></div>${end}</div>`;
  function ago(at) {
    const min = Math.max(0, Math.round((Date.now() - new Date(at)) / 60000));
    if (min < 1) return t('just now', 'دلوقتي');
    if (min < 60) return t(`${min} min ago`, `من ${min} دقيقة`);
    if (min < 48 * 60) return t(`${Math.round(min / 60)} h ago`, `من ${Math.round(min / 60)} ساعة`);
    return t(`${Math.round(min / 1440)} days ago`, `من ${Math.round(min / 1440)} يوم`);
  }
  // crft's server holds the key, so it is said plainly wherever this is switched on
  const HONEST = () =>
    t(
      'The copy is locked, and the key is kept with your crft account. That means crft’s server is able to open it, as with any cloud system.',
      'النسخة مقفولة، والمفتاح محفوظ مع حساب crft بتاعك. يعني سيرفر crft يقدر يفتحها، زي أي سيستم سحابي.'
    );
  const GAINS = () => [
    t(
      'New or broken PC? Sign in and the lounge opens just as you left it',
      'جهاز جديد أو اتعطل؟ ادخل بحسابك والمحل يفتح زي ما سبته'
    ),
    t('Open more branches on the same account', 'افتح فروع تانية على نفس الحساب'),
    t('See every branch’s sales from your phone', 'شوف مبيعات كل الفروع من موبايلك'),
  ];

  async function turnOn() {
    toast(t('Saving the lounge to your account…', 'بنحفظ المحل على حسابك…'));
    c = await api('/api/cloud', 'PUT', { on: true });
    state.settings = (await api('/api/me')).settings;
    if (c.error) toast(problem(), 'err');
    else toast(t('Your lounge is on your crft account ✔', 'المحل بقى على حساب crft بتاعك ✔'));
  }
  const problem = () => (state.settings.language === 'ar' && c.error_ar) || c.error;

  // ---- this lounge on the account
  function copy(card) {
    const about = t(
      'Everything here is saved to your crft account by itself, every few minutes.',
      'كل حاجة هنا بتتحفظ على حساب crft بتاعك لوحدها، كل كام دقيقة.'
    );
    const title = t('Keep the lounge on your account', 'احفظ المحل على حسابك');
    if (!c.signed_in) {
      card.innerHTML =
        head('cloud', title, ['', t('Needs an account', 'محتاج حساب')], about) +
        `<div class="cx-note">${t('This PC was opened with an activation key. Ask crft for an account to use this.', 'الجهاز ده مفتوح بمفتاح تفعيل. اطلب حساب من crft عشان تستخدم الميزة دي.')}</div>`;
      return;
    }
    if (!c.on) {
      card.innerHTML =
        head('cloud', title, ['', t('Off', 'مقفول')], about) +
        `<div class="cx-need" style="margin-top:16px"><ul>${GAINS()
          .map((x) => `<li>${x}</li>`)
          .join(
            ''
          )}</ul><button class="btn primary" type="button" id="cl-on">${t('Switch it on', 'شغّلها')}</button></div>
        <p class="muted" style="font-size:13px;margin:14px 0 0">${HONEST()}</p>`;
      $('#cl-on', card).onclick = safe(async (e) => {
        e.target.disabled = true;
        try {
          await turnOn();
        } finally {
          await load();
        }
      });
      return;
    }
    const st = c.error
      ? ['bad', t('Needs attention', 'محتاج انتباه')]
      : c.last
        ? ['on', t('On', 'شغال')]
        : ['wait', t('Starting', 'بيبدأ')];
    card.innerHTML =
      head(
        'cloud',
        title,
        st,
        about,
        noPc()
          ? ''
          : `<input type="checkbox" role="switch" class="cx-switch" id="cl-off" checked aria-label="${esc(title)}">`
      ) +
      (c.error ? `<div class="cx-note bad" role="alert">${esc(problem())}</div>` : '') +
      `<form class="field" id="cl-name" style="margin-top:16px"><label for="cl-branch">${t('Branch name', 'اسم الفرع')}</label>
        <div class="row"><input id="cl-branch" class="grow" maxlength="60" required value="${esc(c.branch_name || '')}"><button class="btn">${t('Save', 'حفظ')}</button></div></form>
      <div class="cx-actions"><button class="btn" type="button" id="cl-now">${t('Save to the account now', 'احفظ على الحساب دلوقتي')}</button>
        <small class="muted">${c.last ? t(`Last saved ${ago(c.last.at)}`, `آخر حفظ ${ago(c.last.at)}`) : ''}</small></div>
      <details class="cx-more"><summary>${t('Who can see it?', 'مين يقدر يشوفها؟')}</summary><p class="muted" style="font-size:14px;margin:0">${HONEST()}</p></details>`;
    if ($('#cl-off', card))
      $('#cl-off', card).onchange = safe(async (e) => {
        e.target.checked = true; // it stays on until crft.live has really removed the copy
        const yes = await confirmBox(
          t(
            'Take this lounge off your account? Its copy on crft.live is deleted: a new PC could not bring it back, and your phone stops showing it. The data on this PC stays.',
            'تشيل المحل من حسابك؟ نسخته على crft.live هتتمسح: جهاز جديد مش هيقدر يرجّعه، وموبايلك مش هيعرضه. البيانات اللي على الجهاز ده زي ما هي.'
          ),
          t('Take it off', 'شيله')
        );
        if (!yes) return;
        try {
          await api('/api/cloud', 'PUT', { on: false });
          state.settings = (await api('/api/me')).settings;
        } finally {
          await load();
        }
      });
    $('#cl-name', card).onsubmit = safe(async (e) => {
      e.preventDefault();
      await api('/api/cloud', 'PUT', { name: $('#cl-branch', card).value });
      toast(t('Saved', 'اتحفظ'));
      await load();
    });
    $('#cl-now', card).onclick = safe(async (e) => {
      e.target.disabled = true;
      try {
        await api('/api/cloud/upload', 'POST');
        toast(t('Saved to your account ✔', 'اتحفظ على حسابك ✔'));
      } finally {
        await load();
      }
    });
  }

  // ---- the account's branches
  const HOW = () => `<ol class="cx-do">
      <li>${t('Install crft Play on the other branch’s PC.', 'نزّل crft Play على جهاز الفرع التاني.')}</li>
      <li>${t('Sign in there with the same crft account.', 'ادخل هناك بنفس حساب crft.')}</li>
      <li>${t('Choose “Start a new branch”. It can start with this branch’s menu, rooms, prices and settings.', 'اختار «ابدأ فرع جديد». ممكن يبدأ بمنيو وأوض وأسعار وإعدادات الفرع ده.')}</li></ol>`;
  function branches(card) {
    const title = t('Your branches', 'فروعك'),
      a = account;
    const about = t(
      'Each branch has its own PC, stock, staff and money.',
      'كل فرع ليه جهازه ومخزونه وموظفينه وفلوسه.'
    );
    if (!a)
      return void (card.innerHTML =
        head('shops', title, ['', ''], about) + `<p class="muted">${t('Loading…', 'لحظة…')}</p>`);
    if (a.error)
      return void (card.innerHTML =
        head('shops', title, ['', ''], about) +
        `<div class="cx-note bad" role="alert">${esc(a.error)}</div>`);
    const line = (b) =>
      `<div><span><b>${esc(b.name || t('Unnamed branch', 'فرع من غير اسم'))}</b> ${b.this_pc ? `<span class="cx-state on">${noPc() ? t('This lounge', 'المحل ده') : t('This PC', 'الجهاز ده')}</span>` : ''}<br><small class="muted">${
        b.online
          ? t('Open now', 'مفتوح دلوقتي')
          : b.running
            ? t(`PC off, last saved ${ago(b.copy_at)}`, `الجهاز مقفول، آخر حفظ ${ago(b.copy_at)}`)
            : t(`On no PC, last saved ${ago(b.copy_at)}`, `مش على أي جهاز، آخر حفظ ${ago(b.copy_at)}`)
      }${b.pc && !b.this_pc ? ' · ' + esc(b.pc) : ''}</small></span>${b.running ? '' : `<button class="btn small" type="button" data-gone="${esc(b.vault)}">${t('Remove', 'امسح')}</button>`}</div>`;
    const full = a.used >= a.pcs;
    card.innerHTML =
      head('shops', title, ['', ''], about) +
      `<div class="cx-list" style="margin-top:12px">${a.branches.map(line).join('')}</div>
      ${a.branches.length > 1 ? `<div class="cx-actions"><button class="btn primary" type="button" id="cl-report">${t('Compare the branches', 'قارن الفروع')}</button></div>` : ''}
      <details class="cx-more"><summary>${t('Add a branch', 'ضيف فرع')}</summary>${
        full
          ? `<div class="cx-note wait">${t(`Your subscription covers ${a.pcs} PC${a.pcs === 1 ? '' : 's'}, all in use. Contact crft to add one, then:`, `اشتراكك على ${a.pcs} جهاز وكلهم مستخدمين. كلّم crft تزوّد جهاز، وبعدها:`)}</div>`
          : ''
      }${HOW()}<p class="muted" style="font-size:14px;margin:8px 0 0">${t('No PC there? Open play.crft.live on a tablet and sign in with the same account.', 'مفيش كمبيوتر هناك؟ افتح play.crft.live على تابلت وادخل بنفس الحساب.')}</p></details>
      <details class="cx-more"><summary>${noPc() ? t('Start using a PC here', 'ابدأ استخدم كمبيوتر هنا') : t('Move this branch to a new PC', 'انقل الفرع ده لجهاز جديد')}</summary><p class="muted" style="font-size:14px;margin:0">${
        noPc()
          ? t(
              'Install crft Play on the PC, sign in with the same account, and choose this lounge. The tablets keep working, and the PC adds printing and selling with no internet.',
              'نزّل crft Play على الكمبيوتر، وادخل بنفس الحساب، واختار المحل ده. التابلتس بتفضل شغالة، والكمبيوتر بيزوّد الطباعة والبيع من غير نت.'
            )
          : t(
              'Close crft Play here, sign in on the new PC with the same account, and choose this branch. This PC is then signed out.',
              'اقفل البرنامج هنا، وادخل على الجهاز الجديد بنفس الحساب، واختار الفرع ده. الجهاز ده هيخرج من الحساب.'
            )
      }</p></details>`;
    if ($('#cl-report', card))
      $('#cl-report', card).onclick = () => {
        views.reports.openSection = 'branches';
        go('reports');
      };
    for (const b of $$('[data-gone]', card))
      b.onclick = safe(async () => {
        const x = a.branches.find((y) => y.vault === b.dataset.gone);
        const yes = await confirmBox(
          t(
            `Remove “${x.name}” from your account? Its copy and its numbers on crft.live are deleted for good.`,
            `تمسح «${x.name}» من حسابك؟ نسخته وأرقامه على crft.live هتتمسح نهائي.`
          ),
          t('Remove', 'امسح')
        );
        if (!yes) return;
        await api('/api/branches/' + b.dataset.gone, 'DELETE');
        await load();
      });
  }

  // ---- from the owner's phone
  function phone(card) {
    card.innerHTML =
      head(
        'phone',
        t('See it from your phone', 'شوفها من موبايلك'),
        ['', ''],
        t(
          'Sales, shifts and stock of every branch, even when this PC is off.',
          'مبيعات وورديات ومخزون كل الفروع، حتى والجهاز ده مقفول.'
        )
      ) +
      `<div class="row wrap" style="gap:18px;margin-top:16px;align-items:center"><img src="${esc(c.phone_qr)}" width="132" height="132" alt="${t('QR code for crft.live/owner', 'كود QR لـ crft.live/owner')}" style="background:#fff;border-radius:10px;padding:6px">
      <ol class="cx-do grow" style="margin:0;min-width:200px"><li>${t('Scan this, or open', 'امسح الكود، أو افتح')} <b class="selectable" dir="ltr">crft.live/owner</b></li><li>${t('Sign in with your crft account', 'ادخل بحساب crft بتاعك')}</li></ol></div>`;
  }

  function draw() {
    if (!page?.isConnected) return;
    const open = $$('details', page).map((d) => d.open && d.querySelector('summary').textContent);
    page.innerHTML = '<div class="card cx"></div>' + (c.on ? '<div class="card cx"></div>'.repeat(3) : '');
    copy(page.children[0]);
    if (c.on) {
      page.children[1].replaceWith((always ??= document.createElement('div')));
      always.className = 'card cx';
      branches(page.children[2]);
      phone(page.children[3]);
    }
    for (const d of $$('details', page)) d.open = open.includes(d.querySelector('summary').textContent);
  }
  async function load() {
    c = await api('/api/cloud');
    draw();
    if (!c.on) return;
    safe(() => Till.card(always, head, load))();
    account = await api('/api/branches').catch((e) => ({ error: e.message }));
    draw();
  }
  async function show(el) {
    page = el;
    if (!planOk('max')) {
      page.innerHTML = `<div class="card cx">${head(
        'cloud',
        t('Cloud & branches', 'السحابة والفروع'),
        ['', t('In the Max plan', 'في باقة Max')],
        t(
          'The lounge on your crft account, always on, tablets, and more branches. Ask crft to upgrade.',
          'المحل على حساب crft، وشغال على طول، والتابلتس، وفروع أكتر. اطلب من crft ترقية.'
        )
      )}</div>`;
      return;
    }
    account = always = null;
    await load();
  }

  // once, after an owner signs in to a lounge that is not on their account yet
  function ask() {
    const m = modal({
      title: t('Keep your lounge on your crft account?', 'تحفظ المحل على حساب crft بتاعك؟'),
      body: `<ul class="cx-do" style="margin-top:0">${GAINS()
        .map((x) => `<li>${x}</li>`)
        .join(
          ''
        )}</ul><p class="muted" style="font-size:13px;margin:14px 0 0">${HONEST()} ${t('You can switch it off any time in Settings.', 'تقدر تقفلها في أي وقت من الإعدادات.')}</p>`,
      footer: `<button class="btn" id="ck-no">${t('Not now', 'مش دلوقتي')}</button><button class="btn primary" id="ck-yes">${t('Switch it on', 'شغّلها')}</button>`,
    });
    $('#ck-no', m.el).onclick = safe(async () => {
      m.close();
      await api('/api/cloud', 'PUT', { asked: true });
    });
    $('#ck-yes', m.el).onclick = safe(async () => {
      m.close();
      await turnOn();
    });
  }
  return { show, ask, ago };
})();
