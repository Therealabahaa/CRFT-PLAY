'use strict';

// HTTP transport, device linking and session expiry.
// 🔗 a tablet's own key, given when it was linked (Settings → Linked devices): sent with every request. The lounge PC has none and needs none.
const deviceKey = () => {
  try {
    return localStorage.getItem('crftDevice') || '';
  } catch {
    return '';
  }
};
const authHeaders = () => ({
  ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}),
  ...(deviceKey() ? { 'X-Crft-Device': deviceKey() } : {}),
});
async function api(path, method = 'GET', body) {
  const r = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try {
    data = await r.json();
  } catch {
    /* empty */
  }
  if (r.status === 403 && data.device_link) {
    if (!$('.link-device')) {
      stopSSE();
      state.user = null;
      state.token = '';
      sessionStorage.removeItem('kurToken');
      linkScreen();
    }
    const e = new Error(data.error);
    e.status = 403;
    e.data = data;
    throw e;
  } // unlinked (or just unlinked in Settings): back to the link screen
  if (r.status === 401 && state.token) {
    localLogout();
  }
  if (!r.ok) {
    const e = new Error(data.error || tr('Request failed (') + r.status + ')');
    e.status = r.status;
    e.data = data;
    throw e;
  }
  return data;
}
