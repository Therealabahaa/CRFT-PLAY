'use strict';

const assert = require('node:assert/strict');
const thumbnail = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';

// Create rows with generated timestamps and order tokens once, before copying the database.
async function seedCatalog(request) {
  const { id: ingredient } = await request('POST', '/api/ingredients', {
    name: 'Cocoa',
    unit: 'g',
    stock: 500,
    cost: 0.5,
  });
  const { id: product } = await request('POST', '/api/items', { name: 'Hot chocolate', price: 35 });
  await request('PUT', '/api/items/' + product + '/recipe', {
    mode: 'recipe',
    lines: [{ ingredient_id: ingredient, qty: 5 }],
  });
  await request('POST', '/api/tables/bulk', { count: 2, prefix: 'Test' });
  const [busy, free] = await request('GET', '/api/tables');
  await request('POST', '/api/orders', { table_id: busy.id, items: [{ item_id: product, qty: 1 }] });
  return { ingredient, product, busy: busy.id, free: free.id };
}

async function readCatalog(call, { ingredient, product, busy, free }) {
  const get = (path, role) => call('GET', path, undefined, role);
  const login = await get('login-info', 'guest');
  assert.ok(login.staff.some((user) => user.role === 'waiter'));
  for (const role of ['owner', 'cashier', 'waiter', 'guest']) {
    await get('menu?all=1', role);
    await get('recipe-book', role);
    await get('ingredients', role);
    await get('ing-categories', role);
    await get('items/recipe-sheet', role);
    await get('ingredients/' + ingredient + '/ledger', role);
    await get('tables', role);
    await get('tables/' + busy, role);
  }
  assert.equal((await get('tables/' + free, 'waiter')).orders.length, 0);
  assert.equal((await get('tables/' + busy, 'waiter')).orders.length, 1);
  await get('tables/99999', 'cashier');
  await get('ingredients/99999/ledger');
  const book = await get('recipe-book', 'cashier');
  const recipe = book.items.find((row) => row.id === product).recipe;
  assert.equal(recipe[0].name, 'Cocoa');
  assert.equal(Object.hasOwn(recipe[0], 'cost'), false);
}

async function editCatalog(call, { ingredient, product }) {
  const item = 'items/' + product;
  await call('POST', 'categories', { name: '  ' });
  await call('POST', 'categories', { name: 'Not allowed' }, 'waiter');
  const { id } = await call('POST', 'categories', { name: ' Drinks ', sort: 2, station: 'missing' });
  assert.ok(id);
  const category = 'categories/' + id;
  await call('PUT', category, { name: 'مشروبات', sort: -5, station: '' });
  const options = [
    { name: 'Dark', pick: true, multi: true, price: 0 },
    { name: ' Extra ', price: 4, ingredient_id: ingredient, qty: 2.5 },
  ];
  const sizes = [
    { name: 'Small', price: 35 },
    { name: 'Large', price: 52, factor: 2, recipe: { [ingredient]: 12 } },
  ];
  const result = await call('PUT', item, { category_id: id, options, sizes, photo: thumbnail });
  assert.equal(result.ok, true);
  assert.equal((await call('GET', item + '/photo')).photo, thumbnail);
  await call('GET', item + '/photo', undefined, 'waiter');
  await call('GET', 'recipe-book', undefined, 'cashier');
  await call('GET', 'menu?all=1');
  await call('GET', 'items/recipe-sheet');
  await call('DELETE', category);
  await call('PUT', item, { price: 40 });
  const copy = await call('POST', item + '/duplicate', {});
  assert.ok(copy.id);
  await call('GET', 'items/' + copy.id + '/photo');
  await call('POST', 'items/99999/duplicate', {});
  await call('GET', 'menu');
  await call('GET', 'menu?all=1');
  await call('PUT', item, { photo: null });
  assert.equal((await call('GET', item + '/photo')).photo, null);
  const newItem = await call('POST', 'items', {
    name: 'Test barcodes',
    barcode: 'TEST-1',
    more_barcodes: ['TEST-1', 'test-1', 'TEST-2'],
    price: 15,
  });
  assert.ok(newItem.id);
  await call('POST', 'items', { name: 'Invalid', barcode: '?' });
  await call('POST', 'items', { name: 'Invalid', more_barcodes: '123' });
  await call('POST', 'items', {
    name: 'Invalid',
    barcode: 'OUT-1',
    more_barcodes: Array.from({ length: 21 }, (_, i) => 'BAR-' + i),
  });
  const spare = await call('POST', 'categories', { name: 'Unused' });
  await call('DELETE', 'categories/' + spare.id);
}

async function rejectInvalidChanges(call, { product }) {
  for (const fields of [
    { sizes: [{ name: 'Small', price: 1 }] },
    {
      sizes: [
        { name: 'Small', price: 1 },
        { name: 'small', price: 2 },
      ],
    },
    { options: [{ name: 'Missing', ingredient_id: 99999, qty: 1 }] },
    { photo: 'invalid' },
    { price: -1 },
  ]) {
    const rejected = await call('PUT', 'items/' + product, fields);
    assert.ok(rejected.error);
  }
  for (const fields of [
    { language: 'invalid' },
    { cafe_name: '  ' },
    { cafe_name: 'Rollback', receipt_logo: 'invalid' },
  ]) {
    assert.ok((await call('PUT', 'settings', fields)).error);
  }
}

async function presentation(call) {
  await call('PUT', 'settings', { language: 'ar' }, 'waiter');
  const saved = await call('PUT', 'settings', {
    language: 'ar',
    cafe_name: '  مقهى  ',
    receipt_logo: 'data:image/png;base64,AA==',
    receipt_footer: '  A\r\nB  ',
  });
  assert.equal(saved.receipt_footer, 'A\nB');
  assert.equal((await call('GET', 'public/info')).name, 'مقهى');
  await call('POST', 'categories', { name: '' });
  await call('GET', 'tables/99999', undefined, 'waiter');
  await call('PUT', 'settings', { language: 'en', receipt_logo: '', receipt_footer: '' });
}

module.exports = { seedCatalog, readCatalog, editCatalog, rejectInvalidChanges, presentation };
