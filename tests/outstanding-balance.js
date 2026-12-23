'use strict';

// FIN-001 acceptance. Use only the synthetic shops created by test-cafe.
// Reports used to add up each open tab order's full total, so a part payment was still reported as owed.
require('./isolate');
const test = require('node:test');
const assert = require('node:assert/strict');

test('FIN-001 reports what is left on a tab through collection', async (t) => {
  const { request } = await require('./test-cafe')(t);
  const get = (path) => request('GET', '/api/' + path);
  const post = (path, body) => request('POST', '/api/' + path, body);
  await request('PUT', '/api/settings', { language: 'en', auto_print: '0', tabs_on: '1' });
  await post('shifts/open', {});
  const tab = await post('accounts', { name: 'Guest tab' });
  const customer = await post('customers', { name: 'Test Customer', phone: '10001' });
  const product = await post('items', { name: 'Tea', price: 30 });
  const order = await post('orders', {
    account_id: tab.id,
    customer_id: customer.id,
    items: [{ item_id: product.id, qty: 1 }],
  });
  const read = async () => {
    const account = await get('accounts/' + tab.id);
    const money = await get('money');
    const report = await get('reports/overview');
    const details = await get('reports/details');
    const sale = await get('orders/' + order.id);

    return {
      account: account.balance,
      list: (await get('accounts')).find((a) => a.id === tab.id).balance,
      order: sale.owed,
      money: money.tabs_owed,
      overview: report.tabs.outstanding,
      details: details.tabs_owed.find((a) => a.name === 'Guest tab')?.amount ?? 0,
      cash: money.cash,
      sales: report.current.sales,
      customer: (await get('customers?q=10001')).find((c) => c.id === customer.id)?.total_spent,
    };
  };
  assert.equal(order.customer_id, customer.id);
  const start = await read();
  const first = await post('accounts/' + tab.id + '/settle', { method: 'cash', amount: 7.01 });
  const partial = await read();
  const last = await post('accounts/' + tab.id + '/settle', { method: 'cash', amount: 22.99 });
  const settled = await read();
  t.diagnostic(JSON.stringify({ start, partial, settled }));
  assert.deepEqual(start, {
    account: 30,
    list: 30,
    order: 30,
    money: 30,
    overview: 30,
    details: 30,
    cash: 0,
    sales: 0,
    customer: 0,
  });
  // Before the fix Money, the overview and the details still said 30 here.
  assert.deepEqual(partial, {
    account: 22.99,
    list: 22.99,
    order: 22.99,
    money: 22.99,
    overview: 22.99,
    details: 22.99,
    cash: 7.01,
    sales: 0,
    customer: 0,
  });
  assert.deepEqual(settled, {
    account: 0,
    list: 0,
    order: 0,
    money: 0,
    overview: 0,
    details: 0,
    cash: 30,
    sales: 30,
    customer: 30,
  });
  assert.equal(first.owed, 22.99);
  assert.equal(last.owed, 0);
});

// Every outstanding figure must equal the sum of the account balances, which already subtract part payments.
async function outstanding(get, names) {
  const accounts = (await get('accounts')).filter((a) => names.includes(a.name));
  const money = await get('money');
  const report = await get('reports/overview');
  const old = await get('reports/overview?from=2024-01-01&to=2024-01-31');
  const details = await get('reports/details');
  const owed = Object.fromEntries(accounts.map((a) => [a.name, a.balance]));
  return {
    owed,
    sum: accounts.reduce((s, a) => s + a.balance, 0),
    money: money.tabs_owed,
    overview: report.tabs.outstanding,
    historical: old.tabs.outstanding,
    people: report.tabs.people,
    orders: report.tabs.orders,
    details: Object.fromEntries(
      details.tabs_owed.filter((a) => names.includes(a.name)).map((a) => [a.name, a.amount])
    ),
    detailOrders: Object.fromEntries(
      details.tabs_owed.filter((a) => names.includes(a.name)).map((a) => [a.name, a.n])
    ),
    cash: money.cash,
    bank: money.bank,
  };
}

const near = (a, b, digits) => assert.equal(Number(a.toFixed(digits)), Number(b.toFixed(digits)));

for (const [currency, digits, prices, parts] of [
  ['EGP', 2, [30, 12.5, 8.75], [7.01, 10, 0.01]],
  ['JOD', 3, [10.125, 4.333, 2.001], [3.333, 0.007, 1.5]],
]) {
  test(
    'FIN-001 several tabs, orders, part payments, methods and a cancellation in ' + currency,
    async (t) => {
      const { request } = await require('./test-cafe')(t);
      const get = (path) => request('GET', '/api/' + path);
      const post = (path, body) => request('POST', '/api/' + path, body);
      await request('PUT', '/api/settings', { language: 'en', currency, auto_print: '0', tabs_on: '1' });
      await request('PUT', '/api/settings', { payment_method: { add: 'Card' } });
      await post('shifts/open', {});
      const items = [];
      for (const [n, price] of prices.entries())
        items.push(await post('items', { name: 'Drink ' + n, price }));
      const a = await post('accounts', { name: 'Tab A' });
      const b = await post('accounts', { name: 'Tab B' });
      const buy = (account, item, qty = 1) =>
        post('orders', { account_id: account.id, items: [{ item_id: item.id, qty }] });
      const a1 = await buy(a, items[0]);
      await buy(a, items[1], 2);
      const b1 = await buy(b, items[2]);
      const cancelled = await buy(b, items[0]);
      await request('POST', '/api/orders/' + cancelled.id + '/cancel', { reason: 'Mistake' });
      const names = ['Tab A', 'Tab B'];
      const before = await outstanding(get, names);
      const principal = prices[0] + 2 * prices[1] + prices[2];
      near(before.sum, principal, digits);
      // A part payment by cash, another by card on the same tab, and a part payment on the other tab.
      await post('accounts/' + a.id + '/settle', { method: 'cash', amount: parts[0] });
      await post('accounts/' + a.id + '/settle', { method: 'card', amount: parts[1] });
      await post('accounts/' + b.id + '/settle', { method: 'cash', amount: parts[2] });
      const after = await outstanding(get, names);
      t.diagnostic(JSON.stringify({ before, after }));
      for (const state of [before, after]) {
        near(state.money, state.sum, digits);
        near(state.overview, state.sum, digits);
        // Historical views show what is owed now, as they always have.
        assert.equal(state.historical, state.overview);
        for (const name of names) near(state.details[name], state.owed[name], digits);
        assert.equal(state.people, 2);
        assert.equal(state.orders, 3);
        assert.deepEqual(state.detailOrders, { 'Tab A': 2, 'Tab B': 1 });
      }
      near(after.sum, principal - parts[0] - parts[1] - parts[2], digits);
      near(after.cash - before.cash, parts[0] + parts[2], digits);
      near(after.bank - before.bank, parts[1], digits);
      // Arabic reads the same amounts.
      await request('PUT', '/api/settings', { language: 'ar' });
      assert.deepEqual(await outstanding(get, names), after);
      await request('PUT', '/api/settings', { language: 'en' });
      // Paying one order in full on the tab leaves only the rest outstanding.
      const owedA1 = (await get('orders/' + a1.id)).owed;
      await post('accounts/' + a.id + '/settle', { method: 'cash', order_ids: [a1.id], tendered: owedA1 });
      const chosen = await outstanding(get, names);
      near(chosen.money, chosen.sum, digits);
      near(chosen.overview, chosen.sum, digits);
      near(chosen.sum, after.sum - owedA1, digits);
      assert.equal(chosen.orders, 2);
      // Settling everything leaves nothing outstanding anywhere.
      for (const account of [a, b]) {
        const left = (await get('accounts/' + account.id)).balance;
        await post('accounts/' + account.id + '/settle', { method: 'cash', amount: left });
      }
      const settled = await outstanding(get, names);
      assert.deepEqual(
        [settled.sum, settled.money, settled.overview, settled.orders, settled.details],
        [0, 0, 0, 0, {}]
      );
      assert.equal((await get('orders/' + b1.id)).owed, 0);
    }
  );
}

test('FIN-001 shift closing and refunds are unchanged by tab part payments', async (t) => {
  const { request } = await require('./test-cafe')(t);
  const get = (path) => request('GET', '/api/' + path);
  const post = (path, body) => request('POST', '/api/' + path, body);
  await request('PUT', '/api/settings', { language: 'en', auto_print: '0', tabs_on: '1' });
  await post('shifts/open', {});
  const tea = await post('items', { name: 'Tea', price: 30 });
  const tab = await post('accounts', { name: 'Guest tab' });
  await post('orders', { account_id: tab.id, items: [{ item_id: tea.id, qty: 1 }] });
  const paid = await post('orders', { items: [{ item_id: tea.id, qty: 2 }], pay: { method: 'cash' } });
  await post('accounts/' + tab.id + '/settle', { method: 'cash', amount: 7.01 });
  const shift = (await get('shifts/current')).shift;
  const report = await get('shifts/' + shift.id);
  // The shift counts the sale put on the tab at its full value, and expects the cash actually taken.
  assert.deepEqual(report.tabs, { n: 1, amount: 30 });
  assert.equal(report.expected_now, 67.01);
  const money = await get('money');
  assert.equal(money.tabs_owed, 22.99);
  assert.equal(money.cash, 67.01);
  t.diagnostic(JSON.stringify({ tabs: report.tabs, expected: report.expected_now }));
  // A refund of a paid sale does not touch what the tab owes.
  const line = (await get('orders/' + paid.id)).items[0];
  await post('orders/' + paid.id + '/cancel', {
    lines: [{ id: line.id, qty: 1 }],
    shelf: [line.id],
    reason: 'Returned',
  });
  const refunded = await get('money');
  assert.equal(refunded.tabs_owed, 22.99);
  assert.equal((await get('reports/overview')).tabs.outstanding, 22.99);
  assert.equal((await get('reports/details')).tabs_owed.find((a) => a.name === 'Guest tab').amount, 22.99);
});

test('FIN-001 the payroll note shows what is left on a staff tab', async (t) => {
  const { request } = await require('./test-cafe')(t);
  const get = (path) => request('GET', '/api/' + path);
  const post = (path, body) => request('POST', '/api/' + path, body);
  await request('PUT', '/api/settings', { language: 'en', auto_print: '0' });
  const full = { mode: 'full' };
  await request('PUT', '/api/permissions/tab-prices', { owner: full, manager: full, employee: full });
  await post('shifts/open', {});
  const tea = await post('items', { name: 'Tea', price: 100 });
  // Other staff drinks go straight onto payroll; the owner's stay open on the tab until paid.
  const account = (await get('accounts')).find((a) => a.name === 'Owner');
  await post('orders', { account_id: account.id, items: [{ item_id: tea.id, qty: 1 }] });
  const month = new Date().toLocaleDateString('sv').slice(0, 7);
  const note = async () => (await get('payroll?month=' + month)).employees.find((e) => e.id === 1)?.tab_owed;
  assert.equal(await note(), 100);
  assert.equal((await get('accounts/' + account.id)).balance, 100);
  await post('accounts/' + account.id + '/settle', { method: 'cash', amount: 20 });
  const left = (await get('accounts/' + account.id)).balance;
  assert.equal(left, 80);
  // Before the fix the payroll note still showed the full amount here.
  assert.equal(await note(), left);
});
