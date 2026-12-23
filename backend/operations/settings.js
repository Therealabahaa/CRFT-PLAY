'use strict';

const { str, HttpError, HHMM } = require('../validation');

// The caller owns the settings transaction, plan checks, key order and broadcasts.
module.exports = function operationalSettings({ db, getSettings, messageText }) {
  // ⏱ a shift's name when shifts are named by the time of day: which one a shift started now belongs to, and how it is written
  function shiftList() {
    try {
      const l = JSON.parse(getSettings().shift_list || '');
      if (Array.isArray(l) && l.length) return l;
    } catch {
      /* not set yet */
    }
    const ar = getSettings().language === 'ar';
    return [
      { name: ar ? '☀️ الصباحية' : '☀️ Morning', from: '06:00', to: '16:00' },
      { name: ar ? '🌙 المسائية' : '🌙 Night', from: '16:00', to: '06:00' },
    ];
  }
  // the shift whose hours hold this time (one may run past midnight); in a gap between shifts, the one that started last
  function shiftPeriodNow(d = new Date()) {
    const mins = (t) => {
        const [h, m] = String(t).split(':').map(Number);
        return h * 60 + m;
      },
      now = d.getHours() * 60 + d.getMinutes(),
      list = shiftList();
    const inside = list.find((s) => {
      const a = mins(s.from),
        b = mins(s.to);
      return a < b ? now >= a && now < b : now >= a || now < b;
    });
    return (
      inside ||
      [...list].sort((x, y) => ((now - mins(x.from) + 1440) % 1440) - ((now - mins(y.from) + 1440) % 1440))[0]
    ).name;
  }
  const newShiftLabel = (want) =>
    getSettings().shift_naming === 'period'
      ? shiftList().some((s) => s.name === want)
        ? want
        : shiftPeriodNow()
      : '';
  // how a shift's name is written ('morning' / 'night': shifts from before the names could be chosen)
  const shiftLabelText = (l) =>
    l === 'morning'
      ? messageText('☀️ Morning shift')
      : l === 'night'
        ? messageText('🌙 Night shift')
        : l || '';
  const shiftLabelAr = (l) =>
    l === 'morning' ? 'وردية الصبح' : l === 'night' ? 'وردية الليل' : l ? `وردية «${l}»` : '';

  function cleanStations(raw) {
    // [{id, name, printer}] — at most 6, names unique, ids kept so the categories stay assigned when a station is renamed
    let a = raw;
    if (typeof a === 'string') {
      try {
        a = a ? JSON.parse(a) : [];
      } catch {
        throw new HttpError(400, messageText('The printer stations could not be read'));
      }
    }
    if (!Array.isArray(a)) a = [];
    const out = [],
      names = new Set();
    for (const x of a.slice(0, 6)) {
      const name = str(x?.name, 30);
      if (!name) continue;
      if (names.has(name.toLowerCase()))
        throw new HttpError(
          400,
          messageText`Two printer stations are called “${name}” — give each its own name`
        );
      names.add(name.toLowerCase());
      const id =
        /^s\d{1,6}$/.test(String(x.id || '')) && !out.some((o) => o.id === x.id)
          ? x.id
          : 's' +
            (Math.max(
              0,
              ...out.map((o) => +o.id.slice(1)),
              ...a.map((o) => (/^s\d+$/.test(String(o?.id || '')) ? +String(o.id).slice(1) : 0))
            ) +
              1);
      out.push({ id, name, printer: str(x.printer, 200) });
    }
    return out;
  }

  function saveStations(value, up) {
    const list = cleanStations(value);
    up.run('stations', list.length ? JSON.stringify(list) : '');
    db.prepare(
      `UPDATE categories SET station = '' WHERE station != '' AND station NOT IN (${list.map(() => '?').join(',') || "''"})`
    ).run(...list.map((x) => x.id)); // a station taken away: its categories print on the main ticket printer again
  }
  function checkWorkDisplay(value) {
    if (!['hours', 'shifts', 'days'].includes(value))
      throw new HttpError(400, messageText('Choose hours, shifts or days.'));
  }
  function checkScalePrefix(value) {
    if (value !== '' && !/^\d{2}$/.test(value)) throw new HttpError(400, messageText('Enter two digits.'));
  }
  function counterType(value) {
    if (!['ask', 'takeaway', 'dine_in'].includes(value))
      throw new HttpError(400, messageText('Choose Dine in or Takeaway'));
    return value;
  }
  function shiftNaming(value) {
    if (!['cashier', 'period'].includes(value))
      throw new HttpError(400, messageText('Choose how shifts are named'));
    return value;
  }
  function numberReset(value) {
    if (!['day', 'shifts'].includes(value))
      throw new HttpError(400, messageText('Choose when order numbers start again'));
    return value;
  }
  function resetShifts(value) {
    const n = parseInt(value);
    if (!(n >= 1 && n <= 10)) throw new HttpError(400, messageText('Enter a number of shifts from 1 to 10'));
    return String(n);
  }
  function shiftDefinitions(value) {
    if (!Array.isArray(value) || !value.length || value.length > 12)
      throw new HttpError(400, messageText('Add at least one shift (12 at most)'));
    const clean = value.map((x) => ({
      name: str(x?.name, 30),
      from: String(x?.from ?? ''),
      to: String(x?.to ?? ''),
    }));
    for (const x of clean) {
      if (!x.name) throw new HttpError(400, messageText('Give every shift a name'));
      if (!HHMM.test(x.from) || !HHMM.test(x.to))
        throw new HttpError(400, messageText`Enter the times of ${x.name} like 06:00`);
      if (x.from === x.to) throw new HttpError(400, messageText`${x.name} starts and ends at the same time`);
    }
    if (new Set(clean.map((x) => x.name.toLowerCase())).size !== clean.length)
      throw new HttpError(400, messageText('Two shifts have the same name'));
    return JSON.stringify(clean);
  }
  return {
    shiftList,
    newShiftLabel,
    shiftLabelText,
    shiftLabelAr,
    cleanStations,
    saveStations,
    checkWorkDisplay,
    checkScalePrefix,
    counterType,
    shiftNaming,
    numberReset,
    resetShifts,
    shiftDefinitions,
  };
};
