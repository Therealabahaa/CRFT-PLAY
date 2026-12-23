'use strict';

// Read the current store settings each time so amounts and dates stay localized.
const minutesSinceUtc = (s) => Math.max(0, Math.round((Date.now() - utc(s)) / 60000));
const currency = () => state.settings.currency;
const moneyDigits = () => Currencies.digits(currency());
const moneyStep = () => 1 / 10 ** moneyDigits();
const roundMoney = (n) => Currencies.round(n, currency());
const money = (n) => {
  n = roundMoney(Number(n) || 0);
  return (n < 0 ? '-' : '') + currency() + ' ' + Math.abs(n).toFixed(moneyDigits());
};
const transferLabel = () => paymentName('other');
const settingOn = (key) => state.settings[key] === '1'; // a switch in Settings
function currencyOptions() {
  const names = new Intl.DisplayNames([document.documentElement.lang], { type: 'currency' });
  const codes = [...new Set(['JOD', 'EGP', ...Currencies.codes])];
  return codes
    .map(
      (code) =>
        `<option value="${code}" ${currency() === code ? 'selected' : ''}>${esc(names.of(code))} (${code})</option>`
    )
    .join('');
}
const numFmt = (n) => (Math.round((Number(n) || 0) * 100) / 100).toString();
const orderNo = (n) => '#' + String(n).padStart(3, '0');
const utc = (s) => new Date(String(s).replace(' ', 'T') + 'Z');
const fmtTime = (s) =>
  s ? utc(s).toLocaleTimeString(document.documentElement.lang, { hour: '2-digit', minute: '2-digit' }) : '';
const fmtDT = (s) =>
  s
    ? utc(s).toLocaleString(document.documentElement.lang, {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
const today = () => new Date().toLocaleDateString('sv');
