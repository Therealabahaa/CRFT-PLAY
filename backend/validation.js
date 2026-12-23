'use strict';

class HttpError extends Error {
  constructor(code, msg, extra) {
    super(msg);
    this.code = code;
    this.extra = extra;
  }
}

const num = (v, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const str = (v, max = 200) =>
  String(v ?? '')
    .trim()
    .slice(0, max);

// Preserve the input formats accepted by settings and date filters.
// The date check tests the shape only, including dates outside the calendar.
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '');

module.exports = { HttpError, num, str, HHMM, isDate };
