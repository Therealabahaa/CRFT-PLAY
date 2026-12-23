'use strict';
// Same calculation in the basket and on the server. Each rule applies to the base selling unit.
function marketSaving(rule, qty, price, day) {
  if (!rule || qty <= 0) return 0;
  const wholesale = rule.min && qty >= rule.min ? qty * (price - rule.wholesale) : 0;
  let offer = 0;
  if ((!rule.from || day >= rule.from) && (!rule.until || day <= rule.until)) {
    if (rule.kind === 'percent') offer = qty * price * rule.value / 100;
    if (rule.kind === 'free') offer = Math.floor(qty / (rule.group + 1)) * price;
    if (rule.kind === 'bundle') offer = Math.floor(qty / rule.group) * (rule.group * price - rule.value);
  }
  return Math.min(price * qty, Math.max(0, wholesale, offer));
}
if (typeof module !== 'undefined') module.exports = marketSaving;
