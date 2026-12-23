'use strict';

const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');

const schedule = { opens: '22:00', due: '22:15', ends: '06:00', mode: 'minute', rate: 1, overtime: 10 };
const period = 'from=2024-02-27&to=2024-03-02';

// Generate salts, timestamps and lot IDs just once in the disposable source database.
async function seedOperations(request, { ingredient }) {
  const { id: employee } = await request('POST', '/api/users', {
    name: 'Staff fixture',
    role: 'staff',
    pin: String(randomInt(100000, 1000000)),
  });
  await request('PUT', '/api/attendance/rules/' + employee, schedule);
  const { id: entry } = await request('POST', '/api/attendance', {
    user_id: employee,
    clock_in: '2024-02-28T21:00',
    clock_out: '2024-02-29T04:30',
    note: 'مساء',
  });
  await request('POST', '/api/purchases', {
    supplier: 'مورد',
    on_account: true,
    lines: [
      {
        ingredient_id: ingredient,
        purchase_unit: 'kg',
        purchase_qty: 1,
        size: 1000,
        total_cost: 42,
        expiry: '2029-12-20',
      },
    ],
  });
  await request('POST', '/api/inventory/count', {
    category: 'counting',
    lines: [{ ingredient_id: ingredient, counted: 1490 }],
  });
  return { employee, entry };
}

async function readOperations(call, { ingredient }, { employee, entry }) {
  const get = (endpoint, role) => call('GET', endpoint, undefined, role);
  for (const role of ['owner', 'cashier', 'waiter', 'guest']) {
    for (const endpoint of [
      'staff',
      'users',
      'clock',
      'attendance?' + period,
      'inventory/tracking',
      'inventory/expiry',
      'inventory/counts',
      'inventory/dashboard',
      'inventory/reconcile',
      'inventory/movements',
      'inventory/trace',
      'purchases',
      'waste-items',
    ])
      await get(endpoint, role);
  }
  assert.ok((await get('users')).some((u) => u.id === employee));
  assert.ok((await get('attendance?' + period)).rows.some((row) => row.id === entry));
  assert.equal((await get('purchases')).purchases[0].lines[0].ingredient_id, ingredient);
  assert.ok((await get('inventory/expiry')).some((row) => row.name === 'Cocoa'));
  assert.ok((await get('inventory/counts'))[0].lines.length);
  assert.ok((await get('inventory/trace')).rows.some((row) => row.id === ingredient));
  assert.ok(
    (
      await get(
        'inventory/movements?no_sales=1&limit=1&ingredient_id=' + ingredient + '&type=adjustments,purchase'
      )
    ).length
  );
  for (const endpoint of ['inventory/trace', 'purchases', 'inventory/movements']) {
    await get(endpoint + '?' + period);
    await get(endpoint + '?from=invalid&limit=2000&type=sale');
  }
}

async function rejected(call, { busy }, { employee, entry }) {
  for (const [method, url, body, role] of [
    ['POST', 'tables', { name: ' ' }],
    ['POST', 'tables', { name: 'test 1' }],
    ['DELETE', 'tables/' + busy],
    ['PUT', 'tables/99999', { name: 'Missing' }],
    ['POST', 'tables/bulk', { count: 1 }, 'waiter'],
    ['POST', 'users', { name: 'cashier', role: 'cashier' }],
    ['POST', 'users', { name: 'Invalid', role: 'c99999' }],
    ['POST', 'users', { name: 'Invalid', role: 'staff', pin: ' ' }],
    ['PUT', 'users/1', { active: false }],
    ['PUT', 'users/' + employee, { role: 'missing' }],
    ['PUT', 'users/' + employee, { active: false }, 'cashier'],
    ['PUT', 'users/99999', {}],
    ['POST', 'clock', { user_id: employee, action: 'in' }],
    ['POST', 'clock', { user_id: employee, action: 'in', pin: 'invalid' }],
    ['POST', 'clock', { user_id: employee, action: 'out' }],
    ['POST', 'attendance', { user_id: employee, clock_in: 'invalid' }],
    ['PUT', 'attendance/' + entry, { clock_out: '2024-02-27T13:00' }],
    ['POST', 'attendance/' + entry + '/out', {}],
    ['DELETE', 'attendance/' + entry, undefined, 'waiter'],
    ['PUT', 'attendance/rules/' + employee, { ...schedule, due: '07:00' }],
    ['PUT', 'settings', { counter_type: 'bad' }],
    ['PUT', 'settings', { stations: 'invalid' }],
    ['PUT', 'settings', { stations: [{ name: 'Bar' }, { name: 'bar' }] }],
    ['PUT', 'settings', { shift_list: [{ name: 'A', from: '10:00', to: '10:00' }] }],
    ['PUT', 'settings', { shift_naming: 'unknown' }],
    ['PUT', 'settings', { scale_prefix: 'x' }],
    ['PUT', 'settings', { work_display: 'invalid' }],
    ['PUT', 'settings', { number_reset: 'invalid' }],
    ['PUT', 'settings', { number_reset_shifts: 11 }],
  ])
    assert.ok((await call(method, url, body, role)).error, method + ' ' + url);
}

async function management(call, { employee, entry }) {
  const table = await call('POST', 'tables', { name: 'طاولة', seats: 150 });
  assert.ok(table.id);
  const bulk = { prefix: 'حديقة', count: 2, seats: 3 };
  assert.equal((await call('POST', 'tables/bulk', bulk)).added, 2);
  assert.equal((await call('POST', 'tables/bulk', bulk)).added, 0);
  assert.ok((await call('PUT', 'tables/' + table.id, { name: 'Terrace', seats: 4 })).ok);
  await call('GET', 'tables', undefined, 'waiter');
  assert.ok((await call('DELETE', 'tables/' + table.id)).ok);
  for (const edit of [{ name: 'ليلى', role: 'waiter' }, { active: false }, { active: true, role: 'staff' }]) {
    assert.ok((await call('PUT', 'users/' + employee, edit)).ok);
    await call('GET', 'staff', undefined, 'guest');
    await call('GET', 'users');
  }
  assert.ok(
    (await call('PUT', 'attendance/' + entry, { clock_in: '2024-02-28T20:05:00Z', note: 'تعديل' })).ok
  );
  await call('GET', 'attendance?' + period);
  assert.ok((await call('PUT', 'attendance/rules/' + employee, { enabled: false })).ok);
  const saved = await call('PUT', 'settings', {
    counter_type: 'takeaway',
    scale_prefix: '22',
    stations: [{ id: 's1', name: 'بار' }, { name: 'Kitchen' }],
    work_display: 'days',
    shift_naming: 'period',
    number_reset: 'shifts',
    number_reset_shifts: 2,
    shift_list: [{ name: 'ليل', from: '22:00', to: '06:00' }],
  });
  assert.equal(saved.shift_naming, 'period');
  await call('PUT', 'settings', { language: 'ar' });
  await call('GET', 'attendance?' + period);
  await call('GET', 'inventory/dashboard');
  await call('GET', 'tables');
  await call('GET', 'clock');
  await call('GET', 'users');
}

module.exports = { seedOperations, readOperations, rejected, management };
