'use strict';

const { kitchenMay } = require('./devices');

module.exports = function httpHandlers({
  routes,
  userFromToken,
  fromNetwork,
  DEVICE_FREE,
  linkedDevice,
  deviceOf,
  onDevice,
  HttpError,
  messageText,
  sseClients,
  planLocked,
  PLAN_NAME,
  checkArea,
  checkAbility,
  cashierMay,
  getSettings,
  path,
  PUBLIC_DIR,
  fs,
  twin,
}) {
  const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  };
  function send(res, code, body, headers = {}) {
    res.writeHead(code, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
  }
  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) {
          reject(new HttpError(413, messageText('Too large')));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new HttpError(400, messageText('Invalid JSON')));
        }
      });
      req.on('error', reject);
    });
  }

  const LONG_PAGE = /^\/api\/(pdf|reports\/telegram)$/; // a report of many days is a long page (Arabic letters take two bytes each)
  async function handleApi(req, res, url) {
    const query = Object.fromEntries(url.searchParams);
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
    const token = bearer || query.token || '';
    // 🔗 a tablet or computer on the network: nothing at all until it is linked (Settings → Linked devices)
    if (fromNetwork(req) && !DEVICE_FREE.has(url.pathname) && !linkedDevice(req, query))
      throw new HttpError(403, messageText('This device is not linked to crft Play yet'), {
        device_link: true,
      });
    const job = deviceOf(req, query)?.job || '', // what this device is for: a waiter's or the kitchen's screen, whoever holds it
      user = onDevice(job, userFromToken(token));

    if (url.pathname === '/api/events') {
      if (!user) throw new HttpError(401, messageText('Sign in required'));
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('retry: 3000\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    const { r, params } = find(req.method, url.pathname, user);
    const body = ['POST', 'PUT', 'PATCH'].includes(req.method)
      ? await readBody(req, LONG_PAGE.test(url.pathname) ? 25e6 : 1e6)
      : {};
    const run = () => r.handler({ params, query, body, user, token, job, req, res });
    if (twin?.blocked(req.method, url.pathname))
      throw new HttpError(
        403,
        messageText('This is done at the lounge, on the lounge PC — not in the cloud copy'),
        {
          twin: true,
        }
      );
    const result = (await (twin
      ? twin.run(req.method, url.pathname, user, run, body, { query, token, job, req })
      : run())) ?? { ok: true };
    if (result.raw)
      return send(res, 200, result.raw.data, {
        'Content-Type': result.raw.type,
        'Content-Disposition': `attachment; filename="${result.raw.filename}"`,
      });
    send(res, 200, JSON.stringify(result), {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
  }

  // which route answers this, and may this person use it?
  function find(method, pathname, user) {
    const r = routes.find((x) => x.method === method && x.re.test(pathname));
    if (!r) throw new HttpError(404, messageText('Not found'));
    const locked = planLocked(pathname); // a part of crft Play this bundle doesn't include (the data stays; it opens again after an upgrade)
    if (locked)
      throw new HttpError(
        403,
        messageText`This is in the ${PLAN_NAME[locked]} bundle of crft Play. Ask crft to upgrade — your data is kept.`
      );
    if (user?.role === 'kitchen') {
      if (!kitchenMay(method, pathname)) throw new HttpError(403, messageText('Not allowed for your role'));
    } else if (r.auth !== 'public') {
      if (!user) throw new HttpError(401, messageText('Sign in required'));
      if (
        Array.isArray(r.auth) &&
        user.role !== 'admin' &&
        !r.auth.includes(user.role) &&
        !(!r.auth.length && cashierMay(user, pathname))
      )
        throw new HttpError(403, messageText('Not allowed for your role'));
      if (Array.isArray(r.auth) && !r.auth.length) checkArea(user, method, pathname); // a manager: only what the owner allows
      checkAbility(user, method, pathname); // 👑 Who can do what: the everyday abilities the owner took away from this role
    }
    const m = pathname.match(r.re);
    const params = {};
    r.keys.forEach((k, i) => {
      params[k] = decodeURIComponent(m[i + 1]);
    });
    return { r, params };
  }

  // One request sent by the lounge's PC to its main copy (backend/sync): answered as if it had been made here.
  // printer: it came from a tablet at the lounge, so its slips go to the lounge's printers. own: the PC itself asks, not a screen (ctx.till).
  async function execute({ method, path: pathname, query, body, user, token, job, printer, own }) {
    try {
      const { r, params } = find(method, pathname, user);
      const req = {
        method,
        url: pathname,
        headers: printer ? { 'x-crft-remote-link': '1' } : {},
        socket: { remoteAddress: '127.0.0.1' },
      };
      const result = (await r.handler({
        params,
        query,
        body,
        user,
        token,
        job,
        req,
        res: null,
        till: !!own,
      })) ?? { ok: true };
      return { status: 200, body: result };
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return { status: e.code, body: { ...e.extra, error: e.message } };
    }
  }

  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json',
  };
  let frontend;
  function serveStatic(req, res, url) {
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    if (p === '/index.html' || p.startsWith('/assets/')) {
      frontend ??= require('./frontend-assets')(PUBLIC_DIR);
      const asset = frontend.assets.get(p);
      if (asset) {
        const gzip = (req.headers['accept-encoding'] || '')
          .split(',')
          .some((x) => x.trim().toLowerCase() === 'gzip');
        return send(res, 200, gzip ? asset.gzip : asset.body, {
          'Content-Type': MIME['.js'],
          'Cache-Control': 'private, max-age=31536000, immutable',
          Vary: 'Accept-Encoding',
          ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
        });
      }
    }
    const file = path.normalize(path.join(PUBLIC_DIR, p));
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile())
      return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    const content =
      file === path.join(PUBLIC_DIR, 'index.html')
        ? (frontend ??= require('./frontend-assets')(PUBLIC_DIR)).html.replace(
            '<html lang="en">',
            getSettings().language === 'ar' ? '<html lang="ar" dir="rtl">' : '<html lang="en" dir="ltr">'
          )
        : fs.readFileSync(file);
    send(res, 200, content, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
  }

  return { send, handleApi, serveStatic, execute, readBody };
};
