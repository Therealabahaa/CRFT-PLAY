'use strict';

const currencyRules = require('../../public/currency.js');
const { num, HttpError, str } = require('../validation');

// Saving the Settings screens.
module.exports = function settingsUpdate({
  route,
  requireMainPC,
  ownerOnly,
  messageText,
  can,
  PERM_LABEL,
  tx,
  db,
  getSettings,
  lounge,
  planAllows,
  expenseBook,
  changePaymentMethod,
  paymentMethods,
  displaySettings,
  shopCurrency,
  setShopCurrency,
  hasFinancialRecords,
  hasPayments,
  onlineMenu,
  qrDataUri,
  operationalSettings,
  VAT_NO,
  broadcast,
  buffetRole,
  saveTabRules,
  tabRules,
  clientSettings,
}) {
  route('PUT', '/api/settings', [], ({ body, user, req }) => {
    if (body.remote_access !== undefined) requireMainPC(user, req);
    if (body.staff_discount !== undefined || body.tab_prices !== undefined) ownerOnly(user);
    const legacyPct = body.staff_discount === undefined ? null : num(body.staff_discount, NaN);
    if (legacyPct !== null && !(legacyPct >= 0 && legacyPct <= 100))
      throw new HttpError(400, messageText('Choose a tab price and a discount from 0 to 100%.'));
    for (const k of Object.keys(body || {})) {
      const area = k === 'staff_discount' ? 'payroll' : 'settings';
      if (!can(user, area))
        throw new HttpError(
          403,
          messageText`The owner has not allowed managers to change this (${PERM_LABEL()[area].split(' — ')[0]})`
        );
    }
    tx(() => {
      const put = db.prepare(
        'INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      );
      const before = getSettings();
      const up = { run: (k, v) => put.run(k, v) };
      lounge().saveSettings(body, (k, v) => put.run(k, v));
      if (body.ask_receipt !== undefined) up.run('ask_receipt', body.ask_receipt === '1' ? '1' : '0');
      if (body.ask_customer_info !== undefined) {
        if (body.ask_customer_info === '1') {
          if (!planAllows('pro')) throw new HttpError(403, messageText('Customers require Pro or Max.'));
          db.exec(`CREATE INDEX IF NOT EXISTS idx_customer_phone ON customers(phone);
          CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id) WHERE customer_id IS NOT NULL;`);
        }
        up.run('ask_customer_info', body.ask_customer_info === '1' ? '1' : '0');
      }
      expenseBook().settings(body, up, before);
      if (body.payment_method !== undefined) changePaymentMethod(body.payment_method);
      const feeKeys = paymentMethods()
        .map((m) => m.id)
        .map((id) => id + '_fee');
      for (const k of [
        'language',
        'currency',
        'transfer_label',
        'waste_alert_min',
        'qr_tracking',
        'phone_orders',
        'block_when_out',
        'auto_print',
        'open_drawer_on_cash',
        'remote_access',
        'printer',
        'ticket_printer',
        'paper',
        'print_mode',
        'max_discount',
        'max_discount_egp',
        'receipt_footer',
        'cafe_name',
        'receipt_logo',
        'receipt_bottom_image',
        'receipt_bottom_qr',
        'receipt_bottom_text',
        'online_menu',
        'online_slug',
        'tables_on',
        'waiters_on',
        'tabs_on',
        'staff_drinks_on',
        'offers_on',
        'board_on',
        'work_display',
        'barcode_sales',
        'shift_payments',
        'counter_type',
        'service_charge',
        'tax_rate',
        'tax_inclusive',
        'zatca_on',
        'vat_number',
        'seller_name',
        'cr_number',
        'shift_naming',
        'shift_list',
        'number_reset',
        'number_reset_shifts',
        ...feeKeys,
      ])
        if (body[k] !== undefined) {
          if (k === 'language') {
            up.run(k, displaySettings.language(body[k]));
            continue;
          }
          if (k === 'currency') {
            const code = body.currency;
            if (!currencyRules.codes.includes(code))
              throw new HttpError(400, messageText('Choose a listed currency'));
            if (code !== shopCurrency() && hasFinancialRecords())
              throw new HttpError(
                409,
                messageText('This lounge already has prices or financial records in ') + shopCurrency()
              );
            up.run(k, code);
            continue;
          }
          if (k === 'waste_alert_min') {
            const amount = Number(body[k]);
            if (!Number.isFinite(amount) || amount < 0)
              throw new HttpError(400, messageText('Enter a waste alert amount of zero or more'));
            up.run(k, String(currencyRules.round(amount, body.currency || shopCurrency())));
            continue;
          }
          if (k === 'transfer_label') {
            // older clients can still rename their transfer option
            const name = str(body[k], 40) || 'Bank transfer';
            if (hasPayments('other'))
              throw new HttpError(
                409,
                messageText('This payment method has recorded payments and cannot be removed')
              );
            up.run(k, name);
            db.prepare(
              "INSERT INTO payment_methods(id, name) VALUES ('other', ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name"
            ).run(name);
            continue;
          }
          if (k === 'online_slug') {
            up.run(k, onlineMenu().cleanSlug(body[k]));
            continue;
          } // the name in crft.live/m/<name>
          if (k === 'cafe_name') {
            up.run(k, displaySettings.placeName(body[k]));
            continue;
          }
          if (k === 'receipt_logo') {
            up.run(k, displaySettings.receiptLogo(body[k]));
            continue;
          }
          // the picture at the bottom of the receipt: an uploaded picture, or a QR code made from a link (one replaces the other)
          if (k === 'receipt_bottom_image') {
            up.run(k, displaySettings.receiptPicture(body[k]));
            up.run('receipt_bottom_qr', '');
            continue;
          }
          if (k === 'receipt_bottom_qr') {
            const text = displaySettings.receiptQrText(body[k]);
            up.run(k, text);
            up.run('receipt_bottom_image', text ? qrDataUri(text) : '');
            continue;
          }
          if (k === 'receipt_bottom_text') {
            up.run(k, displaySettings.receiptPictureText(body[k]));
            continue;
          }
          if (k === 'work_display') operationalSettings.checkWorkDisplay(body[k]);
          if (k === 'counter_type') {
            up.run(k, operationalSettings.counterType(body[k]));
            continue;
          }
          if (k === 'service_charge') {
            const n = Number(body[k]);
            if (!(n >= 0 && n <= 30))
              throw new HttpError(400, messageText('The service charge must be a % from 0 to 30'));
            up.run(k, String(Math.round(n * 100) / 100));
            continue;
          }
          if (feeKeys.includes(k)) {
            const n = Number(body[k]);
            if (!(n >= 0 && n <= 20))
              throw new HttpError(400, messageText('Payment fees must be between 0% and 20%'));
            up.run(k, String(Math.round(n * 1000) / 1000));
            continue;
          }
          if (k === 'tax_rate') {
            const n = Number(body[k]);
            if (!(n >= 0 && n <= 100))
              throw new HttpError(400, messageText('The tax must be a % from 0 to 100'));
            up.run(k, String(Math.round(n * 100) / 100));
            continue;
          }
          if (k === 'vat_number') {
            const v = String(body[k] ?? '').replace(/\s/g, '');
            if (v && !VAT_NO.test(v))
              throw new HttpError(
                400,
                messageText('The VAT number has 15 digits and starts and ends with 3')
              );
            up.run(k, v);
            continue;
          }
          if (k === 'seller_name') {
            up.run(
              k,
              String(body[k] ?? '')
                .trim()
                .slice(0, 80)
            );
            continue;
          }
          if (k === 'cr_number') {
            up.run(
              k,
              String(body[k] ?? '')
                .replace(/\D/g, '')
                .slice(0, 15)
            );
            continue;
          }
          if (k === 'shift_naming') {
            up.run(k, operationalSettings.shiftNaming(body[k]));
            continue;
          }
          if (k === 'number_reset') {
            up.run(k, operationalSettings.numberReset(body[k]));
            continue;
          }
          if (k === 'number_reset_shifts') {
            up.run(k, operationalSettings.resetShifts(body[k]));
            continue;
          }
          if (k === 'shift_list') {
            up.run(k, operationalSettings.shiftDefinitions(body[k]));
            continue;
          }
          if (k === 'zatca_on' && (body[k] === '1' || body[k] === true)) {
            // a Saudi tax invoice needs the VAT number and a tax (15% VAT)
            const vat =
              body.vat_number !== undefined
                ? String(body.vat_number).replace(/\s/g, '')
                : getSettings().vat_number;
            if (!VAT_NO.test(vat || ''))
              throw new HttpError(
                400,
                messageText('Enter the VAT number first (15 digits, starts and ends with 3)')
              );
            if (!(num(body.tax_rate ?? getSettings().tax_rate) > 0))
              throw new HttpError(400, messageText('Set the VAT % first (15% in Saudi Arabia)'));
          }
          if (k === 'receipt_footer') {
            up.run(k, displaySettings.receiptFooter(body[k]));
            continue;
          }
          const v = str(body[k], 200);
          if (k === 'max_discount_egp') {
            if (v === '') {
              up.run(k, '');
              continue;
            }
            const n = Number(v);
            if (!(n >= 0 && n <= 1e6)) continue;
            up.run(k, String(currencyRules.round(n, body.currency || shopCurrency())));
            continue;
          }
          if (k === 'paper' && !['58', '80'].includes(v)) continue;
          if (k === 'print_mode' && !['direct', 'driver'].includes(v)) continue;
          if (k === 'max_discount') {
            const n = Number(v);
            if (!(n >= 0 && n <= 100)) continue;
            up.run(k, String(Math.round(n * 100) / 100));
            continue;
          }
          up.run(
            k,
            [
              'barcode_sales',
              'shift_payments',
              'qr_tracking',
              'phone_orders',
              'block_when_out',
              'auto_print',
              'open_drawer_on_cash',
              'remote_access',
              'online_menu',
              'tables_on',
              'waiters_on',
              'tabs_on',
              'staff_drinks_on',
              'offers_on',
              'board_on',
              'tax_inclusive',
              'zatca_on',
            ].includes(k)
              ? v === '1'
                ? '1'
                : '0'
              : v
          );
        }
    });
    if (body.currency !== undefined) setShopCurrency(body.currency);
    if (
      ['language', 'currency', 'online_menu', 'online_slug', 'cafe_name', 'receipt_logo'].some(
        (k) => body[k] !== undefined
      )
    )
      onlineMenu().sync(true); // published (or taken down) at once
    broadcast('settings');
    // a new staff discount also applies to the drinks already taken off this month's pay (not only to the next ones)
    if (body.staff_drinks_on !== undefined || body.offers_on !== undefined) broadcast('menu');
    if (body.board_on === '1') buffetRole();
    if (legacyPct !== null)
      saveTabRules({ ...tabRules(), employee: { mode: legacyPct ? 'discount' : 'full', pct: legacyPct } });
    return clientSettings(req);
  });
};
