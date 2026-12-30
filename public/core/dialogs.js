'use strict';

// Notifications, guarded actions, modal lifecycle, keyboard access and form controls.
function toast(msg, type, ms) {
  const t = document.createElement('div');
  t.className = 'toast ' + (type === 'err' ? 'err' : '');
  t.textContent = msg;
  t.setAttribute('role', type === 'err' ? 'alert' : 'status'); // read out by screen readers
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), ms || (type === 'err' ? 5000 : 2800));
}
// Wraps a click handler: errors become a message, and a button that is already working can't be pressed a second time.
const safe =
  (fn) =>
  async (...a) => {
    const btn = a[0] && a[0].currentTarget,
      guard = !!btn && btn.tagName === 'BUTTON';
    if (guard) {
      if (btn.disabled) return;
      btn.disabled = true;
    }
    try {
      return await fn(...a);
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      if (guard && btn.isConnected) btn.disabled = false;
    }
  };

const TOUCH = () => matchMedia('(pointer:coarse)').matches;
function modal({ title, body, footer = '', wide = false, onOpen, onClose, returnTo }) {
  const opener = document.activeElement; // with a keyboard, focus goes back here when the window closes
  const el = document.createElement('div');
  el.className = 'overlay';
  const hid = 'mh-' + Math.random().toString(36).slice(2, 8);
  el.innerHTML = ui`<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="${hid}" tabindex="-1"><div class="modal-h"><h3 id="${hid}">${esc(title)}</h3><button class="x" data-close aria-label="Close" title="Close">×</button></div>
    <div class="modal-b">${body}</div>${footer ? `<div class="modal-f">${footer}</div>` : ''}</div>`;
  // (on a touch screen focus is left alone: focusing a box there would pop up the on-screen keyboard)
  const close = () => {
    if (!el.isConnected) return;
    el.remove();
    const back = opener?.isConnected && opener !== document.body ? opener : returnTo?.();
    if (!TOUCH() && back?.isConnected) back.focus({ preventScroll: true });
    onClose?.(); // every way of closing (✕, Esc, a click outside, a button) ends up here
  };
  el._close = close;
  // Tab goes round the window's own buttons and boxes while it is open — it never wanders onto the screen behind it
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = [
      ...el.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      ),
    ].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0],
      last = f[f.length - 1],
      at = document.activeElement;
    if (!el.contains(at)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && at === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && at === last) {
      e.preventDefault();
      first.focus();
    }
  });
  el.addEventListener('mousedown', (e) => {
    if (e.target === el && !el.dataset.locked) close();
  });
  el.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) close();
  });
  $('#modal-root').appendChild(el);
  const f = el.querySelector('input:not([type=checkbox]):not([type=radio]),select,textarea');
  if (!TOUCH()) (f || el.querySelector('.modal')).focus(); // no box to type in: the window itself, so its title is read out and Tab starts inside it
  onOpen?.(el, close);
  return { el, close };
}
// choice chips and category tabs are <div>s drawn all over the app: make every one reachable with Tab and pressable with Enter / Space, like a button
new MutationObserver(() => {
  for (const c of document.querySelectorAll('.chip:not([tabindex]), .cat:not([tabindex])')) {
    c.tabIndex = 0;
    c.setAttribute('role', 'button');
  }
}).observe(document.body, { childList: true, subtree: true });
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.chip[role=button], .cat[role=button]')) {
    e.preventDefault();
    e.target.click();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const m = $$('#modal-root .overlay').pop();
    if (m && !m.dataset.locked) m._close ? m._close() : m.remove();
  }
});
const val = (el, name) => el.querySelector(`[name="${name}"]`)?.value ?? '';
const checked = (el, name) => !!el.querySelector(`[name="${name}"]`)?.checked;
// 📋 A phone opens the system over plain http, where the browser's own clipboard is not available
async function copyText(text) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const box = document.createElement('textarea');
  box.value = text;
  ($('.modal') || document.body).appendChild(box);
  box.select();
  const done = document.execCommand('copy');
  box.remove();
  if (!done) throw Error(tr('Could not copy — select the text and copy it'));
}
function confirmBox(msg, label = tr('Confirm')) {
  return new Promise((res) => {
    let yes = false;
    const m = modal({
      title: tr('Are you sure?'),
      body: `<p style="margin:0">${esc(msg)}</p>`,
      footer: ui`<button class="btn" data-close>Cancel</button><button class="btn primary" id="cb-ok">${esc(label)}</button>`,
      onClose: () => res(yes),
    });
    $('#cb-ok', m.el).onclick = () => {
      yes = true;
      m.close();
    };
  });
}
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(),
      g = ctx.createGain();
    o.connect(g);
    g.connect(ctx.destination);
    o.frequency.value = 880;
    g.gain.value = 0.15;
    o.start();
    o.stop(ctx.currentTime + 0.25);
    setTimeout(() => ctx.close(), 600);
  } catch {
    /* audio not available */
  }
}
