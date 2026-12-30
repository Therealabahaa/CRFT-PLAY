'use strict';

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { DatabaseSync } = require('node:sqlite');
const { LOCAL_TABLES, saveCopy } = require('../sync/rows');

// ☁️ Settings → Cloud & branches → "Always on": the lounge's main copy moves to the crft server (cloud-host/mains.js) and this PC becomes a till of
// it; and back. Also the links that connect a tablet. The owner's only.
module.exports = function mainCopyRoutes({
  max, // running from the crft server is in the Max plan
  db,
  dataDir,
  app,
  main, // this process is the main copy
  twin,
  route,
  ownerOnly,
  onThisPc, // (user, req): the owner, at the lounge's PC itself
  HttpError,
  messageText,
  getSettings,
  cloud,
  sync,
  broadcast,
  qrDataUri,
  logError,
  devices, // backend/runtime/devices.js
}) {
  const { deviceOf } = devices;
  const say = (e) => (getSettings().language === 'ar' && e.ar) || e.message;
  const put = (key, value) =>
    db
      .prepare(
        'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run(key, value);

  // one request to the crft server
  function ask(method, url, { headers = {}, body = null, file = null, timeout = 30e3 } = {}) {
    return new Promise((ok, no) => {
      const u = new URL(url),
        fail = (e) =>
          no(
            Object.assign(
              new Error('The crft server could not be reached. Check the internet and try again.'),
              {
                ar: 'مقدرناش نوصل لسيرفر crft. اتأكد من الإنترنت وجرّب تاني.',
                cause: e,
                unreachable: true,
              }
            )
          );
      const req = (u.protocol === 'http:' ? http : https).request(
        u,
        { method, headers, timeout, agent: false },
        (res) => {
          const parts = [];
          res.on('data', (d) => parts.push(d));
          res.on('error', fail);
          res.on('end', () => {
            let a = {};
            try {
              a = JSON.parse(Buffer.concat(parts).toString('utf8'));
            } catch {
              /* not ours */
            }
            if (res.statusCode === 200) return ok(a);
            if (!a.error) return fail(new Error('answered ' + res.statusCode));
            no(Object.assign(new Error(a.error), { ar: a.error_ar, status: res.statusCode }));
          });
        }
      );
      req.on('timeout', () => req.destroy(new Error('no answer in time')));
      req.on('error', fail);
      if (file) pipeline(fs.createReadStream(file), zlib.createGzip({ level: 6 }), req).catch(fail);
      else req.end(body);
    });
  }
  const online = async (work) => {
    try {
      return await work();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      logError('the main copy', e.cause || e);
      throw new HttpError(502, say(e));
    }
  };
  function papers() {
    const { key, vault, token, host } = cloud.papers();
    if (!key || !token) throw new HttpError(400, messageText('Switch the cloud on first'));
    const about = {
      key,
      vault,
      app,
      machine: require('../../license').machineId(),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    return {
      host,
      headers: {
        Authorization: 'Bearer ' + token,
        'X-Crft-Lounge': Buffer.from(JSON.stringify(about)).toString('base64'),
      },
    };
  }

  async function moveThere() {
    const { host, headers } = papers();
    await cloud.uploadNow(); // crft.live knows which lounge this PC runs, and a copy is there whatever happens
    await sync.hold(async () => {
      const file = path.join(dataDir, 'moving.db');
      try {
        saveCopy(db, file);
        const copy = new DatabaseSync(file);
        for (const t of LOCAL_TABLES)
          if (copy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t))
            copy.exec(`DELETE FROM "${t}"`);
        copy.close();
        const { token } = await ask('POST', host + '/host/api/main/begin', {
          headers,
          file,
          timeout: 10 * 60e3,
        });
        await sync.begin({ url: host, token });
      } finally {
        for (const end of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + end, { force: true });
      }
    });
  }
  async function moveBack() {
    const { url, token } = sync.link(),
      headers = { 'X-Crft-Till': token };
    await ask('POST', url + '/host/api/main/closing', { headers }); // tablets stop first
    await sync.settle(); // the last of what they did
    await sync.hold(async () => {
      await sync.settle();
      await ask('POST', url + '/host/api/main/end', { headers, timeout: 60e3 });
      sync.leave();
      put('main_copy', '0');
    });
  }

  // The lounge went to a smaller plan: it comes back to its PC by itself, with everything in it.
  if (!main && !twin) {
    const tend = async () => {
      if (max() || !sync.active() || !sync.status().online) return;
      await moveBack();
      db.prepare('INSERT INTO till_notes(en, ar) VALUES (?, ?)').run(
        'Running from crft’s server is in the Max plan, so the lounge runs from this PC again. All its data is here.',
        'التشغيل من سيرفر crft في باقة Max، فالمحل رجع يشتغل من الجهاز ده. كل بياناته هنا.'
      );
      for (const t of ['settings', 'menu', 'orders', 'tables', 'till']) broadcast(t);
    };
    const go = () => tend().catch((e) => logError('bringing the lounge back to its PC', e.cause || e));
    setTimeout(go, 5000).unref();
    setInterval(go, 10 * 60e3).unref();
  }

  const status = () =>
    main
      ? { on: true, here: false, ...sync.status() }
      : { here: true, ...sync.status(), possible: cloud.status().on || sync.active() };
  if (!twin) route('GET', '/api/cloud/main', [], () => status());
  if (!twin)
    route('POST', '/api/cloud/main', [], async ({ body, user, req }) => {
      ownerOnly(user);
      if (main || !onThisPc(user, req)) throw new HttpError(400, messageText('This is done on the lounge PC'));
      const on = body.on === true;
      if (on === sync.active()) return status();
      if (on && !max())
        throw new HttpError(403, messageText('This is in the Max plan. Ask crft to upgrade.'));
      await online(on ? moveThere : moveBack);
      for (const t of ['settings', 'menu', 'orders', 'tables']) broadcast(t);
      return status();
    });

  // 📱 a tablet that sells with a link: made in the main copy, wherever the owner is
  const hostHeaders = {
    'X-Crft-Main': process.env.KUR_MAIN_SECRET || '',
    'Content-Type': 'application/json',
  };
  const tablets = (method, more = '', body = null) =>
    online(() =>
      ask(method, `${process.env.KUR_HOST}/host/api/main/tablets${more}`, { headers: hostHeaders, body })
    );
  const must = (user) => {
    ownerOnly(user);
    if (!main) throw new HttpError(400, messageText('Switch “Always on” on first'));
  };
  if (!twin) {
    route('GET', '/api/tablets', [], async ({ user, req, query }) => {
      must(user);
      const mine = deviceOf(req, query)?.id,
        a = await tablets('GET');
      return {
        tablets: a.tablets.map((x) => ({ ...x, this: x.id === mine, unsent: devices.unsentOn('t' + x.id) })),
      };
    });
    // the device names itself; the link opens nothing without the PIN shown here
    // job: what it is for. replaces: it takes the place of this one, with its name and job.
    route('POST', '/api/tablets', [], async ({ user, body }) => {
      must(user);
      const replaces = Number(body.replaces) || 0,
        job = replaces ? '' : devices.wantedJob(body.job);
      const link = await tablets('POST', '', JSON.stringify({ job, replaces }));
      return { ...link, qr: qrDataUri(link.url) };
    });
    route('DELETE', '/api/tablets/:id', [], async ({ user, params }) => {
      must(user);
      const a = await tablets('DELETE', '?id=' + Number(params.id));
      broadcast('device'); // it asks, and is locked out
      return a;
    });
    route('PUT', '/api/tablets/:id', [], async ({ user, params, body, req, query }) => {
      must(user);
      const id = Number(params.id),
        was = (await tablets('GET')).tablets.find((x) => x.id === id);
      if (!was) throw new HttpError(404, messageText('Not found'));
      const job = body.job === was.job ? was.job : devices.wantedJob(body.job);
      if (job !== was.job && deviceOf(req, query)?.id === id)
        // a lounge with no PC could lock its owner out of Settings
        throw new HttpError(400, messageText('Change what this device is for from another device'));
      const a = await tablets('PUT', '?id=' + id, JSON.stringify({ name: body.name, job }));
      broadcast('device');
      return a;
    });
  }

  // things worth a look after the lounge worked with no internet
  if (!twin) {
    route('POST', '/api/till-notes/seen', [], ({ user }) => {
      ownerOnly(user);
      db.prepare('UPDATE till_notes SET seen = 1 WHERE seen = 0').run();
      return { ok: true };
    });
  }
  const notes = () => {
    const ar = getSettings().language === 'ar';
    return db
      .prepare('SELECT id, at, en, ar FROM till_notes WHERE seen = 0 ORDER BY id DESC LIMIT 20')
      .all()
      .map((n) => ({ id: n.id, at: n.at, text: ar ? n.ar : n.en }));
  };

  // A PC that has a lounge whose main copy is on the crft server, but is not its till yet (a new PC signed in to the account): it joins before
  // anything is done here, or the lounge would go two ways.
  if (main) put('main_copy', '1');
  else if (!twin && getSettings().main_copy === '1' && !sync.active()) {
    sync.wait(async () => {
      const { host, headers } = papers();
      try {
        const { token } = await ask('POST', host + '/host/api/main/join', { headers });
        await sync.begin({ url: host, token });
      } catch (e) {
        if (e.status !== 404) throw e;
        put('main_copy', '0'); // it went back to a PC, and this is the copy of that
      }
    });
  }
  return { notes, status };
};
