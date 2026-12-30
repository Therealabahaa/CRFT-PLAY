'use strict';

const crypto = require('node:crypto');

/* 🔗 Linked devices, and what each one is for.
   On the lounge Wi-Fi: a tablet (or a second computer) can't even see the sign-in screen until the owner makes a one-time code on the lounge PC
   (Settings → Linked devices) and it is typed on that tablet; the tablet then keeps its own secret key and sends it with every request. A code
   lasts 10 minutes, links one device, and is thrown away after 5 wrong tries. Unlinking a device locks it out at once, even if someone is signed
   in on it. On the crft server the devices are kept by the host (cloud-host/mains.js), which says with each request which one it is.
   A device has a job:
     ''        cashier: everything the person signed in may do (every device linked before 1.18.0)
     'waiter'  attendant: whoever signs in, only what an attendant may do
     'kitchen' the buffet's screen: the orders to make and nothing else, with nobody signed in */
const JOBS = ['', 'waiter', 'kitchen'];
const KITCHEN_MAY = [
  ['GET', /^\/api\/(me|login-info|public\/info|prep|prep\/cancellations|events)$/],
  ['POST', /^\/api\/orders\/\d+\/prep$/],
  ['POST', /^\/api\/prep\/cancellations\/\d+\/ack$/],
];
const kitchenMay = (method, pathname) => KITCHEN_MAY.some(([m, re]) => m === method && re.test(pathname));
// what the buffet's screen is told of an order: what to make and for whom, no money and no phone numbers
const forKitchen = (o) => ({
  id: o.id,
  number: o.number,
  created_at: o.created_at,
  prep: o.prep,
  prep_ready_at: o.prep_ready_at,
  online: o.online,
  type: o.type,
  source: o.source,
  status: o.status,
  payment_status: o.payment_status,
  account_id: o.account_id,
  table_id: o.table_id,
  table_name: o.table_name,
  guest_name: o.guest_name,
  staff_drink: !!o.staff_drink,
  note: o.note,
  items: o.items.map(({ name, qty, to_go, options, note, grams, offer_name }) => ({
    name,
    qty,
    to_go,
    note,
    grams,
    offer_name,
    options: options.map((x) => ({ name: x.name })),
  })),
});

function devices({
  db,
  route,
  str,
  HttpError,
  messageText,
  isLoopback,
  main,
  remote, // devices on the lounge network may open the app at all
  waitersOn,
  asSessionUser,
  broadcast,
  waNotify,
  waWhen,
}) {
  const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
  const one = (id) => db.prepare('SELECT id, name, job FROM devices WHERE id = ?').get(Number(id));
  // (tests can only make a request stricter, never looser)
  const fromNetwork = (req) =>
    !isLoopback(req.socket.remoteAddress) ||
    (process.env.KUR_TEST_REMOTE === '1' && req.headers['x-test-remote'] === '1');
  function linkedDevice(req, query) {
    const key = String(req.headers['x-crft-device'] || query.device || '');
    if (!key || key.length > 100) return null;
    const d = db.prepare('SELECT id, name, job, last_seen FROM devices WHERE token_hash = ?').get(hash(key));
    if (d && (!d.last_seen || Date.now() - new Date(d.last_seen.replace(' ', 'T') + 'Z') > 60000))
      db.prepare(`UPDATE devices SET last_seen = datetime('now') WHERE id = ?`).run(d.id);
    return d || null;
  }
  // which linked device asks: { key, id, job }, or null for the lounge PC and the owner's own link
  function deviceOf(req, query = {}) {
    if (fromNetwork(req)) {
      const d = linkedDevice(req, query);
      return d && { key: 'w' + d.id, id: d.id, job: d.job };
    }
    const id = main && Number(req.headers['x-crft-tablet']); // only the crft host can say this: it takes the header off what comes from outside
    if (!id) return null;
    const job = String(req.headers['x-crft-job'] || '');
    return { key: 't' + id, id, job: JOBS.includes(job) ? job : 'kitchen' };
  }
  // who is at work on a device with this job
  function as(job, user) {
    if (job === 'kitchen')
      return {
        id: 0,
        name: messageText('Buffet screen'),
        role: 'kitchen',
        owner: false,
        perms: {},
        title: 'kitchen',
      };
    if (job !== 'waiter' || !user || user.role === 'waiter') return user;
    const { id, name, must_change_pin } = user;
    return asSessionUser({ id, name, must_change_pin, role: 'waiter', custom_role_id: null });
  }
  function wantedJob(job) {
    job = String(job ?? '');
    if (!JOBS.includes(job)) throw new HttpError(400, messageText('Choose what this device is for'));
    if (job === 'waiter' && !waitersOn())
      throw new HttpError(400, messageText('Switch on the rooms first (Settings → Sales → Service)'));
    return job;
  }

  // An order rung up on a device and not sent lives only on that device: it says how many items, so the owner is warned before removing it.
  const unsent = new Map(); // device → { items, at }
  route('POST', '/api/devices/unsent', 'public', ({ req, query, body }) => {
    const d = deviceOf(req, query),
      items = Math.min(9999, Math.max(0, Math.trunc(Number(body.items)) || 0));
    if (d && items) unsent.set(d.key, { items, at: Date.now() });
    else if (d) unsent.delete(d.key);
    return { ok: true };
  });
  function replaced(key) {
    unsent.delete(key);
    broadcast('device'); // the old one asks, and is locked out
  }
  const unsentOn = (key) => {
    const u = unsent.get(key);
    return u && Date.now() - u.at < 12 * 3600e3 ? u.items : 0;
  };

  const canLinkHere = (user, req) => !!user?.owner && !fromNetwork(req) && !req.headers['x-crft-remote-link'];
  function requireMainPC(user, req) {
    if (!canLinkHere(user, req)) throw new HttpError(403, messageText('Access denied'));
  }
  let code = null; // { code, until, tries, by, job, replaces }
  route('POST', '/api/devices/code', [], ({ user, req, body }) => {
    requireMainPC(user, req);
    const old = body.replaces ? one(body.replaces) : null; // a new device takes over the name and the job of this one
    if (body.replaces && !old) throw new HttpError(404, messageText('Not found'));
    code = {
      code: String(crypto.randomInt(100000, 1000000)),
      until: Date.now() + 10 * 60000,
      tries: 0,
      by: user.name,
      job: old ? old.job : wantedJob(body.job),
      replaces: old?.id || 0,
    };
    return { code: code.code, expires_in: 600 };
  });
  route('POST', '/api/devices/link', 'public', ({ body, req }) => {
    if (!fromNetwork(req))
      throw new HttpError(400, messageText('This is the lounge computer — it doesn’t need linking'));
    if (!code || Date.now() > code.until) {
      code = null;
      throw new HttpError(
        400,
        messageText(
          'No link code is waiting, or it has run out — make a new one on the lounge computer (Settings → Linked devices)'
        )
      );
    }
    if (String(body.code ?? '').replace(/\s/g, '') !== code.code) {
      if (++code.tries >= 5) code = null;
      throw new HttpError(
        400,
        code
          ? messageText('Wrong link code')
          : messageText('Wrong link code 5 times — make a new one on the lounge computer')
      );
    }
    const { by, job, replaces } = code,
      old = replaces ? one(replaces) : null,
      name = old ? old.name : str(body.name, 40).trim();
    if (!name)
      throw new HttpError(400, messageText('Give this device a name, e.g. Tablet 1'), { needs_name: true }); // the code was right: it stays
    code = null;
    const key = crypto.randomBytes(32).toString('hex');
    let id = old?.id;
    if (old) {
      db.prepare(
        "UPDATE devices SET token_hash = ?, linked_by = ?, created_at = datetime('now'), last_seen = NULL WHERE id = ?"
      ).run(hash(key), by, id);
      replaced('w' + id);
    } else
      id = Number(
        db
          .prepare('INSERT INTO devices(name, token_hash, linked_by, job) VALUES (?,?,?,?)')
          .run(name, hash(key), by, job).lastInsertRowid
      );
    waNotify(
      'important',
      old
        ? `🔁 جهاز جديد أخد مكان «${name}» — ربطه ${by} — ${waWhen()}`
        : `🔗 تم ربط جهاز جديد: ${name} — ربطه ${by} — ${waWhen()}`
    );
    return { key, id, name };
  });
  route('GET', '/api/devices', [], ({ req, query, user }) => ({
    can_link: canLinkHere(user, req),
    active: remote(),
    this_device: fromNetwork(req) ? (linkedDevice(req, query)?.id ?? null) : null,
    devices: db
      .prepare('SELECT id, name, job, linked_by, created_at, last_seen FROM devices ORDER BY id')
      .all()
      .map((d) => ({ ...d, unsent: unsentOn('w' + d.id) })),
  }));
  route('PUT', '/api/devices/:id', [], ({ params, user, req, body }) => {
    requireMainPC(user, req);
    const d = one(params.id);
    if (!d) throw new HttpError(404, messageText('Not found'));
    const name = str(body.name, 40).trim(),
      job = body.job === d.job ? d.job : wantedJob(body.job);
    if (!name) throw new HttpError(400, messageText('Give this device a name, e.g. Tablet 1'));
    db.prepare('UPDATE devices SET name = ?, job = ? WHERE id = ?').run(name, job, d.id);
    broadcast('device');
    return { ok: true };
  });
  route('DELETE', '/api/devices/:id', [], ({ params, user, req }) => {
    requireMainPC(user, req);
    const id = Number(params.id);
    if (!db.prepare('DELETE FROM devices WHERE id = ?').run(id).changes)
      throw new HttpError(404, messageText('Not found'));
    if (code?.replaces === id) code = null;
    unsent.delete('w' + id);
    broadcast('device');
    return { ok: true };
  });

  return {
    fromNetwork,
    linkedDevice,
    deviceOf,
    as,
    wantedJob,
    canLinkHere,
    requireMainPC,
    unsentOn,
    replaced,
    free: new Set(['/api/devices/link', '/api/public/info']), // all an unlinked device may ask
  };
}

module.exports = Object.assign(devices, { JOBS, kitchenMay, forKitchen });
