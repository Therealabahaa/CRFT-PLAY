'use strict';
// ☁️ A bad day: the lounge's PC and a tablet sell at random while the internet drops, answers get lost, and the PC or the crft server is switched off
// in the middle. Whatever happened, both copies end up the same, every sale is there once, and stock and money add up.
// STORM_SEED=n repeats one day; STORM_ROUNDS=n makes it longer.
const assert = require('node:assert/strict');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { lounge, until } = require('./main-copy-world');

let seed = Number(process.env.STORM_SEED) || Math.floor(Math.random() * 1e9);
const first = seed;
const random = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const some = (list) => list[Math.floor(random() * list.length)];

test('a bad day (seed ' + first + ')', async (t) => {
  const c = await lounge(t, 'storm', { tables_on: '1' }),
    done = new Set(),
    maybe = new Set();
  await c.on.pc('POST', '/api/tables/bulk', { count: 5, prefix: 'Table' });
  await c.on.pc('POST', '/api/shifts/open', {});
  const people = [];
  for (let i = 0; i < 3; i++)
    people.push((await c.on.pc('POST', '/api/customers', { name: 'P' + i, phone: '0100000000' + i })).id);
  const free = await c.on.pc('POST', '/api/staff-drinks/rules', {
    user_id: null,
    item_id: c.latte.id,
    qty: 100000,
    days: 1,
  });
  const did = {};
  let n = 0,
    slowest = 0;
  const open = { pc: [], tab: [] };
  async function act(side) {
    const go = c.on[side],
      items = [{ item_id: c.latte.id, qty: 1 + Math.floor(random() * 3) }],
      began = Date.now();
    const kind = some([
      'sell',
      'sell',
      'sell',
      'table',
      'table',
      'more',
      'pay',
      'cancel',
      'expense',
      'split',
      'part',
      'edit',
      'discount',
      'status',
      'return',
      'return some',
      'free drink',
    ]);
    let ref = '';
    try {
      if (kind === 'sell' || kind === 'table') {
        ref = `${side}-${++n}`;
        maybe.add(ref);
        const o = await go('POST', '/api/orders', {
          items,
          client_ref: ref,
          ...(kind === 'sell'
            ? {
                type: 'takeaway',
                customer_id: some([null, ...people]),
                pay: { method: some(['cash', c.card]) },
              }
            : { type: 'dine_in', table_id: some([1, 2, 3, 4, 5]) }),
        });
        done.add(ref);
        if (kind === 'table') open[side].push(o.id);
      } else if (kind === 'free drink')
        await go('POST', '/api/staff-drinks', {
          client_ref: `free-${side}-${++n}`,
          user_id: 1,
          rule_id: free.id,
          ...items[0],
        });
      else if (kind === 'expense')
        await go('POST', '/api/expenses', { category: 'Supplies', amount: 7, note: 'storm', method: 'cash' });
      else {
        const list = c.on[side] && (await go('GET', '/api/orders?limit=60'));
        const paid = kind.startsWith('return') || (kind === 'edit' && random() < 0.3);
        const o = some(
          (list.orders || list)
            .filter((x) => x.payment_status === (paid ? 'paid' : 'unpaid') && x.status !== 'cancelled')
            .slice(0, 8) // few, so both sides often work on the same one
        );
        if (!o) return;
        if (kind === 'more') await go('POST', `/api/orders/${o.id}/items`, { items });
        if (kind === 'pay') await go('POST', `/api/orders/${o.id}/pay`, { method: some(['cash', c.card]) });
        if (kind === 'cancel')
          await go('POST', `/api/orders/${o.id}/cancel`, { mode: 'mistake', reason: 'storm' });
        if (kind === 'part')
          await go('POST', `/api/orders/${o.id}/pay`, {
            parts: [{ method: some(['cash', c.card]), amount: some([10, 20]) }],
          });
        if (kind === 'edit') await go('PUT', `/api/orders/${o.id}/items`, { items });
        if (kind === 'discount')
          await go('PATCH', '/api/orders/' + o.id, { discount_type: 'percent', discount_value: 10 });
        if (kind === 'status')
          await go('POST', `/api/orders/${o.id}/status`, { status: some(['preparing', 'ready']) });
        if (kind === 'return') await go('POST', `/api/orders/${o.id}/cancel`, { reason: 'storm' });
        if (kind === 'return some') {
          const full = await go('GET', '/api/orders/' + o.id);
          await go('POST', `/api/orders/${o.id}/cancel`, {
            reason: 'storm',
            lines: [{ id: full.items[0].id, qty: 1 }],
          });
        }
        if (kind === 'split') {
          const full = await go('GET', '/api/orders/' + o.id);
          if (full.items[0].qty > 1)
            await go('POST', `/api/orders/${o.id}/split`, { lines: [{ id: full.items[0].id, qty: 1 }] });
        }
      }
      did[kind] = (did[kind] || 0) + 1;
    } catch (e) {
      did[kind + ' refused'] = (did[kind + ' refused'] || 0) + 1;
      if (process.env.STORM_WHY) t.diagnostic(kind + ': ' + e.message);
      if (
        !/fetch failed|ECONN|other side closed|terminated|40\d !== 200|502 !== 200|503 !== 200/.test(
          String(e.message) + e.cause?.message
        )
      )
        throw e;
    }
    slowest = Math.max(slowest, Date.now() - began);
  }

  const rounds = Number(process.env.STORM_ROUNDS) || 5;
  for (let round = 0; round < rounds; round++) {
    const trouble = some(['cut', 'cut', 'lose', 'pc off', 'server off', 'flicker']);
    const both = async (times) => {
      for (let i = 0; i < times; i++)
        await Promise.all([act('pc'), act('tab'), ...(random() < 0.4 ? [act('pc')] : [])]);
    };
    await both(2);
    if (trouble === 'cut' || trouble === 'pc off') c.w.line.cut();
    if (trouble === 'lose') c.w.line.loseAnswerOf('"path":"/api/orders');
    if (trouble === 'server off') await c.w.host().kill();
    if (trouble === 'flicker')
      for (let i = 0; i < 4; i++) {
        c.w.line.cut();
        await act('pc');
        c.w.line.back();
        await Promise.all([act('pc'), delay(random() * 300)]);
      }
    await both(3);
    if (trouble === 'pc off') {
      const busy = act('pc');
      await delay(random() * 40);
      await c.pc.run.kill(); // in the middle of something
      await busy;
      await Promise.all([act('tab'), c.pc.start()]);
      await both(2);
    }
    if (trouble === 'server off') await c.w.restartHost();
    c.w.line.back();
    if (random() < 0.5) await both(2); // the internet comes back in the middle of work
    await c.online();
    await c.same();

    assert.ok(!/with care/.test(c.w.said()), 'the careful way failed');
    const where = `round ${round} (${trouble}), seed ${first}`,
      refs = c.look('SELECT client_ref r FROM orders WHERE client_ref IS NOT NULL').map((x) => x.r);
    assert.equal(new Set(refs).size, refs.length, where);
    for (const r of done) assert.ok(refs.includes(r), `${r} is lost: ${where}`);
    for (const r of refs) assert.ok(maybe.has(r), where);
    assert.deepEqual(
      c.look(
        "SELECT id FROM orders o WHERE status != 'cancelled' AND (ABS(subtotal - (SELECT COALESCE(SUM(unit_price * qty), 0) FROM order_items WHERE order_id = o.id)) > 0.01 OR ABS(total + discount - subtotal) > 0.01)"
      ),
      [],
      'bills: ' + where
    );
    assert.deepEqual(
      c.look(
        "SELECT id FROM orders o WHERE payment_status = 'paid' AND ABS(paid_total - (SELECT COALESCE(SUM(amount), 0) FROM order_payments WHERE order_id = o.id)) > 0.01"
      ),
      [],
      'payments: ' + where
    );
    assert.deepEqual(
      c.look(
        "SELECT order_id FROM order_payments WHERE order_id NOT IN (SELECT id FROM orders) OR order_id IN (SELECT id FROM orders WHERE payment_status = 'unpaid' AND (pay_parts = 0 OR status = 'cancelled'))"
      ),
      [],
      where
    );
    const used = c.look(
      "SELECT COALESCE(SUM(i.qty), 0) n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.status != 'cancelled'"
    )[0].n;
    const { stock } = c.look('SELECT stock FROM ingredients WHERE id = ?', c.beans.id)[0];
    assert.equal(
      c.look('SELECT SUM(change) n FROM inventory_log WHERE ingredient_id = ?', c.beans.id)[0].n,
      stock,
      'stock and its movements: ' + where
    );
    const wasted = c.look(
      "SELECT COALESCE(SUM(change), 0) n FROM inventory_log WHERE reason LIKE '%waste%'"
    )[0].n;
    assert.equal(stock, 100000 - 10 * used + wasted, 'stock and what was sold: ' + where);
    for (const p of c.look(
      "SELECT c.id, c.total_spent, c.visits, COALESCE(SUM(o.paid_total), 0) paid, COUNT(o.id) times FROM customers c LEFT JOIN orders o ON o.customer_id = c.id AND o.payment_status = 'paid' GROUP BY c.id"
    ))
      assert.deepEqual([p.total_spent, p.visits], [p.paid, p.times], 'customer: ' + where);
    assert.deepEqual(c.look('PRAGMA foreign_key_check'), [], where);
    assert.equal(c.look('PRAGMA quick_check')[0].quick_check, 'ok');
  }
  t.diagnostic(JSON.stringify(did));
  t.diagnostic(`${done.size} sales, slowest answer ${slowest} ms`);
  assert.ok(slowest < 12000, `one answer took ${slowest} ms`);
  void until;
});
