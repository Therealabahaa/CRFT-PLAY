'use strict';

const currencyRules = require('../../public/currency.js');

// Tax invoices and credit notes (Saudi e-invoicing): their numbers, amounts and QR codes.
module.exports = function taxInvoices({
  getSettings,
  VAT_NO,
  shopCurrency,
  roundMoney,
  db,
  offline = () => false, // sold on this PC with no internet: the main copy may give the order another number later
}) {
  const invoiceNo = (o) =>
    o.invoice_ref || 'INV-' + String(o.id).padStart(6, '0') + (offline(o.id) ? '-P' : '');
  // 🇸🇦 ZATCA (Saudi e-invoicing, phase 1): the QR on a simplified tax invoice is base64 of 5 TLV fields — seller name, VAT number, time of the invoice,
  // total with VAT, VAT. Each field: tag (1 byte), length (1 byte), the UTF-8 value.
  function zatcaTlv(fields) {
    return Buffer.concat(
      fields.map((v, i) => {
        const b = Buffer.from(String(v), 'utf8').subarray(0, 255);
        return Buffer.concat([Buffer.from([i + 1, b.length]), b]);
      })
    ).toString('base64');
  }
  let zatcaQrCache = null;
  const zatcaOn = () => {
    const s = getSettings();
    return s.zatca_on === '1' && VAT_NO.test(s.vat_number || '');
  };
  const isTaxInvoice = (o) => zatcaOn() && o.payment_status === 'paid' && o.payment_method !== 'payroll'; // a sale already issued as a tax invoice: it never changes
  const isoTime = (t) => new Date(String(t).replace(' ', 'T') + 'Z').toISOString().replace(/\.\d{3}Z$/, 'Z');
  function zatcaQr(when, total, vat) {
    // the 5-field QR (seller, VAT number, time, total, VAT), for an invoice or a credit note
    const s = getSettings(),
      digits = currencyRules.digits(shopCurrency()),
      seller = s.seller_name || s.cafe_name;
    const text = zatcaTlv([seller, s.vat_number, when, total.toFixed(digits), vat.toFixed(digits)]);
    zatcaQrCache = zatcaQrCache || new Map();
    let qr = zatcaQrCache.get(text);
    if (!qr) {
      qr = require('../../qr.js').qrDataUri(text);
      zatcaQrCache.set(text, qr);
      if (zatcaQrCache.size > 300) zatcaQrCache.delete(zatcaQrCache.keys().next().value);
    }
    return {
      seller_name: seller,
      vat_number: s.vat_number,
      cr_number: s.cr_number || '',
      address: s.address || '',
      qr,
      tlv: text,
    };
  }
  function zatcaInvoice(o) {
    if (!isTaxInvoice(o)) return null;
    const when = isoTime(o.paid_at || o.created_at),
      total = roundMoney(o.paid_total || o.total),
      vat = roundMoney(o.tax);
    return {
      invoice_no: invoiceNo(o),
      issued_at: when,
      total,
      vat,
      net: roundMoney(total - vat),
      ...zatcaQr(when, total, vat),
    };
  }
  /* 🧾 Credit notes (e-invoice phase 1): an issued tax invoice is never changed or deleted. A ↩ Return or a ❌ Cancel of a paid one issues a
   SIMPLIFIED CREDIT NOTE (إشعار دائن) instead — its own number (CN-000001), the invoice it reverses, the amounts, the VAT and its own QR — printed
   for the customer. Correcting a sale = return it (credit note) and ring up the right one as a new sale. */
  db.exec(`CREATE TABLE IF NOT EXISTS credit_notes (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id), invoice_no TEXT NOT NULL,
  total REAL NOT NULL, vat REAL NOT NULL, reason TEXT NOT NULL DEFAULT '', user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  function issueCreditNote(o, reason, userId) {
    return Number(
      db
        .prepare(
          'INSERT INTO credit_notes(order_id, invoice_no, total, vat, reason, user_id) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(
          o.id,
          invoiceNo(o),
          roundMoney(o.paid_total || o.total),
          roundMoney(o.tax),
          String(reason || ''),
          userId ?? null
        ).lastInsertRowid
    );
  }
  function creditNoteOf(o) {
    const c = db.prepare('SELECT * FROM credit_notes WHERE order_id = ?').get(o.id);
    if (!c || !zatcaOn()) return null;
    const when = isoTime(c.created_at);
    return {
      no: 'CN-' + String(c.id).padStart(6, '0'),
      invoice_no: c.invoice_no,
      issued_at: when,
      invoice_at: isoTime(o.paid_at || o.created_at),
      total: c.total,
      vat: c.vat,
      net: roundMoney(c.total - c.vat),
      reason: c.reason,
      ...zatcaQr(when, c.total, c.vat),
    };
  }

  return { isTaxInvoice, zatcaInvoice, issueCreditNote, creditNoteOf };
};
