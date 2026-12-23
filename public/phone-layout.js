// Phone layout (style.css, "phone layout"): on a narrow screen the account box (.me) sits in the header and opens as a sheet
// from the bottom; the screens are a tab bar along the bottom, kept scrolled so the open screen is in view.
(() => {
  const MENU = '.me', NAV = '.nav', phone = matchMedia('(max-width: 900px)');
  const close = () => document.querySelectorAll(MENU + '.open').forEach(m => m.classList.remove('open'));
  document.addEventListener('click', e => {
    if (!phone.matches) return;
    const menu = e.target.closest(MENU);
    if (!menu) { close(); if (e.target.closest(NAV + ' a')) setTimeout(showActive, 60); return; }
    if (e.target.closest('button, a, input, select, textarea')) { setTimeout(close, 0); return; } // its own buttons do their thing, then it closes
    menu.classList.toggle('open');
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  phone.addEventListener('change', close);
  function showActive() { document.querySelector(NAV + ' a.active')?.scrollIntoView({ block: 'nearest', inline: 'center' }); }
})();
