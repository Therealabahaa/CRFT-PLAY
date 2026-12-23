'use strict';

const { HttpError } = require('../validation');

// Sales drill-downs and export share the same period and payment-method rules.
module.exports = function salesReports({
  db,
  inDays,
  range,
  reporting,
  reportOverview,
  roundMoney,
  selectedMethod,
  messageText,
  FEE_METHODS,
  paymentNames,
  getSettings,
}) {
  // Completed sales by payment method. Split bills contribute only the selected parts.
  // Stored order fees cover legacy payments that predate per-part rate snapshots.
  function paymentSummary({ query }) {
    const [from, to] = range(query),
      method = selectedMethod(query);
    if (!method) throw new HttpError(400, messageText('Choose a payment method'));
    const fee = FEE_METHODS.includes(method)
      ? 'o.' + method + '_fee'
      : 'ROUND(SUM(ROUND((p.amount+p.tip)*p.fee_rate/100.0,3)),3)';
    const rows = db
      .prepare(
        `SELECT o.number, o.paid_at, o.type, o.channel, SUM(p.amount) amount, SUM(p.tip) tips,
    SUM(CASE WHEN o.paid_total>0 THEN p.amount*(o.paid_total-o.tax)/o.paid_total ELSE 0 END) sales,
    ${fee} fees FROM orders o JOIN order_payments p ON p.order_id=o.id
    WHERE o.payment_status='paid' AND ${inDays('o.paid_at')} AND p.method=?
    GROUP BY o.id ORDER BY o.paid_at DESC,o.id DESC`
      )
      .all(from, to, method);
    const settlements = db
      .prepare(
        `SELECT p.shift_id, s.closed_at, p.amount, p.fee FROM shift_tenders p JOIN shifts s ON s.id=p.shift_id
    WHERE p.method=? AND p.amount>0 AND ${inDays('s.closed_at')} ORDER BY s.id DESC`
      )
      .all(method, from, to);
    const totals = {};
    for (const key of ['amount', 'tips', 'sales', 'fees']) {
      totals[key] = roundMoney(rows.reduce((n, row) => n + row[key], 0));
      for (const row of rows) if (key !== 'fees') row[key] = roundMoney(row[key]);
    }
    if (settlements.length) {
      totals.amount = roundMoney(totals.amount + settlements.reduce((a, x) => a + x.amount, 0));
      totals.fees = roundMoney(totals.fees + settlements.reduce((a, x) => a + x.fee, 0));
    }
    return { from, to, method, rows, totals, settlements };
  }

  const salesLines = ({ query }) => {
    const [from, to] = range(query);
    return { from, to, lines: reporting.paid(from, to, { detail: true }).details };
  };

  function salesExport({ query, user }) {
    const [from, to] = range(query);
    // one row per paid order, in the café's own time and in words (not codes), so it reads well when opened in Excel
    const rows = db
      .prepare(
        `SELECT o.id, o.number,o.captain_name,o.delivery_fee,o.promo_saving,o.market_saving,o.tax_incl,
      d.driver,d.zone,d.cod,d.driver_cost, datetime(o.paid_at, 'localtime') paid_at, o.platform_name, o.channel, o.channel_ref, o.commission, o.type, t.name tbl, c.name cust, o.subtotal, o.discount, o.loyalty_discount, o.service, o.tax, o.tip, o.paid_total, o.card_fee, o.instapay_fee, o.vodafone_fee, o.other_fee, o.payment_method, u.name staff,
      (SELECT ROUND(SUM(ROUND((p.amount + p.tip) * p.fee_rate / 100.0, 3)), 3) FROM order_payments p WHERE p.order_id = o.id AND p.method GLOB 'pm_*') custom_fees,
      (SELECT group_concat(qty || 'x ' || name, '; ') FROM order_items WHERE order_id = o.id) items
    FROM orders o LEFT JOIN cafe_tables t ON t.id = o.table_id LEFT JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.cashier_id
      LEFT JOIN dispatches d ON d.order_id=o.id
    WHERE o.payment_status = 'paid' AND ${inDays('o.paid_at')} ORDER BY o.paid_at`
      )
      .all(from, to);
    const parts = new Map(),
      used = new Set();
    for (const part of db
      .prepare(
        `SELECT o.id, p.method, SUM(p.amount) amount,
      ROUND(SUM(ROUND((p.amount+p.tip)*p.fee_rate/100.0,3)),3) fee
    FROM orders o JOIN order_payments p ON p.order_id=o.id
    WHERE o.payment_status='paid' AND ${inDays('o.paid_at')} GROUP BY o.id,p.method`
      )
      .all(from, to)) {
      if (!parts.has(part.id)) parts.set(part.id, new Map());
      parts.get(part.id).set(part.method, part);
      used.add(part.method);
    }
    const PAID_BY = {
      ...paymentNames(),
      shift: 'Recorded at shift close',
      instapay: 'InstaPay',
      vodafone: 'Vodafone Cash',
      cash: 'Cash',
      card: 'Card',
      other: getSettings().transfer_label,
      talabat: 'Paid through platform',
      talabat_cash: 'Delivery cash',
      talabat_online: 'Delivery transfer',
      payroll: 'Staff tab (off salary)',
      mixed: 'Split payment',
    };
    const KIND = { dine_in: 'Dine in', takeaway: 'Takeaway', delivery: 'Own delivery' };
    const cols = [
      ['Order #', (r) => r.number],
      ['Date & time', (r) => r.paid_at],
      [
        'Where',
        (r) =>
          r.channel === 'talabat' ? r.platform_name : r.type === 'delivery' ? 'Own delivery' : 'In-store',
      ],
      ['Platform order #', (r) => r.channel_ref],
      ['Type', (r) => (r.channel === 'talabat' ? 'Delivery' : KIND[r.type] || r.type)],
      ['Table', (r) => r.tbl],
      ['Customer', (r) => r.cust],
      ['Items', (r) => r.items],
      ['Subtotal', (r) => r.subtotal],
      ['Discount', (r) => r.discount],
      ['Points discount', (r) => r.loyalty_discount],
      ['Service charge', (r) => r.service],
      ['Tax', (r) => r.tax],
      ['Tip', (r) => r.tip],
      ['Paid', (r) => r.paid_total],
      ['Platform commission', (r) => r.commission],
      ['Card machine fee', (r) => r.card_fee],
      ['InstaPay fee', (r) => r.instapay_fee],
      ['Vodafone Cash fee', (r) => r.vodafone_fee],
      ['Transfer / wallet fee', (r) => r.other_fee],
      ['Custom payment fees', (r) => r.custom_fees || 0],
      [
        'Paid by',
        (r) =>
          r.payment_method === 'mixed'
            ? [...(parts.get(r.id)?.keys() || [])].map((k) => PAID_BY[k] || k).join(' + ')
            : PAID_BY[r.payment_method] || r.payment_method,
      ],
      ['Cashier', (r) => r.staff],
    ];
    const analysis = reporting.paid(from, to, { detail: true, stock: query.details === '1' });
    const { orders: orderStats, details: lines } = analysis;
    const stat = (r) => orderStats.get(r.id) || {};
    cols.push(
      ['Order ID', (r) => r.id],
      ['Offers', (r) => stat(r).offers],
      ['Menu offer savings', (r) => r.promo_saving],
      ['Shop offer savings', (r) => r.market_saving],
      ['Platform discount', (r) => (r.channel === 'talabat' ? r.discount : 0)],
      [
        'Manual discount',
        (r) => (r.channel === 'talabat' ? 0 : roundMoney(r.discount - r.promo_saving - r.market_saving)),
      ],
      ['Total discounts', (r) => roundMoney(r.discount + r.loyalty_discount)],
      ['Included tax', (r) => (r.tax_incl ? r.tax : 0)],
      ['Net sales', (r) => roundMoney(r.paid_total - r.tax)],
      ['Item sales after discounts and tax', (r) => stat(r).items],
      ['Packaging included in cost', (r) => stat(r).packaging],
      ['Stock cost before counts', (r) => stat(r).cost],
      ['Gross profit before counts', (r) => roundMoney(r.paid_total - r.tax - (stat(r).cost || 0))]
    );
    if (rows.some((r) => r.type === 'delivery'))
      cols.push(
        ['Driver', (r) => r.driver],
        ['Zone', (r) => r.zone],
        ['Delivery payment', (r) => (r.type === 'delivery' ? (r.cod ? 'Collect later' : 'Paid now') : '')],
        ['Driver cost', (r) => r.driver_cost]
      );
    if (rows.some((r) => r.captain_name)) cols.push(['Captain', (r) => r.captain_name]);
    if (rows.some((r) => r.type === 'delivery')) cols.push(['Delivery fee', (r) => r.delivery_fee]);
    for (const id of [...used].sort()) {
      const name = PAID_BY[id] || id;
      cols.push([name + ' amount', (r) => roundMoney(parts.get(r.id)?.get(id)?.amount || 0)]);
      if (id.startsWith('pm_')) cols.push([name + ' fee', (r) => parts.get(r.id)?.get(id)?.fee || 0]);
    }
    if (query.format === 'json')
      return {
        ...(query.details === '1' ? { lines, overview: reportOverview(from, to, user, analysis) } : {}),
        headers: cols.map((c) => c[0]),
        rows: rows.map((r) => cols.map((c) => c[1](r) ?? null)),
      }; // the Reports screen turns this into an Excel workbook
    const cell = (v) => {
      if (typeof v === 'number') return String(v);
      v = v == null ? '' : String(v);
      if (/^[=+\-@]/.test(v)) v = "'" + v;
      return '"' + v.replace(/"/g, '""') + '"';
    };
    const csv =
      '﻿' +
      [cols.map((c) => cell(c[0])).join(',')]
        .concat(rows.map((r) => cols.map((c) => cell(c[1](r))).join(',')))
        .join('\r\n');
    return {
      raw: { type: 'text/csv; charset=utf-8', data: csv, filename: `crft-play-sales-${from}_${to}.csv` },
    };
  }

  function cashierSales({ query }) {
    const [from, to] = range(query),
      id = Number(query.id) || 0;
    const W = `o.payment_status = 'paid' AND ${inDays('o.paid_at')} AND ${id ? 'o.cashier_id = ?' : 'o.cashier_id IS NULL'}`,
      A = id ? [from, to, id] : [from, to];
    const items = reporting
      .analyse(W, A)
      .products.map(({ name, qty, sales }) => ({ name, qty, sales }))
      .sort((a, b) => b.qty - a.qty || b.sales - a.sales);
    const orders = db
      .prepare(
        `SELECT o.id, o.number, o.paid_at, o.platform_name, o.channel, o.paid_total, o.payment_method, (SELECT group_concat(qty || '× ' || name, ', ') FROM order_items WHERE order_id = o.id) items
    FROM orders o WHERE ${W} ORDER BY o.paid_at DESC LIMIT 500`
      )
      .all(...A);
    const t = db
      .prepare(`SELECT COUNT(*) n, COALESCE(SUM(o.paid_total), 0) total FROM orders o WHERE ${W}`)
      .get(...A);
    return {
      id,
      name: id
        ? db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || 'Unknown'
        : 'No cashier recorded',
      from,
      to,
      orders_n: t.n,
      total: roundMoney(t.total),
      items,
      orders,
    };
  }

  return { paymentSummary, salesLines, salesExport, cashierSales };
};
