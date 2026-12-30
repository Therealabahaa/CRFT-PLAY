'use strict';

// Device linking, what each device is for, startup choices and network access.
// 🔗 The list of linked devices is the same for tablets on the lounge Wi-Fi (Settings → Linked devices, below) and for those that sell with a link
// (Settings → Cloud & branches, cloud/till.js). Each device has a job: cashier, attendant or buffet screen (backend/runtime/devices.js).
const DeviceUI = (() => {
  const t = (en, ar) => loungeUI.t(en, ar);
  const JOBS = () => [
    {
      key: '',
      name: t('Cashier', 'كاشير'),
      about: t(
        'Sells and takes payments. Each person sees what their own sign-in allows',
        'بيبيع وياخد الفلوس. كل واحد بيشوف اللي مسموح له بيه'
      ),
    },
    {
      key: 'waiter',
      name: t('Attendant', 'عامل الصالة'),
      about: t(
        'Rooms and orders only, whoever signs in. No payments',
        'الأوض والطلبات بس، مهما كان مين اللي داخل. من غير دفع'
      ),
      off:
        state.settings.tables_on === '1' && state.settings.waiters_on === '1'
          ? ''
          : t(
              'First switch on attendants in Settings → Sales → Service',
              'شغّل عمال الصالة الأول من الإعدادات ← المبيعات ← الخدمة'
            ),
    },
    {
      key: 'kitchen',
      name: t('Buffet screen', 'شاشة البوفيه'),
      about: t(
        'Shows only the orders to make. Nobody signs in on it',
        'بتعرض الطلبات اللي هتتعمل بس. من غير تسجيل دخول'
      ),
    },
  ];
  const jobName = (key) => JOBS().find((j) => j.key === key)?.name || '';
  const row = (j, control) =>
    `<label class="cx-row"><span><b>${j.name}</b><small>${j.off || j.about}</small></span>${control}</label>`;

  // what is the new device for? Then its link or code is made.
  function add(create) {
    const m = modal({
      title: t('What is this device for?', 'الجهاز ده بتاع إيه؟'),
      body: `<div class="dv-jobs">${JOBS()
        .map(
          (j) =>
            `<button type="button" data-job="${j.key}" ${j.off ? 'disabled' : ''}><b>${j.name}</b><small>${j.off || j.about}</small></button>`
        )
        .join('')}</div>`,
      footer: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button>`,
    });
    for (const b of $$('[data-job]', m.el))
      b.onclick = safe(async () => {
        await create({ job: b.dataset.job });
        m.close();
      });
  }
  const losing = (x) =>
    x.unsent
      ? t(
          `“${x.name}” has an order that was not sent yet (${x.unsent} items). It will be lost. `,
          `«${x.name}» عليه طلب لسه متبعتش (${x.unsent} صنف). هيضيع. `
        )
      : '';
  // ops: create({ job } | { replaces }) shows the link or the code, change(id, { name, job }), remove(id); done() draws the list again
  function edit(x, ops, done) {
    const m = modal({
      title: esc(x.name),
      body: `${x.unsent ? `<div class="cx-note wait" style="margin:0 0 14px">${esc(losing(x).replace(/(It will be lost|هيضيع)\. $/, ''))}</div>` : ''}
        <div class="field"><label for="dv-name">${t('Name', 'الاسم')}</label><input id="dv-name" maxlength="40" value="${esc(x.name)}"></div>
        <p class="cx-kind">${t('What it is for', 'بتاع إيه')}</p>
        <div>${JOBS()
          .map((j) =>
            row(
              j,
              `<input type="radio" name="dv-job" value="${j.key}" ${j.key === x.job ? 'checked' : ''} ${(j.off || x.self) && j.key !== x.job ? 'disabled' : ''}>`
            )
          )
          .join('')}</div>
        ${x.self ? `<p class="muted" style="font-size:13px;margin:4px 0 0">${t('This is the device you are using. Change what it is for from another device.', 'ده الجهاز اللي بتستخدمه دلوقتي. غيّر شغله من جهاز تاني.')}</p>` : ''}
        <div class="cx-more"><div class="row wrap" style="gap:8px"><button class="btn" type="button" id="dv-replace">${t('Replace with a new device', 'بدّله بجهاز جديد')}</button>
          <button class="btn danger" type="button" id="dv-remove">${t('Remove', 'امسح')}</button></div>
          <p class="muted" style="font-size:13px;margin:10px 0 0">${t('Broken or lost? A new device takes the same name and job, and this one stops working.', 'اتكسر أو ضاع؟ جهاز جديد بياخد نفس الاسم والشغل، وده بيقف.')}</p></div>`,
      footer: `<button class="btn" data-close>${t('Cancel', 'إلغاء')}</button><button class="btn primary" id="dv-save">${t('Save', 'حفظ')}</button>`,
    });
    $('#dv-save', m.el).onclick = safe(async () => {
      const job = $('[name=dv-job]:checked', m.el).value;
      if (
        job !== x.job &&
        !(await confirmBox(
          losing(x) +
            t(
              `“${x.name}” starts again as: ${jobName(job)}. Whoever is signed in on it is signed out.`,
              `«${x.name}» هيبدأ من جديد كـ ${jobName(job)}. واللي داخل عليه هيخرج.`
            ),
          t('Change it', 'غيّره')
        ))
      )
        return;
      await ops.change(x.id, { name: $('#dv-name', m.el).value, job });
      m.close();
      toast(t('Saved', 'اتحفظ'));
      await done();
    });
    $('#dv-replace', m.el).onclick = safe(async () => {
      if (
        x.unsent &&
        !(await confirmBox(
          losing(x) + t('Send it first if you can.', 'ابعته الأول لو تقدر.'),
          t('Replace it anyway', 'بدّله برضه')
        ))
      )
        return;
      m.close();
      await ops.create({ replaces: x.id });
    });
    $('#dv-remove', m.el).onclick = safe(async () => {
      if (
        !(await confirmBox(
          losing(x) +
            (x.self
              ? t(
                  `Remove “${x.name}”? This is the device you are using: it stops working now.`,
                  `تمسح «${x.name}»؟ ده الجهاز اللي بتستخدمه: هيقف فورا.`
                )
              : t(
                  `Remove “${x.name}”? It stops working now, even if someone is signed in on it.`,
                  `تمسح «${x.name}»؟ هيقف فورا، حتى لو حد داخل عليه.`
                )),
          t('Remove', 'امسح')
        ))
      )
        return;
      m.close();
      await ops.remove(x.id);
      toast(t(`“${x.name}” was removed`, `«${x.name}» اتمسح`));
      if (x.self) return location.reload();
      await done();
    });
  }
  // devices: [{ id, name, job, unsent, self, about: [what is said under the name] }]
  function list(el, devices, ops, done) {
    el.innerHTML = devices.length
      ? `<div class="cx-list">${devices
          .map(
            (x) =>
              `<div><span><b>${esc(x.name)}</b> <span class="cx-state">${jobName(x.job)}</span>${x.self ? ` <span class="cx-state on">${t('This device', 'الجهاز ده')}</span>` : ''}${
                x.unsent ? ` <span class="cx-state wait">${t('Order not sent', 'طلب متبعتش')}</span>` : ''
              }<br><small class="muted">${x.about.filter(Boolean).join(' · ')}</small></span><button class="btn small" type="button" data-device="${x.id}">${t('Change', 'تعديل')}</button></div>`
          )
          .join('')}</div>`
      : `<p class="muted" style="margin:0;font-size:14px">${t('None yet', 'مفيش لسه')}</p>`;
    for (const b of $$('[data-device]', el))
      b.onclick = () =>
        edit(
          devices.find((x) => String(x.id) === b.dataset.device),
          ops,
          done
        );
  }

  // ---- on the linked device itself
  // The owner changed what this device is for, or removed it: it starts again.
  async function changed() {
    try {
      if (((await api('/api/me')).device?.job || '') === (state.device?.job || '')) return;
      if (state.token) await api('/api/logout', 'POST').catch(() => {});
    } catch (e) {
      if (e.status !== 401) return; // no internet, or the link screen is there already
    }
    sessionStorage.removeItem('kurToken');
    location.reload();
  }
  // an order rung up here and not sent is only on this device: the owner is told before removing it
  let told = null,
    timer = null;
  function watch() {
    clearInterval(timer);
    if (!state.device || state.device.job === 'kitchen') return;
    const count = (cart) => (cart || []).reduce((n, l) => n + l.qty, 0);
    timer = setInterval(async () => {
      const items =
        (pos.edit ? 0 : count(pos.cart)) + [...posDrafts.values()].reduce((n, d) => n + count(d.cart), 0);
      if (told && told.items === items && (!items || Date.now() - told.at < 5 * 60e3)) return;
      told = { items, at: Date.now() };
      await api('/api/devices/unsent', 'POST', { items }).catch(() => (told = null));
    }, 3000);
  }
  const used = (linked, last) => [
    `${t('Linked', 'اتوصل')} ${CloudPage.ago(linked)}`,
    last ? `${t('last used', 'آخر استخدام')} ${CloudPage.ago(last)}` : t('not used yet', 'لسه ما اتستخدمش'),
  ];
  return { add, list, used, changed, watch };
})();

// 🔗 Settings → Linked devices: the tablets and computers allowed to open crft Play over the Wi-Fi. A new one is linked with a one-time code made here.
async function devicesCard(card) {
  if (!card) return;
  const d = await api('/api/devices');
  if (!card.isConnected) return;
  if (!d.can_link) {
    card.innerHTML = ui('<p class="muted">Only the owner on the main PC can link or remove devices.</p>');
    return;
  }
  const utc = (s) => s && s.replace(' ', 'T') + 'Z';
  const again = () => card.isConnected && devicesCard(card);
  card.innerHTML = ui`<h3 style="margin-bottom:6px">🔗 Linked devices</h3>
    <p class="muted" style="font-size:13px;margin:0 0 10px">Only linked devices can reach the sign-in screen. This PC is already connected.</p>
    <div id="dv-list" style="margin-bottom:14px"></div>
    <button class="btn primary" id="dv-new" ${d.active ? '' : 'disabled'}>➕ Link a device</button>`;
  const create = async (what) => linkCodeModal(await api('/api/devices/code', 'POST', what), what, again);
  DeviceUI.list(
    $('#dv-list', card),
    d.devices.map((x) => ({
      ...x,
      self: x.id === d.this_device,
      about: [
        ...DeviceUI.used(utc(x.created_at), utc(x.last_seen)),
        x.linked_by && loungeUI.t(`by ${esc(x.linked_by)}`, `وصّله ${esc(x.linked_by)}`),
      ],
    })),
    {
      create,
      change: (id, what) => api('/api/devices/' + id, 'PUT', what),
      remove: (id) => api('/api/devices/' + id, 'DELETE'),
    },
    again
  );
  $('#dv-new', card).onclick = () => DeviceUI.add(create);
}
function linkCodeModal(r, { replaces }, again) {
  let left = r.expires_in;
  const m = modal({
    title: tr('🔗 Link a device'),
    body: ui`<p style="margin:0 0 10px">On the second PC or tablet, open the main PC address in a browser and enter this code.</p>
      <div dir="ltr" style="font-size:40px;font-weight:800;letter-spacing:10px;text-align:center;padding:12px;background:var(--bg);border-radius:10px" class="selectable" id="dv-code">${esc(r.code)}</div>
      <p class="muted" style="font-size:13px;margin:10px 0 0;text-align:center" id="dv-left"></p>
      ${replaces ? `<p class="muted" style="font-size:13px;margin:10px 0 0;text-align:center">${loungeUI.t('The old device works until the new one is linked.', 'الجهاز القديم شغال لحد ما الجديد يتوصل.')}</p>` : ''}`,
    footer: ui('<button class="btn primary" data-close>Done</button>'),
    onClose: () => {
      clearInterval(timer);
      again();
    },
  });
  const tick = () => {
    const el = $('#dv-left', m.el);
    if (!el) return;
    el.textContent =
      left > 0
        ? ui`Works for one device · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`
        : tr('This code has run out — close and make a new one');
    left--;
  };
  tick();
  const timer = setInterval(tick, 1000);
}
/* Telegram: alerts to the owners and the owners' bot */
// Also here: start crft Play with Windows, so after a restart or a power cut the till and the Telegram bot come back by themselves.
async function startupCard(card) {
  const auto = await window.kurDesktop.autostart();
  if (auto == null || !card.isConnected) return;
  card.hidden = false;
  card.innerHTML = ui`<h3 style="margin-bottom:6px">🔌 When this PC turns on</h3>
    <label class="check" style="margin-bottom:16px"><input type="checkbox" id="rm-auto" ${auto ? 'checked' : ''}> <b>Start crft Play by itself</b> <span class="muted">(after a restart or a power cut, crft Play — and the Telegram bot — come back without anyone at the lounge)</span></label>`;
  if ($('#rm-auto', card))
    $('#rm-auto', card).onchange = safe(async (e) => {
      const now = await window.kurDesktop.autostart(e.target.checked);
      e.target.checked = !!now;
      toast(
        now
          ? tr('crft Play will start by itself when this PC turns on')
          : tr('crft Play will no longer start by itself')
      );
    });
}

async function networkCard(card) {
  const r = await api('/api/remote-info');
  if (!r.can_link) {
    card.hidden = true;
    return;
  }
  const wifi = r.addresses.filter((a) => a.kind === 'wifi');
  const link = (a) => `<code class="selectable" style="font-size:14px;font-weight:700">${esc(a.url)}</code>`;
  card.innerHTML = ui`
    <h3>Wi-Fi and device access</h3>
    <p class="muted" style="font-size:13px;margin:0 0 10px">Keep this main PC on. Linked cashiers use the same orders and stock, each with their own staff login.</p>
    <label class="check" style="margin-bottom:10px"><input type="checkbox" id="rm-on" ${r.wanted ? 'checked' : ''}> <b>Allow linked devices on the lounge network</b></label>
    ${r.wanted !== r.active ? ui`<div class="existing" style="border:1px solid var(--warn);margin-bottom:10px">⚠ <b>Close crft Play and open it again</b> to ${r.wanted ? tr('switch this on') : tr('switch this off')}.${r.wanted ? ui(' If Windows asks whether crft Play may use the network, press <b>Allow</b>.') : ''}</div>` : ''}
    ${
      r.active
        ? ui`<div class="existing" style="margin-bottom:10px">
      ${wifi.length ? ui`<div style="margin-top:4px">📶 <b>On the lounge Wi-Fi:</b> ${wifi.map(link).join(' or ')}</div>` : ''}
      ${wifi[0]?.qr ? `<img src="${wifi[0].qr}" alt="${tr('Scan to open on Wi-Fi')}" style="display:block;width:120px;height:120px;margin:10px 0;background:white;image-rendering:pixelated">` : ''}
      ${!wifi.length ? ui('<div>⚠ This PC is not on a network — connect it to the lounge Wi-Fi (or the router by cable).</div>') : ''}
      <small class="muted">Scan the QR code or open the address on the other device. Choose <b>Link a device</b> below and enter the code on that device.</small></div>`
        : ''
    }
    `;
  $('#rm-on', card).onchange = safe(async (e) => {
    state.settings = await api('/api/settings', 'PUT', { remote_access: e.target.checked ? '1' : '0' });
    toast(
      e.target.checked
        ? tr('Saved — close crft Play and open it again to switch it on')
        : tr('Saved — close crft Play and open it again to switch it off')
    );
    networkCard(card);
  });
}
