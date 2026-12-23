'use strict';

const { isDate } = require('../validation');

function range(query) {
  const today = new Date().toLocaleDateString('sv');
  return [isDate(query.from) ? query.from : today, isDate(query.to) ? query.to : today];
}

const addDays = (d, n) => {
  const t = new Date(d + 'T12:00:00Z');
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const dayDiff = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5);

// Count weekdays across the full inclusive range, even on days with no sales. Sunday is index 0.
function weekdayCounts(from, to) {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (let d = from; d <= to; d = addDays(d, 1)) counts[new Date(d + 'T12:00:00Z').getUTCDay()]++;
  return counts;
}

module.exports = function createActivityReports({ db, inDays, currencyDigits, roundMoney }) {
  // The Sales summary and the overview both compare staff prices with list prices.
  function staffTaken(where, args) {
    return db
      .prepare(
        `SELECT l.name, SUM(l.qty) qty, SUM(l.qty * l.unit_price) paid, SUM(l.qty * COALESCE(l.list_price, l.unit_price)) list
    FROM orders o JOIN order_items l ON l.order_id = o.id WHERE ${where} AND o.payment_status = 'paid' AND l.staff = 1 GROUP BY l.name ORDER BY qty DESC, l.name`
      )
      .all(...args)
      .map((r) => ({
        name: r.name,
        qty: r.qty,
        paid: roundMoney(r.paid),
        list: roundMoney(r.list),
        less: roundMoney(r.list - r.paid),
      }));
  }

  // Bind the reporting window here. The overview calls each query in response-field order.
  function activityFor(from, to) {
    // Free orders have a fulfilment time, but no payment or tax.
    const completedOrders = `SELECT paid_at recorded_at, paid_total, tax FROM orders
    WHERE payment_status='paid' AND ${inDays('paid_at')}
    UNION ALL SELECT created_at, 0, 0 FROM staff_drinks WHERE ${inDays('created_at')}`;

    return {
      staffDrinks() {
        return db
          .prepare(
            `SELECT d.user_id, COALESCE(u.name,d.employee) employee, d.drink,
      COUNT(*) orders, SUM(d.qty) qty, ROUND(SUM(d.cost), ${currencyDigits()}) cost
      FROM staff_drinks d LEFT JOIN users u ON u.id=d.user_id WHERE ${inDays('d.created_at')}
      GROUP BY d.user_id,d.drink ORDER BY employee COLLATE NOCASE,d.user_id,d.drink COLLATE NOCASE`
          )
          .all(from, to);
      },

      byDay() {
        return db
          .prepare(
            `SELECT date(o.recorded_at, 'localtime') d, COUNT(*) orders, ROUND(SUM(o.paid_total - o.tax), ${currencyDigits()}) sales FROM (${completedOrders}) o GROUP BY d ORDER BY d`
          )
          .all(from, to, from, to);
      },

      byHour() {
        return db
          .prepare(
            `SELECT CAST(strftime('%H', o.recorded_at, 'localtime') AS INTEGER) h, COUNT(*) orders, ROUND(SUM(o.paid_total - o.tax), ${currencyDigits()}) sales FROM (${completedOrders}) o GROUP BY h ORDER BY h`
          )
          .all(from, to, from, to);
      },

      // P is the paid-order filter built by the overview. Values stay in the bound parameters.
      orderTakers(P) {
        return db
          .prepare(
            `SELECT o.user_id id, COALESCE(u.name, 'No one recorded') name, u.role, COUNT(*) orders, ROUND(SUM(o.paid_total - o.tax), ${currencyDigits()}) sales,
        COUNT(DISTINCT o.table_id) tables FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE ${P} GROUP BY o.user_id ORDER BY sales DESC`
          )
          .all(from, to);
      },

      byWeekday() {
        const counts = weekdayCounts(from, to);
        return db
          .prepare(
            `SELECT CAST(strftime('%w', o.recorded_at, 'localtime') AS INTEGER) dow, COUNT(*) orders, ROUND(SUM(o.paid_total - o.tax), ${currencyDigits()}) sales, COUNT(DISTINCT date(o.recorded_at, 'localtime')) days_open FROM (${completedOrders}) o GROUP BY dow ORDER BY dow`
          )
          .all(from, to, from, to)
          .map((r) => ({
            ...r,
            days_in_period: counts[r.dow],
            avg_sales: r.days_open ? roundMoney(r.sales / r.days_open) : 0,
            avg_orders: r.days_open ? Math.round((r.orders / r.days_open) * 10) / 10 : 0,
          }));
      },

      heat() {
        return db
          .prepare(
            `SELECT CAST(strftime('%w', o.recorded_at, 'localtime') AS INTEGER) dow, CAST(strftime('%H', o.recorded_at, 'localtime') AS INTEGER) h, COUNT(*) orders, ROUND(SUM(o.paid_total - o.tax), ${currencyDigits()}) sales, COUNT(DISTINCT date(o.recorded_at, 'localtime')) days_open
      FROM (${completedOrders}) o GROUP BY dow, h`
          )
          .all(from, to, from, to);
      },
    };
  }

  return { range, addDays, dayDiff, staffTaken, activityFor };
};
