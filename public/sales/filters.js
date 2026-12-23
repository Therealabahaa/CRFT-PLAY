'use strict';

// Sales methods, channel filters and date presets shared by sales views.
function salesMethodName(id) {
  return (
    {
      cash: tr('Cash'),
      talabat: tr('Paid through platform'),
      talabat_online: tr('Delivery transfer'),
      talabat_cash: tr('Delivery cash'),
      payroll: tr('Staff tab (off salary)'),
    }[id] || paymentName(id)
  );
}
function salesMethodOptions(selected) {
  const ids = [
    'cash',
    ...state.settings.payment_methods.filter((m) => m.active || m.used || m.legacy).map((m) => m.id),
    'talabat_cash',
    'talabat_online',
    'talabat',
    'payroll',
    ...(state.settings.shift_payments === '1' || state.settings.has_shift_payments ? ['shift'] : []),
  ];
  return (
    '<option value="">' +
    tr('All payment methods') +
    '</option>' +
    ids
      .map(
        (id) =>
          `<option value="${esc(id)}" ${id === selected ? 'selected' : ''}>${esc(salesMethodName(id))}</option>`
      )
      .join('')
  );
}
function salesMethodCards(full, total) {
  if (!full?.breakdown || ordersUI.method) return '';
  const values = new Map(full.breakdown.map((x) => [x.id, x]));
  const ids = new Set([...paymentChoices(false).map(([id]) => id), ...values.keys()]);
  return `<div class="cards" style="margin:-4px 0 12px">${[...ids]
    .map((id) => {
      const { orders = 0, total: amount = 0 } = values.get(id) || {};
      return `<div class="card kpi"><div class="l">${esc(salesMethodName(id))}</div><div class="v" style="font-size:22px">${money(amount)}</div>
      <small class="muted">${total > 0 ? Math.round((amount / total) * 100) + '% · ' : ''}${tr('Orders')} · ${orders}</small></div>`;
    })
    .join('')}</div>`;
}
const ordersUI = {
  method: '',
  from: today(),
  to: today(),
  day: today(),
  num: '',
  channel: 'all',
  shift: null,
}; // shift: { id, user_name, opened_at, closed_at } when "Last shift" is chosen
const orderKind = (o) =>
  o.type === 'delivery'
    ? cafeUI.own()
    : o.channel === 'talabat'
      ? tr('Delivery')
      : o.type === 'dine_in'
        ? tr('Dine in')
        : tr(isSupermarket() ? 'In-store' : 'Takeaway');
// 👤 what the staff took in a period (Reports and Sales): item by item, how many, what they paid and how much less than a customer
function staffTable(list) {
  const sum = (k) => list.reduce((a, x) => a + x[k], 0),
    head = [tr('Item'), tr('How many'), tr('Staff paid'), tr('Customer price'), tr('Less by')];
  const row = (x, b) =>
    `<tr>${[b ? x.name : esc(x.name), x.qty, money(roundMoney(x.paid)), money(roundMoney(x.list)), money(roundMoney(x.less))].map((v, i) => `<td${i ? ' class="right nowrap"' : ''}>${b ? `<b>${v}</b>` : v}</td>`).join('')}</tr>`;
  return `<div class="tbl-wrap" style="max-height:340px;overflow:auto"><table class="staff-taken"><thead><tr>${head.map((h, i) => `<th${i ? ' class="right"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>
    ${list.map((x) => row(x)).join('')}${row({ name: tr('Total'), qty: sum('qty'), paid: sum('paid'), list: sum('list'), less: sum('less') }, true)}</tbody></table></div>`;
}
const staffPill = (o) => (o.staff_sale ? pill('unpaid', tr('👤 Staff sale')) + ' ' : '');
const kindPill = (o) =>
  o.staff_drink
    ? pill('new', tr('Employee') + ' · ' + o.guest_name)
    : pill(o.type === 'dine_in' && o.channel !== 'talabat' ? 'new' : 'preparing', orderKind(o));
const salesChannels = () => [
  ['all', tr('All sales')],
  ...(state.settings.staff_drinks_on === '0' ? [] : [['staff_drink', '☕ ' + tr('Free drinks')]]),
  ['store', '☕ ' + tr('Dine in + Takeaway')],
  ['dine_in', '🍽 ' + tr('Dine in')],
  ['takeaway', '🥡 ' + tr('Takeaway')],
  ['talabat', cafeUI.on('own_delivery_on') ? '🛵 ' + tr('Delivery platforms') : tr('🛵 Delivery')],
  ...(cafeUI.on('own_delivery_on') || state.settings.delivery_pending
    ? [['delivery', '🛵 ' + cafeUI.own()]]
    : []),
];
const ymd = (d) => d.toLocaleDateString('sv');
const SALES_PRESETS = [
  // managers pick a period; the same buttons exist on the other screens
  ['today', tr('Today'), () => [today(), today()]],
  [
    'yesterday',
    tr('Yesterday'),
    () => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return [ymd(d), ymd(d)];
    },
  ],
  [
    '7',
    tr('Last 7 days'),
    () => {
      const d = new Date();
      d.setDate(d.getDate() - 6);
      return [ymd(d), today()];
    },
  ],
  [
    'month',
    tr('This month'),
    () => {
      const d = new Date();
      return [ymd(new Date(d.getFullYear(), d.getMonth(), 1)), today()];
    },
  ],
  [
    'lastmonth',
    tr('Last month'),
    () => {
      const d = new Date();
      return [
        ymd(new Date(d.getFullYear(), d.getMonth() - 1, 1)),
        ymd(new Date(d.getFullYear(), d.getMonth(), 0)),
      ];
    },
  ],
];
