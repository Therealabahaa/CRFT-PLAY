'use strict';

const { HttpError, str } = require('../validation');

/* 🎮 The PlayStations follow the rooms' clocks (Settings → PlayStation control, off until the owner switches it on): starting a room turns its
   console on; pausing, stopping, moving away or the end of the agreed time puts it into rest mode. A console that is on with no clock is
   turned off and reported.
   Nothing here can hold up the clock or the bill: it runs beside them, and a console that does not answer only leaves a message at the till.
   A room under maintenance is left alone, so games can be updated in it. */
const LIMIT = 5; // minutes before the end that the till is told (public/lounge/rooms.js)
const PACE = {
  tick: 2000, // how often the clocks are looked at
  look: 5000, // how often the consoles are asked whether they are on
  listen: 1500, // how long an answer is waited for
  wake: 45000, // turning on takes a console up to this long
  rest: 25000, // and going into rest mode this long
  alone: 30000, // on with no clock for this long = turned off (the cashier may have turned it on just before starting the clock)
  again: 60000, // one that would not go off is tried again after this long
  setup: 180000, // just paired or tried from Settings: left alone this long
};

module.exports = function consoles({
  db, tx, route, broadcast, getSettings, lounge, logError, waNotify, waWhen, needAbility,
  ps = require('./playstation/protocol'), pace = {}, extra = [], near = true, // near = the whole network is asked (the tests only ask their own)
}) {
  const wait = { ...PACE, ...pace };
  // a console keeps its pairing when it is taken off a room, so it can go to another without a new code
  db.exec(`CREATE TABLE IF NOT EXISTS consoles (host_id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, version TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
      regist_key TEXT NOT NULL, rp_key TEXT NOT NULL, table_id INTEGER UNIQUE, paired_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS psn_accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', added_at INTEGER NOT NULL);`);
  const say = (en, ar) => (getSettings().language === 'ar' ? ar : en);
  const refuse = (status, en, ar) => { throw new HttpError(status, say(en, ar)); };
  const enabled = () => getSettings().ps_control === '1';
  const LINKED = `SELECT c.*, t.name AS room, t.status AS room_status,
    EXISTS(SELECT 1 FROM play_sessions s WHERE s.table_id = t.id AND s.status = 'active') AS playing
    FROM consoles c JOIN cafe_tables t ON t.id = c.table_id AND t.active = 1`;
  const linked = () => db.prepare(LINKED).all();
  const inRoom = id => db.prepare(LINKED + ' WHERE t.id = ?').get(Number(id));

  // ---------- what is known of each console now ----------
  // on: true | false (rest mode) | null (no answer: fully off, or not on this network). busy: '' | 'on' | 'off'
  const known = new Map();
  let alerts = 0;
  function stateOf(tableId) {
    if (!known.has(tableId)) known.set(tableId, { on: null, seen: false, missed: 0, busy: '', job: 0, playing: null, since: 0, notBefore: 0, told: false, reported: 0, alert: null });
    return known.get(tableId);
  }
  const tell = () => broadcast('tables');
  function raise(tableId, kind) { // the till shows each one once; the last one stays on the room until its console is right again
    stateOf(tableId).alert = { id: ++alerts, kind, at: Date.now() };
    tell();
  }
  function heard(c, found) {
    const s = stateOf(c.table_id), was = s.on, first = !s.seen;
    s.seen = true;
    if (found) {
      s.missed = 0;
      s.on = found.on;
      if (found.address !== c.address || found.version !== c.version || found.name !== c.name) // the router gave it another address, or it was updated
        db.prepare('UPDATE consoles SET address = ?, version = ?, name = ? WHERE host_id = ?').run(found.address, found.version, str(found.name, 60), c.host_id);
    } else if (++s.missed >= 3) s.on = null; // changing over takes a few seconds without an answer
    if (!s.on) [s.since, s.told] = [0, false];
    if (first || s.on !== was) tell();
    return s.on;
  }
  // what the rooms screen gets: nothing at all while the control is off or the room has no console
  function shown(tableId) {
    if (!enabled() || !db.prepare('SELECT 1 FROM consoles WHERE table_id = ?').get(tableId)) return null;
    const { on, seen, busy, alert } = stateOf(tableId);
    return { on, seen, busy, alert };
  }

  // ---------- turning one on or off ----------
  const looking = (c, ms = wait.listen, want) => ps.look({ addresses: [c.address, ...extra].filter(Boolean), ask: near, ms,
    enough: found => found.has(c.host_id) && (want === undefined || found.get(c.host_id).on === want) }).then(list => list.find(x => x.id === c.host_id));
  const nap = ms => new Promise(done => setTimeout(done, ms).unref?.());

  async function turnOn(c, still) {
    let found = await looking(c), seen = !!found;
    if (found?.on) return 'done';
    for (const end = Date.now() + wait.wake; still() && Date.now() < end; ) {
      await ps.wake({ ...c, address: found?.address || c.address }).catch(() => {}); // a network that is down now may be back at the next try
      found = await looking(c, wait.listen + 500, true) || found;
      seen ||= !!found;
      if (found?.on) return heard(c, found), 'done';
      if (!seen && Date.now() > end - wait.wake * 0.6) return 'silent'; // it has been asked for a while: fully off does not wake
    }
    return seen ? 'stuck' : 'silent';
  }
  async function turnOff(c, still) {
    let found = await looking(c) || await looking(c);
    if (!found) return 'silent';
    if (!found.on) return heard(c, found), 'done';
    for (let round = 0; round < 3 && still(); round++) {
      try { await ps.standby({ ...c, ...found, type: c.type }, { signIn: round === 1, settle: Math.min(4000, wait.rest) }); }
      catch (e) { logError(`PlayStation in ${c.room}`, e); }
      let quiet = 0;
      for (const end = Date.now() + wait.rest; still() && Date.now() < end; await nap(300)) {
        const now = await looking(c, wait.listen, false);
        if (now && !now.on) return heard(c, now), 'done';
        quiet = now ? 0 : quiet + 1;
        if (quiet >= 4) return 'done'; // gone from the network: off
        found = now || found;
      }
    }
    return 'stuck';
  }
  // → 'done' | 'silent' (no answer) | 'stuck' | 'changed' (something newer was asked of it meanwhile)
  async function turn(c, on) {
    const s = stateOf(c.table_id), job = ++s.job, still = () => s.job === job;
    s.busy = on ? 'on' : 'off';
    if (on) s.alert = null;
    tell();
    let result = 'stuck';
    try { result = await (on ? turnOn : turnOff)(c, still); } catch (e) { logError(`PlayStation in ${c.room}`, e); }
    if (!still()) return 'changed';
    s.busy = '';
    if (result === 'done') [s.on, s.seen, s.missed, s.since] = [on, true, 0, 0];
    tell();
    return result;
  }
  async function follow(c, on) { // the clock started or stopped
    const result = await turn(c, on);
    if (result === 'changed' || result === 'done') return result;
    if (on) raise(c.table_id, 'not_on');
    else if (result === 'stuck') stuck(c);
    return result;
  }
  function stuck(c) {
    const s = stateOf(c.table_id);
    s.notBefore = Date.now() + wait.again;
    if (!s.told) raise(c.table_id, 'not_off');
    s.told = true;
  }

  // ---------- the clocks ----------
  function sync() {
    if (!enabled()) return known.clear();
    const list = linked();
    for (const id of known.keys()) if (!list.some(c => c.table_id === id)) known.delete(id);
    for (const c of list) {
      const s = stateOf(c.table_id), playing = !!c.playing, before = s.playing;
      s.playing = playing;
      if (before === null || before === playing || c.room_status !== 'active') continue; // the first look after crft Play opens changes nothing
      follow(c, playing).catch(e => logError('PlayStation control', e));
    }
  }
  async function endOfTime(c) { // the agreed time is over: off first, and only then does the clock stop, so nobody plays for free or pays for a dark screen
    const result = await turn(c, false);
    if (result === 'changed') return;
    if (result !== 'done') { lounge().timeUp(c.table_id, false); if (result === 'stuck') stuck(c); return; }
    if (lounge().timeUp(c.table_id)) return raise(c.table_id, 'time_up');
    if (inRoom(c.table_id)?.playing) follow(c, true); // more time was added while it was going off
  }
  async function noClock(c) {
    const s = stateOf(c.table_id), again = s.told, result = await turn(c, false);
    if (result === 'stuck') return stuck(c);
    if (result !== 'done' || again) return;
    raise(c.table_id, 'no_clock');
    if (Date.now() - s.reported < 15 * 60000) return;
    s.reported = Date.now();
    waNotify('important', `🎮 بلايستيشن اشتغل من غير وقت — ${c.room}\nالنظام قفله. ${waWhen()}`);
  }

  let lastLook = 0, lastWide = 0, asking = false;
  async function tick() {
    if (!enabled()) return;
    sync();
    const now = Date.now(), list = linked();
    if (!list.length) return;
    if (getSettings().ps_time_up_off !== '0') {
      const due = lounge().due();
      for (const c of list) if (due.includes(c.table_id) && c.room_status === 'active' && !stateOf(c.table_id).busy) endOfTime(c).catch(e => logError('PlayStation: end of time', e));
    }
    if (!asking && now - lastLook >= wait.look) {
      asking = true;
      lastLook = now;
      try {
        const wide = now - lastWide >= 30000 && list.some(c => stateOf(c.table_id).missed > 0 || !stateOf(c.table_id).seen); // one is missing: ask the whole network, its address may be new
        if (wide) lastWide = now;
        const found = await ps.look({ addresses: [...list.map(c => c.address), ...extra].filter(Boolean), ask: near && wide, ms: wait.listen, enough: f => list.every(c => f.has(c.host_id)) });
        for (const c of linked()) if (!stateOf(c.table_id).busy) heard(c, found.find(x => x.id === c.host_id));
      } finally { asking = false; }
    }
    for (const c of linked()) {
      const s = stateOf(c.table_id);
      if (s.busy || !s.on || c.playing || c.room_status !== 'active') { if (!s.busy) s.since = 0; continue; }
      s.since ||= Date.now();
      if (Date.now() - s.since >= wait.alone && Date.now() >= s.notBefore) noClock(c).catch(e => logError('PlayStation with no clock', e));
    }
  }
  const timer = setInterval(() => tick().catch(e => logError('PlayStation control', e)), wait.tick);
  timer.unref();

  // ---------- Settings → PlayStation control ----------
  const WHY = {
    network: ['The PlayStation did not answer. Check that it is on and on the same network as this PC.', 'البلايستيشن مردش. اتأكد إنه شغال وعلى نفس شبكة الجهاز ده.'],
    screen: ['The PlayStation is not waiting to be linked. Open Remote Play → Link Device on it, and keep that screen open.', 'البلايستيشن مش مستني الربط. افتح عليه Remote Play ← Link Device وسيب الشاشة دي مفتوحة.'],
    pin: ['The PlayStation did not accept the code. Open Link Device again for a new code, and check that the account is the one on this PlayStation.', 'البلايستيشن مقبلش الكود. افتح Link Device تاني عشان كود جديد، واتأكد إن الحساب هو اللي على البلايستيشن ده.'],
    account: ['This PlayStation account is not the one on the console', 'حساب بلايستيشن ده مش الحساب اللي على الجهاز'],
    busy: ['Someone is using Remote Play on this PlayStation now', 'فيه حد مستخدم Remote Play على البلايستيشن ده دلوقتي'],
    crashed: ['Remote Play stopped working on the PlayStation. Restart it and try again.', 'Remote Play وقف على البلايستيشن. اعمله إعادة تشغيل وجرّب تاني.'],
    version: ['Update the PlayStation, then try again', 'حدّث البلايستيشن وجرّب تاني'],
    refused: ['The PlayStation refused. Check that Remote Play is switched on in its settings.', 'البلايستيشن رفض. اتأكد إن Remote Play مفتوح في إعداداته.'],
    address: ['Copy the whole address of the page that says “redirect”, and paste it here', 'انسخ عنوان الصفحة اللي مكتوب فيها redirect كله والصقه هنا'],
    internet: ['Could not reach PlayStation’s site. Check the internet and sign in again.', 'مقدرناش نوصل لموقع بلايستيشن. راجع الإنترنت وسجل دخول تاني.'],
    sony: ['PlayStation did not accept this sign-in. It is good once and for a few minutes: sign in again.', 'بلايستيشن مقبلش الدخول ده. بينفع مرة واحدة ولدقايق: سجل دخول تاني.'],
  };
  const explain = e => { if (!WHY[e.code]) throw e; if (e.code !== 'address') logError('PlayStation control', e); refuse(e.code === 'address' ? 400 : 502, ...WHY[e.code]); };

  function overview() {
    const rooms = db.prepare("SELECT id, name, kind, status FROM cafe_tables WHERE active = 1 AND kind IN ('PS4', 'PS5') ORDER BY sort, id").all();
    const all = db.prepare('SELECT host_id, name, type, table_id FROM consoles ORDER BY paired_at').all();
    return { on: enabled(), time_up_off: getSettings().ps_time_up_off !== '0', warn_minutes: LIMIT,
      rooms: rooms.map(r => { const c = all.find(x => x.table_id === r.id); return { ...r, console: c ? { id: c.host_id, name: c.name, type: c.type, ...shown(r.id) } : null }; }),
      accounts: db.prepare('SELECT id, name FROM psn_accounts ORDER BY added_at DESC').all() };
  }
  let lastFound = [];
  async function find() {
    const addresses = db.prepare('SELECT address FROM consoles').all().map(c => c.address);
    lastFound = await ps.look({ addresses: [...addresses, ...extra].filter(Boolean), ask: near, ms: near ? 3000 : wait.listen });
    const paired = new Map(db.prepare('SELECT c.host_id, t.name FROM consoles c LEFT JOIN cafe_tables t ON t.id = c.table_id AND t.active = 1').all().map(c => [c.host_id, c.name || '']));
    return lastFound.map(c => ({ id: c.id, name: c.name, type: c.type, on: c.on, address: c.address, paired: paired.has(c.id), room: paired.get(c.id) || '' })).sort((a, b) => a.name.localeCompare(b.name));
  }
  async function addAccount({ body }) {
    const a = await ps.accountFrom(str(body.address, 2000)).catch(explain);
    db.prepare('INSERT INTO psn_accounts(id, name, added_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, added_at = excluded.added_at').run(a.id, a.name, Date.now());
    return a;
  }
  async function link({ params, body }) {
    const room = db.prepare("SELECT id, name FROM cafe_tables WHERE id = ? AND active = 1 AND kind IN ('PS4', 'PS5')").get(Number(params.id)) || refuse(404, 'Room not found', 'الأوضة مش موجودة');
    const id = str(body.console, 60), was = db.prepare('SELECT * FROM consoles WHERE host_id = ?').get(id);
    if (!was || body.pin) {
      const c = lastFound.find(x => x.id === id) || refuse(409, 'Look for the PlayStation again', 'دوّر على البلايستيشن تاني');
      const pin = String(body.pin ?? '').replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15)).replace(/\D/g, '');
      if (pin.length !== 8) refuse(400, 'Enter the 8 numbers on the PlayStation’s screen', 'اكتب الـ ٨ أرقام اللي على شاشة البلايستيشن');
      const account = db.prepare('SELECT id FROM psn_accounts WHERE id = ?').get(str(body.account, 40)) || refuse(400, 'Sign in with the PlayStation account first', 'سجل دخول بحساب بلايستيشن الأول');
      const keys = await ps.pair(c, { pin, account: account.id }).catch(explain);
      db.prepare(`INSERT INTO consoles(host_id, name, type, version, address, regist_key, rp_key, paired_at) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(host_id) DO UPDATE SET name = excluded.name, type = excluded.type, version = excluded.version, address = excluded.address, regist_key = excluded.regist_key, rp_key = excluded.rp_key`)
        .run(c.id, str(c.name, 60), c.type, c.version, c.address, keys.regist_key, keys.rp_key, Date.now());
    }
    tx(() => {
      db.prepare('UPDATE consoles SET table_id = NULL WHERE table_id = ?').run(room.id);
      db.prepare('UPDATE consoles SET table_id = ? WHERE host_id = ?').run(room.id, id);
    });
    if (was?.table_id) known.delete(was.table_id);
    known.delete(room.id);
    leaveAlone(room.id);
    tell();
    return overview();
  }
  // the owner is standing at it: not turned off for having no clock
  const leaveAlone = tableId => { stateOf(tableId).notBefore = Date.now() + wait.setup; };
  function unlink({ params, body }) {
    const c = db.prepare('SELECT host_id FROM consoles WHERE table_id = ?').get(Number(params.id));
    if (c) db.prepare(body?.forget === true ? 'DELETE FROM consoles WHERE host_id = ?' : 'UPDATE consoles SET table_id = NULL WHERE host_id = ?').run(c.host_id);
    known.delete(Number(params.id));
    tell();
    return overview();
  }
  // Settings: does it really go on and off? Waits for the answer, unlike the clock
  async function trial({ params, body }) {
    const c = inRoom(params.id) || refuse(404, 'No PlayStation is linked to this room', 'مفيش بلايستيشن مربوط بالأوضة دي');
    if (!enabled()) refuse(409, 'Switch PlayStation control on first', 'شغّل التحكم في البلايستيشن الأول');
    if (c.playing) refuse(409, 'A clock is running in this room', 'فيه وقت شغال في الأوضة دي');
    leaveAlone(c.table_id);
    const on = body.on === true, result = await turn(c, on);
    if (result === 'silent') refuse(502, ...(on ? ['The PlayStation did not answer. If it is fully off, turn it on by hand once and leave it in rest mode.', 'البلايستيشن مردش. لو مقفول خالص شغله بإيدك مرة وسيبه في وضع الراحة.'] : WHY.network));
    if (result === 'stuck') refuse(502, ...(on ? ['The PlayStation answered but did not turn on. In its settings, allow turning it on from the network.', 'البلايستيشن رد بس مشتغلش. من إعداداته اسمح بتشغيله من الشبكة.'] : WHY.refused));
    return overview();
  }
  // the till: the group is playing but the screen is dark
  function again({ params, user }) {
    needAbility(user, 'rooms_clock');
    const c = enabled() && inRoom(params.id);
    if (!c) refuse(404, 'No PlayStation is linked to this room', 'مفيش بلايستيشن مربوط بالأوضة دي');
    if (!c.playing) refuse(409, 'Start the clock first', 'شغّل الوقت الأول');
    if (!stateOf(c.table_id).busy) follow(c, true);
    return { ok: true };
  }

  route('GET', '/api/rooms/consoles', [], overview);
  route('POST', '/api/rooms/consoles/find', [], find);
  route('GET', '/api/rooms/consoles/sign-in', [], () => ({ url: ps.signInUrl(getSettings().language) }));
  route('POST', '/api/rooms/consoles/account', [], addAccount);
  route('POST', '/api/rooms/:id/console', [], link);
  route('DELETE', '/api/rooms/:id/console', [], unlink);
  route('POST', '/api/rooms/:id/console/try', [], trial);
  route('POST', '/api/rooms/:id/console/again', ['cashier', 'waiter'], again);

  return { sync, shown, tick, stop: () => clearInterval(timer) };
};
