'use strict';

// Used by both the till and the server. Only the café PC decides which offers are live.
const CafePricing = (() => {
  function active(rules, now = new Date()) {
    const day = now.toLocaleDateString('sv'),
      time = now.toTimeString().slice(0, 5);
    return rules.filter(
      (r) =>
        r.enabled &&
        (!r.from || day >= r.from) &&
        (!r.to || day <= r.to) &&
        (!r.days.length || r.days.includes(now.getDay())) &&
        (!r.start || time >= r.start) &&
        (!r.end || time < r.end)
    );
  }

  function evaluate(rules, items, type, round, manual = 0) {
    const rows = items.map((l) => {
      const unit = l.unit_price ?? l.unit;
      return {
        id: l.item_id,
        qty: l.qty,
        amount: round(unit * l.qty),
        base: round(Math.max(0, unit - (l.extras || 0))),
        staff: !!l.staff,
        type: type === 'dine_in' && l.to_go ? 'takeaway' : type,
      };
    });
    const eligible = rules
      .map((rule) => {
        const indexes = rows.flatMap((l, i) =>
          !l.staff && rule.types.includes(l.type) && rule.items.includes(l.id) && l.qty > 0 ? [i] : []
        );
        const total = round(indexes.reduce((n, i) => n + rows[i].base * rows[i].qty, 0));
        return { rule, indexes, total };
      })
      .filter((p) => p.total > 0 && p.total >= p.rule.min);

    // Compare individual offers with bundles covering the same lines. A line can
    // belong to only one promotion. Staff prices and extras never qualify.
    const result = rows.map(() => ({ saving: 0 }));
    const bundles = [];
    for (const { rule: r, indexes, total } of eligible) {
      const deal = (i, value) => ({ name: r.name, id: r.id, saving: round(Math.min(value, rows[i].amount)) });
      if (r.kind === 'basket') {
        const parts = indexes.map((i) => ({ i, value: round(rows[i].qty * rows[i].base) }));
        bundles.push({ parts, full: total, saving: Math.min(total, r.value), deal });
        continue;
      }
      if (r.kind === 'combo' || r.kind === 'free') {
        const groups = r.items.map((id) =>
          indexes.filter((i) => rows[i].id === id).sort((a, b) => rows[a].base - rows[b].base)
        );
        const qty = (group) => group.reduce((n, i) => n + rows[i].qty, 0);
        const times = r.kind === 'free' ? Math.floor(qty(indexes) / (r.value + 1)) : Math.min(...groups.map(qty));
        if (!times) continue;
        const parts = [];
        for (const group of r.kind === 'free' ? [indexes.slice().sort((a, b) => rows[a].base - rows[b].base)] : groups) {
          let left = times;
          for (const i of group) {
            const take = Math.min(left, rows[i].qty);
            if (take) parts.push({ i, value: round(take * rows[i].base) });
            left -= take;
          }
        }
        if (r.kind === 'free') {
          // The paid items also qualify this bundle. They cannot earn a second discount.
          const free = new Set(parts.map((p) => p.i));
          for (const i of indexes) if (!free.has(i)) parts.push({ i, value: 0 });
        }
        const full = round(parts.reduce((sum, p) => sum + p.value, 0));
        const saving = round(full - (r.kind === 'free' ? 0 : r.value * times));
        if (saving > 0) bundles.push({ parts, full, saving, deal });
        continue;
      }
      for (const i of indexes) {
        const { base, qty } = rows[i];
        const off =
          r.kind === 'percent' ? (base * r.value) / 100 : r.kind === 'price' ? base - r.value : Math.min(base, r.value);
        const d = deal(i, qty * off);
        if (d.saving > result[i].saving) result[i] = d;
      }
    }
    const gain = (b) => b.saving - b.parts.reduce((n, p) => n + result[p.i].saving, 0);
    const used = new Set();
    for (const b of bundles.sort((a, b) => gain(b) - gain(a))) {
      if (gain(b) <= 0 || b.parts.some((p) => used.has(p.i))) continue;
      let left = b.saving,
        remaining = b.full;
      for (const { i, value } of b.parts) {
        const amount = remaining ? round((left * value) / remaining) : 0;
        result[i] = b.deal(i, amount);
        left = round(left - amount);
        remaining = round(remaining - value);
        used.add(i);
      }
    }
    const saving = round(result.reduce((n, d) => n + d.saving, 0));
    if (manual > saving) return { saving: 0, lines: [] };
    return { saving, lines: result };
  }
  // A packed line on a table receives its own promotion or its share of a manual discount.
  function serviceBase(sub, discount, packed, promo) {
    const net = sub - discount;
    if (!packed.length || !sub) return net;
    const exempt = packed.reduce((n, l) => n + l.qty * (l.unit_price ?? l.unit) - (l.offer_saving || 0), 0);
    return Math.max(0, net - (promo ? exempt : (exempt * net) / sub));
  }
  return { active, evaluate, serviceBase };
})();
if (typeof module !== 'undefined') module.exports = CafePricing;
