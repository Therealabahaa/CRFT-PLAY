'use strict';

// Notification history, messaging settings and protection status.
/* 📝 every change confirmed from the Telegram bot — prices, sold out / back, deliveries (and who paid), stock fixes, expenses, the discount limit —
   with who asked, what was asked, and what happened. Changes refused by crft Play (e.g. no shift open) are listed too, marked. */
const tgLogUI = { kind: '' };
async function tgLogCard(card) {
  const rows = await api('/api/telegram/changes' + (tgLogUI.kind ? '?kind=' + tgLogUI.kind : ''));
  const lines = (t) =>
    esc(
      String(t || '')
        .replace(/\n\n💰 اتدفع منين؟[\s\S]*$/, '')
        .replace(/\n\(طلب [^)]*\)$/, '')
    ).replace(/\n/g, '<br>');
  card.innerHTML = ui`<div class="row spread wrap" style="gap:8px;margin-bottom:8px"><h3>📝 Changes made from Telegram</h3>
      <div class="seg" id="tgl-kind">${[
        ['', tr('All')],
        ['done', tr('Done')],
        ['failed', tr('Didn’t go through')],
      ]
        .map(
          ([k, l]) =>
            `<button type="button" data-k="${k}" class="${tgLogUI.kind === k ? 'on' : ''}">${l}</button>`
        )
        .join('')}</div></div>
    <p class="muted" style="font-size:13px;margin:0 0 10px">Only what was changed from the Telegram bot, newest first — not changes made here in crft Play.</p>
    ${
      rows.length
        ? ui`<div class="tbl-wrap"><table><thead><tr><th>When</th><th>Who</th><th>What was asked</th><th>Result</th></tr></thead><tbody>
      ${rows
        .map(
          (
            r
          ) => `<tr><td class="nowrap">${esc(fmtDT(r.at))}</td><td class="nowrap"><b>${esc(r.by_name)}</b></td>
        <td><div dir="auto" style="font-size:13px">${lines(r.summary)}</div>${r.request ? `<small class="muted" dir="auto">“${esc(r.request)}”</small>` : ''}</td>
        <td dir="auto" style="font-size:13px;${r.ok ? '' : 'color:var(--bad)'}">${lines(r.result)}</td></tr>`
        )
        .join('')}</tbody></table></div>`
        : `<div class="empty">${tgLogUI.kind ? tr('Nothing here.') : tr('Nothing has been changed from Telegram yet.')}</div>`
    }`;
  $('#tgl-kind', card).onclick = (e) => {
    const b = e.target.closest('[data-k]');
    if (b) {
      tgLogUI.kind = b.dataset.k;
      tgLogCard(card);
    }
  };
}
async function waCard(card) {
  const wa = await api('/api/whatsapp');
  card.innerHTML = ui`<h3 style="margin-bottom:6px">✈️ Telegram — alerts and the owners' bot</h3>
    <p class="muted" style="font-size:13px;margin:0 0 12px">The lounge's Telegram bot sends the owners a message when stock runs low and when something important happens, answers questions (stock, shifts, reports, PDFs) and makes changes you confirm. Use your own chat with the bot, or a group with the owners in it.</p>
    ${waReadyUi(wa) ? '' : ui`<div class="existing" style="margin-bottom:12px;font-size:13px"><b>Set up (once, 3 minutes, free):</b> 1) In Telegram search for <b>@BotFather</b>, send <b>/newbot</b> and follow the steps — it gives you a <b>token</b>; paste it below. 2) Open your new bot and press <b>Start</b> — or, for a group, add the bot to the group, make it an <b>admin</b> and send <b>/start</b> there. 3) Press <b>Find my chat</b> — the chat id fills in by itself. 4) Save, then Send a test message.</div>`}
    <div class="field"><label>Bot token</label><input name="telegram_token" type="password" autocomplete="off" placeholder="${wa.telegram_token_set ? tr('Saved ✓ (type to replace)') : tr('123456789:AA...')}"></div>
    <div class="row" style="align-items:end;gap:8px"><div class="field grow"><label>Chat id <span class="muted">(a group's id starts with −)</span></label><input name="telegram_chat" autocomplete="off" value="${esc(wa.telegram_chat || '')}"></div><button class="btn" type="button" id="tg-find" style="margin-bottom:14px">Find my chat</button></div>
    <h4 style="margin:4px 0 6px">Send a message when…</h4>
    <label class="check"><input type="checkbox" name="wa_low" ${wa.low_stock ? 'checked' : ''}> An ingredient runs low or out of stock</label>
    <label class="check"><input type="checkbox" name="wa_imp" ${wa.important ? 'checked' : ''}> <span>Something important happens <span class="muted">(early arrivals, shift started / ended with the cash difference, cash in / out, stock bought, drinks put on a tab, free staff drinks, expenses, refunds, big waste, backup problems)</span></span></label>
    <label class="check"><input type="checkbox" name="wa_disc" ${wa.discounts ? 'checked' : ''}> <span>Someone gives a discount <span class="muted">(how much, on what, and who gave it)</span></span></label>
    <label class="check"><input type="checkbox" name="wa_day" ${wa.daily ? 'checked' : ''}> <span>A day ends <span class="muted">(just after midnight: the day's money, with playtime and money for each room)</span></span></label>
    <label class="check"><input type="checkbox" name="wa_price" ${wa.price_up ? 'checked' : ''}> <span>${loungeUI.t('Something is bought at a <b>higher price</b> than last time', 'حاجة اتشترت <b>بسعر أعلى</b> من المرة اللي فاتت')} <span class="muted">${loungeUI.t('(5% or more, with the menu items it affects)', '(٥٪ أو أكتر، ومعاها أصناف المنيو اللي هتتأثر)')}</span></span></label>
    <label class="check" style="margin-bottom:12px"><input type="checkbox" name="wa_pdf" ${wa.shift_pdf !== false ? 'checked' : ''}> <span>A shift ends — also send the <b>full shift report as a PDF</b></span></label>
    <h4 style="margin:4px 0 6px">The bot</h4>
    <label class="check" style="margin-bottom:8px"><input type="checkbox" name="wa_cmd" ${wa.commands !== false ? 'checked' : ''}> <span><b>Answer questions</b> — <b><bdi dir="rtl">مخزون</bdi></b> (stock), <b><bdi dir="rtl">وردية</bdi></b> (last shift), <b><bdi dir="rtl">تقرير</bdi></b> (today; also <b><bdi dir="rtl">امبارح / اسبوع / شهر</bdi></b>), and PDFs: <b><bdi dir="rtl">مخزون pdf</bdi></b>, <b><bdi dir="rtl">وردية pdf</bdi></b>, <b><bdi dir="rtl">تقرير pdf</bdi></b>. In a group, anyone in it can ask.</span></label>
    <label class="check" style="margin-bottom:12px"><input type="checkbox" name="wa_chg" ${wa.changes !== false ? 'checked' : ''}> <span><b>Make changes I confirm</b> — e.g. <b><bdi dir="rtl">سعر لاتيه 95</bdi></b> (price), <b><bdi dir="rtl">خلص موهيتو</bdi></b> / <b><bdi dir="rtl">رجع موهيتو</bdi></b> (sold out / back), <b><bdi dir="rtl">استلام لبن 2</bdi></b> (a delivery), <b><bdi dir="rtl">تصحيح لبن 12 لتر</bdi></b> (stock typed wrong), <b><bdi dir="rtl">مصروف كهربا 500</bdi></b> (expense), <b><bdi dir="rtl">خصم 15</bdi></b> (cashier's max discount). Nothing happens until ✅ is pressed. In a group, only the group’s <b>admins</b> can make changes, and only the person who asked can press ✅. Send <b><bdi dir="rtl">مساعدة</bdi></b> to the bot for the full list.</span></label>
    <p class="muted" style="font-size:12px;margin:0 0 12px">crft Play has to be open (with internet) for the bot to answer — turn on “Start crft Play by itself” in Settings → General.</p>
    <div class="row wrap"><button class="btn primary" id="wa-save">Save</button><button class="btn" id="wa-test">Send a test message</button></div>
    ${
      wa.recent.length
        ? ui`<h4 style="margin:16px 0 4px">Recently sent</h4>${wa.recent
            .map(
              (r) =>
                `<div class="row spread" style="padding:4px 0;border-bottom:1px solid var(--line);font-size:13px;gap:10px"><span>${r.ok ? '✅' : '❌'} ${esc(
                  (r.text || '')
                    .replace(/^(?:☕|🎮) [^\n]*\n/, '')
                    .split('\n')[0]
                    .slice(0, 60)
                )}${r.ok ? '' : `<br><small style="color:var(--bad)">${esc(r.error || '')}</small>`}</span><small class="muted nowrap">${esc(fmtDT(r.created_at))}</small></div>`
            )
            .join('')}`
        : ''
    }`;
  $('#tg-find', card).onclick = safe(async () => {
    const r = await api('/api/whatsapp/telegram-chat', 'POST', { token: val(card, 'telegram_token') });
    card.querySelector('[name=telegram_chat]').value = r.chat_id;
    toast(
      ui`Found ${r.group ? tr('the group') : tr('your chat')}${r.name ? ' “' + r.name + '”' : ''} — now Save and send a test${r.hint ? '. ' + r.hint : ''}`,
      '',
      r.hint ? 12000 : undefined
    );
  });
  const collect = () => ({
    telegram_token: val(card, 'telegram_token'),
    telegram_chat: val(card, 'telegram_chat'),
    low_stock: checked(card, 'wa_low'),
    important: checked(card, 'wa_imp'),
    discounts: checked(card, 'wa_disc'),
    daily: checked(card, 'wa_day'),
    price_up: checked(card, 'wa_price'),
    shift_pdf: checked(card, 'wa_pdf'),
    commands: checked(card, 'wa_cmd'),
    changes: checked(card, 'wa_chg'),
  });
  $('#wa-save', card).onclick = safe(async () => {
    await api('/api/whatsapp', 'PUT', collect());
    toast(tr('Saved ✔'));
    await waCard(card);
  });
  $('#wa-test', card).onclick = safe(async () => {
    await api('/api/whatsapp', 'PUT', collect());
    const r = await api('/api/whatsapp/test', 'POST', {}),
      bad = r.results.filter((x) => !x.ok);
    toast(
      bad.length ? tr('Telegram did not take it: ') + bad[0].error : tr('Test sent ✔ — check Telegram'),
      bad.length ? 'err' : undefined
    );
    await waCard(card);
  });
}
const waReadyUi = (wa) => wa.telegram_token_set && wa.telegram_chat;
/* data protection: where the database lives, who can open it, and the Windows-encryption switch */
async function drawProtection(box) {
  const p = await window.kurDesktop.protection();
  if (!p.available) {
    box.innerHTML = ui(
      '<b>🔒 Security</b><br><small class="muted">The data folder is protected in the installed crft Play app.</small>'
    );
    return;
  }
  box.innerHTML = ui`<b>🔒 Who can open the database?</b>
    <div style="margin:8px 0 6px;font-size:13px">• The database is kept out of sight in <b>this Windows user's private folder</b>, not on the Desktop or next to the app.<br>
      • ${p.locked ? tr('✔ Locked to this Windows account — other accounts on this PC cannot open, copy or delete it.') : tr('⚠ Not locked yet (it locks the next time crft Play starts).')}<br>
      • ${p.encrypted ? ui('✔ <b>Encrypted by Windows</b> — unreadable even if the disk is taken out or another account is used.') : tr('Not encrypted yet.')}</div>
    ${p.pending ? ui`<div style="font-size:13px;font-weight:600">⏳ Will be ${p.pending === 'encrypt' ? 'encrypted' : 'decrypted'} the next time crft Play starts — close crft Play completely and open it again.</div>` : `<button class="btn ${p.encrypted ? '' : 'primary'}" id="enc-btn">${p.encrypted ? tr('Turn encryption off') : tr('🔒 Encrypt the data (Windows)')}</button>`}
    <p class="muted" style="font-size:12px;margin:8px 0 0">Encryption uses your Windows sign-in. <b>If Windows is reinstalled or this Windows account is deleted, the data cannot be opened again.</b> Windows Home does not support it (nothing happens there). Sign in to Windows with a password so the lock is meaningful.</p>`;
  if ($('#enc-btn', box))
    $('#enc-btn', box).onclick = safe(async () => {
      if (
        !p.encrypted &&
        !(await confirmBox(
          tr(
            'Encrypt the crft Play data with Windows? Only this Windows account will be able to read it. If Windows is reinstalled or this account is deleted, the data is lost for good.'
          ),
          tr('Encrypt')
        ))
      )
        return;
      const r = await window.kurDesktop.encrypt(!p.encrypted);
      toast(
        r.ok
          ? tr('Done — it happens when you close crft Play and open it again')
          : tr('Could not set it up') + (r.error ? ': ' + r.error : ''),
        r.ok ? undefined : 'err'
      );
      drawProtection(box);
    });
}
