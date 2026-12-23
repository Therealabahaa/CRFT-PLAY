'use strict';

// Read historical revenue, costs and deductions using the existing sale-time records.
module.exports = function profitReports({
  db,
  roundMoney,
  currencyDigits,
  FEE_METHODS,
  inDays,
  OPEN_TAB,
  OWED,
  STOCKED_SQL,
  itemSizes,
  range,
  addDays,
  dayDiff,
  staffTaken,
  activityFor,
  moneyPosition,
  moneyFlows,
  expenseBook,
  reporting,
  cafe,
}) {
  // A split order belongs to the shift that completed it. Use stock movements at sale time,
  // including edit reversals, so later recipe and purchase price changes cannot rewrite profit.
  function saleCosts(where, args) {
    const cogs = db
      .prepare(
        `SELECT COALESCE(SUM(-l.change * l.unit_cost), 0) c
    FROM orders o CROSS JOIN inventory_log l ON l.order_id = o.id
    WHERE ${where} AND l.reason IN ('sale', 'sale_reversal')`
      )
      .get(...args).c;
    const missing = db
      .prepare(
        `SELECT COUNT(*) n, COALESCE(SUM(oi.qty * oi.unit_price), 0) v
    FROM orders o CROSS JOIN order_items oi ON oi.order_id = o.id
    WHERE ${where} AND oi.qty > 0 AND oi.item_id IS NOT NULL AND NOT EXISTS ( -- playtime has no item: it uses no stock
      SELECT 1 FROM inventory_log l WHERE l.order_item_id = oi.id AND l.order_id = o.id AND l.reason = 'sale'
      AND l.category NOT IN ('packing_unit','packing_once')
      AND l.id>(SELECT COALESCE(MAX(id),0) FROM inventory_log x WHERE x.order_id=o.id AND x.order_item_id IS NULL AND x.reason='sale_reversal')
    )`
      )
      .get(...args);
    return { cogs: roundMoney(cogs), uncosted: missing.v, missing_costs: missing.n };
  }

  // ---- Reports ----------------------------------------------------------------------------------------------------------
  // Everything a café owner acts on, for a period, plus the previous period of the same length for comparison.
  //   Net sales − Cost of goods sold = Gross profit;  Gross profit − Waste − Fees − Operating expenses − Manual cash out = Net profit.
  // Cost of goods sold = the ingredient cost AT THE TIME of each sale (taken from the stock ledger). Stock deliveries are not an operating
  // expense (they become cost when the stock is sold), so buying coffee is never counted twice.
  function reportTotals(from, to, ex = expenseBook.period(from, to)) {
    const P = `o.payment_status = 'paid' AND ${inDays('o.paid_at')}`;
    const s = db
      .prepare(
        `SELECT COUNT(*) orders, COALESCE(SUM(o.paid_total - o.tax), 0) sales, COALESCE(SUM(o.commission), 0) commission, ${FEE_METHODS.map((m) => `COALESCE(SUM(o.${m}_fee), 0) ${m}_fees`).join(', ')} FROM orders o WHERE ${P}`
      )
      .get(from, to);
    // CROSS JOIN = start from the period's orders (index on paid_at), then their stock rows; left to itself SQLite starts from every sale row ever recorded
    const { cogs, uncosted, missing_costs } = saleCosts(P, [from, to]);
    const waste = db
      .prepare(
        `SELECT COALESCE(SUM(-change * unit_cost), 0) c FROM inventory_log WHERE reason = 'waste' AND ${inDays('created_at')}`
      )
      .get(from, to).c;
    const drinks = db
      .prepare(
        `SELECT COUNT(*) orders, COALESCE(SUM(qty),0) qty, COALESCE(SUM(cost),0) cost
    FROM staff_drinks WHERE ${inDays('created_at')}`
      )
      .get(from, to);
    const drinkCost = roundMoney(drinks.cost);
    // Linked payments are expenses or stock purchases. Cross-shift refunds already reduce sales.
    const drawer = db
      .prepare(
        `SELECT
    COALESCE(SUM(-m.amount),0) total,
    COALESCE(SUM(CASE WHEN m.is_refund=0 AND m.expense_id IS NULL AND m.cash_kind='expense' THEN -m.amount ELSE 0 END),0) manual,
    COALESCE(SUM(CASE WHEN m.cash_kind='owner' THEN -m.amount ELSE 0 END),0) owner,
    COALESCE(SUM(CASE WHEN m.cash_kind='safe' THEN -m.amount ELSE 0 END),0) safe,
    COALESCE(SUM(CASE WHEN m.expense_id IS NOT NULL AND e.purchase_id IS NULL THEN -m.amount ELSE 0 END),0) expenses,
    COALESCE(SUM(CASE WHEN e.purchase_id IS NOT NULL THEN -m.amount ELSE 0 END),0) stock,
    COALESCE(SUM(CASE WHEN m.is_refund=1 THEN -m.amount ELSE 0 END),0) refunds
    FROM shift_moves m LEFT JOIN expenses e ON e.id=m.expense_id
    WHERE m.amount<0 AND ${inDays('m.created_at')}`
      )
      .get(from, to);
    const cashOut = roundMoney(drawer.manual);
    const rf = db
      .prepare(
        `SELECT COUNT(*) n, COALESCE(SUM(o.paid_total), 0) a FROM orders o WHERE o.payment_status = 'refunded' AND ${inDays('o.paid_at')}`
      )
      .get(from, to);
    const cash = db
      .prepare(
        `SELECT COUNT(*) n, COALESCE(SUM(difference), 0) total, COALESCE(SUM(CASE WHEN difference < 0 THEN difference ELSE 0 END), 0) short,
    COALESCE(SUM(CASE WHEN difference > 0 THEN difference ELSE 0 END), 0) over FROM shifts WHERE closed_at IS NOT NULL AND ${inDays('closed_at')}`
      )
      .get(from, to);
    const x = db
      .prepare(
        `SELECT COALESCE(SUM(o.subtotal), 0) gross, COALESCE(SUM(o.discount + o.loyalty_discount), 0) disc, COALESCE(SUM(o.tip), 0) tips, COALESCE(SUM(o.service), 0) service,
    COALESCE(SUM(o.guests), 0) guests, COALESCE(SUM(CASE WHEN o.table_id IS NOT NULL THEN o.paid_total - o.tax END), 0) table_sales FROM orders o WHERE ${P}`
      )
      .get(from, to);
    const itemsSold = db
      .prepare(
        `SELECT COALESCE(SUM(oi.qty), 0) n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${P}`
      )
      .get(from, to).n;
    const labour = ex.labour;
    const variance = cafe.variance(inDays('created_at'), from, to),
      driver_costs = cafe.driverCosts(from, to);
    const sales = roundMoney(s.sales),
      cost = roundMoney(cogs - variance),
      gross = roundMoney(sales - cost),
      wasteV = roundMoney(waste),
      op = roundMoney(ex.op),
      comm = roundMoney(s.commission);
    const fees = Object.fromEntries(FEE_METHODS.map((m) => [m + '_fees', roundMoney(s[m + '_fees'])]));
    for (const row of db
      .prepare(
        `SELECT p.method, SUM(ROUND((p.amount + p.tip) * p.fee_rate / 100.0, 3)) fee
    FROM orders o JOIN order_payments p ON p.order_id = o.id WHERE ${P} AND p.method GLOB 'pm_*' GROUP BY p.method`
      )
      .all(from, to))
      fees[row.method + '_fees'] = roundMoney(row.fee);
    for (const row of db
      .prepare(
        `SELECT t.method, SUM(t.fee) fee FROM shift_tenders t JOIN shifts s ON s.id=t.shift_id
    WHERE t.fee>0 AND ${inDays('s.closed_at')} GROUP BY t.method`
      )
      .all(from, to)) {
      const key = row.method + '_fees';
      fees[key] = roundMoney((fees[key] || 0) + row.fee);
    }
    const paymentFees = roundMoney(Object.values(fees).reduce((a, v) => a + v, 0)),
      totalExpenses = roundMoney(op + cashOut),
      net = roundMoney(gross - wasteV - comm - paymentFees - totalExpenses - driver_costs - drinkCost);
    const pctOf = (v) => (sales > 0 ? Math.round((v / sales) * 1000) / 10 : 0);
    const staffSold = db
      .prepare(
        `SELECT COUNT(DISTINCT o.id) n, COALESCE(SUM(l.qty * l.unit_price), 0) v FROM orders o JOIN order_items l ON l.order_id = o.id WHERE ${P} AND l.staff = 1`
      )
      .get(from, to);
    return {
      ...reporting.totalFields(P, [from, to]),
      variance,
      driver_costs,
      staff_orders: staffSold.n,
      staff_sales: roundMoney(staffSold.v),
      orders: s.orders + drinks.orders,
      paid_orders: s.orders,
      sales,
      avg: s.orders ? roundMoney(sales / s.orders) : 0,
      cogs: cost,
      gross,
      waste: wasteV,
      commission: comm,
      ...fees,
      payment_fees: paymentFees,
      op_expenses: op,
      manual_cash_out: cashOut,
      total_expenses: totalExpenses,
      net,
      stock_purchases: roundMoney(ex.stock),
      staff_drinks: drinks.qty,
      staff_drink_orders: drinks.orders,
      staff_drink_cost: drinkCost,
      monthly_share: ex.daily,
      owner_draw: roundMoney(drawer.owner),
      safe_transfer: roundMoney(drawer.safe),
      cash_out: roundMoney(drawer.total),
      drawer_expenses: roundMoney(drawer.expenses),
      drawer_stock: roundMoney(drawer.stock),
      drawer_refunds: roundMoney(drawer.refunds),
      missing_costs,
      uncosted_pct: sales > 0 ? Math.round((uncosted / (sales || 1)) * 100) : 0,
      refunds: rf.n,
      refunds_amount: roundMoney(rf.a),
      shifts_closed: cash.n,
      cash_over_short: roundMoney(cash.total),
      cash_short: roundMoney(cash.short),
      cash_over: roundMoney(cash.over),
      items: itemsSold,
      items_per_order: s.orders ? Math.round((itemsSold / s.orders) * 10) / 10 : 0,
      before_discounts: roundMoney(x.gross),
      discounts: roundMoney(x.disc),
      discount_pct: x.gross > 0 ? Math.round((x.disc / x.gross) * 1000) / 10 : 0,
      tips: roundMoney(x.tips),
      service: roundMoney(x.service),
      guests: x.guests,
      per_guest: x.guests ? roundMoney(x.table_sales / x.guests) : 0,
      labour: roundMoney(labour),
      food_cost_pct: pctOf(cost),
      labour_pct: pctOf(labour),
      gross_pct: pctOf(gross),
      net_pct: pctOf(net),
    };
  }

  function reportOverview(from, to, user, analysis = reporting.paid(from, to, { stock: true })) {
    const activity = activityFor(from, to);
    const spending = expenseBook.period(from, to);
    const days = Math.max(1, dayDiff(from, to) + 1),
      pTo = addDays(from, -1),
      pFrom = addDays(pTo, -(days - 1));
    const P = `o.payment_status = 'paid' AND ${inDays('o.paid_at')}`;
    const { products, categories, offers, offer_items, modes, packing, totals } = analysis;
    const prior = reporting.paid(pFrom, pTo, { previous: true });
    const before = new Map(prior.products.map((p) => [p.name, p]));
    for (const p of products) {
      p.prev_qty = before.get(p.name)?.qty || 0;
      p.prev_sales = before.get(p.name)?.sales || 0;
    }
    const money = moneyPosition(); // all-time figures (includes what Talabat owes): worked out once per report
    return {
      ...cafe.report(from, to, user),
      ...reporting.activity(from, to),
      stock_report: analysis.stock_report,
      offers,
      offer_items,
      modes,
      packing,
      from,
      to,
      days,
      prev_from: pFrom,
      prev_to: pTo,
      current: { ...reportTotals(from, to, spending), ...totals },
      previous: reportTotals(pFrom, pTo),
      payables: db
        .prepare(
          'SELECT COALESCE(SUM(total_cost), 0) AS owed, COUNT(DISTINCT supplier) AS suppliers, COUNT(*) AS bills FROM purchases WHERE paid = 0'
        )
        .get(),
      tabs: db
        .prepare(
          // FIN-001: what is left after part payments, rounded to the currency like the account balances.
          `SELECT ROUND(COALESCE(SUM(${OWED}), 0), ${currencyDigits()}) AS outstanding, COUNT(DISTINCT o.account_id) AS people, COUNT(*) AS orders FROM orders o WHERE ${OPEN_TAB}`
        )
        .get(),
      talabat: db
        .prepare(
          `SELECT COUNT(*) orders, ROUND(COALESCE(SUM(o.paid_total - o.tax), 0), ${currencyDigits()}) sales,
      ROUND(COALESCE(SUM(CASE WHEN o.payment_method IN ('talabat_cash', 'talabat_online') THEN 0 ELSE o.paid_total END), 0), ${currencyDigits()}) card_sales,
      ROUND(COALESCE(SUM(CASE WHEN o.payment_method IN ('talabat_cash', 'talabat_online') THEN o.paid_total ELSE 0 END), 0), ${currencyDigits()}) cash_sales,
      ROUND(COALESCE(SUM(o.commission), 0), ${currencyDigits()}) commission FROM orders o WHERE ${P} AND o.channel = 'talabat'`
        )
        .get(from, to),
      talabat_owed: money.talabat_owed, // everything Talabat still has to pay us, over all time
      drawer_opens: db
        .prepare(`SELECT COUNT(*) n FROM drawer_opens WHERE ${inDays('created_at')}`)
        .get(from, to).n,
      money,
      cashflow: moneyFlows(from, to), // how much cash / bank money there is right now, and how it moved in this period
      staff_items: staffTaken(P, [from, to]),
      staff_drink_items: activity.staffDrinks(),
      byDay: activity.byDay(),
      byHour: activity.byHour(),
      products,
      categories,
      shift_tenders: db
        .prepare(
          `SELECT t.method, SUM(t.amount) amount, SUM(t.fee) fee FROM shift_tenders t
      JOIN shifts s ON s.id=t.shift_id WHERE ${inDays('s.closed_at')} GROUP BY t.method`
        )
        .all(from, to),
      payment_difference: roundMoney(
        db
          .prepare(`SELECT COALESCE(SUM(payment_difference),0) diff FROM shifts WHERE ${inDays('closed_at')}`)
          .get(from, to).diff
      ),
      methods: db
        .prepare(
          `SELECT p.method m, COUNT(DISTINCT o.id) orders, ROUND(SUM(CASE WHEN o.paid_total > 0 THEN p.amount * (o.paid_total - o.tax) / o.paid_total ELSE 0 END), ${currencyDigits()}) sales
      FROM orders o JOIN order_payments p ON p.order_id = o.id WHERE ${P} GROUP BY p.method ORDER BY sales DESC`
        )
        .all(from, to), // ✂ a bill paid part cash, part card counts in both
      staff: (() => {
        // per cashier: sales, discounts they gave, and how their drawers balanced
        const sh = new Map(
          db
            .prepare(
              `SELECT user_id, COUNT(*) n, COALESCE(SUM(CASE WHEN difference < 0 THEN difference ELSE 0 END), 0) short, COALESCE(SUM(CASE WHEN difference > 0 THEN difference ELSE 0 END), 0) over
        FROM shifts WHERE closed_at IS NOT NULL AND ${inDays('closed_at')} GROUP BY user_id`
            )
            .all(from, to)
            .map((r) => [r.user_id, r])
        );
        return db
          .prepare(
            `SELECT o.cashier_id id, COALESCE(u.name, 'No cashier recorded') name, COUNT(*) orders, ROUND(SUM(o.paid_total - o.tax), ${currencyDigits()}) sales, ROUND(SUM(o.discount + o.loyalty_discount), ${currencyDigits()}) discounts, ROUND(SUM(o.subtotal), ${currencyDigits()}) before_discounts,
        ROUND(SUM(CASE WHEN o.channel!='talabat' THEN o.discount-o.promo_saving-o.market_saving ELSE 0 END),${currencyDigits()}) manual
        FROM orders o LEFT JOIN users u ON u.id = o.cashier_id WHERE ${P} GROUP BY o.cashier_id ORDER BY sales DESC`
          )
          .all(from, to)
          .map((r) => {
            const s = sh.get(r.id);
            return {
              ...r,
              shifts: s ? s.n : 0,
              cash_short: s ? roundMoney(s.short) : 0,
              cash_over: s ? roundMoney(s.over) : 0,
            };
          });
      })(),
      // who took the orders (rang them up — a waiter on a tablet, or the cashier at the till), whoever took the money
      takers: activity.orderTakers(P),
      byWeekday: activity.byWeekday(),
      heat: activity.heat(),
      mix: db
        .prepare(
          `SELECT CASE WHEN o.channel = 'talabat' THEN 'talabat' ELSE o.type END k, COUNT(*) orders, ROUND(SUM(o.service), ${currencyDigits()}) service, ROUND(SUM(o.paid_total - o.tax), ${currencyDigits()}) sales FROM orders o WHERE ${P} GROUP BY k ORDER BY sales DESC`
        )
        .all(from, to),
      wasteBy: db
        .prepare(
          `SELECT category c, COUNT(*) n, ROUND(SUM(-change * unit_cost), ${currencyDigits()}) cost FROM inventory_log WHERE reason = 'waste' AND ${inDays('created_at')} GROUP BY category HAVING cost > 0 ORDER BY cost DESC`
        )
        .all(from, to),
      remakes: db
        .prepare(`SELECT COUNT(*) n, COALESCE(SUM(qty), 0) qty FROM remakes WHERE ${inDays('created_at')}`)
        .get(from, to),
      stock: db
        .prepare(
          `SELECT COUNT(*) items, COALESCE(SUM(CASE WHEN stock <= 0 THEN 1 ELSE 0 END), 0) out, COALESCE(SUM(CASE WHEN stock > 0 AND stock <= min_stock THEN 1 ELSE 0 END), 0) low, ROUND(COALESCE(SUM(MAX(stock, 0) * cost), 0), ${currencyDigits()}) value FROM ingredients WHERE active = 1`
        )
        .get(),
      expenses: spending.categories,
      monthly_shares: spending.shares,
      expense_entries: expenseBook.ledger(from, to),
      unsold: db
        .prepare(
          `SELECT name FROM items WHERE active = 1 AND id NOT IN (SELECT DISTINCT oi.item_id FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE oi.item_id IS NOT NULL AND ${P}) ORDER BY name LIMIT 12`
        )
        .all(from, to)
        .map((r) => r.name),
    };
  }

  const marketReport = ({ query }) => {
    const [from, to] = range(query);
    const stock = db
      .prepare(
        `SELECT i.name,g.stock,g.unit,g.min_stock,g.cost,i.price, i.by_weight, i.sizes, x.last_sale
    FROM ingredients g JOIN items i ON i.id=g.product_id LEFT JOIN
    (SELECT l.item_id,MAX(date(o.paid_at,'localtime')) last_sale FROM order_items l JOIN orders o ON o.id=l.order_id WHERE o.payment_status='paid' GROUP BY l.item_id) x ON x.item_id=i.id
    WHERE i.active=1 AND g.active=1 AND i.inventory_mode='simple' AND ${STOCKED_SQL()} ORDER BY g.stock`
      )
      .all();
    let value = 0,
      retail = 0;
    for (const g of stock) {
      const qty = Math.max(0, g.stock);
      value += qty * g.cost;
      retail += (qty * g.price) / (g.by_weight ? 1000 : itemSizes(g)[0]?.factor || 1);
      delete g.sizes;
    }
    const profit = db
      .prepare(
        `WITH used AS (SELECT order_item_id,SUM(-change*unit_cost) cost FROM inventory_log WHERE reason IN ('sale','sale_reversal') GROUP BY order_item_id)
    SELECT l.item_id,l.name, ROUND(SUM(l.qty*l.unit_price*(o.subtotal-o.discount-o.loyalty_discount)/NULLIF(o.subtotal,0)-u.cost),${currencyDigits()}) margin
    FROM orders o JOIN order_items l ON l.order_id=o.id JOIN used u ON u.order_item_id=l.id
    WHERE o.payment_status='paid' AND o.subtotal>0 AND ${inDays('o.paid_at')} GROUP BY l.item_id,l.name ORDER BY margin DESC LIMIT 20`
      )
      .all(from, to);
    const suppliers = db
      .prepare(
        'SELECT supplier,SUM(total_cost) owed FROM purchases WHERE paid=0 GROUP BY supplier ORDER BY owed DESC'
      )
      .all();
    const lots = db
      .prepare(
        `SELECT g.name,b.expires,b.remaining,g.unit FROM stock_lots b JOIN ingredients g ON g.id=b.ingredient_id
    WHERE b.remaining>0 AND g.active=1 AND b.expires<=date('now','localtime','+7 days') ORDER BY b.expires`
      )
      .all();
    const review = db
      .prepare(
        `SELECT u.name,e.action,COUNT(*) n FROM market_events e LEFT JOIN users u ON u.id=e.user_id
    WHERE ${inDays('e.at')} AND e.action IN ('void','refund','clear','remove') GROUP BY e.user_id,e.action HAVING COUNT(*)>=3 ORDER BY n DESC`
      )
      .all(from, to);
    const events = db
      .prepare(
        `SELECT datetime(e.at,'localtime') stamp,u.name,e.action,e.detail FROM market_events e LEFT JOIN users u ON e.user_id=u.id WHERE ${inDays('e.at')} ORDER BY e.id DESC LIMIT 250`
      )
      .all(from, to);
    return {
      stock,
      value: roundMoney(value),
      potential: roundMoney(retail - value),
      profit,
      suppliers,
      events,
      lots,
      review,
      cutoff: addDays(new Date().toLocaleDateString('sv'), -30),
    };
  };

  return { saleCosts, reportTotals, reportOverview, marketReport };
};
