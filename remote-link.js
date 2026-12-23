'use strict';
// Open the system from home with a link: remote.crft.live (made to be the same file in crft Café, Play and Store).
//
// While Settings → "Open from home with a link" is on, this keeps one WebSocket open from this PC to
// remote.crft.live, proving which PC it is with the crft account's subscription token. When the owner opens
// remote.crft.live and signs in with the same crft account, each request his browser makes comes down this
// WebSocket; this file asks the system on this PC (127.0.0.1) and streams the answer back.
//
// Nothing on this PC listens on the internet: it dials out, so no router settings and no Tailscale. The owner
// still signs in to the system itself with his own staff account, and every request is checked again on
// crft.live (account on, subscription running, PC on the account). No internet: it tries again by itself.
const http = require('http');
const https = require('https');

const createRelayHandler = require('./backend/integrations/relay-request');

/* remoteLink({ port() -> number, token() -> string, enabled() -> bool, owner() -> bool, log })
   enabled: keep the connection up. owner: the owner's own browser may come through (Settings → "Open from home with a link").
   The connection also carries customers' phone pages from crft.live/m/<café> — crft.live marks those (guest: their address), and
   they may only reach /guest/… on this PC, with no sign-in passed along.
   CRFT_REMOTE_URL (tests only) points it at another address, e.g. http://127.0.0.1:8799 */
module.exports = function remoteLink({ port, token, enabled, owner = () => true, log = () => {} }) {
  const base = (process.env.CRFT_REMOTE_URL || 'https://remote.crft.live').replace(/\/+$/, '');
  const wsUrl = base.replace(/^http/, 'ws') + '/__crft/agent';
  const state = { connected: false, error: '', since: null };
  let ws = null, checking = false, nextTry = 0, backoff = 5000, pingTimer = null, lastPong = 0;
  const inflight = new Map(); // request id -> the local http request (so the owner closing a page stops it)

  const handle = createRelayHandler({port, owner, inflight});

  function readToken() {
    try { const t = String(token() || '').trim(); return t.includes('.') ? t : ''; } catch { return ''; } // an old activation key has no '.'
  }

  // a readable answer before connecting: is this PC allowed? (a refused WebSocket says nothing useful)
  function check(t) {
    return new Promise((resolve) => {
      const data = Buffer.from(JSON.stringify({ token: t }));
      const u = new URL(base + '/__crft/agent-check');
      const req = (u.protocol === 'http:' ? http : https).request(u, { method: 'POST', timeout: 15000,
        headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'User-Agent': 'crft-app' } }, (res) => {
        let s = ''; res.setEncoding('utf8');
        res.on('data', (d) => { s += d; });
        res.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch { /* not JSON */ } resolve({ status: res.statusCode, ...j }); });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', () => resolve({ status: 0, ok: false, error: 'No internet connection, or crft.live could not be reached. It tries again by itself.' }));
      req.end(data);
    });
  }

  function later(ms) { nextTry = Date.now() + ms; }

  async function connect() {
    const t = readToken();
    if (!t) { state.error = 'This needs a crft account: sign this system in with a crft account on its activation screen.'; return later(60000); }
    if (typeof WebSocket === 'undefined') { state.error = 'This version of the system cannot do this. Update it.'; return later(10 * 60000); }
    checking = true;
    const c = await check(t).finally(() => { checking = false; });
    if (stopped || !enabled()) return;
    if (!c.ok) {
      state.error = c.error || `remote.crft.live answered ${c.status}.`;
      if (c.status && c.status < 500) return later(10 * 60000); // refused (account off, ended…): ask again in 10 minutes
      backoff = Math.min(backoff * 2, 60000); return later(backoff);
    }
    let sock;
    try { sock = new WebSocket(wsUrl, ['crft-agent', t]); } catch (e) { state.error = String(e && e.message || e); return later(backoff); }
    ws = sock;
    sock.binaryType = 'arraybuffer';
    sock.onopen = () => {
      Object.assign(state, { connected: true, error: '', since: new Date().toISOString() });
      backoff = 5000; lastPong = Date.now();
      pingTimer = setInterval(() => { // keeps the line open through routers; no answer for 70 s = reconnect
        if (Date.now() - lastPong > 70000) { try { sock.close(); } catch { /* closed */ } return; }
        try { sock.send('ping'); } catch { /* closed */ }
      }, 25000);
      pingTimer.unref?.();
    };
    sock.onmessage = (ev) => onMessage(sock, ev.data);
    sock.onclose = (ev) => {
      if (ws === sock) ws = null;
      clearInterval(pingTimer);
      for (const r of inflight.values()) r.destroy();
      inflight.clear();
      if (state.connected && ev.code !== 1000) log(`Remote link closed (${ev.code}); reconnecting`);
      state.connected = false;
      backoff = Math.min(backoff * 2, 60000); later(ev.code === 4000 ? 15000 : backoff); // 4000: another connection from this PC took over
    };
    sock.onerror = () => { /* onclose follows */ };
  }

  function onMessage(sock, data) {
    if (data === 'pong') { lastPong = Date.now(); return; }
    let m; try { m = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString('utf8')); } catch { return; }
    if (m.t === 'req') handle(sock, m);
    else if (m.t === 'cancel') { const r = inflight.get(m.id); if (r) { r.destroy(); inflight.delete(m.id); } }
  }

  let stopped = false;
  function tick() {
    if (stopped) return;
    if (!enabled()) {
      if (ws) { try { ws.close(1000); } catch { /* closed */ } }
      state.error = ''; nextTry = 0; backoff = 5000;
      return;
    }
    if (ws || checking || Date.now() < nextTry) return;
    connect().catch((e) => { checking = false; state.error = String(e && e.message || e); later(backoff); });
  }
  const firstPoll = setTimeout(tick, 3000);
  firstPoll.unref?.();
  const periodicPoll = setInterval(tick, 5000);
  periodicPoll.unref?.(); // switching it on or off in Settings takes effect within 5 seconds, no restart

  return {
    // Settings shows "open from home" (on = owner); guests: the line is up for the customer pages
    stopPolling() {
      stopped = true;
      clearTimeout(firstPoll);
      clearInterval(periodicPoll);
    },
    status: () => ({ on: owner() && enabled(), connected: state.connected, since: state.since, error: enabled() ? state.error : '', url: base, line: enabled() }),
    now: () => { nextTry = 0; tick(); },
    handle, // tests: one request as if it came down the line
  };
};
