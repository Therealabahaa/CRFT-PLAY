'use strict';

// Only the developer-authored parts of templates enter the catalog. All interpolated
// values (including names, amounts and escaped HTML) are inserted after translation.
const PlayWords = (() => {
  const marker = i => '\uE000' + i + '\uE001';
  function mapCopy(source, lookup) {
    function part(text) {
      const trimmed = text.trim();
      if (!trimmed || !/[a-z]/i.test(trimmed)) return text;
      const translated = lookup(trimmed);
      return translated === trimmed ? text : text.replace(trimmed, () => translated.replace(/</g, '&lt;').replace(/>/g, '&gt;'));
    }
    // The templates contain markup, trusted attributes and visible copy. Localize only
    // visible text and accessibility attributes; never change a form value or selector.
    return source.replace(/<style\b[^>]*>[\s\S]*?<\/style>|<script\b[^>]*>[\s\S]*?<\/script>|<!(?:doctype\b[^>]*>)|<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>|[^<]+|</gi, chunk => {
      if (!chunk.startsWith('<')) return part(chunk);
      if (/^<(?:style|script|!)/i.test(chunk)) return chunk;
      return chunk.replace(/\b(aria-label|title|placeholder|alt)="([^"]*)"/g,
        (_, attr, value) => attr + '="' + part(value).replace(/"/g, '&quot;') + '"');
    });
  }
  // The markers in an entry are numbered by their place in the whole template, so adding a value above a sentence renumbers
  // it. An entry that isn't found as written is found again with its own markers counted from 0.
  const MARK = /\uE000(\d+)\uE001/g, loose = new WeakMap();
  function find(copy, key) {
    if (Object.hasOwn(copy, key)) return copy[key];
    if (!key.includes('\uE000')) return key;
    const order = [], plain = text => text.replace(MARK, (_, n) => { if (!order.includes(n)) order.push(n); return marker(order.indexOf(n)); });
    if (!loose.has(copy)) {
      const byText = new Map();
      for (const [k, v] of Object.entries(copy)) if (k.includes('\uE000')) { order.length = 0; const text = plain(k); if (!byText.has(text)) byText.set(text, plain(v)); }
      loose.set(copy, byText);
    }
    order.length = 0;
    const found = loose.get(copy).get(plain(key));
    return found === undefined ? key : found.replace(MARK, (_, n) => marker(order[n]));
  }
  function render(strings, values, lookup) {
    const parts = typeof strings === 'string' ? [strings] : strings;
    const source = Array.from(parts, (s,i) => (i ? marker(i-1) : '') + s).join('');
    return mapCopy(source, lookup).replace(/\uE000(\d+)\uE001/g, (_, i) => String(values[Number(i)]));
  }
  return { render, mapCopy, marker, find };
})();
if (typeof module !== 'undefined') module.exports = PlayWords;
// a text written with both of its languages next to each other
const say = (en, ar) => (document.documentElement.lang === 'ar' ? ar : en);
function tr(text) {
  if (typeof text !== 'string') return text;
  if (document.documentElement.lang !== 'ar') return text;
  const key = text.trim(), found = PlayWords.find(arabicWords, key);
  return found === key ? text : text.replace(key, () => found);
}
function ui(strings, ...values) {
  if (document.documentElement.lang !== 'ar') return typeof strings === 'string' ? strings : strings.reduce((v,s,i) => v + (i ? values[i-1] : '') + s, '');
  return PlayWords.render(strings, values, tr);
}
