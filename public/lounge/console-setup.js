'use strict';

/* 🎮 Settings → PlayStation control: the switch, which PlayStation is in which room, and linking one (backend/lounge/consoles.js does the work). */
const consoleSetup = (() => {
  const { t, icon } = loungeUI;
  let state_ = null, watching = null;

  const page = () => `<div class="set-page" data-spage="consoles" hidden><div class="set-grid"><section class="card">
      <label class="check"><input type="checkbox" data-ps="ps_control" ${state.settings.ps_control === '1' ? 'checked' : ''}> ${t('Turn PlayStations on and off with the room’s clock', 'البلايستيشن يشتغل ويقفل مع وقت الأوضة')}</label>
      <small class="muted">${t('For PS4 and PS5 on the same network as this PC. The internet is needed only once, to link each one. If yours are not on the network, leave this off: everything else works the same.', 'للـ PS4 والـ PS5 المتوصلين على نفس شبكة الجهاز ده. النت مطلوب مرة واحدة بس، وقت ربط كل جهاز. لو أجهزتك مش على الشبكة سيبه مقفول، وكل حاجة تانية شغالة زي ما هي.')}</small>
      <div id="ps-more" ${state.settings.ps_control === '1' ? '' : 'hidden'}><label class="check"><input type="checkbox" data-ps="ps_time_up_off" ${state.settings.ps_time_up_off !== '0' ? 'checked' : ''}> ${t('Turn it off when the agreed time ends', 'يقفل لوحده لما الوقت المتفق عليه يخلص')}</label>
      <small class="muted">${t('The till warns 5 minutes before, and the clock stops with it.', 'الكاشير بيتنبه قبلها بـ ٥ دقايق، والوقت بيقف معاه.')}</small></div></section>
    <section class="card" id="ps-rooms" ${state.settings.ps_control === '1' ? '' : 'hidden'}></section></div></div>`;

  // what a console is doing, in a few words ('' = as it should be, unless `always`)
  function says(c, playing, always = false) {
    if (!c) return '';
    if (c.busy) return c.busy === 'on' ? t('Turning on…', 'بيشتغل…') : t('Turning off…', 'بيقفل…');
    if (!c.seen) return always ? t('Checking…', 'بنشوف…') : '';
    if (playing && c.on !== true) return c.on === false ? t('PlayStation is off', 'البلايستيشن مقفول') : t('PlayStation doesn’t answer', 'البلايستيشن مش بيرد');
    if (!playing && c.on) return t('PlayStation is on', 'البلايستيشن شغال');
    return always ? (c.on === null ? t('Doesn’t answer', 'مش بيرد') : c.on ? t('On', 'شغال') : t('Off (rest mode)', 'مقفول (وضع الراحة)')) : '';
  }

  function drawRooms(box) {
    const { rooms, here } = state_, away = !here && rooms.length; // only the lounge PC can reach them: seen from elsewhere, linking and trying are left out
    const html = `<h3>${t('PlayStations', 'أجهزة البلايستيشن')}</h3>${rooms.length ? `<div class="ps-list">${rooms.map(r => `<div class="ps-row"><span><b>${icon(r.kind)} ${esc(r.name)}</b><small>${r.console ? `${esc(r.console.name)} · ${r.status === 'maintenance' ? t('Maintenance: left alone', 'صيانة: مش بنلمسه') : says(r.console, false, true)}` : t('No PlayStation linked', 'مفيش بلايستيشن مربوط')}</small></span>
        ${away ? '' : r.console ? `<button type="button" class="btn small" data-try="${r.id}" data-on="${r.console.on ? '' : 1}" ${r.console.busy ? 'disabled' : ''}>${r.console.on ? t('Turn off', 'اقفله') : t('Turn on', 'شغله')}</button><button type="button" class="btn small" data-off="${r.id}">${t('Unlink', 'فك الربط')}</button>`
          : `<button type="button" class="btn small primary" data-link="${r.id}">${t('Link', 'اربط')}</button>`}</div>`).join('')}</div>
        ${away ? `<small class="muted">${t('Linking a PlayStation and trying it are done on the lounge PC.', 'ربط البلايستيشن وتجربته بيتعملوا من جهاز المحل.')}</small><br>` : ''}<small class="muted">${t('A PlayStation that is on with no clock is turned off after half a minute, and you are told. To update games, put the room under maintenance: it is left alone.', 'أي بلايستيشن شغال من غير وقت بيتقفل بعد نص دقيقة ويوصلك تنبيه. عشان تحدّث الألعاب حط الأوضة في الصيانة ومش هنلمسه.')}</small>`
      : `<p class="muted">${t('Add a PS4 or PS5 room first.', 'ضيف أوضة PS4 أو PS5 الأول.')}</p><button type="button" class="btn" id="ps-add">${t('Set up rooms', 'إعداد الأوض')}</button>`}`;
    if (box.drawn !== html) box.innerHTML = box.drawn = html; // the same again keeps the button that has the focus
  }

  function bindPage(el, save) {
    const part = $('[data-spage="consoles"]', el), box = $('#ps-rooms', el);
    const load = async () => { state_ = await api('/api/rooms/consoles'); if (box.isConnected) drawRooms(box); };
    const watch = () => { // the page shows what each one is doing while it is open
      clearInterval(watching);
      watching = setInterval(() => { if (!part.isConnected || part.hidden) return clearInterval(watching); if (!box.hidden && !box.waiting) load().catch(() => {}); }, 4000);
    };
    part.addEventListener('settings-open', safe(async () => { watch(); if (!box.hidden) await load(); }));
    if (!part.hidden) { watch(); if (!box.hidden) load().catch(() => {}); }
    for (const x of $$('[data-ps]', part)) x.onchange = safe(async () => {
      try { await save({ [x.dataset.ps]: x.checked ? '1' : '0' }); toast(tr('Saved')); }
      finally {
        x.checked = state.settings[x.dataset.ps] !== '0';
        box.hidden = $('#ps-more', part).hidden = state.settings.ps_control !== '1';
      }
      if (!box.hidden) await load();
    });
    box.onclick = safe(async e => {
      const b = e.target.closest('button');
      if (!b) return;
      const room = id => state_.rooms.find(r => r.id === Number(id));
      if (b.id === 'ps-add') return roomSetup.open('rooms');
      if (b.dataset.link) return linkModal(room(b.dataset.link), load);
      if (b.dataset.off) {
        const r = room(b.dataset.off);
        if (!(await confirmBox(t(`Unlink the PlayStation from ${r.name}? It can be linked again, here or to another room, without a new code.`, `تفك ربط البلايستيشن من ${r.name}؟ تقدر تربطه تاني هنا أو بأوضة تانية من غير كود جديد.`), t('Unlink', 'فك الربط')))) return;
        state_ = await api(`/api/rooms/${r.id}/console`, 'DELETE');
        return drawRooms(box);
      }
      if (b.dataset.try) {
        const on = !!b.dataset.on;
        box.waiting = true;
        b.disabled = true;
        b.textContent = on ? t('Turning on…', 'بيشتغل…') : t('Turning off…', 'بيقفل…');
        try { state_ = await api(`/api/rooms/${b.dataset.try}/console/try`, 'POST', { on }); toast(on ? t('It turned on ✔', 'اشتغل ✔') : t('It turned off ✔', 'اتقفل ✔')); }
        finally { box.waiting = false; box.drawn = ''; await load(); }
      }
    });
  }

  // ---- linking one: what to switch on in it, whose account it has, which one it is, and the code on its screen ----
  async function linkModal(r, done) {
    const { url } = await api('/api/rooms/consoles/sign-in'); // PlayStation's own page
    let accounts = state_.accounts, found = null, pick = '', signIn = !accounts.length;
    const five = r.kind === 'PS5';
    const m = modal({
      title: t(`Link a PlayStation — ${r.name}`, `ربط بلايستيشن — ${r.name}`),
      body: `<ol class="ps-steps"><li><b>${t('On the PlayStation', 'على البلايستيشن')}</b><p>${five
        ? t('In <i dir="ltr">Settings → System</i>, turn on:', 'من <i dir="ltr">Settings → System</i> شغّل:') + `<br><span dir="ltr">Remote Play → Enable Remote Play<br>Power Saving → Features Available in Rest Mode → Stay Connected to the Internet, Enable Turning On PS5 from Network</span>`
        : t('In <i dir="ltr">Settings</i>, turn on:', 'من <i dir="ltr">Settings</i> شغّل:') + `<br><span dir="ltr">Remote Play Connection Settings → Enable Remote Play<br>Power Save Settings → Set Features Available in Rest Mode → Stay Connected to the Internet, Enable Turning On PS4 from Network</span>`}</p></li>
        <li id="ps-account"></li><li id="ps-which"></li><li id="ps-code" hidden></li></ol>
        <details class="ps-offline"><summary>${t('No internet in the lounge?', 'مفيش نت في المحل؟')}</summary><p>${t('Only linking needs it. Open a hotspot on a phone, connect this PC and the PlayStation to it, and link them. Then put both back on the lounge’s network: after that it works without internet.', 'النت مطلوب للربط بس. افتح هوت سبوت من موبايل، ووصّل عليه الجهاز ده والبلايستيشن، واربطهم. بعدها رجّع الاتنين لشبكة المحل وهيشتغل من غير نت.')}</p></details><p class="ps-wrong" role="alert" hidden></p>`,
      footer: `<button class="btn" data-close>${tr('Cancel')}</button><button class="btn primary" id="ps-ok" disabled>${t('Link', 'اربط')}</button>`,
    });
    const get = q => $(q, m.el), ok = get('#ps-ok'), wrong = get('.ps-wrong');
    const known = () => found?.find(c => c.id === pick)?.paired;
    const ready = () => { ok.disabled = !pick || (!known() && (!accounts.length || (get('[name=pin]')?.value || '').replace(/\D/g, '').length !== 8)); };
    // a message stays in the window: these are read while standing at the PlayStation
    const trying = async (button, busy, work) => {
      const text = button.innerHTML;
      wrong.hidden = true; button.disabled = true; button.textContent = busy;
      try { return await work(); }
      catch (e) { wrong.textContent = e.message; wrong.hidden = false; wrong.scrollIntoView({ block: 'nearest' }); }
      finally { if (button.isConnected) { button.innerHTML = text; button.disabled = false; ready(); } }
    };
    function drawAccount() {
      const names = accounts.map((a, i) => `<option value="${esc(a.id)}">${esc(a.name || t(`Account ${i + 1}`, `حساب ${i + 1}`))}</option>`).join('');
      get('#ps-account').innerHTML = `<b>${t('The account on this PlayStation', 'الحساب اللي على البلايستيشن ده')}</b>${accounts.length ? `<div class="row"><select name="account" aria-label="${t('PlayStation account', 'حساب بلايستيشن')}">${names}</select>${signIn ? '' : `<button type="button" class="btn small" id="ps-other">${t('Another account', 'حساب تاني')}</button>`}</div>` : ''}
        ${signIn ? `<p>${t('Sign in on PlayStation’s own page. When it says “redirect”, copy the address at the top and paste it here. crft Play never sees the password.', 'سجل دخول على صفحة بلايستيشن نفسها. لما يظهر redirect انسخ العنوان اللي فوق والصقه هنا. كرفت بلاي مبيشوفش كلمة السر.')}</p>
          <div class="row"><a class="btn small" id="ps-open" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${t('Open the sign-in page', 'افتح صفحة الدخول')}</a><input name="address" dir="ltr" autocomplete="off" placeholder="https://remoteplay…" aria-label="${t('The address of the page', 'عنوان الصفحة')}"><button type="button" class="btn small" id="ps-paste">${t('Add', 'ضيف')}</button></div>` : ''}`;
      ready();
    }
    function drawWhich() {
      get('#ps-which').innerHTML = `<b>${t('Which PlayStation', 'أنهي بلايستيشن')}</b>${found === null ? `<p role="status">${t('Looking on the network…', 'بندوّر على الشبكة…')}</p>`
        : `${found.length ? `<div class="ps-found">${found.map(c => `<label><input type="radio" name="which" value="${esc(c.id)}" ${c.id === pick ? 'checked' : ''}><span><b>${esc(c.name)}</b><small>${c.type} · ${c.on ? t('on', 'شغال') : t('rest mode', 'وضع الراحة')}${c.room ? ' · ' + t('now in', 'دلوقتي في') + ' ' + esc(c.room) : c.paired ? ' · ' + t('linked before, no code needed', 'اتربط قبل كده، من غير كود') : ''}</small></span></label>`).join('')}</div>` : `<p>${t('None answered. Turn it on, and check that it is on the same network as this PC.', 'مفيش بلايستيشن رد. شغّله، واتأكد إنه على نفس شبكة الجهاز ده.')}</p>`}<button type="button" class="btn small" id="ps-again">${t('Look again', 'دوّر تاني')}</button>`}`;
      const chosen = found?.find(c => c.id === pick), code = get('#ps-code');
      code.hidden = !chosen || chosen.paired || !accounts.length;
      if (!code.hidden && !code.innerHTML)
        code.innerHTML = `<b>${t('The code on its screen', 'الكود اللي على شاشته')}</b><p>${t('Open this on the PlayStation and keep it open:', 'افتح ده على البلايستيشن وسيبه مفتوح:')}<br><span dir="ltr">${five ? 'Settings → System → Remote Play → Link Device' : 'Settings → Remote Play Connection Settings → Add Device'}</span></p><input name="pin" dir="ltr" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="1234 5678" aria-label="${t('8 numbers', '٨ أرقام')}">`;
      ready();
    }
    const look = async () => { found = null; drawWhich(); try { found = await api('/api/rooms/consoles/find', 'POST'); } catch (e) { found = []; wrong.textContent = e.message; wrong.hidden = false; } if (!m.el.isConnected) return; if (!found.some(c => c.id === pick)) pick = found.length === 1 ? found[0].id : ''; drawWhich(); };
    m.el.addEventListener('click', safe(async e => {
      const b = e.target.closest('button');
      if (b?.id === 'ps-other') { signIn = true; drawAccount(); }
      if (b?.id === 'ps-again') await look();
      if (b?.id === 'ps-paste') await trying(b, t('Checking…', 'بنراجع…'), async () => {
        const a = await api('/api/rooms/consoles/account', 'POST', { address: get('[name=address]').value });
        accounts = [a, ...accounts.filter(x => x.id !== a.id)]; signIn = false; drawAccount(); drawWhich();
      });
    }));
    m.el.addEventListener('change', e => { if (e.target.name === 'which') { pick = e.target.value; drawWhich(); $(`[name=which][value="${CSS.escape(pick)}"]`, m.el)?.focus(); } });
    m.el.addEventListener('input', e => {
      if (e.target.name === 'pin') { const p = e.target; p.value = p.value.replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15)).replace(/[^\d ]/g, ''); ready(); }
    });
    ok.onclick = safe(() => trying(ok, t('Linking…', 'بنربط…'), async () => {
      state_ = await api(`/api/rooms/${r.id}/console`, 'POST', { console: pick, ...(known() ? {} : { pin: get('[name=pin]').value, account: get('[name=account]').value }) });
      m.close();
      toast(t(`Linked to ${r.name} ✔`, `اتربط بـ ${r.name} ✔`));
      await done();
    }));
    drawAccount();
    await look();
  }
  return { page, bindPage, says };
})();
