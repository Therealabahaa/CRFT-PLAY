'use strict';

const arabicCopy = require('../public/ar');
const CafeI18nWords = require('../public/i18n.js').words; // a restaurant's messages say "kitchen" / "restaurant" (Settings → Business → shop type)
const { HttpError, str } = require('./validation');

module.exports = function createPresentation({ db, getSettings, q4 }) {
  function messageText(parts, ...values) {
    const template =
      typeof parts === 'string'
        ? parts
        : parts.reduce((s, part, i) => s + (i ? '\uE000' + (i - 1) + '\uE001' : '') + part, '');
    const key = template.trim();
    const arabic = db.prepare("SELECT value FROM settings WHERE key='language'").get()?.value === 'ar';
    const text =
      arabic && Object.hasOwn(arabicCopy, key) ? template.replace(key, () => arabicCopy[key]) : template;
    const kind = db.prepare("SELECT value FROM settings WHERE key='business_type'").get()?.value;
    return CafeI18nWords(text, arabic ? 'ar' : 'en', kind).replace(/\uE000(\d+)\uE001/g, (_, i) =>
      String(values[i])
    );
  }

  // Keep settings writes and their transaction in the settings handler.
  const displaySettings = {
    language(value) {
      if (!['ar', 'en'].includes(value)) throw new HttpError(400, messageText('Choose English or Arabic'));
      return value;
    },
    cafeName(value) {
      const n = str(value, 60);
      if (!n) throw new HttpError(400, messageText('The café name cannot be empty'));
      return n;
    },
    receiptLogo(value) {
      // An empty value removes the logo.
      const v = String(value ?? '');
      if (v && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(v))
        throw new HttpError(400, messageText('The logo must be a picture'));
      if (v.length > 400000) throw new HttpError(400, messageText('The logo picture is too big'));

      return v;
    },
    receiptFooter(value) {
      return String(value ?? '')
        .replace(/\r/g, '')
        .trim()
        .slice(0, 200);
    },
    // Settings → Receipts: a QR code or picture at the bottom of the customer's receipt. An uploaded picture arrives as a
    // black-and-white PNG made by the page; a QR code is made here from the owner's link or text. Empty removes it.
    receiptPicture(value) {
      const v = String(value ?? '');
      if (v && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(v))
        throw new HttpError(400, messageText('The bottom picture must be a picture'));
      if (v.length > 400000) throw new HttpError(400, messageText('The bottom picture is too big'));
      return v;
    },
    receiptQrText(value) {
      const v = String(value ?? '')
        .replace(/[\r\n]+/g, ' ')
        .trim();
      // qr.js holds up to 412 bytes; a web address is about 50
      if (Buffer.byteLength(v) > 400)
        throw new HttpError(400, messageText('That link is too long for a QR code'));
      return v;
    },
    receiptPictureText(value) {
      return String(value ?? '')
        .replace(/\r/g, '')
        .trim()
        .slice(0, 100);
    },
  };

  // ⚖️ a weight as it is printed: 300 g, 1 kg, 1.25 kg (Arabic: 300 جم, 1 كجم)
  function weightLabel(g) {
    const ar = getSettings().language === 'ar';
    return g >= 1000 ? `${Math.round(g) / 1000} ${ar ? 'كجم' : 'kg'}` : `${Math.round(g)} ${ar ? 'جم' : 'g'}`;
  }

  function fmtQ(q, unit) {
    q = q4(q);
    if (unit === 'g' && Math.abs(q) >= 1000) return `${q4(q / 1000)} kg`;
    if (unit === 'ml' && Math.abs(q) >= 1000) return `${q4(q / 1000)} L`;
    return `${q} ${unit}`;
  }

  const AR_UNIT = { kg: 'كجم', L: 'لتر', g: 'جم', ml: 'مل', pcs: 'قطعة' };
  const arQ = (q, unit) => fmtQ(q, unit).replace(/ (\S+)$/, (m, u) => ' ' + (AR_UNIT[u] || u)); // "1.5 kg" → "1.5 كجم"

  return { messageText, displaySettings, weightLabel, fmtQ, arQ, AR_UNIT };
};
