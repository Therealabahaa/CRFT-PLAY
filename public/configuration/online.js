'use strict';

// Online menu setup and QR export.
/* 🌐 The online menu: crft.live/m/<name> — one QR for everything customers do on their phone, on their own mobile data (no lounge Wi-Fi):
   the menu, ordering from it (Pay at the counter: it waits under 📱), and the receipt's tracking QR (crft.live/m/<name>/t/<code>).
   crft.live shows the live menu and takes orders through this PC's connection to it (remote-link.js → phone.js); while this PC is offline
   it shows the menu it was last sent (online-menu.js), without ordering, and tracking pages say the lounge is offline. */
async function onlineCard(card) {
  const [o, t, line] = await Promise.all([
    api('/api/online-menu'),
    api('/api/track-info'),
    api('/api/remote-link').catch(() => null),
  ]);
  const suggest =
    o.slug ||
    String(state.settings.cafe_name || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
  const live = o.on && o.slug && o.published,
    needsLine = t.orders_on || t.on;
  card.innerHTML = ui`<h3 style="margin-bottom:6px">🌐 Online menu, phone orders &amp; order tracking — crft.live/m/…</h3>
    <p class="muted" style="font-size:13px;margin:0 0 10px">One QR for your tables and counter. Customers open it on their own mobile data — <b>no lounge Wi-Fi needed</b> — and see your menu with today’s prices and sold-out items. They can order from it, and the QR on their receipt shows their order: <b>received → being made → ready</b>. It needs internet on this PC: without it, the menu still shows, but ordering and tracking pause.</p>
    <label class="check" style="margin-bottom:10px"><input type="checkbox" id="om-on" ${o.on ? 'checked' : ''}> <b>Put my menu online</b></label>
    <div class="field"><label>Address</label>
      <div class="row" style="gap:6px;align-items:center;flex-wrap:wrap" dir="ltr"><span class="muted">crft.live/m/</span><input id="om-slug" value="${esc(suggest)}" maxlength="40" placeholder="my-lounge" style="max-width:220px" autocomplete="off" spellcheck="false"><button class="btn small" id="om-save" type="button">Save</button></div>
      <small class="muted" id="om-hint">English letters, numbers and dashes. Pick it once: it's what your printed QR opens.</small></div>
    ${
      o.on && o.slug
        ? o.published
          ? ui`<div class="existing" style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-top:10px"><img id="om-qr" src="${o.qr}" alt="Online menu QR code" style="width:140px;height:140px;background:#fff;border-radius:6px;image-rendering:pixelated">
          <div style="flex:1;min-width:220px">✅ <b>Online</b>${o.at ? ui` <span class="muted">· updated ${esc(fmtTime(o.at))}</span>` : ''}<br><a href="${esc(o.url)}" target="_blank" rel="noopener"><code class="selectable" style="font-size:13px">${esc(o.url)}</code></a>
            <div class="row wrap" style="gap:8px;margin-top:10px"><button class="btn small" id="om-dl" type="button">⬇ Download QR picture</button><button class="btn small" id="om-now" type="button">↻ Update now</button></div>
            <small class="muted" style="display:block;margin-top:6px">🔒 This QR stays the same as long as you keep the address — print it once.</small></div></div>`
          : ui`<div class="existing" style="border:1px solid var(--warn);margin-top:10px">${o.error ? '⚠ ' + esc(o.error) : tr('⏳ Sending your menu to crft.live…')} <button class="btn small" id="om-now" type="button">Try again</button></div>`
        : ''
    }
    ${
      live
        ? ui`<hr style="margin:16px 0 12px;border:0;border-top:1px solid var(--line)">
      <label class="check" style="margin-bottom:8px"><input type="checkbox" id="mn-ord" ${t.orders_on ? 'checked' : ''}> <span><b>🛒 Let customers order from the menu</b> ${isLounge() ? `<span class="muted">${say('— from their phone they choose their room, pick what they want and send it with the room’s 4-digit code, which is new every time the room starts. It waits for you under the <b>📱</b> button; accept it and it goes on the room’s bill. Whoever is not in a room pays at the counter. Only while a shift is open.', '— العميل يختار أوضته من موبايله ويطلب ويبعت بكود الأوضة (٤ أرقام بتتغير كل ما الوقت يبدأ). الطلب بيستناك عند زرار <b>📱</b>، ولما تقبله يتضاف على حساب الأوضة. اللي مش في أوضة يدفع عند الكاشير. بيشتغل والوردية مفتوحة بس.')}</span>` : ui`<span class="muted">— they send the order, then pay at the counter. Each one waits for you under the <b>📱</b> button; nothing is made until you charge it. Only while a shift is open.</span>`}</span></label>
      ${t.orders_on && isLounge() ? `<div style="margin-bottom:10px"><button class="btn small" id="mn-rooms" type="button">🖨 ${say('Print a QR for each room', 'اطبع كود QR لكل أوضة')}</button></div>` : ''}
      ${t.orders_on && !t.shift_open ? ui('<div class="existing" style="border:1px solid var(--warn);margin-bottom:10px">No shift is open, so the menu says ordering isn’t available right now. It opens by itself when a shift starts.</div>') : ''}
      <label class="check" style="margin-bottom:8px"><input type="checkbox" id="tr-on" ${t.on ? 'checked' : ''}> <span><b>📱 Print a tracking QR on customer receipts</b> <span class="muted">— the customer follows their order on their phone, and it buzzes when it’s ready. You move orders along on the <b>🔔 Orders board</b>.</span></span></label>
      ${
        needsLine && line
          ? line.connected
            ? ui(
                '<small class="muted">✅ Connected to crft.live — orders and tracking reach this PC.</small>'
              )
            : ui`<div class="existing" style="border:1px solid var(--warn)">⏳ Not connected to crft.live yet${line.error ? ` — ${esc(line.error)}` : ''}. Customers see the menu, but can’t order or follow their order until it is.</div>`
          : ''
      }`
        : ''
    }`;
  const save = saveSettingsPatch;
  const slugBox = $('#om-slug', card),
    hint = $('#om-hint', card);
  $('#om-on', card).onchange = safe(async (e) => {
    if (e.target.checked && !slugBox.value.trim()) {
      e.target.checked = false;
      slugBox.focus();
      return toast(tr('Type the address first'), 'err');
    }
    await save({ online_menu: e.target.checked ? '1' : '0', online_slug: slugBox.value });
    toast(e.target.checked ? tr('Putting your menu online…') : tr('Your online menu was taken down'));
    onlineCard(card);
  });
  let timer;
  slugBox.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(
      safe(async () => {
        const r = await api('/api/online-menu/check?slug=' + encodeURIComponent(slugBox.value));
        hint.textContent =
          r.slug === o.slug && o.published
            ? tr('This is your address.')
            : r.available
              ? ui`✓ crft.live/m/${r.slug} is free`
              : r.available === false
                ? r.error || `crft.live/m/${r.slug} is taken — try another`
                : r.error || '';
      }),
      500
    );
  };
  $('#om-save', card).onclick = safe(async () => {
    if (
      o.published &&
      o.slug &&
      slugBox.value.trim() !== o.slug &&
      !(await confirmBox(
        tr('Changing the address changes the QR — menus already printed stop working. Change it?'),
        tr('Change address')
      ))
    )
      return;
    await save({ online_slug: slugBox.value });
    toast(tr('Saved'));
    onlineCard(card);
  });
  const recheck = () => {
    setTimeout(() => card.isConnected && onlineCard(card), 6000);
  }; // shows "Connected" once the line to crft.live is up
  if ($('#mn-ord', card))
    $('#mn-ord', card).onchange = safe(async (e) => {
      await save({ phone_orders: e.target.checked ? '1' : '0' });
      toast(
        e.target.checked
          ? tr('Customers can now order from the phone menu')
          : tr('Phone orders are off — the menu still shows')
      );
      onlineCard(card);
      recheck();
    });
  if ($('#mn-rooms', card))
    $('#mn-rooms', card).onclick = safe(async () => {
      const rooms = await api('/api/rooms/qr');
      if (!rooms.length) throw new Error(say('Add your rooms first', 'ضيف الأوض الأول'));
      await printA4(
        `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8mm">${rooms
          .map(
            (
              r
            ) => `<div style="border:1px dashed #999;border-radius:4mm;padding:6mm;text-align:center;break-inside:avoid">
          <div style="font-size:22px;font-weight:700">🎮 ${esc(r.name)}</div><img src="${r.qr}" alt="" style="width:50mm;height:50mm;margin:3mm auto;display:block">
          <div style="font-size:14px;font-weight:700">امسح الكود واطلب من أوضتك<br>Scan to order from your room</div>
          <div style="font-size:12px;margin-top:2mm">كود الأوضة عند الكاشير · Ask the cashier for the room code</div></div>`
          )
          .join('')}</div>`,
        'room-qr'
      );
    });
  if ($('#tr-on', card))
    $('#tr-on', card).onchange = safe(async (e) => {
      await save({ qr_tracking: e.target.checked ? '1' : '0' });
      toast(
        e.target.checked
          ? tr('QR tracking is on — receipts now carry the QR, and the 🔔 Orders board is in the menu')
          : tr('QR tracking is off')
      );
      onlineCard(card);
      recheck();
    });
  if ($('#om-now', card))
    $('#om-now', card).onclick = safe(async () => {
      const r = await api('/api/online-menu/publish', 'POST');
      toast(
        r.published ? tr('Online menu updated') : r.error || tr('Not sent yet'),
        r.published ? '' : 'err'
      );
      onlineCard(card);
    });
  if ($('#om-dl', card))
    $('#om-dl', card).onclick = safe(async () => {
      // a big PNG with a caption, ready to print or put on a stand
      const img = new Image();
      img.src = $('#om-qr', card).src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = 1200;
      c.height = 1450;
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 100, 60, 1000, 1000);
      g.fillStyle = '#000';
      g.textAlign = 'center';
      g.font = 'bold 72px Tahoma, Arial';
      g.fillText('امسح الكود وشوف المنيو', 600, 1170);
      g.font = '48px Arial';
      g.fillText(tr('Scan for the menu'), 600, 1250);
      g.font = 'bold 44px Tahoma, Arial';
      g.fillText(state.settings.cafe_name || '', 600, 1340);
      downloadBlob(await new Promise((res) => c.toBlob(res, 'image/png')), 'online-menu-qr.png');
    });
}
