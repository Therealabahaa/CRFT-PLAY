'use strict';

// Receipt logo preparation and payment method configuration.
// A chosen picture made ready for the receipt printer: scaled to fit the roll, then each dot solid black or white (a thermal printer has no grey).
// Done once here, so the preview in Settings is exactly what comes out of the printer. Returns a PNG data: URL.
function printableLogo(file, maxHeight = 200) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error(tr('That file is not a picture')));
    img.onload = () => {
      const k = Math.min(1, 384 / img.width, maxHeight / img.height), // 384 dots = the 80 mm printer's width
        w = Math.max(1, Math.round(img.width * k)),
        h = Math.max(1, Math.round(img.height * k));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, w, h);
      g.drawImage(img, 0, 0, w, h); // a transparent logo prints on white paper
      const px = g.getImageData(0, 0, w, h);
      for (let i = 0; i < px.data.length; i += 4) {
        const v = 0.299 * px.data[i] + 0.587 * px.data[i + 1] + 0.114 * px.data[i + 2] < 128 ? 0 : 255;
        px.data[i] = px.data[i + 1] = px.data[i + 2] = v;
        px.data[i + 3] = 255;
      }
      g.putImageData(px, 0, 0);
      resolve(c.toDataURL('image/png'));
    };
    const r = new FileReader(); // read as data: — the page's security policy allows data: pictures, not blob:
    r.onerror = () => reject(new Error(tr('That file could not be read')));
    r.onload = () => {
      img.src = r.result;
    };
    r.readAsDataURL(file);
  });
}
function paymentEditor(root, save) {
  root.innerHTML = ui`<h4>Payment methods</h4>
    <label class="check"><input type="checkbox" id="shift-payments" ${state.settings.shift_payments === '1' ? 'checked' : ''}> <b>Enter payment methods at shift close</b></label>
    <p class="muted" style="font-size:13px;margin:4px 0 12px">Skip the payment method for ordinary counter sales. At shift close, enter the total for each method. Split bills, tabs, tables and delivery keep their own payments.</p>
    <form class="pm-add">
      <input name="method" dir="auto" maxlength="40" autocomplete="off" aria-label="${tr('New payment method')}" placeholder="${tr('Name + Enter')}" required>
      <button class="btn primary" type="submit">＋ ${tr('Add')}</button>
    </form>
    <div class="pm-list"></div>
    <small class="pm-note muted"></small>
    <small class="muted">Each fee reduces net profit on the amount paid with that method. Use 0% for no fee.</small>
    <div class="pm-hidden"></div>`;
  $('#shift-payments', root).onchange = safe(async (e) => {
    try {
      await save({ shift_payments: e.target.checked ? '1' : '0' });
      toast(tr('Saved'));
    } finally {
      e.target.checked = state.settings.shift_payments === '1';
    }
  });
  const form = $('form', root),
    input = form.elements.method,
    list = $('.pm-list', root);
  function render() {
    const methods = state.settings.payment_methods;
    const active = methods.filter((m) => m.active);
    list.hidden = !active.length;
    $('.pm-note', root).textContent = !active.length
      ? tr('Cash is available. Add any other methods you accept.')
      : active.some((m) => m.used)
        ? tr('Methods with recorded payments cannot be removed.')
        : '';
    list.innerHTML = `<div class="pm-row pm-head"><span>${tr('Payment method')}</span><span>${tr('Fee (%)')}</span></div>
      ${active
        .map(({ id, used }) => {
          const label = esc(paymentName(id));
          return `<div class="pm-row"><label for="fee-${id}"><bdi>${label}</bdi></label>
          <div class="pm-percent"><input id="fee-${id}" aria-label="${label} · ${tr('Fee (%)')}" data-payment-fee name="${id}_fee" type="number" min="0" max="20" step="0.001" inputmode="decimal" value="${esc(state.settings[id + '_fee'] ?? '0')}"><span>%</span></div>
          ${used ? `<span role="img" class="pm-lock" aria-label="${tr('This payment method has recorded payments and cannot be removed')}" title="${tr('This payment method has recorded payments and cannot be removed')}">🔒</span>` : `<button type="button" class="pm-remove" data-remove="${id}" aria-label="${tr('Remove')} · ${label}" title="${tr('Remove')}">×</button>`}</div>`;
        })
        .join('')}`;
    const hidden = methods.filter((m) => !m.active && !m.name.includes('/') && !m.legacy);
    $('.pm-hidden', root).innerHTML = hidden.length
      ? `<small class="muted">${tr('Add back')}</small>${hidden.map((m) => `<button type="button" class="btn small" data-restore="${m.id}">＋ <bdi>${esc(paymentName(m.id))}</bdi></button>`).join('')}`
      : '';
  }
  form.onsubmit = safe(async (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name || input.readOnly) return;
    input.readOnly = true;
    try {
      await save({ payment_method: { add: name } });
      input.value = '';
      render();
      toast(tr('Saved'));
    } finally {
      input.readOnly = false;
      input.focus();
    }
  });
  root.onclick = safe(async (e) => {
    const button = e.target.closest('[data-remove],[data-restore]');
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      await save({
        payment_method: {
          id: button.dataset.remove || button.dataset.restore,
          active: !!button.dataset.restore,
        },
      });
      render();
      input.focus();
    } finally {
      button.disabled = false;
    }
  });
  list.onkeydown = (e) => {
    if (e.key === 'Enter' && e.target.matches('input')) e.target.blur();
  };
  list.onchange = safe(async (e) => {
    const box = e.target;
    if (!box.matches('[data-payment-fee]')) return;
    try {
      if (!box.checkValidity()) throw new Error(tr('Payment fees must be between 0% and 20%'));
      await save({ [box.name]: box.value || '0' });
      toast(tr('Payment fee saved'));
    } finally {
      box.value = state.settings[box.name] ?? '0';
    }
  });
  render();
}
