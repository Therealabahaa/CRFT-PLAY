'use strict';

// Own the live connection, reconnection timeout and current-view refresh.
let sse = null,
  sseTimer = null;
function startSSE() {
  stopSSE();
  sse = new EventSource(
    '/api/events?token=' +
      encodeURIComponent(state.token) +
      (deviceKey() ? '&device=' + encodeURIComponent(deviceKey()) : '')
  );
  const dot = (on) => $('.conn')?.classList.toggle('on', on);
  sse.onopen = () => {
    dot(true);
    if ($('#b-list')) onLive('prep'); // catch any cancellations missed while offline
  };
  const line = sse;
  sse.onerror = () => {
    dot(false);
    // the browser gives up when the server answered with an error (it was restarting): try again, or this screen would stand still
    if (line.readyState === 2)
      setTimeout(() => {
        if (sse === line && state.user) startSSE();
      }, 5000);
  };
  const due = new Set(); // every kind of news that came in during the short wait is handled (a phone order must never be lost behind a menu update)
  const fire = (type) => {
    due.add(type);
    clearTimeout(sseTimer);
    sseTimer = setTimeout(() => {
      const all = [...due];
      due.clear();
      all.forEach((t) => onLive(t));
    }, 250);
  };
  ['orders', 'menu', 'settings', 'attendance', 'prep', 'phone', 'tables'].forEach((t) =>
    sse.addEventListener(t, () => fire(t))
  );
  sse.addEventListener('expenses', () => fire('expenses'));
  sse.addEventListener('device', () => safe(DeviceUI.changed)()); // the owner changed what a linked device is for, or removed one
  sse.addEventListener('till', () => safe(Till.refresh)()); // the internet went, or is back
  sse.addEventListener('waiter', (e) => {
    // a waiter sent an order from a tablet: the cashier hears it (the buffet ticket prints by itself)
    if (!can(['cashier'])) return;
    let d = {};
    try {
      d = JSON.parse(e.data);
    } catch {
      /* no details */
    }
    beep();
    toast(ui`🎮 ${d.table || ''}: ${d.name || ''} sent order ${orderNo(d.number || 0)}`, '', 6000);
  });
}
// Preserve a sale in progress when the owner changes its language on this terminal.
function reloadLanguage() {
  if (pos.cart.length || pos.edit || pos.phone)
    sessionStorage.setItem('language-cart', JSON.stringify({ user: state.user.id, pos }));
  location.reload();
}
function stopSSE() {
  sse?.close();
  sse = null;
}
async function onLive(type) {
  if (type === 'expenses' && state.view !== views.expenses) {
    ExpenseUI.reminder();
    if (state.view !== views.reports && state.view !== views.shift && state.view !== views.dashboard) return;
  }
  if ((type === 'menu' || type === 'settings') && state.view !== views.pos) {
    state.menu = null;
  }
  if (type === 'settings') {
    try {
      const me = await api('/api/me');
      state.settings = me.settings;
      state.plan = me.plan || 'max';
      if (me.user.role === 'kitchen' && me.settings.language !== document.documentElement.lang)
        return location.reload(); // nobody goes to another screen there, which is when the language changes
      Till.take(me);
      drawNav();
    } catch {
      /* ignore */
    }
  }
  if (type === 'phone' || type === 'settings') phoneCheck();
  if (type === 'tables' || type === 'settings') loungeUI.watch(); // 🎮 the rooms' clocks and new booking requests, on every screen
  // a live refresh started on one screen must never complain (or draw) after the user has moved to another one
  const view = state.view;
  try {
    await view?.refresh?.(type);
  } catch (e) {
    if (state.view === view && $('#main')) toast(e.message || tr('Something went wrong'), 'err');
  }
}
