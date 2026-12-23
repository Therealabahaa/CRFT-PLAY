'use strict';
// A crft account's subscription (or free trial) is checked against this PC's date, so turning the Windows clock back
// would stretch it while the PC stays offline. This keeps the newest date the app has seen - in two places, so deleting
// one file doesn't reset it - and refuses a date more than a day earlier (a day of slack for time zones).
// When crft.live answers a sign-in or renewal it sends its real date (markReal), so a PC whose clock was turned back
// before going online is caught too. An activation key (no end date) is never affected.
// The same file is in crft Café, crft Store and crft Play.
const fs = require('fs');
const path = require('path');

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const localDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400000).toLocaleDateString('sv'); // YYYY-MM-DD

module.exports = function licenceGuard({ files, status }) {
  const read = (f) => { try { const d = fs.readFileSync(f, 'utf8').trim(); return YMD.test(d) ? d : ''; } catch { return ''; } };
  const lastSeen = () => files.map(read).sort().pop() || '';
  const write = (d) => { for (const f of files) { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, d); } catch { /* best effort */ } } };
  // the PC's date moving on (never back); also puts back a copy that was deleted
  const markSeen = () => { const d = localDay(), s = lastSeen(); if (d > s) write(d); else if (s) write(s); };
  // after crft.live answered: its real date (the PC's own if missing). This can move the mark back, which fixes a PC
  // whose clock had been set ahead by mistake.
  const markReal = (today) => write(YMD.test(String(today || '')) ? String(today) : localDay());
  // status() plus the clock check: { ok:false, reason:'clock', lastSeen } when the PC's date went back
  const state = () => {
    const st = status();
    const seen = lastSeen();
    if (st.ok && st.kind === 'account' && seen && localDay(1) < seen) return { ok: false, kind: 'account', reason: 'clock', lastSeen: seen, endsOn: st.endsOn };
    return st;
  };
  return { state, markSeen, markReal, lastSeen };
};
