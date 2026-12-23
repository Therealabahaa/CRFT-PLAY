'use strict';

// The same minor-unit rules apply to database writes and the cashier's preview.
const CafeCurrency = (() => {
  const codes = Intl.supportedValuesOf('currency');
  const precision = new Map();
  function digits(code) {
    if (!precision.has(code)) precision.set(code, new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits);
    return precision.get(code);
  }
  function round(n, code) {
    const scale = 10 ** digits(code);
    return Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * scale) / scale;
  }
  const arabicLabels = new Map();
  function arabicLabel(code) {
    if (!arabicLabels.has(code)) arabicLabels.set(code, new Intl.NumberFormat('ar', { style: 'currency', currency: code })
      .formatToParts(0).find(part => part.type === 'currency').value);
    return arabicLabels.get(code);
  }
  return { codes, digits, round, arabicLabel };
})();
if (typeof module !== 'undefined') module.exports = CafeCurrency;
