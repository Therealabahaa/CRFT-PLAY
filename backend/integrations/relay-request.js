'use strict';
const http = require('http');
// request headers passed to the system (crft.live sends only these too)
const ALLOWED = new Set([
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'if-none-match',
  'if-modified-since',
  'last-event-id',
  'cache-control',
  'range',
]);
const ANSWER = [
  'content-type',
  'cache-control',
  'content-disposition',
  'etag',
  'last-modified',
  'content-language',
  'retry-after',
  'location',
  'vary',
  'content-range',
  'accept-ranges',
];

module.exports = function createRelayHandler({ port, owner, inflight }) {
  // one request from the owner's browser → the system on this PC → the answer, streamed back
  function handle(sock, m) {
    const send = (o) => {
      try {
        sock.send(JSON.stringify(o));
      } catch {
        /* closed */
      }
    };
    const path = String(m.path || '/'),
      guest = m.guest != null;
    if (!path.startsWith('/') || path.startsWith('//')) return send({ t: 'err', id: m.id });
    const refuse = (status, error) => {
      send({ t: 'head', id: m.id, status, headers: { 'content-type': 'application/json' } });
      send({ t: 'chunk', id: m.id, data: Buffer.from(JSON.stringify({ error })).toString('base64') });
      send({ t: 'end', id: m.id });
    };
    // a customer reaches the phone pages only: plain /guest/… paths, no "..", no escaped characters (they could climb out of /guest)
    if (guest && (!/^\/guest(\/[A-Za-z0-9_.-]*)*(\?[A-Za-z0-9_.=&-]*)?$/.test(path) || path.includes('..')))
      return refuse(404, 'Not found.');
    if (!guest && !owner())
      return refuse(403, 'Opening this system from home is switched off in its Settings.');
    const body = m.body ? Buffer.from(String(m.body), 'base64') : null;
    const headers = {};
    for (const [k, v] of Object.entries(m.headers || {}))
      if (ALLOWED.has(k.toLowerCase()) && !(guest && k.toLowerCase() === 'authorization'))
        headers[k] = String(v);
    if (body) headers['Content-Length'] = body.length;
    // Set here, after the browser's headers were filtered, so nobody can send them: a guest's address (the phone pages' limits),
    // or the owner's mark (checkout then prints the slips on this PC's printer).
    if (guest)
      headers['x-crft-guest'] =
        String(m.guest)
          .replace(/[^0-9a-fA-F:.]/g, '')
          .slice(0, 45) || 'unknown';
    else headers['x-crft-remote-link'] = '1';
    const req = http.request(
      { host: '127.0.0.1', port: port(), path, method: String(m.method || 'GET'), headers },
      (res) => {
        const out = {};
        for (const k of guest ? [...ANSWER, 'content-security-policy'] : ANSWER)
          if (res.headers[k] !== undefined) out[k] = res.headers[k]; // the phone pages' own script lock goes with them
        send({ t: 'head', id: m.id, status: res.statusCode, headers: out });
        res.on('data', (d) => send({ t: 'chunk', id: m.id, data: d.toString('base64') }));
        res.on('end', () => {
          inflight.delete(m.id);
          send({ t: 'end', id: m.id });
        });
        res.on('error', () => {
          inflight.delete(m.id);
          send({ t: 'err', id: m.id });
        });
      }
    );
    req.on('error', () => {
      inflight.delete(m.id);
      send({ t: 'err', id: m.id });
    });
    inflight.set(m.id, req);
    req.end(body || undefined);
  }

  return handle;
};
