'use strict';

// "Where is the money from?": the cashier's drawer (a Cash OUT on the open shift), the owner's cash, or one of the lounge's payment methods.
// The same question for paying a supplier and for the stock a new ingredient starts with. Nothing is chosen at first, so nobody saves the wrong
// place by accident.
const MoneySource = (() => {
  const t = (en, ar) => loungeUI.t(en, ar);
  const chip = (value, label, off) =>
    `<button type="button" class="chip" data-from="${esc(value)}" aria-pressed="false" ${off ? 'disabled' : ''}>${label}</button>`;
  const till = () => `🗄 ${t('Cashier’s drawer', 'درج الكاشير')}`;
  const list = (other) => (!other ? [] : Array.isArray(other[0]) ? other : [other]);
  // shift: the open one, or null; id: what the ids in the window start with; other: [value, name, hint] for a choice that is not money, or
  // several of them
  function html(shift, id, other) {
    const methods = paymentChoices().filter(([key]) => key !== 'cash'); // the ones switched on in Settings
    return `<div class="pay-from" id="${id}-from" role="group" aria-labelledby="${id}-from-label"><b id="${id}-from-label">${t('Where is the money from?', 'الفلوس طالعة منين؟')}</b>
      <small class="muted">${t('Cash', 'كاش')}</small><div class="chips">${chip('drawer', till() + (shift ? ` (${t('shift', 'وردية')} #${shift.id})` : ''), !shift)}${chip('cash', `👤 ${t('The owner', 'المالك')}`)}</div>
      ${methods.length ? `<small class="muted">${t('Other payment methods', 'طرق الدفع التانية')}</small><div class="chips">${methods.map(([key, label]) => chip(key, label)).join('')}</div>` : ''}
      ${list(other).length > 1 ? `<small class="muted">${t('No money is paid now', 'مفيش فلوس بتتدفع دلوقتي')}</small>` : ''}
      ${
        other
          ? `<div class="chips">${list(other)
              .map(([value, name]) => chip(value, name))
              .join('')}</div>`
          : ''
      }
      <small class="muted" id="${id}-hint" aria-live="polite"></small></div>`;
  }
  // → { get }. picked(from): one was pressed
  function bind(root, shift, id, other, picked) {
    const box = $(`#${id}-from`, root),
      hint = $(`#${id}-hint`, root);
    let from = '';
    const show = () => {
      const extra = list(other).find(([value]) => value === from);
      for (const c of $$('[data-from]', box)) {
        const on = c.dataset.from === from;
        c.classList.toggle('on', on);
        c.setAttribute('aria-pressed', String(on));
      }
      hint.textContent = !from
        ? shift
          ? ''
          : tr('No shift is open, so it can’t be paid from the counter now.')
        : extra
          ? extra[2]
          : from === 'drawer'
            ? tr('This payment comes out of the shift’s cash drawer.')
            : from === 'cash'
              ? tr('The shift’s cash drawer stays unchanged.')
              : fromBank();
    };
    box.onclick = (e) => {
      const c = e.target.closest('[data-from]');
      if (!c || c.disabled) return;
      from = c.dataset.from;
      show();
      picked?.(from);
    };
    show();
    return {
      get() {
        if (!from) throw new Error(t('Choose where the money is from', 'اختار الفلوس طالعة منين'));
        return from;
      },
    };
  }
  // what the server is told for a payment: { method, paid_with }
  const send = (from) =>
    ['drawer', 'cash'].includes(from) ? { method: from } : { method: 'bank', paid_with: from };
  return { html, bind, send };
})();
