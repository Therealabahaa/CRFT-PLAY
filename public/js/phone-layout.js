// Phone layout (css/phone.css): on a narrow screen the account box (.side-foot) sits in the header and opens as a sheet
// from the bottom; the screens are a tab bar along the bottom, kept scrolled so the open one shows.
(() => {
  const MENU = '.side-foot', NAV = '.side .nav', phone = matchMedia('(max-width: 700px)');
  const close = () => document.querySelectorAll(MENU + '.open').forEach((m) => m.classList.remove('open'));
  const showActive = () => document.querySelector(NAV + ' a.active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  document.addEventListener('click', (e) => {
    if (!phone.matches) return;
    const menu = e.target.closest(MENU);
    if (!menu) { close(); if (e.target.closest(NAV)) setTimeout(showActive, 60); return; }
    if (e.target.closest('#logout-btn, .me-shift')) { setTimeout(close, 0); return; } // these leave the sheet; theme / language stay in it
    if (e.target.closest('button, a, input, select, textarea')) return;
    menu.classList.toggle('open');
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  phone.addEventListener('change', close);
  addEventListener('hashchange', () => setTimeout(showActive, 60));
})();
