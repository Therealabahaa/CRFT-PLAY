'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { LOCAL_TABLES, schemaOf, readChangeset, plainly, saveCopy, outline } = require('./rows');
const merge = require('./merge');

// ☁️ The lounge's main copy, on the crft server (KUR_MAIN=1, started by cloud-host/host.js). It is always on: tablets with a link, the online menu
// and the owner use it directly, and the lounge's PC is a till of it (till.js).
//
// Every change is written down in order (main-log.db), whoever made it. A till asks for what it does not have yet and writes the same rows, so
// what it shows is this copy. A till's own work comes here first (one request = one numbered "op", so a request sent twice is done once). Work a
// till did with no internet comes as rows, and merge.js brings it in.
const KEEP_DAYS = 4,
  PAGE = 400, // entries in one answer
  SEEN = Number(process.env.KUR_TILL_SEEN) || 45e3, // a till that asked within this long is on (the tests don't wait that long)
  WAIT = SEEN / 1.8; // a till's question stays open this long when there is nothing new

module.exports = function mainCopy({
  db,
  dataDir,
  app,
  secret,
  execute, // ({ method, path, query, body, user, printer, token }) → { status, body }: one request, as if made here
  userOn,
  recalc,
  moveStock,
  nextNumber,
  stopRoom, // (session, at): its clock stops and its time goes on the bill
  consoles, // (list): how the PlayStations stand, told by the lounge's PC
  afterRows, // rows changed underneath: what this process remembers of them is read again
  broadcast,
  noPc, // a lounge with no PC: what the crft host asks for it (backend/cloud/no-pc.js)
  tell, // (en, ar): something the owner must know
  logError,
}) {
  const log = new DatabaseSync(path.join(dataDir, 'main-log.db'));
  log.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS about (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, op TEXT, ops TEXT NOT NULL, events TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS log_op ON log(op) WHERE op IS NOT NULL;
    CREATE TABLE IF NOT EXISTS ops (id TEXT PRIMARY KEY, at INTEGER NOT NULL, state TEXT NOT NULL, status INTEGER, body TEXT);`);
  const about = (k) => log.prepare('SELECT v FROM about WHERE k = ?').get(k)?.v;
  const setAbout = (k, v) =>
    log
      .prepare('INSERT INTO about VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
      .run(k, String(v));
  // Stopped without closing: the last rows may be in the lounge's data but not in the log, so every till takes a fresh copy.
  // (the rows that are in the log are still right: a merge reads them)
  const newEpoch = () => {
    if (about('epoch'))
      setAbout('epochs', JSON.stringify([...JSON.parse(about('epochs') || '[]'), about('epoch')].slice(-20)));
    setAbout('epoch', crypto.randomBytes(8).toString('hex'));
    return about('epoch');
  };
  // Starting can write rows too (a new version of the app gets the lounge's data ready): nobody wrote those down either.
  const asItWas = about('clean') === '1' && !db.prepare('SELECT total_changes() n').get().n;
  let epoch = asItWas && about('epoch') ? about('epoch') : newEpoch();
  setAbout('clean', '0');

  const schema = schemaOf(db);
  const insert = log.prepare('INSERT INTO log (at, op, ops, events) VALUES (?, ?, ?, ?)');
  const lastSeq = () => log.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'log'").get()?.seq || 0;
  let seq = lastSeq(),
    session = db.createSession(),
    events = [],
    waiters = new Set(),
    closed = false;

  // Write down what changed since the last time.
  function harvest(op = null) {
    if (closed || db.isTransaction) return seq;
    const raw = session.changeset();
    if (!raw.length && !events.length) return seq;
    let ops = [];
    if (raw.length) {
      session.close();
      session = db.createSession();
      try {
        ops = readChangeset(raw, schema);
      } catch (e) {
        logError('main copy: a change could not be written down, so every till takes a fresh copy', e);
        epoch = newEpoch();
      }
    }
    const said = events;
    events = [];
    for (const o of ops)
      if (o.t === 'order_print_jobs' && o.o === 'i' && o.b.status === 'queued') said.push({ print: o.b });
    ops = ops.filter((o) => !LOCAL_TABLES.has(o.t));
    if (!ops.length && !said.length) return seq;
    seq = Number(insert.run(Date.now(), op, JSON.stringify(ops), JSON.stringify(said)).lastInsertRowid);
    for (const wake of [...waiters]) wake();
    return seq;
  }
  let counted = -1;
  const timer = setInterval(() => {
    // what is not a request: Telegram's buttons, a paid link, an order from the online menu
    const n = db.prepare('SELECT total_changes() n').get().n;
    if (n !== counted || events.length) {
      counted = n;
      try {
        harvest();
      } catch (e) {
        logError('main copy: writing down', e);
      }
    }
  }, 250);
  timer.unref();
  const tidy = setInterval(() => {
    log.prepare('DELETE FROM log WHERE at < ?').run(Date.now() - KEEP_DAYS * 864e5);
    log.prepare('DELETE FROM ops WHERE at < ?').run(Date.now() - KEEP_DAYS * 864e5);
  }, 36e5);
  tidy.unref();

  // --- tills ---
  const tills = new Map(); // till → { at, name }
  let hadPc = about('pc'); // a lounge with no PC has never had a till
  const anyTill = () => [...tills.values()].some((t) => Date.now() - t.at < SEEN);
  let wasOn = false;
  const watch = setInterval(() => {
    if (anyTill() === wasOn) return;
    wasOn = !wasOn;
    broadcast('settings'); // tablets print on the lounge's printers only while its PC is on
  }, 3000);
  watch.unref();

  function entries(since) {
    const list = [];
    let size = 0;
    for (const r of log
      .prepare('SELECT seq, at, op, ops, events FROM log WHERE seq > ? ORDER BY seq LIMIT ?')
      .iterate(since, PAGE)) {
      size += r.ops.length + r.events.length;
      if (list.length && size > 4e6) break;
      list.push({ seq: r.seq, at: r.at, op: r.op, ops: JSON.parse(r.ops), events: JSON.parse(r.events) });
    }
    return list;
  }
  const oldest = () => log.prepare('SELECT MIN(seq) n FROM log').get().n ?? seq + 1;
  const outOfDate = (b) => b.epoch !== epoch || !(b.since <= seq) || b.since < oldest() - 1;
  const news = (b) => (outOfDate(b) ? { copy: true, epoch, seq } : { epoch, seq, entries: entries(b.since) });

  const running = new Map(); // op → its promise
  const known = (id) => log.prepare('SELECT * FROM ops WHERE id = ?').get(id);
  const remember = (id, state, status = null, body = null) =>
    log
      .prepare(
        `INSERT INTO ops (id, at, state, status, body) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET state = excluded.state, status = excluded.status, body = excluded.body`
      )
      .run(id, Date.now(), state, status, body);
  async function once(id, work) {
    if (running.has(id)) return running.get(id);
    const before = known(id);
    if (before) {
      if (before.state === 'done') return { status: before.status, body: JSON.parse(before.body) };
      return { status: 409, body: { error: 'This was given up', gone: true } };
    }
    remember(id, 'started');
    const p = (async () => {
      harvest();
      let result;
      try {
        const doing = work();
        harvest(id); // most work is over at once; what waits (a payment link) is written down when it is done
        result = await doing;
      } catch (e) {
        logError('main copy', e);
        result = { status: 500, body: { error: 'Server error' } };
      }
      harvest(id);
      remember(id, 'done', result.status, JSON.stringify(result.body));
      return { status: result.status, body: result.body };
    })().finally(() => running.delete(id));
    running.set(id, p);
    return p;
  }

  const merged = (id) => db.prepare('SELECT v FROM till_state WHERE k = ?').get('merge:' + id)?.v;
  const pdfs = new Map(); // id → { ok, no }
  const calls = {
    async op(b) {
      const r = await once(String(b.id), () =>
        execute({
          method: b.method,
          path: b.path,
          query: b.query || {},
          body: b.body || {},
          token: b.token || '',
          printer: !!b.printer,
          own: b.own === true,
          job: b.job || '',
          user: userOn(b.job || '', b.user_id),
        })
      );
      return { ...r, ...news(b) };
    },
    first: (b) => noPc.first(b),
    owner: (b) => noPc.owner(b),
    door: (b) => noPc.door(b),
    linked: (b) => noPc.linked(b),
    async pull(b) {
      if (!hadPc) setAbout('pc', (hadPc = '1'));
      tills.set(String(b.till || ''), { at: Date.now() });
      for (const j of b.printed || []) {
        db.prepare(
          "UPDATE order_print_jobs SET status = ?, error = ?, html = CASE WHEN ? IN ('queued', 'sending') THEN html END WHERE id = ?"
        ).run(String(j.status), String(j.error || ''), String(j.status), Number(j.id));
      }
      if (b.wait && !outOfDate(b) && b.since === seq)
        await new Promise((ok) => {
          const end = () => {
            clearTimeout(late);
            waiters.delete(end);
            ok();
          };
          const late = setTimeout(end, Math.min(Number(b.wait) || 0, WAIT));
          waiters.add(end);
          b.gone?.then(end);
        });
      tills.set(String(b.till || ''), { at: Date.now() });
      return { ...news(b), app, now: Date.now() };
    },
    // the till got no answer for these: were they done? One that was not will not be any more.
    async ask(b) {
      const states = {};
      for (const id of (b.ids || []).map(String)) {
        if (running.has(id)) await running.get(id);
        if (merged(id)) {
          states[id] = 'done';
          continue;
        }
        const o = known(id);
        if (!o) remember(id, 'cancelled');
        states[id] = !o || o.status === 500 ? 'cancelled' : o.state;
      }
      return { states };
    },
    // what a till did with no internet
    async merge(b) {
      const r = await once(String(b.id), () => {
        const lost = (b.lost || []).map(String);
        for (const id of lost) if (!known(id)) remember(id, 'cancelled'); // it may still be on its way: it is not done any more
        const states = lost.map(known).filter((o) => o.state === 'done');
        const unsure = lost.some((id) => known(id).state === 'started');
        const maps = b.after ? JSON.parse(merged(b.after) || '{}') : {}; // what it sent just before, and what became of the numbers in it
        // what was written here since the lounge went offline, and what it asked for and got no answer to (it did that again itself)
        const mine = b.epoch === epoch || JSON.parse(about('epochs') || '[]').includes(b.epoch),
          gone = states.map((o) => o.id),
          since = log
            .prepare(
              `SELECT op, ops FROM log WHERE seq > ? OR op IN (${gone.map(() => '?').join(', ')}) ORDER BY seq`
            )
            .all(mine ? Number(b.base_seq) || 0 : seq, ...gone)
            .filter((l) => !(maps[' sent'] || []).includes(l.op))
            .map((l) => ({ lost: gone.includes(l.op), ops: JSON.parse(l.ops) }));
        const bring = (plain) =>
          plainly(db, () => {
            const done = merge({
              db,
              ops: b.rows || [],
              since,
              maps: structuredClone(maps),
              recalc,
              moveStock,
              nextNumber,
              stopRoom,
              plain,
            });
            done.maps[' sent'] = [...(done.maps[' sent'] || []), b.id];
            db.prepare('INSERT INTO till_state(k, v) VALUES (?, ?)').run(
              'merge:' + b.id,
              JSON.stringify(done.maps)
            ); // with the rows, or not at all
            return done;
          });
        let notes;
        try {
          notes = bring(false).notes;
        } catch (e) {
          // the lounge's sales must come in, whatever is strange about one bill
          logError('main copy: bringing in with care', e);
          notes = bring(true).notes;
          notes.push({
            en: 'The lounge sold with no internet while the same bills were changed online. Check the open bills.',
            ar: 'المحل باع من غير نت وفي نفس الوقت نفس الفواتير اتغيرت أونلاين. راجع الفواتير المفتوحة.',
          });
        }
        for (const o of states) log.prepare("UPDATE ops SET state = 'undone' WHERE id = ?").run(o.id);
        if (unsure)
          notes.push({
            en: 'The connection dropped in the middle of something at the lounge. Check that it is not there twice.',
            ar: 'النت قطع في نص حاجة كانت بتتعمل في المحل. اتأكد إنها مش متسجلة مرتين.',
          });
        return { status: 200, body: { notes } };
      });
      if (r.status === 200) {
        afterRows();
        for (const n of r.body.notes || []) tell(n.en, n.ar);
        harvest();
      }
      return { ...r, epoch, seq };
    },
    async look() {
      harvest();
      return { epoch, seq, outline: outline(db) };
    },
    async consoles(b) {
      consoles(b.list);
      return { ok: true };
    },
    async pdf(b) {
      const w = pdfs.get(b.id);
      pdfs.delete(b.id);
      if (b.data) w?.ok(Buffer.from(b.data, 'base64'));
      else w?.no(new Error(String(b.error || 'The PDF could not be made')));
      return { ok: true };
    },
  };

  // /till/<call>, only from the crft host on this machine
  async function handle(req, res, url, readBody) {
    const answer = (code, body, type = 'application/json; charset=utf-8', more = {}) => {
      const raw = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      const zip =
        type.startsWith('application/json') &&
        raw.length > 2000 &&
        /gzip/.test(req.headers['accept-encoding'] || '');
      res.writeHead(code, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        ...(zip ? { 'Content-Encoding': 'gzip' } : {}),
        ...more,
      });
      res.end(zip ? zlib.gzipSync(raw, { level: 4 }) : raw);
    };
    const given = Buffer.from(String(req.headers['x-crft-till'] || '')),
      want = Buffer.from(String(secret || ''));
    if (!want.length || given.length !== want.length || !crypto.timingSafeEqual(given, want))
      return answer(404, { error: 'Not found' });
    const what = url.pathname.slice('/till/'.length);
    if (what === 'copy') {
      harvest();
      const at = seq,
        file = path.join(dataDir, `copy-${crypto.randomBytes(4).toString('hex')}.db`);
      try {
        saveCopy(db, file);
        const small = new DatabaseSync(file); // nothing of this computer's own goes along
        for (const t of LOCAL_TABLES) if (schema[t]) small.exec(`DELETE FROM "${t}"`);
        small.close();
        const bytes = fs.readFileSync(file),
          packed = await new Promise((ok, no) =>
            zlib.gzip(bytes, { level: 5 }, (e, x) => (e ? no(e) : ok(x)))
          );
        return answer(200, packed, 'application/octet-stream', {
          'X-Till-Seq': String(at),
          'X-Till-Epoch': epoch,
        });
      } finally {
        fs.rmSync(file, { force: true });
      }
    }
    if (!Object.hasOwn(calls, what)) return answer(404, { error: 'Not found' });
    const body = await readBody(req, 60e6);
    if (what === 'pull') body.gone = new Promise((ok) => res.on('close', ok));
    return answer(200, await calls[what](body));
  }

  return {
    // a request made here directly (a tablet with a link, the owner)
    async run(method, p, user, work) {
      harvest();
      try {
        return await work();
      } finally {
        harvest();
      }
    },
    blocked: () => false,
    said: (type, data) => events.push({ type, data }),
    handle,
    harvest,
    printerOn: anyTill,
    askPc(what) {
      events.push({ pc: what });
      harvest();
    },
    // the lounge's PC makes the PDFs (Chromium is there)
    pdf(html) {
      if (!anyTill()) return Promise.reject(new Error('The lounge PC is off, and it makes the PDFs'));
      const id = crypto.randomUUID();
      return new Promise((ok, no) => {
        pdfs.set(id, { ok, no });
        events.push({ pdf: { id, html } });
        harvest();
        setTimeout(() => {
          if (pdfs.delete(id)) no(new Error('The lounge PC did not answer'));
        }, 90e3).unref();
      });
    },
    status: () => ({
      main: true,
      tills: [...tills.values()].map((t) => t.at),
      pc: !!hadPc,
      pc_on: anyTill(),
    }),
    stop() {
      if (closed) return;
      harvest();
      closed = true;
      for (const t of [timer, tidy, watch]) clearInterval(t);
      session.close();
      setAbout('clean', '1');
      log.close();
    },
  };
};
