'use strict';

const crypto = require('node:crypto');
const { HttpError, str, num } = require('../validation');

// Product fields shared by menu creation, edits and spreadsheet import.
// The caller owns the transaction, including any associated stock operations.
module.exports = function productFields({ db, getSettings, messageText, roundMoney, q4 }) {
  function itemBarcode(v) {
    const code = String(v ?? '').trim();
    if (!code) return '';
    if (!/^[0-9A-Za-z-]{3,40}$/.test(code))
      throw new HttpError(400, messageText('A barcode is 3 to 40 letters, digits or dashes'));
    return code;
  }
  // the main barcode and the others, cleaned: no blanks, no repeats; with no main one, the first of the others becomes it
  function itemBarcodes(main, more) {
    if (!Array.isArray(more))
      throw new HttpError(400, messageText('A barcode is 3 to 40 letters, digits or dashes'));
    const codes = new Map();
    for (const code of [main, ...more].map(itemBarcode))
      if (code && !codes.has(code.toLowerCase())) codes.set(code.toLowerCase(), code);
    const [barcode = '', ...others] = codes.values();
    if (others.length > 20)
      throw new HttpError(400, messageText('A product can have up to 20 extra barcodes'));
    return { barcode, more: JSON.stringify(others) };
  }

  const talabatPrice_ = (v, keep) => (v === undefined ? keep : v === null || v === '' ? null : price_(v)); // empty = same price as in-store
  const price_ = (v) => {
    const n = num(v);
    if (!(n >= 0 && n <= 1e6))
      throw new HttpError(400, messageText('A price must be between 0 and 1,000,000'));
    return roundMoney(n);
  };
  // An add-on can use stock: "Extra shot" = 18 g of coffee beans. ingredient_id + qty (in the ingredient's own unit) are taken off stock with every sale.
  function parseOptions(v) {
    return (Array.isArray(v) ? v : [])
      .map((o) => {
        const opt = { name: str(o.name, 40), price: Math.min(1e6, Math.max(0, roundMoney(num(o.price)))) };
        if (o.pick === true) opt.pick = true; // "choose": a required choice such as the flavour — the cashier must pick exactly one of these…
        if (opt.pick && o.multi === true) opt.multi = true; // …or, for a drink that can be a mix ("choose one or more"), at least one and as many as they like
        const qty = q4(num(o.qty));
        if (o.ingredient_id && qty > 0) {
          const g = db
            .prepare('SELECT id, name, product_id FROM ingredients WHERE id = ?')
            .get(Number(o.ingredient_id));
          if (!g) throw new HttpError(400, messageText`Unknown inventory item for the add-on “${opt.name}”`);
          if (g.product_id)
            throw new HttpError(400, messageText`${g.name} is a ready-made product, not an ingredient`);
          opt.ingredient_id = g.id;
          opt.qty = qty;
        }
        return opt;
      })
      .filter((o) => o.name);
  }
  // Sizes (Small / Medium / Large…): each has its own in-store price and a factor that scales the recipe. [] = no sizes; otherwise at least two.
  // A size's own ingredient amounts: recipe = { "ingredient id": amount } (set on the recipe screen). The first size uses the recipe itself;
  // an ingredient a size has no amount for uses the recipe amount × factor (factor: from before sizes had their own amounts, normally 1).
  function parseSizeRecipe(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out = {};
    for (const [k, q] of Object.entries(v).slice(0, 80))
      if (Number.isInteger(Number(k)) && Number(k) > 0 && Number.isFinite(Number(q)) && Number(q) >= 0)
        out[Number(k)] = q4(Number(q));
    return out;
  }
  function parseSizes(v, old = [], packaged = false) {
    const sizes = (Array.isArray(v) ? v : [])
      .slice(0, 8)
      .map((z) => {
        const size = { name: str(z?.name, 30), price: price_(z?.price) },
          was = old.find((o) => o.name === size.name); // a size kept by name keeps its amounts
        const factor = z?.factor != null && z.factor !== '' ? z.factor : was?.factor;
        if (
          packaged &&
          factor != null &&
          (!Number.isInteger(+factor) || +factor < 1 || +factor > 10000) &&
          +factor !== was?.factor
        )
          throw new HttpError(400, messageText('Enter 1 to 10000 pieces.'));
        if (factor != null && num(factor, 1) !== 1)
          size.factor = q4(Math.min(packaged ? 10000 : 20, Math.max(0.05, num(factor, 1) || 1)));
        const recipe = parseSizeRecipe(z?.recipe) || was?.recipe;
        if (recipe) size.recipe = recipe;
        return size;
      })
      .filter((z) => z.name);
    if (!packaged && sizes.length === 1)
      throw new HttpError(
        400,
        messageText(
          'Sizes need at least two (e.g. Small and Large) — or remove the size to sell the item without sizes'
        )
      );
    const seen = new Set();
    for (const z of sizes) {
      const k = z.name.toLowerCase();
      if (seen.has(k))
        throw new HttpError(400, messageText`Two sizes are called “${z.name}” — give each its own name`);
      seen.add(k);
    }
    return sizes;
  }
  const itemSizes = (it) => {
    try {
      const a = JSON.parse(it?.sizes || '[]');
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  };

  const staffPrice_ = (v) => (v === null || String(v).trim() === '' ? null : price_(v));
  function itemDisplayName(value, barcode, id = 0) {
    const name = str(value, 80);
    if (name) return name;
    if (!barcode || getSettings().barcode_sales !== '1')
      throw new HttpError(400, messageText('Name required'));
    // Keep shared codes distinguishable on the receipt. Avoid adopting unrelated stock by name.
    const taken = db.prepare(`SELECT 1 FROM items WHERE name = ? COLLATE NOCASE AND id <> ?
    UNION ALL SELECT 1 FROM ingredients WHERE name = ? COLLATE NOCASE AND COALESCE(product_id, -1) <> ? LIMIT 1`);
    let label = barcode;
    for (let n = 2; taken.get(label, id, label, id); n++) label = barcode + ' (' + n + ')';
    return label;
  }

  // Store only the WebP thumbnail. The till and the phone's menu refresh just need its version.
  function saveItemPhoto(id, photo) {
    if (photo === undefined) return;
    if (photo === null) {
      db.prepare('DELETE FROM item_photos WHERE item_id = ?').run(id);
      return;
    }
    const invalid = () => new HttpError(400, messageText('Choose a valid item photo.'));
    if (
      typeof photo !== 'string' ||
      photo.length > 16000 ||
      !/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo)
    )
      throw invalid();
    const data = Buffer.from(photo.split(',')[1], 'base64');
    if (
      data.length < 30 ||
      data.toString('latin1', 0, 4) !== 'RIFF' ||
      data.readUInt32LE(4) !== data.length - 8 ||
      data.toString('latin1', 8, 12) !== 'WEBP'
    )
      throw invalid();
    // Chromium can include an extended header and a colour profile ahead of the VP8 frame.
    let frame = 12;
    if (data.toString('latin1', frame, frame + 4) === 'VP8X') {
      if (data.readUInt32LE(16) !== 10 || data.readUIntLE(24, 3) >= 320 || data.readUIntLE(27, 3) >= 320)
        throw invalid();
      frame = 30;
      if (data.length >= frame + 8 && data.toString('latin1', frame, frame + 4) === 'ICCP') {
        const size = data.readUInt32LE(frame + 4);
        frame += 8 + size + (size % 2);
      }
    }
    if (
      data.length < frame + 18 ||
      data.toString('latin1', frame, frame + 4) !== 'VP8 ' ||
      data.toString('hex', frame + 11, frame + 14) !== '9d012a' ||
      data.readUInt16LE(frame + 14) > 320 ||
      data.readUInt16LE(frame + 16) > 320
    )
      throw invalid();
    const hash = crypto.createHash('sha256').update(data).digest('hex').slice(0, 32);
    db.prepare('INSERT OR REPLACE INTO item_photos(item_id, hash, data) VALUES (?, ?, ?)').run(
      id,
      hash,
      data
    );
  }

  function itemPhoto({ params }) {
    const row = db.prepare('SELECT data FROM item_photos WHERE item_id = ?').get(Number(params.id));
    return { photo: row ? 'data:image/webp;base64,' + Buffer.from(row.data).toString('base64') : null };
  }

  return {
    itemBarcode,
    itemBarcodes,
    itemDisplayName,
    price_,
    talabatPrice_,
    staffPrice_,
    parseOptions,
    parseSizes,
    itemSizes,
    saveItemPhoto,
    itemPhoto,
  };
};
