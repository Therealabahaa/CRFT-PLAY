'use strict';
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { gunzipSync } = require('node:zlib');
const assets = require('../backend/runtime/frontend-assets');
const root = path.resolve(__dirname, '../public');

test('all 85 scripts are delivered in manifest order with original strictness and immutable URLs', () => {
  const files = [
    ...fs.readFileSync(path.join(root, 'index.html'), 'utf8').matchAll(/<script src="\/([^"]+)"><\/script>/g),
  ].map((m) => m[1]);
  assert.equal(files.length, 85);
  const source = files.map((f) => fs.readFileSync(path.join(root, f), 'utf8'));
  const plan = assets(root);
  assert.equal(plan.assets.size, 2);
  const delivered = [...plan.assets.values()].map((a) => {
    assert.deepEqual(gunzipSync(a.gzip), a.body);
    new vm.Script(a.body.toString());
    return a.body.toString();
  });
  assert.deepEqual(delivered, [source.slice(0, -1).join('\n;\n'), source.at(-1)]);
  assert.equal(files.at(-1), 'phone-layout.js');
  const temp = path.join(process.env.LOCALAPPDATA, 'updated');
  fs.cpSync(root, temp, { recursive: true });
  fs.appendFileSync(path.join(temp, 'app.js'), '\n// update');
  const updated = assets(temp);
  assert.notEqual(updated.html, plan.html);
  assert(!updated.assets.has([...plan.assets.keys()][0]));
  assert(updated.assets.has([...plan.assets.keys()][1]));
});

test('HTML revalidates, exact hashed scripts cache, language and security headers survive', async (t) => {
  const shop = await require('./test-cafe')(t);
  const get = (p) => fetch('http://127.0.0.1:' + shop.port + p);
  const page = await get('/');
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self';/);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  const html = await page.text();
  const plan = assets(root);
  for (const [url, asset] of plan.assets) {
    assert(html.includes(url));
    const r = await get(url);
    assert.equal(r.headers.get('content-security-policy'), csp);
    assert.equal(r.headers.get('content-encoding'), 'gzip');
    assert.match(r.headers.get('cache-control'), /immutable/);
    assert.equal(await r.text(), asset.body.toString());
    const raw = await fetch('http://127.0.0.1:' + shop.port + url, {
      headers: { 'Accept-Encoding': 'identity' },
    });
    assert(!raw.headers.has('content-encoding'));
    assert.equal(await raw.text(), asset.body.toString());
  }
  assert.equal((await get('/assets/unknown.js')).status, 404);
  await shop.request('PUT', '/api/settings', { language: 'ar' });
  assert.match(await (await get('/index.html')).text(), /<html lang="ar" dir="rtl">/);
});
