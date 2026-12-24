'use strict';

const { HttpError, str } = require('../validation');

// Adding, changing and deleting items on the menu.
module.exports = function itemEditor({
  itemBarcodes,
  itemDisplayName,
  getSettings,
  messageText,
  parseSizes,
  db,
  price_,
  parseOptions,
  saveItemPhoto,
  staffPrice_,
  saveReadyStock,
  isTracked,
  planAllows,
  saveRecipe,
  route,
  recipeSheet,
  duplicateItem,
  tx,
  itemSizes,
  roundMoney,
  broadcast,
}) {
  function createProduct(body, user) {
    const { barcode, more } = itemBarcodes(body.barcode, body.more_barcodes ?? []);
    const name = itemDisplayName(body.name, barcode);
    const packet = barcode && getSettings().barcode_sales === '1';
    if (packet) {
      const valid = (v) =>
        ['string', 'number'].includes(typeof v) &&
        String(v).trim() !== '' &&
        Number.isFinite(+v) &&
        +v >= 0 &&
        +v <= 1e9;
      if (!valid(body.unit_cost))
        throw new HttpError(400, messageText('Enter the unit cost. Use 0 for free stock.'));
      if (!valid(body.opening_qty) || !Number.isInteger(+body.opening_qty))
        throw new HttpError(400, messageText('Enter the opening stock quantity.'));
    }
    {
      const sizes = parseSizes(body.sizes, [], !!packet); // with sizes, the item's price is its first size's price
      const id = Number(
        db
          .prepare(
            'INSERT INTO items(category_id, name, description, price, options, active, sizes) VALUES (?,?,?,?,?,?,?)'
          )
          .run(
            body.category_id ? Number(body.category_id) : null,
            name,
            str(body.description, 300),
            sizes.length ? sizes[0].price : price_(body.price),
            JSON.stringify(parseOptions(body.options)),
            body.active === false ? 0 : 1,
            JSON.stringify(sizes)
          ).lastInsertRowid
      );
      saveItemPhoto(id, body.photo);
      if (body.staff_price !== undefined && !sizes.length)
        db.prepare('UPDATE items SET staff_price = ? WHERE id = ?').run(staffPrice_(body.staff_price), id);
      if (barcode)
        db.prepare('UPDATE items SET barcode = ?, more_barcodes = ? WHERE id = ?').run(barcode, more, id);
      if (packet) {
        const bought = +body.opening_qty,
          cost = +body.unit_cost;
        const gid = saveReadyStock(
          id,
          { bought, cost, expiry: body.expiry, total_paid: bought ? bought * cost : undefined },
          user,
          true
        );
        if (
          bought &&
          !isTracked(db.prepare('SELECT key_item, product_id FROM ingredients WHERE id=?').get(gid))
        )
          throw new HttpError(
            400,
            messageText('Enable stock tracking for barcode items before adding stock.')
          );
      } else if (planAllows('pro')) saveRecipe(id, body.recipe); // recipes (stock) are in Pro
      return id;
    }
  }
  route('GET', '/api/items/recipe-sheet', [], recipeSheet);
  route('POST', '/api/items/:id/duplicate', [], duplicateItem);
  route('PUT', '/api/items/:id', [], ({ params, body, user }) => {
    const id = Number(params.id);
    const it = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
    if (!it) throw new HttpError(404, messageText('Not found'));
    const { barcode, more } = itemBarcodes(
      body.barcode ?? it.barcode,
      body.more_barcodes ?? JSON.parse(it.more_barcodes)
    );
    const name = itemDisplayName(body.name ?? it.name, barcode, id);
    tx(() => {
      saveItemPhoto(id, body.photo);
      db.prepare('UPDATE items SET barcode = ?, more_barcodes = ? WHERE id = ?').run(barcode, more, id);

      let sizes =
        body.sizes === undefined
          ? itemSizes(it)
          : parseSizes(body.sizes, itemSizes(it), !!barcode && it.inventory_mode === 'simple'); // undefined = keep the sizes as they are
      // only a new price sent (the Telegram bot's price change): every size moves by the same amount, so the steps between sizes stay
      if (body.sizes === undefined && sizes.length && body.price !== undefined) {
        const step = price_(body.price) - sizes[0].price;
        sizes = sizes.map((z) => ({ ...z, price: Math.max(0, roundMoney(z.price + step)) }));
      }
      db.prepare(
        'UPDATE items SET category_id = ?, name = ?, description = ?, price = ?, options = ?, active = ?, sizes = ? WHERE id = ?'
      ).run(
        body.category_id === undefined ? it.category_id : body.category_id ? Number(body.category_id) : null,
        name,
        str(body.description ?? it.description, 300),
        sizes.length ? sizes[0].price : price_(body.price ?? it.price),
        body.options === undefined ? it.options : JSON.stringify(parseOptions(body.options)),
        body.active === undefined ? it.active : body.active ? 1 : 0,
        JSON.stringify(sizes),
        id
      );
      const staff = sizes.length
        ? null
        : body.staff_price === undefined
          ? it.staff_price
          : staffPrice_(body.staff_price);
      if (staff !== it.staff_price) {
        db.prepare('UPDATE items SET staff_price = ? WHERE id = ?').run(staff, id);
      }
      if (body.recipe !== undefined && planAllows('pro')) saveRecipe(id, body.recipe); // recipes (stock) are in Pro: a Starter edit keeps the recipe as it was
      db.prepare('UPDATE ingredients SET name = ? WHERE product_id = ?').run(name, id);
    });
    broadcast('menu');
    return { ok: true };
  });
  route('DELETE', '/api/items/:id', [], ({ params }) => {
    db.prepare('UPDATE ingredients SET product_id = NULL, active = 0 WHERE product_id = ?').run(
      Number(params.id)
    ); // its stock history stays, the item is just retired
    db.prepare('DELETE FROM items WHERE id = ?').run(Number(params.id));
    broadcast('menu');
    return { ok: true };
  });

  return { createProduct };
};
