'use strict';
// A stand-in crft.live for the cloud tests (cloud.js, hybrid.js, branches.js): what worker/cloud.js, worker/branches.js and the sign-in answer,
// kept in memory. The real ones are tested together with this app in the website's repo (CRFT/tests/lounge.test.mjs).
const crypto = require('node:crypto');
const http = require('node:http');
const vault = require('../cloud-vault.js');

module.exports = function fakeCrft({ pcs = 5 } = {}) {
  const vaults = new Map(), queue = [], asked = [], devices = new Map(), codes = new Map(), passes = new Set(); // devices: token → machine
  let used = 0;
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const signIn = (machine) => {
    const token = `acct.${machine}.${++used}`;
    for (const [t, m] of devices) if (m === machine) devices.delete(t);
    devices.set(token, machine);
    return token;
  };
  const list = (machine) =>
    [...vaults].map(([id, v]) => ({ vault: id, name: v.name || '', currency: v.currency || '', app: v.app || '', copy_at: v.at, seen_at: v.seen || null, online: !!v.machine && Date.now() - (v.seen || 0) < 300000,
      this_pc: v.machine === machine, pc: v.machine ? 'PC ' + v.machine : '', running: !!v.machine, now: v.now || null, ready: !!v.key }));

  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      const send = (s, body, type = 'application/json', extra = {}) => { res.writeHead(s, { 'Content-Type': type, ...extra }); res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
      const url = new URL(req.url, 'http://x'), body = Buffer.concat(parts);
      const token = String(req.headers.authorization || '').replace(/^Bearer /, ''), machine = devices.get(token);
      asked.push({ method: req.method, path: url.pathname, token, body });
      // the owner's browser, signed in at crft.live or not (crft.browser), going to play.crft.live/start
      if (url.pathname === '/api/play-pass') {
        const code = crypto.randomBytes(32).toString('base64url');
        if (crft.browser) codes.set(code, url.searchParams.get('challenge'));
        return send(303, {}, undefined, { Location: `${crft.host}/start?${crft.browser ? 'code=' + code : 'in=no'}` });
      }
      if (url.pathname === '/api/app/play-pass') {
        const b = JSON.parse(body.toString()), ok = codes.get(b.code) === sha(b.verifier), pass = 'pass-' + b.code;
        codes.delete(b.code);
        if (ok) passes.add(pass);
        return ok ? send(200, { ok: true, pass }) : send(403, { ok: false, error: 'Sign in again.', error_ar: 'ادخل تاني.' });
      }
      if (url.pathname === '/api/app/branches' || url.pathname === '/api/app/activate') { // a lounge with no PC (cloud-host/start.js)
        const b = JSON.parse(body.toString()), signs = url.pathname.endsWith('activate');
        if (b.pass) { if (!passes.has(b.pass)) return send(401, { ok: false, error: 'Sign in again.', error_ar: 'ادخل تاني.' }); Object.assign(b, crft.browser); }
        return (signs ? account.activate(b.app, b.machine, b.username, b.password, b.label, { branch: b.branch }) : account.branches(b.app, b.machine, b.username, b.password, b.open))
          .then((a) => send(a.status, { ...a, username: b.username, plan: crft.plan }));
      }
      const pc = () => machine || (send(401, { ok: false, error: 'This PC is not signed in to a crft account.' }), null);
      if (url.pathname === '/api/app/refresh') { // the sign-in is renewed, or the account was switched off
        const b = JSON.parse(body.toString());
        if (crft.off || !devices.has(b.token)) return send(403, { ok: false, error: 'This account is switched off. Contact crft.' });
        const token = b.token.replace(/\.r$/, '') + '.r';
        devices.set(token, devices.get(b.token));
        return send(200, { ok: true, token, plan: crft.plan });
      }
      if (url.pathname === '/api/cloud/branches') return pc() && send(200, { ok: true, now: Date.now(), today: new Date().toLocaleDateString('sv'), name: 'Beans', pcs, used: devices.size, branches: list(machine) });
      if (url.pathname === '/api/cloud/report') {
        if (!pc()) return;
        const from = url.searchParams.get('from'), to = url.searchParams.get('to'), only = url.searchParams.get('vault');
        return send(200, { ok: true, from, to, branches: list(machine).filter((b) => !only || b.vault === only).map((b) => {
          const days = [...(vaults.get(b.vault).days || new Map()).values()].filter((d) => d.day >= from && d.day <= to), sums = {};
          for (const d of days) for (const [k, n] of Object.entries(d.sums)) sums[k] = Math.round(((sums[k] || 0) + n) * 100) / 100;
          return { ...b, counted: days.length, sums, days: days.map((d) => ({ day: d.day, sales: d.sums.sales, orders: d.sums.orders, net: d.sums.net })),
            ...(only ? { detail: { methods: days.flatMap((d) => d.detail.methods || []), items: days.flatMap((d) => d.detail.items || []), cashiers: days.flatMap((d) => d.detail.cashiers || []) } } : {}) };
        }) });
      }
      const m = /^\/api\/cloud\/vault\/([0-9a-f]{64})(?:\/(owner|branch|queue)(?:\/([0-9a-f-]+)\/done)?)?$/.exec(url.pathname);
      if (!m) return send(404, { ok: false, error: 'Not found' });
      const [, id, what, qid] = m, v = vaults.get(id);
      if (what === 'queue') {
        if (!v) return send(404, { ok: false, error: 'There is no cloud copy for this key yet.' });
        if (sha(String(req.headers['x-crft-write'] || '')) !== v.write) return send(403, { ok: false });
        if (req.method === 'GET') {
          if (url.searchParams.get('pc') === '1') v.seen = Date.now();
          const pending = url.searchParams.get('state') === 'pending';
          return send(200, { ok: true, changes: queue.filter((c) => c.vault === id && (!pending || c.state === 'pending')), pc_seen_at: v.seen || null, copy_at: v.at });
        }
        if (!qid) { const c = { id: crypto.randomUUID(), vault: id, state: 'pending', data: body.toString('base64') }; queue.push(c); return send(200, { ok: true, id: c.id }); }
        const c = queue.find((x) => x.id === qid && x.state === 'pending');
        if (!c) return send(404, { ok: false });
        Object.assign(c, { state: 'done', result: body.toString('base64') });
        return send(200, { ok: true });
      }
      if (req.method === 'GET' && !what)
        return v ? send(200, v.bytes, 'application/octet-stream', { 'X-Crft-Uploaded': new Date(v.at).toISOString() }) : send(404, { ok: false, error: 'There is no cloud copy for this key yet.' });
      if (!pc()) return;
      if (what === 'owner') return v ? send(200, { ok: true, account: 7, machine, app: 'play', plan: crft.plan }) : send(404, { ok: false });
      if (what === 'branch') {
        const b = JSON.parse(body.toString());
        if (!v) return send(404, { ok: false, error: 'The copy comes first.' });
        if (vault.vaultId(Buffer.from(b.key, 'base64url')) !== id) return send(400, { ok: false, error: 'wrong key' });
        const { days, ...rest } = b;
        Object.assign(v, rest);
        v.days ||= new Map();
        for (const d of days) v.days.set(d.day, d);
        return send(200, { ok: true });
      }
      if (req.method === 'PUT') {
        if (v?.machine && v.machine !== machine) return send(409, { ok: false, elsewhere: true, error: 'Another PC runs this branch.', error_ar: 'جهاز تاني مشغّل الفرع ده.' });
        for (const o of vaults.values()) if (o.machine === machine) o.machine = '';
        vaults.set(id, { ...v, bytes: body, at: Math.max(Date.now(), (v?.at || 0) + 1), seen: Date.now(), machine, write: req.headers['x-crft-write-hash'] || v?.write });
        return send(200, { ok: true });
      }
      if (req.method === 'DELETE') return vaults.delete(id) ? send(200, { ok: true }) : send(404, { ok: false });
      send(405, {});
    });
  });

  // account.js as desktop/branch-setup.js uses it
  const wrong = { ok: false, status: 403, error: 'Wrong username or password.', error_ar: 'اسم المستخدم أو الباسورد غلط.' };
  const account = {
    async branches(app, machine, username, password, open) {
      if (password !== 'right') return wrong;
      return { ok: true, status: 200, name: 'Beans', pcs, used: devices.size, known: [...devices.values()].includes(machine), branches: list(machine),
        ...(vaults.get(open)?.key ? { branch: { vault: open, key: vaults.get(open).key } } : {}) };
    },
    async verifyLoungeOwner(machine, token, username, password) {
      if (password !== 'right') return wrong;
      return devices.get(token) === machine ? { ok: true, status: 200 } : { ok: false, status: 403, error: 'Recovery could not be verified.' };
    },
    isToken: (t) => String(t).includes('.'),
    async activate(app, machine, username, password, label, more = {}) {
      if (password !== 'right') return wrong;
      const from = more.branch === 'new' ? '' : more.branch, v = from && vaults.get(from);
      if (from && !v?.key) return { ok: false, status: 404, error: 'That branch is not on this account.' };
      const opens = more.branch && more.branch !== 'new';
      if (opens && v.machine !== machine) for (const [t, m] of devices) if (m === v.machine) devices.delete(t);
      if (![...devices.values()].includes(machine) && devices.size >= pcs) return { ok: false, status: 403, error: 'No free place.', error_ar: 'مفيش مكان.' };
      if (more.branch) for (const o of vaults.values()) if (o.machine === machine) o.machine = '';
      if (opens) v.machine = machine;
      return { ok: true, status: 200, token: signIn(machine), today: '2027-01-01' };
    },
  };
  const crft = { off: false, plan: 'max', server, vaults, queue, asked, devices, signIn, account, url: () => `http://127.0.0.1:${server.address()?.port || 9}` };
  return crft;
};
