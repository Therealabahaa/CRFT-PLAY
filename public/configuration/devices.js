'use strict';

// Device linking, startup choices and network access.
// 🔗 Settings → Linked devices: the tablets and computers allowed to open crft Play over the Wi-Fi. A new one is linked with a one-time code made here.
async function devicesCard(card) {
  if (!card) return;
  const d = await api('/api/devices');
  if (!card.isConnected) return;
  if (!d.can_link) {
    card.innerHTML = ui('<p class="muted">Only the owner on the main PC can link or remove devices.</p>');
    return;
  }
  const ago = (s) => (s ? fmtDT(s) : tr('never'));
  card.innerHTML = ui`<h3 style="margin-bottom:6px">🔗 Linked devices</h3>
    <p class="muted" style="font-size:13px;margin:0 0 10px">Only linked devices can reach the sign-in screen. This PC is already connected.</p>
    ${
      d.devices.length
        ? `<div style="margin-bottom:10px">${d.devices
            .map(
              (
                x
              ) => ui`<div class="row" style="justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--line)">
        <div style="min-width:0"><b>📱 ${esc(x.name)}</b>${x.id === d.this_device ? ui(' <span class="pill paid">this device</span>') : ''}<br><small class="muted">Linked ${esc(fmtDT(x.created_at))}${x.linked_by ? ui` by ${esc(x.linked_by)}` : ''} · last used ${esc(ago(x.last_seen))}</small></div>
        <button class="btn small danger" data-unlink="${x.id}">Unlink</button></div>`
            )
            .join('')}</div>`
        : ui('<div class="existing" style="margin-bottom:10px">No devices linked yet.</div>')
    }
    <button class="btn primary" id="dv-new" ${d.active ? '' : 'disabled'}>➕ Link a device</button>`;
  $('#dv-new', card).onclick = safe(async () => {
    const r = await api('/api/devices/code', 'POST');
    let left = r.expires_in;
    const m = modal({
      title: tr('🔗 Link a device'),
      body: ui`<p style="margin:0 0 10px">On the second PC or tablet, open the main PC address in a browser and enter this code.</p>
      <div dir="ltr" style="font-size:40px;font-weight:800;letter-spacing:10px;text-align:center;padding:12px;background:var(--bg);border-radius:10px" class="selectable">${esc(r.code)}</div>
      <p class="muted" style="font-size:13px;margin:10px 0 0;text-align:center" id="dv-left"></p>`,
      footer: ui('<button class="btn primary" data-close>Done</button>'),
      onClose: () => {
        clearInterval(timer);
        devicesCard(card);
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
  });
  card.onclick = safe(async (e) => {
    const b = e.target.closest('[data-unlink]');
    if (!b) return;
    const x = d.devices.find((v) => v.id === Number(b.dataset.unlink));
    const self = x.id === d.this_device;
    if (
      !(await confirmBox(
        self
          ? ui`Unlink ${x.name}? This is the device you are using — it will be locked out straight away.`
          : ui`Unlink ${x.name}? It will be locked out straight away, even if someone is signed in on it.`,
        tr('Unlink')
      ))
    )
      return;
    await api('/api/devices/' + x.id, 'DELETE');
    toast(ui`${x.name} was unlinked`);
    if (self) {
      localStorage.removeItem('crftDevice');
      location.reload();
      return;
    }
    devicesCard(card);
  });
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
