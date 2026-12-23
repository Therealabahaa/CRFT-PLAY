'use strict';

// 🏷 Menu offers: automatic discounts on chosen items, by date, day and hour.
const { randomUUID } = require('node:crypto');
const pricing = require('../../public/catalog/offer-pricing');

module.exports = function menuOffers({
  db,
  addCol,
  route,
  can,
  getSettings,
  HttpError,
  messageText,
  str,
  roundMoney,
  broadcast,
}) {
  const fail = (msg, code = 400) => {
    throw new HttpError(code, messageText(msg));
  };
  const money = (v) => {
    if (v == null || String(v).trim() === '' || !(Number(v) >= 0 && Number(v) <= 1e7))
      fail('Check the amount.');
    return roundMoney(+v);
  };
  const list = (values, max = 100) => {
    if (!Array.isArray(values) || values.length > max) fail('Check the selected items.');
    return values;
  };
  function ids(values) {
    const result = [...new Set(list(values, 500).map(Number))];
    if (result.some((v) => !Number.isSafeInteger(v))) fail('Check the selected items.');
    return result;
  }
  const saved = () =>
    JSON.parse(db.prepare("SELECT value FROM settings WHERE key='manager_offers'").get()?.value || '[]');
  const needMenu = (user) => {
    if (!can(user, 'menu')) fail('Permission required.', 403);
  };

  for (const [key, def] of Object.entries({
    promo_rules: "TEXT DEFAULT ''",
    promo_saving: 'REAL DEFAULT 0',
  }))
    addCol('orders', key, def);
  for (const [key, def] of Object.entries({
    offer_name: "TEXT DEFAULT ''",
    offer_id: "TEXT DEFAULT ''",
    offer_saving: 'REAL DEFAULT 0',
  }))
    addCol('order_items', key, def);

  function validateOffer(body, id) {
    const items = ids(body.items),
      types = [...new Set(list(body.types))],
      days = ids(body.days);
    const rule = {
      id,
      name: str(body.name, 80),
      enabled: body.enabled !== false,
      kind: body.kind,
      items,
      types,
      days,
      value: money(body.value),
      min: money(body.min || 0),
      from: str(body.from),
      to: str(body.to),
      start: str(body.start),
      end: str(body.end),
    };
    if (
      !rule.name ||
      !items.length ||
      !types.length ||
      types.some((t) => !['takeaway', 'dine_in'].includes(t)) ||
      items.some((i) => !db.prepare('SELECT 1 FROM items WHERE id=?').get(i)) ||
      days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
    )
      fail('Choose a name, items and order types.');
    if (
      !['percent', 'fixed', 'price', 'combo', 'free', 'basket'].includes(rule.kind) ||
      (rule.kind === 'combo' && items.length < 2) ||
      (rule.kind === 'free' && (!Number.isInteger(rule.value) || rule.value < 1)) ||
      (rule.kind === 'percent' && rule.value > 100) ||
      (!rule.value && rule.kind !== 'price')
    )
      fail('Check the offer type and value.');
    if (
      [rule.from, rule.to].some(
        (v) =>
          v &&
          (!/^\d{4}-\d\d-\d\d$/.test(v) ||
            !Number.isFinite(Date.parse(v)) ||
            new Date(v).toISOString().slice(0, 10) !== v)
      ) ||
      [rule.start, rule.end].some((v) => v && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) ||
      (rule.to && rule.from > rule.to) ||
      (rule.end && rule.start >= rule.end)
    )
      fail('Check the offer dates and hours.');
    return rule;
  }
  route('GET', '/api/items/offers', [], ({ user }) => {
    needMenu(user);
    return saved();
  });
  route('POST', '/api/items/offers', [], ({ body, user }) => {
    needMenu(user);
    if (getSettings().offers_on !== '1') fail('Enable this option in Sales settings first.', 403);
    const offers = saved(),
      index = offers.findIndex((r) => r.id === body.id);
    if (body.id && index < 0) fail('Offer no longer exists.', 409);
    if (body.remove && index >= 0) offers.splice(index, 1);
    else {
      const r = validateOffer(body, body.id || randomUUID());
      if (index < 0) offers.push(r);
      else offers[index] = r;
    }
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('manager_offers',?)").run(
      JSON.stringify(list(offers))
    );
    broadcast('menu');
    return offers;
  });
  const live = (settings = getSettings()) => (settings.offers_on === '1' ? pricing.active(saved()) : []);
  // An order keeps the offers that were live when it was made.
  function keep(id) {
    const rules = live();
    if (rules.length) db.prepare('UPDATE orders SET promo_rules=? WHERE id=?').run(JSON.stringify(rules), id);
  }
  function promotion(o, manual) {
    if (!o.promo_rules) return 0;
    const lines = db.prepare('SELECT * FROM order_items WHERE order_id=? ORDER BY id').all(o.id);
    for (const l of lines) l.extras = JSON.parse(l.options).reduce((n, x) => n + x.price, 0);
    const result = pricing.evaluate(JSON.parse(o.promo_rules), lines, o.type, roundMoney, manual);
    const save = db.prepare('UPDATE order_items SET offer_name=?,offer_id=?,offer_saving=? WHERE id=?');
    lines.forEach((l, i) => {
      const d = result.lines[i];
      save.run(d?.name || '', d?.id || '', d?.saving || 0, l.id);
    });
    db.prepare('UPDATE orders SET promo_saving=? WHERE id=?').run(result.saving, o.id);
    return result.saving;
  }

  return { live, keep, promotion };
};
