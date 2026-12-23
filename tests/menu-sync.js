'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const https = require('node:https');
const onlineMenu = require('../online-menu');

// Intercept the transport before the menu starts. No connection or installed account is used.
test('menu retries offline and incomplete uploads, sends requested photos once and skips unchanged menus', async (t) => {
  const requests = [];
  const publish = '/api/menu/publish';
  const photos = '/api/menu/photos';
  const unpublish = '/api/menu/unpublish';
  let offline = true;
  let rejectPhotos = true;
  t.mock.method(https, 'request', (options, onResponse) => {
    const req = new EventEmitter();
    let body = '';
    req.write = (chunk) => {
      body += chunk;
    };
    req.end = () => {
      requests.push({ path: options.path, method: options.method, body: JSON.parse(body) });
      if (offline) return req.emit('error', new Error('offline'));
      const reject = options.path === photos && rejectPhotos;
      const result = reject ? { ok: false, error: 'busy' } : { ok: true, needPhotos: ['shared', 'unknown'] };
      const response = Readable.from([JSON.stringify(result)]);
      response.statusCode = reject ? 503 : 200;
      onResponse(response);
    };
    return req;
  });
  const config = { on: true, slug: ' Test Cafe ' };
  const items = [
    { name: 'Tea', price: 25, photo: 'shared' },
    { name: 'Mint tea', price: 30, photo: 'shared' },
    { name: 'Coffee', price: 40, photo: 'cached' },
  ];
  const menu = onlineMenu({
    app: 'test',
    machineId: () => 'fixture',
    key: () => 'fixture',
    config: () => config,
    menu: () => ({ sections: [{ items }] }),
    photo: (hash) => ({ hash, data: 'sample' }),
  });
  const paths = () => requests.map((r) => r.path);
  await menu.sync();
  assert.equal(menu.status().published, false);
  assert.deepEqual(paths(), [publish]);
  offline = false;
  await menu.sync();
  assert.equal(menu.status().published, false);
  assert.deepEqual(paths(), [publish, publish, photos]);
  rejectPhotos = false;
  await Promise.all([menu.sync(), menu.sync()]);
  assert.equal(menu.status().published, true);
  assert.equal(menu.status().error, '');
  await menu.sync();
  assert.deepEqual(paths(), [publish, publish, photos, publish, photos]);
  assert.equal(requests[3].body.slug, 'test-cafe');
  assert.deepEqual(requests[4].body.photos, [{ hash: 'shared', data: 'sample' }]);
  items[0].price = 26;
  await menu.sync();
  assert.equal(requests[5].body.menu.sections[0].items[0].price, 26);
  config.on = false;
  await menu.sync();
  await menu.sync();
  assert.equal(menu.status().published, false);
  assert.deepEqual(paths().slice(5), [publish, photos, unpublish]);
  assert.ok(requests.every((r) => r.method === 'POST'));
});
