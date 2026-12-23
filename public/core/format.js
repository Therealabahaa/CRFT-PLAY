'use strict';

// Read the current store settings each time so amounts and dates stay localized.
const minutesSinceUtc = (s) => Math.max(0, Math.round((Date.now() - utc(s)) / 60000));
const currency = () => state.settings.currency;
const moneyDigits = () => CafeCurrency.digits(currency());
const moneyStep = () => 1 / 10 ** moneyDigits();
const roundMoney = (n) => CafeCurrency.round(n, currency());
const money = (n) => {
  n = roundMoney(Number(n) || 0);
  return (n < 0 ? '-' : '') + currency() + ' ' + Math.abs(n).toFixed(moneyDigits());
};
const transferLabel = () => paymentName('other');
const platforms = () => state.settings.delivery_platforms || [];
const activePlatforms = () => platforms().filter((p) => p.active);
const posPlatform = () => platforms().find((p) => p.id === pos.platformId);
function currencyOptions() {
  const names = new Intl.DisplayNames([document.documentElement.lang], { type: 'currency' });
  const codes = [...new Set(['JOD', 'EGP', ...CafeCurrency.codes])];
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
