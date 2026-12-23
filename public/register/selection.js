'use strict';

// Regular and weighted selections share the exact chip order from the active dialog.
const selectedOptionNames = (m) => $$('#opick .chip.on, #opts .chip.on', m.el).map((c) => c.dataset.n);

const renderPosOptionChips = (options) =>
  options
    .map(
      (o) =>
        `<div class="chip" data-n="${esc(o.name)}">${esc(o.name)}${o.price ? ` <small>+${money(o.price)}</small>` : ''}</div>`
    )
    .join('');

function addToCart(item, scan = null) {
  if (!item) return;
  if (item.barcode_untracked) return toast(tr('Barcode items need tracked stock before sale.'), 'err');
  if (item.out_of_stock && state.settings.block_when_out === '1')
    return toast(item.name + tr(' is sold out (check inventory)'), 'err');
  if (scan && !scan.custom) return pushLine(item, scan.opts, '', scan.size, scan.grams);
  if (item.by_weight) return weightModal(item);
  const sizes = item.sizes || [];
  if (!item.options.length && !sizes.length) return pushLine(item, [], '');
  // "choose" add-ons (a flavour…) are a required choice — exactly one, or one or more for a drink that can be a mix; the others are optional extras
  const picks = item.options.filter((o) => o.pick),
    extras = item.options.filter((o) => !o.pick),
    mix = picks.some((o) => o.multi);
  const m = modal({
    title: item.name,
    body: ui`${sizes.length ? `<div class="field"><label>${tr('Size')} <span style="color:var(--bad)">*</span></label><div class="chips" id="osize">${sizes.map((z, n) => `<div class="chip ${n ? '' : 'on'}" data-n="${esc(z.name)}">${esc(z.name)} <small>${money(Math.max(0, priceOf(item) + z.price - item.price))}</small></div>`).join('')}</div></div>` : ''}${picks.length ? `<div class="field"><label>${mix ? tr('Choose one or more') : tr('Choose one')} <span style="color:var(--bad)">*</span></label><div class="chips" id="opick">${renderPosOptionChips(picks)}</div></div>` : ''}
    ${extras.length ? `<div class="field"><label>${picks.length ? tr('Extras (optional)') : tr('Options')}</label><div class="chips" id="opts">${renderPosOptionChips(extras)}</div></div>` : ''}
    <div class="field"><label>Note (optional)</label><input name="note" placeholder="e.g. extra hot"></div>`,
    footer: ui`<button class="btn" data-close>Cancel</button><button class="btn primary" id="oadd">Add — <span id="oprice">${money(priceOf(item))}</span></button>`,
  });
  const sel = () => selectedOptionNames(m),
    size = () => $('#osize .chip.on', m.el)?.dataset.n || '';
  const upd = () => {
    $('#oprice', m.el).textContent = money(lineUnit(item, sel(), size()));
    $('#oadd', m.el).disabled = !!picks.length && !$('#opick .chip.on', m.el);
  };
  m.el.addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    if (c.closest('#osize'))
      $$('#osize .chip', m.el).forEach((x) => x.classList.toggle('on', x === c)); // exactly one size
    else if (c.closest('#opick') && !mix)
      $$('#opick .chip', m.el).forEach((x) => x.classList.toggle('on', x === c)); // only one
    else c.classList.toggle('on'); // a mix, or an extra: each one on / off
    upd();
  });
  upd();
  $('#oadd', m.el).onclick = () => {
    if (picks.length && !$('#opick .chip.on', m.el))
      return toast(mix ? tr('Choose at least one first') : tr('Choose one first'), 'err');
    pushLine(item, sel(), val(m.el, 'note').trim(), size());
    m.close();
  };
}
// ⚖️ an item sold by weight: type the grams (or tap a usual weight); its add-ons, if any, as for any item
function weightModal(item) {
  const picks = item.options.filter((o) => o.pick),
    extras = item.options.filter((o) => !o.pick),
    mix = picks.some((o) => o.multi);
  const m = modal({
    title: item.name,
    body: ui`<div class="field"><label>Weight in grams <span style="color:var(--bad)">*</span></label>
      <div class="row"><input name="grams" type="number" min="1" max="100000" step="1" inputmode="numeric" placeholder="e.g. 250" style="font-size:22px;max-width:180px"><b>${document.documentElement.lang === 'ar' ? 'جم' : 'g'}</b></div>
      <div class="chips" id="wquick" style="margin-top:8px">${[100, 125, 250, 500, 1000].map((g) => `<div class="chip" data-g="${g}">${weightText(g)}</div>`).join('')}</div>
      <small class="muted">${money(priceOf(item))} / ${document.documentElement.lang === 'ar' ? 'كجم' : 'kg'}</small></div>
    ${picks.length ? `<div class="field"><label>${mix ? tr('Choose one or more') : tr('Choose one')} <span style="color:var(--bad)">*</span></label><div class="chips" id="opick">${renderPosOptionChips(picks)}</div></div>` : ''}
    ${extras.length ? `<div class="field"><label>${picks.length ? tr('Extras (optional)') : tr('Options')}</label><div class="chips" id="opts">${renderPosOptionChips(extras)}</div></div>` : ''}
    <div class="field"><label>Note (optional)</label><input name="note" placeholder="e.g. ground for espresso"></div>`,
    footer: ui`<button class="btn" data-close>Cancel</button><button class="btn primary" id="oadd" disabled>Add — <span id="oprice">${money(0)}</span></button>`,
  });
  const gramsIn = m.el.querySelector('[name=grams]'),
    grams = () => {
      const g = Math.round(Number(gramsIn.value));
      return g >= 1 && g <= 100000 ? g : 0;
    };
  const sel = () => selectedOptionNames(m);
  const upd = () => {
    $('#oprice', m.el).textContent = money(grams() ? lineUnit(item, sel(), '', grams()) : 0);
    $('#oadd', m.el).disabled = !grams() || (!!picks.length && !$('#opick .chip.on', m.el));
  };
  gramsIn.oninput = upd;
  m.el.addEventListener('click', (e) => {
    const q = e.target.closest('#wquick .chip');
    if (q) {
      gramsIn.value = q.dataset.g;
      upd();
      return;
    }
    const c = e.target.closest('.chip');
    if (!c) return;
    if (c.closest('#opick') && !mix)
      $$('#opick .chip', m.el).forEach((x) => x.classList.toggle('on', x === c));
    else c.classList.toggle('on');
    upd();
  });
  const add = () => {
    if (!grams()) return toast(tr('Type the weight in grams'), 'err');
    if (picks.length && !$('#opick .chip.on', m.el))
      return toast(mix ? tr('Choose at least one first') : tr('Choose one first'), 'err');
    pushLine(item, sel(), val(m.el, 'note').trim(), '', grams());
    m.close();
  };
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !$('#oadd', m.el).disabled) add();
  });
  $('#oadd', m.el).onclick = add;
  setTimeout(() => gramsIn.focus(), 50);
}
function canAddStock(item, grams, size) {
  if (state.settings.block_when_out !== '1' || item?.barcode_stock == null || pos.edit) return true;
  const pieces = (g, s) => g || sizeOf(item, s)?.factor || 1;
  const used = pos.cart.reduce(
    (sum, l) => sum + (l.item_id === item.id ? l.qty * pieces(l.grams, l.size) : 0),
    0
  );
  if (used + pieces(grams, size) <= item.barcode_stock) return true;
  toast(item.name + ' · ' + tr('Not enough stock'), 'err');
  return false;
}
function pushLine(item, opts, note, size = '', grams = 0) {
  if (!canAddStock(item, grams, size)) return;
  const line = cartLine(item, opts, note, 1, size, grams);
  const l = pos.cart.find((x) => x.key === line.key && !x.to_go);
  if ((l && l.qty >= 99) || (!l && pos.cart.length >= 40)) return toast(tr('Basket limit reached'), 'err');
  if (l) l.qty++;
  else pos.cart.push(line);
  drawCart();
}
// a Platform offer on some items, each at its own %: Map(item id -> % off), or null = the one % on every item (same rules as offerMap in server.js).
