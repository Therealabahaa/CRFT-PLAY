'use strict';

module.exports = function httpHandlers({
  routes,
  userFromToken,
  fromNetwork,
  DEVICE_FREE,
  linkedDevice,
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
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > 1e6) {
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

  async function handleApi(req, res, url) {
    const query = Object.fromEntries(url.searchParams);
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
    const token = bearer || query.token || '';
    const user = userFromToken(token);
    // 🔗 a tablet or computer on the network: nothing at all until it is linked (Settings → Linked devices)
    if (fromNetwork(req) && !DEVICE_FREE.has(url.pathname) && !linkedDevice(req, query))
      throw new HttpError(403, messageText('This device is not linked to crft Play yet'), {
        device_link: true,
      });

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

    const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
    if (!r) throw new HttpError(404, messageText('Not found'));
    const locked = planLocked(url.pathname); // a part of crft Play this bundle doesn't include (the data stays; it opens again after an upgrade)
    if (locked)
      throw new HttpError(
        403,
        messageText`This is in the ${PLAN_NAME[locked]} bundle of crft Play. Ask crft to upgrade — your data is kept.`
      );
    if (r.auth !== 'public') {
      if (!user) throw new HttpError(401, messageText('Sign in required'));
      if (
        Array.isArray(r.auth) &&
        user.role !== 'admin' &&
        !r.auth.includes(user.role) &&
        !(!r.auth.length && cashierMay(user, url.pathname))
      )
        throw new HttpError(403, messageText('Not allowed for your role'));
      if (Array.isArray(r.auth) && !r.auth.length) checkArea(user, req.method, url.pathname); // a manager: only what the owner allows
      checkAbility(user, req.method, url.pathname); // 👑 Who can do what: the everyday abilities the owner took away from this role
    }
    const m = url.pathname.match(r.re);
    const params = {};
    r.keys.forEach((k, i) => {
      params[k] = decodeURIComponent(m[i + 1]);
    });
    const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
    const result = (await r.handler({ params, query, body, user, token, req, res })) ?? { ok: true };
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

  return { send, handleApi, serveStatic };
};
