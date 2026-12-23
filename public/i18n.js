'use strict';

// Only the developer-authored parts of templates enter the catalog. All interpolated
// values (including names, amounts and escaped HTML) are inserted after translation.
const CafeI18n = (() => {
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
  function render(strings, values, lookup) {
    const parts = typeof strings === 'string' ? [strings] : strings;
    const source = Array.from(parts, (s,i) => (i ? marker(i-1) : '') + s).join('');
    return mapCopy(source, lookup).replace(/\uE000(\d+)\uE001/g, (_, i) => String(values[Number(i)]));
  }
  // 🍽 Settings → Business → "What kind of place is this?": a restaurant (or a café & restaurant) has a kitchen, not a barista; a restaurant is not a café.
  // Applied to the app's own words only (the catalog text and the English source), never to names, notes or amounts typed by people.
  const KITCHEN = { en: [[/BARISTA/g, 'KITCHEN'], [/(?<![\w])Baristas(?![\w])/g, 'Kitchen staff'], [/(?<![\w])baristas(?![\w])/g, 'kitchen staff'], [/(?<![\w])Barista(?![\w])/g, 'Kitchen'], [/(?<![\w])barista(?![\w])/g, 'kitchen']],
    ar: [[/للباريستا/g, 'للمطبخ'], [/الباريستا/g, 'المطبخ'], [/باريستا/g, 'مطبخ']] };
  const RESTAURANT = { en: [[/(?<![\w])cafés(?![\w])/g, 'restaurants'], [/(?<![\w])café(?![\w])/g, 'restaurant'], [/(?<![\w]|crft )Cafés(?![\w])/g, 'Restaurants'], [/(?<![\w]|crft )Café(?![\w])/g, 'Restaurant']],
    ar: [[/الكافيهات/g, 'المطاعم'], [/الكافيه/g, 'المطعم'], [/كافيه/g, 'مطعم'], [/المقهى/g, 'المطعم'], [/مقهى/g, 'مطعم']] };
  // 🎮 a lounge: the snack bar makes the drinks
  const LOUNGE = { en: [[/BARISTA/g, 'BUFFET'], [/(?<![\w])Baristas?(?![\w])/g, 'Buffet'], [/(?<![\w])baristas?(?![\w])/g, 'buffet'], [/(?<![\w])cafés(?![\w])/g, 'lounges'], [/(?<![\w])café(?![\w])/g, 'lounge'], [/(?<![\w]|crft )Café(?![\w])/g, 'Lounge']],
    ar: [[/للباريستا/g, 'للبوفيه'], [/الباريستا/g, 'البوفيه'], [/باريستا/g, 'بوفيه'], [/للكافيه|للمقهى/g, 'للمحل'], [/الكافيه|المقهى/g, 'المحل'], [/كافيه|مقهى/g, 'محل']] };
  function words(text, lang, kind) {
    if (typeof text !== 'string' || !kind || kind === 'cafe') return text;
    if (kind === 'supermarket') return text.replace(/داخل المقهى/g,'داخل المتجر');
    const l = lang === 'ar' ? 'ar' : 'en';
    let out = text;
    if (kind === 'lounge') { for (const [re, to] of LOUNGE[l]) out = out.replace(re, to); return out; }
    for (const [re, to] of KITCHEN[l]) out = out.replace(re, to);
    if (kind === 'bakery') out = out.replace(/(?<![\w]|crft )Café(?![\w])/g, 'Bakery').replace(/المقهى|الكافيه/g, 'المخبز');
    if (kind === 'restaurant') for (const [re, to] of RESTAURANT[l]) out = out.replace(re, to);
    return out.replace(/crft (?:Restaurant|restaurant)/g, 'crft Play'); // the product's own name stays
  }
  return { render, mapCopy, marker, words };
})();
if (typeof module !== 'undefined') module.exports = CafeI18n;
// 🍽 a restaurant's screens say "kitchen" (and "restaurant"), not "barista" / "café": Settings → Business → What kind of place is this?
const placeWords = text => CafeI18n.words(text, document.documentElement.lang, typeof state !== 'undefined' ? state.settings?.business_type : '');
// the catalog text without the shop's words: for the shop-type choice itself (☕ Café / 🍽 Restaurant must read as they are, whatever is chosen)
const trPlain = text => document.documentElement.lang === 'ar' && Object.hasOwn(cafeArabic, String(text).trim()) ? cafeArabic[String(text).trim()] : text;
function tr(text) {
  if (typeof text !== 'string') return text;
  if (document.documentElement.lang !== 'ar') return placeWords(text);
  const key = text.trim();
  return placeWords(Object.hasOwn(cafeArabic, key) ? text.replace(key, () => cafeArabic[key]) : text);
}
function ui(strings, ...values) {
  if (document.documentElement.lang !== 'ar') return typeof strings === 'string' ? placeWords(strings) : strings.reduce((v,s,i) => v + (i ? values[i-1] : '') + placeWords(s), '');
  return CafeI18n.render(strings, values, tr);
}
