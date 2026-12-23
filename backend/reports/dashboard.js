'use strict';

// Keep recorded costs and current menu estimates separate. Neither check changes stock or sales.
module.exports = function dashboard({
  db,
  route,
  ownerOnly,
  can,
  range,
  reportTotals,
  reporting,
  playtime,
  addDays,
  dayDiff,
  getSettings,
  STOCKED_SQL,
  itemSizes,
  sizeUses,
  realUses,
  roundMoney,
  HttpError,
  messageText,
}) {
  const margin = (sales, cost) => (sales > 0 ? Math.round((1000 * (sales - cost)) / sales) / 10 : null);
  function saleChecks(products) {
    return products.map((p) => ({
      name: p.name,
      qty: p.qty,
      sales: p.sales,
      cost: p.cost,
      missing: p.missing,
      ingredients: p.zeroCost || [],
      margin: p.missing || p.zeroCost?.length || p.cost <= 0 ? null : margin(p.sales, p.cost),
    }));
  }
  function menuChecks() {
    const settings = getSettings();
    const tax = settings.tax_inclusive === '1' ? Number(settings.tax_rate) || 0 : 0;
    const ingredients = new Map(
      db
        .prepare('SELECT id, name, cost, active FROM ingredients')
        .all()
        .map((g) => [g.id, g])
    );
    const recipes = new Map();
    for (const row of db.prepare('SELECT item_id, ingredient_id, qty FROM recipes').iterate()) {
      if (!recipes.has(row.item_id)) recipes.set(row.item_id, []);
      recipes.get(row.item_id).push(row);
    }
    // Expand actual portions with the same rounding, trim and nested preparations as checkout.
    const units = new Map();
    function portions(line) {
      const key = line.ingredient_id + '/' + line.qty;
      if (!units.has(key)) units.set(key, realUses([line]));
      return units.get(key);
    }
    const rows = [];
    for (const item of db
      .prepare(
        'SELECT id, name, price, sizes, inventory_mode FROM items WHERE active=1 ORDER BY name'
      )
      .all()) {
      const sizes = itemSizes(item);
      const recipe = item.inventory_mode === 'none' ? [] : recipes.get(item.id) || [];
      for (const size of sizes.length ? sizes : [null]) {
        const uses = sizeUses(recipe, size);
        const missing = new Set(),
          disabled = new Set();
        let cost = 0;
        for (const line of uses) {
          const g = ingredients.get(line.ingredient_id);
          if (!g?.active) disabled.add(g?.name || '#' + line.ingredient_id);
          const parts = portions(line);
          if (!parts.length) missing.add(g?.name || '#' + line.ingredient_id);
          for (const part of parts) {
            const child = ingredients.get(part.ingredient_id);
            if (!child.active) disabled.add(child.name);
            if (!(child.cost > 0)) missing.add(child.name);
            cost += part.qty * child.cost;
          }
        }
        const sales = roundMoney(((size?.price ?? item.price) * 100) / (100 + tax));
        const issue = !uses.length
          ? item.inventory_mode === 'none'
            ? 'unset'
            : 'empty'
          : disabled.size
            ? 'disabled'
            : missing.size || cost <= 0
              ? 'zero'
              : '';
        rows.push({
          id: item.id,
          name: size ? `${item.name} (${size.name})` : item.name,
          sales,
          cost: roundMoney(cost),
          margin: issue ? null : margin(sales, cost),
          issue,
          ingredients: [...new Set([...disabled, ...missing])],
        });
      }
    }
    return rows;
  }
  route('GET', '/api/reports/profit-check', [], ({ user, query }) => {
    if (!can(user, 'reports')) throw new HttpError(403, messageText('Not allowed for your role'));
    const [from, to] = range(query);
    return {
      from,
      to,
      sales: saleChecks(reporting.paid(from, to, { audit: true }).products),
      menu: user.role === 'admin' && can(user, 'menu') ? menuChecks() : null,
    };
  });
  // what the rooms are waiting for: bookings until the end of tomorrow, requests not answered yet, rooms out of use
  function roomsAhead() {
    const now = Date.now(),
      tomorrow = new Date(new Date().setHours(48, 0, 0, 0)).getTime();
    return {
      upcoming: db
        .prepare(
          `SELECT r.customer_name name, r.start_at, t.name room FROM reservations r JOIN cafe_tables t ON t.id = r.table_id
        WHERE r.status = 'booked' AND r.end_at > ? AND r.start_at < ? ORDER BY r.start_at LIMIT 3`
        )
        .all(now, tomorrow),
      requests: db
        .prepare("SELECT COUNT(*) n FROM booking_requests WHERE status = 'pending' AND start_at >= ?")
        .get(now).n,
      maintenance: db
        .prepare("SELECT COUNT(*) n FROM cafe_tables WHERE active = 1 AND kind != '' AND status = 'maintenance'")
        .get().n,
    };
  }
  route('GET', '/api/reports/dashboard', [], ({ user, query }) => {
    ownerOnly(user);
    const [from, to] = range(query);
    const days = dayDiff(from, to) + 1;
    if (days < 1 || days > 31) throw new HttpError(400, messageText('Invalid date range'));
    const current = reportTotals(from, to);
    const prev_from = addDays(from, -days),
      prev_to = addDays(from, -1);
    const previous = reportTotals(prev_from, prev_to);
    const { products } = reporting.paid(from, to, { audit: true });
    const sales = saleChecks(products);
    const stock = db
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE stock<=0) unavailable,
      COUNT(*) FILTER (WHERE stock>0 AND stock<=min_stock) low
      FROM ingredients g WHERE active=1 AND ${STOCKED_SQL()}`
      )
      .get();
    const { customers, heat, ...play } = playtime.report(from, to); // who played is on the Customers report
    return {
      from,
      to,
      prev_from,
      prev_to,
      current,
      previous,
      play,
      stock,
      best: sales.slice(0, 3),
      ...roomsAhead(),
      incomplete: sales.filter((p) => p.missing || p.ingredients.length || p.cost <= 0).length,
      losses: sales.filter((p) => !p.missing && !p.ingredients.length && p.cost > p.sales).length,
    };
  });
};
