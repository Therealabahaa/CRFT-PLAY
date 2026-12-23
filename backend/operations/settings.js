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

  function checkWorkDisplay(value) {
    if (!['hours', 'shifts', 'days'].includes(value))
      throw new HttpError(400, messageText('Choose hours, shifts or days.'));
  }
  function counterType(value) {
    if (!['ask', 'takeaway', 'dine_in'].includes(value))
      throw new HttpError(400, messageText('Choose Room or Quick sale'));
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
    checkWorkDisplay,
    counterType,
    shiftNaming,
    numberReset,
    resetShifts,
    shiftDefinitions,
  };
};
