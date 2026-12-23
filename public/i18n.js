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
  // 🎮 a lounge: the snack bar makes the drinks, attendants look after the rooms, and selling to someone who is not in a room is a quick sale
  const LOUNGE = { en: [[/BARISTA/g, 'BUFFET'], [/(?<![\w])Baristas?(?![\w])/g, 'Buffet'], [/(?<![\w])baristas?(?![\w])/g, 'buffet'], [/(?<![\w])cafés(?![\w])/g, 'lounges'], [/(?<![\w])café(?![\w])/g, 'lounge'], [/(?<![\w]|crft )Café(?![\w])/g, 'Lounge'],
    [/\b([Aa]) (?=waiter(?![\w-]))/g, '$1n '], [/(?<![\w"'=-])Waiter(?=s?(?![\w-]))/g, 'Attendant'], [/(?<![\w"'=-])waiter(?=s?(?![\w-]))/g, 'attendant'], // words only: never name="waiters_on" or value="waiter"
      [/(?<![\w])(?:[Tt]he )?POS(?![\w])/g, 'Quick sale'],
      [/(?<![\w"'=<\/.#-])Table(?=s?(?![\w="'>:({[-]))/g, 'Room'], [/(?<![\w"'=<\/.#-])table(?=s?(?![\w="'>:({[-]))/g, 'room']], // words only: never <table> or data-table=
    ar: [[/نقطة البيع مشغولة بطلب آخر\. هل تفرغها/g, 'البيع السريع مشغول بطلب آخر. هل تفرغه'], [/نقطة البيع|شاشة البيع/g, 'البيع السريع'], [/للويتر/g, 'لعامل الصالة'], [/الويترز|الجرسونات/g, 'عمال الصالة'], [/ويترز|جرسونات/g, 'عمال صالة'],
      [/الويتر/g, 'عامل الصالة'], [/ويتر|جرسون/g, 'عامل صالة'], [/للباريستا/g, 'للبوفيه'], [/الباريستا/g, 'البوفيه'], [/باريستا/g, 'بوفيه'], [/للكافيه|للمقهى/g, 'للمحل'], [/الكافيه|المقهى/g, 'المحل'], [/كافيه|مقهى/g, 'محل'],
      [/ترابيزات|طاولات/g, 'أوض'], [/ترابيزة|طاولة/g, 'أوضة']] };
  function words(text, lang, kind) {
    if (typeof text !== 'string' || kind !== 'lounge') return text;
    return LOUNGE[lang === 'ar' ? 'ar' : 'en'].reduce((out, [re, to]) => out.replace(re, to), text);
  }
  return { render, mapCopy, marker, words, find };
})();
if (typeof module !== 'undefined') module.exports = PlayWords;
// the words a lounge uses, on every screen and slip
const placeWords = text => PlayWords.words(text, document.documentElement.lang, typeof state !== 'undefined' ? state.settings?.business_type : '');
// a text written with both of its languages next to each other
const say = (en, ar) => placeWords(document.documentElement.lang === 'ar' ? ar : en);
function tr(text) {
  if (typeof text !== 'string') return text;
  if (document.documentElement.lang !== 'ar') return placeWords(text);
  const key = text.trim(), found = PlayWords.find(arabicWords, key);
  return placeWords(found === key ? text : text.replace(key, () => found));
}
function ui(strings, ...values) {
  if (document.documentElement.lang !== 'ar') return typeof strings === 'string' ? placeWords(strings) : strings.reduce((v,s,i) => v + (i ? values[i-1] : '') + placeWords(s), '');
  return PlayWords.render(strings, values, tr);
}
