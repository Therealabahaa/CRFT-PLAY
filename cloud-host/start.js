'use strict';
/* 📱 A lounge with no PC (play.crft.live/start): the owner signs in on a tablet with their crft account, and starts a lounge whose main copy is here
   (mains.js), or connects this tablet to one that is here already. The same page sets a new owner password when it was forgotten.
   crft.live checks the username and password every time; nothing of them is kept here. Signed in on crft.live already, nothing is typed: crft.live
   gives this browser a pass of 30 minutes (hand, take), that lists the account's lounges and starts a new one, and nothing else. */
const crypto = require('node:crypto');
const vault = require('../cloud-vault.js');

const WINDOW = 15 * 60e3, TRIES = 20;

module.exports = function start({ db, CRFT, APP_VERSION, mains, HostError, log }) {
  // machine: a lounge with no PC still has a place on the crft account. It is kept until the lounge is up, so a second try does not take another place.
  db.exec('CREATE TABLE IF NOT EXISTS starts (username TEXT PRIMARY KEY, machine TEXT NOT NULL)');
  const wrong = new Map(), busy = new Set();
  const newMachine = () => crypto.randomBytes(8).toString('hex').toUpperCase().match(/.{4}/g).join('-');
  const clean = (s, n) => String(s ?? '').trim().slice(0, n);

  async function crft(path, b, body) {
    const who = b.pass ? { pass: b.pass } : { username: b.username, password: b.password };
    let r;
    try { r = await vault.request('POST', `${CRFT()}/api/app/${path}`, { body: Buffer.from(JSON.stringify({ app: 'play', version: APP_VERSION, ...who, ...body })), headers: { 'Content-Type': 'application/json' }, timeout: 20000 }); }
    catch { throw new HostError(502, 'crft.live did not answer. Try again in a minute.', 'crft.live مردش. جرّب تاني بعد دقيقة.'); }
    let a = {};
    try { a = JSON.parse(r.body.toString()); } catch { /* not crft.live's own answer */ }
    if (r.status !== 200 || !a.ok) throw Object.assign(new HostError(r.status >= 400 ? r.status : 502, a.error || 'crft.live did not answer. Try again in a minute.', a.error_ar || 'crft.live مردش. جرّب تاني بعد دقيقة.'), { login: r.status === 403 });
    return a;
  }
  const notMax = () => new HostError(403, 'A lounge with no PC is in the Max plan. Ask crft to upgrade.', 'المحل من غير جهاز في باقة Max. اطلب من crft ترقية.');
  // someone guessing passwords from one place is stopped here too (crft.live counts them for each username)
  async function signIn(ip, b) {
    if (b.pass) {
      const a = await crft('branches', b, { machine: newMachine() });
      if (a.plan !== 'max') throw notMax();
      return { a, name: String(a.username).toLowerCase() };
    }
    const w = wrong.get(ip), now = Date.now();
    if (w && w.until > now && w.n >= TRIES) throw new HostError(429, 'Too many tries. Wait 15 minutes.', 'محاولات كتير. استنى ربع ساعة.');
    if (typeof b.username !== 'string' || typeof b.password !== 'string' || !b.username.trim() || !b.password || b.username.length > 60 || b.password.length > 1024) throw new HostError(400, 'Type the username and password.', 'اكتب اسم المستخدم وكلمة السر.');
    const name = b.username.trim().toLowerCase();
    try {
      const a = await crft('branches', b, { machine: db.prepare('SELECT machine FROM starts WHERE username = ?').get(name)?.machine || newMachine() });
      if (a.plan !== 'max') throw notMax();
      return { a, name };
    } catch (e) {
      if (e.login) { if (wrong.size > 5000) wrong.clear(); wrong.set(ip, w && w.until > now ? { ...w, n: w.n + 1 } : { n: 1, until: now + WINDOW }); }
      throw e;
    }
  }
  const pinOk = (p) => typeof p === 'string' && p.length >= 4 && p.length <= 40 && p === p.trim();
  const needPin = () => new HostError(400, 'The password needs at least 4 characters, with no space at the start or end.', 'كلمة السر لازم 4 حروف أو أرقام على الأقل، من غير مسافة في الأول أو الآخر.');

  const calls = {
    // which lounges this account has here
    async look(ip, b) {
      const { a } = await signIn(ip, b), all = a.branches || [];
      return {
        name: a.name || '',
        username: a.username || '',
        lounges: all.filter((x) => mains.has(x.vault)).map((x) => ({ vault: x.vault, name: x.name || '' })),
        elsewhere: all.filter((x) => !mains.has(x.vault) && x.running).map((x) => x.name || ''),
        // each running lounge is paid for, and takes one of the account's places, like a PC
        full: (!!a.paid_branches && all.filter((x) => x.running).length >= a.paid_branches) || (!!a.pcs && a.used >= a.pcs),
      };
    },
    // this tablet sells for that lounge: it gets a name, and the owner password is typed; with a pin: the owner forgot theirs, and this is the new one
    async open(ip, b) {
      const { a } = await signIn(ip, b), it = (a.branches || []).find((x) => x.vault === b.vault);
      if (!it || !mains.has(it.vault)) throw new HostError(404, 'That lounge is not here any more. Sign in again.', 'المحل ده مبقاش هنا. ادخل تاني.');
      const name = clean(b.device, 40);
      if (!name) throw new HostError(400, 'Give this device a name.', 'اكتب اسم للجهاز ده.');
      if (b.pin !== undefined) {
        if (b.pass) throw new HostError(400, 'Type the username and password.', 'اكتب اسم المستخدم وكلمة السر.'); // a new owner password needs the account's own
        if (!pinOk(b.pin)) throw needPin();
        await mains.tell(it.vault, 'owner', { pin: b.pin });
        log('the owner password was set again for', it.vault.slice(0, 8));
      } else { // the crft account alone does not link a device: the lounge's own owner password is asked for too
        if (typeof b.owner !== 'string' || !b.owner) throw new HostError(400, 'Type the lounge’s owner password.', 'اكتب كلمة سر مالك المحل.');
        const { ok, wait } = await mains.askMain(it.vault, 'door', { pin: b.owner.slice(0, 40) });
        if (!ok) throw wait ? new HostError(429, 'Too many wrong tries. Wait a minute.', 'محاولات غلط كتير. استنى دقيقة.') : new HostError(403, 'Wrong owner password.', 'كلمة سر المالك غلط.');
      }
      return { session: mains.tablets.add(it.vault, { name, device: b.from, sid: b.sid }) };
    },
    async new(ip, b) {
      const lounge = clean(b.lounge, 60);
      if (!lounge) throw new HostError(400, 'Type the lounge’s name.', 'اكتب اسم المحل.');
      if (!pinOk(b.pin)) throw needPin();
      const { name } = await signIn(ip, b);
      if (busy.has(name)) throw new HostError(409, 'Your lounge is being made. Wait a minute.', 'المحل بتاعك بيتعمل. استنى دقيقة.');
      busy.add(name);
      try {
        mains.room();
        const machine = db.prepare('SELECT machine FROM starts WHERE username = ?').get(name)?.machine || newMachine();
        db.prepare('INSERT INTO starts VALUES (?, ?) ON CONFLICT(username) DO UPDATE SET machine = excluded.machine').run(name, machine);
        const { token } = await crft('activate', b, { machine, label: 'Tablet, no PC', branch: 'new', plan_token: true });
        const v = await mains.create({ machine, tz: b.tz, token, lounge, pin: b.pin, language: b.language });
        db.prepare('DELETE FROM starts WHERE username = ?').run(name);
        log('a lounge with no PC', v.slice(0, 8));
        return { session: mains.tablets.add(v, { name: clean(b.device, 40), device: b.from }) };
      } finally { busy.delete(name); }
    },
  };
  const random = () => crypto.randomBytes(32).toString('base64url');
  return {
    // pass: the one this browser got below. What is typed on the page comes first.
    call: (what, ip, { pass: _, ...b }, pass) => (Object.hasOwn(calls, what) ? calls[what](ip, b.username === undefined && pass ? { ...b, pass } : b) : null),
    // the browser goes to crft.live and comes back with a code that only works with this verifier
    hand() {
      const verifier = random();
      return { verifier, to: `${CRFT()}/api/play-pass?challenge=${crypto.createHash('sha256').update(verifier).digest('hex')}` };
    },
    take: (verifier, code) => crft('play-pass', {}, { verifier, code }).then((a) => a.pass),
  };
};
