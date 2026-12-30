'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const zlib = require('node:zlib');
const { schemaOf, plainly, follow, makeEqual, diff, saveCopy, outline } = require('./rows');

// 🏪 The lounge's PC once its main copy is on the crft server (main.js there). It keeps the whole lounge on this PC too:
//   - looking at anything uses the copy here, so the screens are as quick as before;
//   - doing anything goes to the main copy first, and what it wrote comes back with the answer and is written here;
//   - no internet: everything goes on here. The first thing done saves how the lounge stood (till-base.db). When the internet is back, what
//     changed since goes to the main copy as rows (merge.js), this copy goes back to how it stood, and takes everything from the main copy.
//     Nothing is lost if the PC is switched off in between: both files stay, and it carries on from them.
const NEEDS_MAIN = [
  /^\/api\/(online-menu|connections|payment-links|whatsapp|remote-link|branches|tablets)(\/|$)/,
  /^\/api\/reports\/telegram$/,
  /^\/api\/cloud(\/upload)?$/,
];
const HERE = [
  /^\/api\/(backup|devices)(\/|$)/,
  /^\/api\/pdf$/,
  /^\/api\/cloud\/main$/,
  /^\/api\/rooms\/consoles\/(find|account)$/, // only this PC can reach the PlayStations (backend/lounge/consoles.js)
  /^\/api\/rooms\/\d+\/console(\/|$)/,
];
const NOT_NOW = /^\/api\/data\//; // bringing another lounge's data in belongs to the main copy
const EVENTS = [
  'menu',
  'orders',
  'tables',
  'settings',
  'users',
  'expenses',
  'prep',
  'phone',
  'attendance',
];
const LATE_SLIP = 15 * 60e3; // a buffet ticket older than this is not printed when the PC comes back on

class Unreachable extends Error {}

module.exports = function till({
  db,
  dataDir,
  app,
  HttpError,
  messageText,
  broadcast,
  afterRows,
  printSoon, // the lounge's printer has something to do
  asked: askedOfPc, // a tablet on the main copy wants something only this PC can do
  makePdf, // (html) → bytes
  viaTillPrinter,
  logError,
}) {
  const file = (name) => path.join(dataDir, `till-${name}.db`),
    BASE = file('base'), // how the lounge stood when the internet went
    FROM = file('from'), // …and after a merge whose answer never came
    SENT = file('sent');
  const remove = (...files) => files.forEach((f) => fs.rmSync(f, { force: true }));

  const state = Object.fromEntries(
    db
      .prepare("SELECT k, v FROM till_state WHERE k NOT LIKE 'merge:%'")
      .all()
      .map((r) => [r.k, JSON.parse(r.v)])
  );
  const write = db.prepare(
    'INSERT INTO till_state(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'
  );
  function save(more) {
    for (const [k, v] of Object.entries(more)) write.run(k, JSON.stringify(v));
    Object.assign(state, more);
  }
  let online = false,
    problem = '',
    stopped = false,
    joining = false,
    checked = false,
    busy = 0, // work going on here with no internet
    pulling = null,
    gate = null;
  const active = () => !!state.on;

  // --- talking to the main copy ---
  const agents = {
    'http:': new http.Agent({ keepAlive: true }),
    'https:': new https.Agent({ keepAlive: true }),
  };
  function call(what, body, { timeout = 8000, signal, raw = false } = {}) {
    return new Promise((ok, no) => {
      const u = new URL(`${state.url}/till/${what}`),
        data = Buffer.from(JSON.stringify(body || {})),
        fail = (e) => no(new Unreachable(e?.message || 'no answer'));
      const req = (u.protocol === 'http:' ? http : https).request(
        u,
        {
          method: 'POST',
          agent: agents[u.protocol],
          signal,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': data.length,
            'Accept-Encoding': 'gzip',
            'X-Crft-Till': state.token,
          },
        },
        (res) => {
          const parts = [];
          res.on('data', (d) => parts.push(d));
          res.on('error', fail);
          res.on('end', () => {
            clearTimeout(late);
            try {
              let bytes = Buffer.concat(parts);
              if (res.headers['content-encoding'] === 'gzip') bytes = zlib.gunzipSync(bytes);
              if (res.statusCode === 200)
                return ok(raw ? { bytes, headers: res.headers } : JSON.parse(bytes.toString('utf8')));
              let said = {};
              try {
                said = JSON.parse(bytes.toString('utf8'));
              } catch {
                /* not ours */
              }
              if (said.removed) problem = said.error;
              fail(new Error(said.error || 'the crft server answered ' + res.statusCode));
            } catch (e) {
              fail(e);
            }
          });
        }
      );
      const late = setTimeout(() => req.destroy(new Error('no answer in time')), timeout);
      req.on('error', (e) => {
        clearTimeout(late);
        // a kept line the other side had just closed: asking again is safe, every call is done once
        if (req.reusedSocket && e.code === 'ECONNRESET')
          return call(what, body, { timeout, signal, raw }).then(ok, no);
        fail(e);
      });
      req.end(data);
    });
  }

  // --- the main copy's rows, written here ---
  let schema = null;
  const slips = new Map(); // a slip's number there → here, until its result was told
  function takeSlip(job, at) {
    if (Date.now() - at > LATE_SLIP) return slips.set(job.id, null);
    const taken = db
      .prepare("SELECT 1 FROM order_print_jobs WHERE id = ? AND status IN ('queued', 'sending')")
      .get(job.id);
    const row = { ...job, status: 'queued', id: taken ? null : job.id },
      cols = Object.keys(row).filter((c) => schema.order_print_jobs.cols.includes(c));
    const r = db
      .prepare(
        `INSERT OR REPLACE INTO order_print_jobs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
      )
      .run(...cols.map((c) => row[c]));
    slips.set(job.id, Number(r.lastInsertRowid));
  }
  const slipResults = () =>
    [...slips].flatMap(([id, here]) => {
      if (here === null) return [{ id, status: 'failed', error: 'The lounge PC was off' }];
      const j = db.prepare('SELECT status, error FROM order_print_jobs WHERE id = ?').get(here);
      return !j || ['queued', 'sending'].includes(j.status) ? [] : [{ id, status: j.status, error: j.error }];
    });
  function writeEntries(list) {
    for (const e of list) {
      if (e.seq <= state.seq) continue;
      if (e.seq !== state.seq + 1)
        throw new Error(`the main copy’s changes jump from ${state.seq} to ${e.seq}`);
      follow(db, e.ops, schema);
      for (const x of e.events) if (x.print) takeSlip(x.print, e.at);
      save({ seq: e.seq });
    }
  }
  function announce(list) {
    if (list.some((e) => e.ops.length)) afterRows();
    for (const e of list)
      for (const x of e.events) {
        if (x.type) broadcast(x.type, x.data);
        if (x.print) printSoon();
        if (x.pc && Date.now() - e.at < 60e3) askedOfPc(x.pc);
        if (x.pdf && Date.now() - e.at < 60e3) void sendPdf(x.pdf);
      }
  }
  async function sendPdf({ id, html }) {
    let answer;
    try {
      answer = { id, data: Buffer.from(await makePdf(html)).toString('base64') };
    } catch (e) {
      answer = { id, error: String(e.message || e) };
    }
    await call('pdf', answer, { timeout: 60e3 }).catch(() => {});
  }
  const refreshAll = () => {
    afterRows();
    for (const t of EVENTS) broadcast(t);
  };
  const asked = new Map(); // what was sent and has no answer yet: op → over
  const mustNot = () => {
    if (state.offline) throw new Unreachable('working on this PC meanwhile');
  };
  async function take(answer) {
    mustNot(); // this copy is ahead of the main one now: bringBack sorts it out
    if (answer.copy) return freshCopy();
    let list = (answer.entries || []).filter((e) => e.seq > state.seq);
    // Work of this PC that is still waiting for its answer: if the answer never comes it is done again here, so it must not be here already.
    for (let e; (e = list.find((x) => asked.has(x.op))); ) {
      await asked.get(e.op);
      mustNot();
      list = list.filter((x) => x.seq > state.seq);
    }
    if (!list.length) return;
    try {
      const before = state.seq;
      try {
        plainly(db, () => writeEntries(list));
      } catch (e) {
        state.seq = before;
        throw e;
      }
    } catch (e) {
      logError('the main copy’s changes did not fit here: taking a fresh copy', e);
      return freshCopy();
    }
    announce(list);
  }

  let copying = null;
  function freshCopy(more = null) {
    return (copying ??= (async () => {
      const r = await call('copy', {}, { timeout: 5 * 60e3, raw: true }),
        got = file('copy');
      fs.writeFileSync(got, zlib.gunzipSync(r.bytes));
      const before = { ...state };
      try {
        if (!more) mustNot();
        makeEqual(db, got, () =>
          save({ seq: Number(r.headers['x-till-seq']), epoch: r.headers['x-till-epoch'], app, ...more })
        );
      } catch (e) {
        Object.assign(state, before);
        throw e;
      } finally {
        remove(got, got + '-journal');
      }
      refreshAll();
    })().finally(() => (copying = null)));
  }

  // The rooms' clocks go by the main copy's time. A PC whose own clock is wrong would charge a room started here and stopped on a tablet wrongly.
  // Kept for the time with no internet.
  function setClock(now) {
    const off = Number(now) - Date.now();
    if (Number.isFinite(off) && Math.abs(off - (state.skew || 0)) > 1500) save({ skew: Math.abs(off) > 1500 ? off : 0 });
  }

  // --- the connection ---
  function connection(on, why = '') {
    if (on) problem = '';
    if (online === on) return;
    online = on;
    if (!on) {
      logError('the main copy cannot be reached: working on this PC. ' + why);
      pulling?.abort();
    }
    broadcast('till');
  }
  async function loop() {
    let missed = 0;
    while (!stopped && active()) {
      try {
        pulling = new AbortController();
        const printed = slipResults(),
          wait = online && !state.offline ? 25e3 : 0;
        const r = await call(
          'pull',
          { till: state.till, since: state.seq, epoch: state.epoch, wait, printed },
          { timeout: wait + 8000, signal: pulling.signal }
        );
        for (const j of printed) slips.delete(j.id);
        setClock(r.now);
        if (state.offline) await bringBack();
        else await take(r);
        if (!checked) await check();
        connection(true);
        missed = 0;
        if (!wait || r.entries?.length) continue;
      } catch (e) {
        if (stopped || !active()) return;
        if (online && missed++ < 1) continue; // once is a hiccup
        connection(false, e.message);
        if (!(e instanceof Unreachable)) logError('the main copy', e);
        await new Promise((ok) => setTimeout(ok, Number(process.env.KUR_TILL_RETRY) || 3000).unref?.());
      }
    }
  }
  // once after starting: does this copy hold what the main copy holds?
  async function check() {
    if (state.app !== app) await freshCopy();
    const there = await call('look', {}, { timeout: 20e3 });
    if (there.seq === state.seq && there.epoch === state.epoch) {
      const here = outline(db),
        off = Object.keys(here).filter((t) => t in there.outline && here[t] !== there.outline[t]);
      if (off.length) {
        logError('this copy is not the same as the main one (' + off.join(', ') + '): taking a fresh copy');
        await freshCopy();
      }
    }
    checked = true;
  }

  // --- working with no internet, and coming back ---
  function startOffline() {
    if (state.offline) return;
    remove(BASE, FROM, SENT);
    saveCopy(db, BASE);
    save({
      offline: true,
      base_seq: state.seq,
      merge: '',
      after: '',
      last_order: db.prepare('SELECT COALESCE(MAX(id), 0) n FROM orders').get().n,
      since: Date.now(),
    });
  }
  async function bringBack() {
    let open;
    gate = new Promise((ok) => (open = ok)); // new work waits a moment; what is going on ends first
    try {
      while (busy) await new Promise((ok) => setTimeout(ok, 20));
      if (state.merge) {
        // sent before, and no answer came
        if (!fs.existsSync(SENT)) saveCopy(db, SENT);
        const { states } = await call('ask', { ids: [state.merge] });
        if (states[state.merge] === 'done') {
          fs.renameSync(SENT, FROM);
          save({ after: state.merge, merge: '', lost: [] });
        } else {
          save({ merge: '' });
          remove(SENT);
        }
      }
      const rows = diff(db, state.after ? FROM : BASE),
        lost = state.lost || [];
      if (rows.length || lost.length) {
        save({ merge: crypto.randomUUID() });
        try {
          const r = await call(
            'merge',
            { id: state.merge, epoch: state.epoch, base_seq: state.base_seq, after: state.after, lost, rows },
            { timeout: 30e3 }
          );
          if (r.status !== 200) {
            save({ merge: '' });
            throw new Error(
              'the main copy could not take what was done here: ' + (r.body?.error || r.status)
            );
          }
        } catch (e) {
          if (state.merge) saveCopy(db, SENT); // did it arrive? asked next time, before anything is sent again
          throw e;
        }
        saveCopy(db, SENT);
      }
      // back to how the lounge stood, then everything the main copy wrote since (this lounge's own work is in it, under its final numbers)
      const list = [];
      for (let at = state.base_seq; ; ) {
        const r = await call(
          'pull',
          { till: state.till, since: at, epoch: state.epoch, wait: 0 },
          { timeout: 30e3 }
        );
        if (r.copy) {
          await freshCopy({ offline: false, merge: '', after: '', lost: [] });
          remove(BASE, FROM, SENT);
          return;
        }
        list.push(...r.entries);
        at = r.entries.at(-1)?.seq ?? at;
        if (at >= r.seq) break;
      }
      const before = { ...state };
      try {
        makeEqual(db, BASE, () => {
          save({ seq: state.base_seq });
          writeEntries(list);
          save({ offline: false, merge: '', after: '', lost: [] });
        });
      } catch (e) {
        Object.assign(state, before);
        logError('going back to the main copy did not fit: taking a fresh copy', e);
        await freshCopy({ offline: false, merge: '', after: '', lost: [] });
      }
      remove(BASE, FROM, SENT);
      announce(list.map((e) => ({ ...e, events: e.events.filter((x) => x.print) })));
      refreshAll();
    } finally {
      gate = null;
      open();
    }
  }
  async function here(work) {
    startOffline();
    busy++;
    try {
      return await work();
    } finally {
      busy--;
    }
  }

  // --- one request on this PC ---
  const matches = (list, p) => list.some((re) => re.test(p));
  const rethrow = ({ status, body }) => {
    if (status === 200) return body;
    const { error, ...extra } = body || {};
    throw new HttpError(status, error || 'Error', Object.keys(extra).length ? extra : undefined);
  };
  async function forward(op, timeout) {
    let r, over;
    asked.set(op.id, new Promise((ok) => (over = ok)));
    try {
      try {
        r = await call('op', { ...op, since: state.seq, epoch: state.epoch }, { timeout });
      } catch {
        r = await call('op', { ...op, since: state.seq, epoch: state.epoch }, { timeout: 4000 }); // the same number: it is done once
      }
    } catch (e) {
      connection(false, e.message);
      if (!matches(NEEDS_MAIN, op.path)) startOffline(); // before anything else can come in from the main copy
      throw e;
    } finally {
      asked.delete(op.id);
      over();
    }
    await take(r);
    while (!r.copy && state.seq < r.seq)
      await take(await call('pull', { till: state.till, since: state.seq, epoch: state.epoch, wait: 0 }));
    return r;
  }
  async function run(method, p, user, work, body, { query = {}, token = '', job = '', req = null } = {}) {
    if (joining && method !== 'GET')
      throw new HttpError(
        503,
        messageText(
          'This PC is connecting to the lounge on the crft server. It needs the internet: try again in a minute'
        )
      );
    if (!active()) {
      while (gate) await gate; // the lounge is moving
      if (!active()) return work();
    }
    const main = matches(NEEDS_MAIN, p);
    if (method === 'GET' ? !main : matches(HERE, p)) return work();
    if (NOT_NOW.test(p) && method !== 'GET')
      throw new HttpError(
        400,
        messageText(
          'This lounge runs from the crft server. Switch that off first (Settings → Cloud & branches)'
        )
      );
    const op = {
      id: crypto.randomUUID(),
      method,
      path: p,
      query,
      body,
      token,
      user_id: user?.id || null,
      job,
      printer: !!(req && viaTillPrinter(req)),
      own: !req, // this PC itself asks, not somebody's screen (what its PlayStations told it)
    };
    let sent = false;
    for (;;) {
      while (gate) await gate;
      if (!online || state.offline) break;
      sent = true;
      try {
        const answer = rethrow(await forward(op, main ? 60e3 : 6000));
        if (p === '/api/login' && answer.token)
          db.prepare('INSERT OR REPLACE INTO sessions(token, user_id) VALUES (?, ?)').run(
            answer.token,
            answer.user.id
          );
        if (p === '/api/logout') db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
        return answer;
      } catch (e) {
        if (!(e instanceof Unreachable)) throw e;
        connection(false, e.message);
      }
    }
    if (sent && !main) {
      startOffline();
      save({ lost: [...(state.lost || []), op.id] }); // it may have arrived: the main copy undoes it, because it is done here now
    }
    if (method === 'GET') return work();
    if (main) throw new HttpError(503, messageText('This needs the internet. Try again when it is back'));
    return here(work);
  }

  return {
    active,
    run,
    skew: () => (active() && state.skew) || 0,
    // how the PlayStations stand, for the tablets that use the main copy
    consoles(list) {
      if (online && !state.offline) call('consoles', { list }).catch(() => {});
    },
    blocked: () => false,
    offlineOrder: (id) => !!state.offline && id > state.last_order,
    status: () =>
      joining
        ? { on: true, online: false, joining }
        : active()
          ? { on: true, online: online && !state.offline, since: state.offline ? state.since : null, problem }
          : { on: false },
    start() {
      schema = schemaOf(db);
      if (active()) {
        if (state.merge && !fs.existsSync(SENT)) saveCopy(db, SENT);
        void loop();
      }
    },
    // the lounge's data has gone up: from now on the main copy is there
    async begin({ url, token }) {
      save({
        on: true,
        url,
        token,
        till: crypto.randomUUID(),
        epoch: '',
        seq: 0,
        app: '',
        offline: false,
        merge: '',
        after: '',
        lost: [],
      });
      checked = false;
      void loop(); // it takes the main copy as it is now; if the internet goes just now, it tries again
      for (let i = 0; i < 1200 && !online; i++) await new Promise((ok) => setTimeout(ok, 100));
    },
    // nothing is done here until this PC is a till of the lounge's main copy
    wait(join) {
      joining = true;
      const again = async () => {
        if (stopped) return;
        try {
          await join();
          joining = false;
          broadcast('till');
        } catch (e) {
          logError('joining the main copy', e.cause || e);
          setTimeout(again, Number(process.env.KUR_TILL_RETRY) || 15e3).unref?.();
        }
      };
      setTimeout(again, 500).unref?.();
    },
    // work stops for a moment while the lounge moves
    async hold(work) {
      let open;
      while (gate) await gate;
      gate = new Promise((ok) => (open = ok));
      try {
        return await work();
      } finally {
        gate = null;
        open();
      }
    },
    async settle() {
      if (!online || state.offline)
        throw new HttpError(503, messageText('This needs the internet. Try again when it is back'));
      await take(await call('pull', { till: state.till, since: state.seq, epoch: state.epoch, wait: 0 }));
    },
    leave() {
      save({ on: false, token: '' });
      pulling?.abort();
      online = false;
      broadcast('till');
    },
    link: () => ({ url: state.url, token: state.token }),
    stop() {
      stopped = true;
      pulling?.abort();
      for (const a of Object.values(agents)) a.destroy();
    },
  };
};
