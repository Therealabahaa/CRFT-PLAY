'use strict';

const crypto = require('node:crypto');
const { HttpError, str } = require('../validation');

// Tablets and other computers allowed to open crft Play.
module.exports = function linkedDevices({ isLoopback, db, messageText, route, waNotify, waWhen, REMOTE }) {
  /* 🔗 Linking a device. A tablet (or a second computer) on the lounge Wi-Fi can't even see the sign-in screen until someone signed in on an
   allowed screen (the owner or a manager) makes a one-time code in Settings and it is typed on that tablet: the tablet then keeps its own
   secret key and sends it with every request. A code lasts 10 minutes, links one device, and is thrown away after 5 wrong tries. Unlinking a
   device in Settings locks it out at once, even if someone is signed in on it. */
  const deviceHash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
  const fromNetwork = (req) =>
    !isLoopback(req.socket.remoteAddress) ||
    (process.env.KUR_TEST_REMOTE === '1' && req.headers['x-test-remote'] === '1'); // (tests can only make a request stricter, never looser)
  function linkedDevice(req, query) {
    const key = String(req.headers['x-crft-device'] || query.device || '');
    if (!key || key.length > 100) return null;
    const d = db.prepare('SELECT id, name, last_seen FROM devices WHERE token_hash = ?').get(deviceHash(key));
    if (d && (!d.last_seen || Date.now() - new Date(d.last_seen.replace(' ', 'T') + 'Z') > 60000))
      db.prepare(`UPDATE devices SET last_seen = datetime('now') WHERE id = ?`).run(d.id);
    return d || null;
  }
  const DEVICE_FREE = new Set(['/api/devices/link', '/api/public/info']); // all an unlinked device may ask
  let linkCode = null; // { code, until, tries, by }
  function canLinkHere(user, req) {
    return !!user?.owner && !fromNetwork(req) && !req.headers['x-crft-remote-link'];
  }
  function requireMainPC(user, req) {
    if (!canLinkHere(user, req)) throw new HttpError(403, messageText('Access denied'));
  }
  route('POST', '/api/devices/code', [], ({ user, req }) => {
    requireMainPC(user, req);
    linkCode = {
      code: String(crypto.randomInt(100000, 1000000)),
      until: Date.now() + 10 * 60000,
      tries: 0,
      by: user.name,
    };
    return { code: linkCode.code, expires_in: 600 };
  });
  route('POST', '/api/devices/link', 'public', ({ body, req }) => {
    if (!fromNetwork(req))
      throw new HttpError(400, messageText('This is the lounge computer — it doesn’t need linking'));
    const name = str(body.name, 40).trim(),
      code = String(body.code ?? '').replace(/\s/g, '');
    if (!name) throw new HttpError(400, messageText('Give this device a name, e.g. Tablet 1'));
    if (!linkCode || Date.now() > linkCode.until) {
      linkCode = null;
      throw new HttpError(
        400,
        messageText(
          'No link code is waiting, or it has run out — make a new one on the lounge computer (Settings → Linked devices)'
        )
      );
    }
    if (code !== linkCode.code) {
      if (++linkCode.tries >= 5) linkCode = null;
      throw new HttpError(
        400,
        linkCode
          ? messageText('Wrong link code')
          : messageText('Wrong link code 5 times — make a new one on the lounge computer')
      );
    }
    const key = crypto.randomBytes(32).toString('hex'),
      by = linkCode.by;
    linkCode = null;
    const id = Number(
      db
        .prepare('INSERT INTO devices(name, token_hash, linked_by) VALUES (?,?,?)')
        .run(name, deviceHash(key), by).lastInsertRowid
    );
    waNotify('important', `🔗 تم ربط جهاز جديد: ${name} — ربطه ${by} — ${waWhen()}`);
    return { key, id, name };
  });
  route('GET', '/api/devices', [], ({ req, query, user }) => ({
    can_link: canLinkHere(user, req),
    active: REMOTE(),
    this_device: fromNetwork(req) ? (linkedDevice(req, query)?.id ?? null) : null,
    devices: db.prepare('SELECT id, name, linked_by, created_at, last_seen FROM devices ORDER BY id').all(),
  }));
  route('DELETE', '/api/devices/:id', [], ({ params, user, req }) => {
    requireMainPC(user, req);
    if (!db.prepare('DELETE FROM devices WHERE id = ?').run(Number(params.id)).changes)
      throw new HttpError(404, messageText('Not found'));
    return { ok: true };
  });

  return { fromNetwork, linkedDevice, DEVICE_FREE, canLinkHere, requireMainPC };
};
