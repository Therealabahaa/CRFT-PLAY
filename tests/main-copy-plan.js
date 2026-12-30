'use strict';
// Keeping a lounge's data on crft is in the Max plan: a smaller plan cannot start it, the crft server refuses it too, and a lounge that goes to a smaller
// plan comes back to its PC with everything in it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { lounge, world, until } = require('./main-copy-world');

test('a smaller plan keeps nothing on crft', { timeout: 60000 }, async (t) => {
  const w = await world(t, 'plan', { KUR_PLAN: 'pro' }),
    pc = await w.pc('PC-A');
  await pc.login();
  assert.equal((await pc.api('GET', '/api/me', pc.token)).cloud_ask, false, 'nobody is asked');
  await pc.api('PUT', '/api/cloud', pc.token, { on: true }, 403);
  await pc.api('POST', '/api/cloud/main', pc.token, { on: true }, 403);
  await pc.api('GET', '/api/branches', pc.token, undefined, 403);
  await pc.api('POST', '/api/tablets', pc.token, {}, 403);
  assert.equal(w.crft.vaults.size, 0);
});

test('the crft server asks crft.live for the plan, whatever the PC says', { timeout: 60000 }, async (t) => {
  const w = await world(t, 'plan2'),
    pc = await w.pc('PC-A');
  await pc.login();
  await pc.api('PUT', '/api/cloud', pc.token, { on: true });
  w.crft.plan = 'pro';
  const no = await pc.api('POST', '/api/cloud/main', pc.token, { on: true }, 502);
  assert.match(no.error, /Max plan/);
  assert.equal(fs.globSync(w.hostData + '/lounges/*/main').length, 0);
  w.crft.plan = 'max';
  assert.equal((await pc.api('POST', '/api/cloud/main', pc.token, { on: true })).on, true);
});

test(
  'from Max to a smaller plan: tablets stop, and the lounge comes back to its PC',
  { timeout: 100000 },
  async (t) => {
    const c = await lounge(t, 'plan3', {}, { HOST_RENEW_MS: '500' });
    await c.on.tab('POST', '/api/shifts/open', { opening_cash: 0 });
    const sold = await c.on.tab('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ item_id: c.latte.id, qty: 2 }],
      pay: { method: 'cash' },
    });
    c.w.crft.plan = 'pro';
    await until('the tablet is told', async () =>
      /Max/.test((await c.on.tab('GET', '/api/me', undefined, 403)).error)
    );
    await c.pc.run.kill();
    c.pc.own.KUR_PLAN = 'pro'; // as its renewed sign-in says
    await c.pc.start();
    await until('it runs from the PC', async () => (await c.pc.state()).on === false);
    assert.ok(!fs.existsSync(c.w.mainDb(c.vault)));
    const orders = await c.on.pc('GET', '/api/orders?limit=100').then((r) => r.orders || r);
    assert.ok(
      orders.some((o) => o.id === sold.id),
      'what the tablet sold is here'
    );
    await c.on.pc('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ item_id: c.latte.id, qty: 1 }],
      pay: { method: 'cash' },
    });
    assert.match((await c.on.pc('GET', '/api/me')).till_notes[0].text, /Max plan/);
  }
);
