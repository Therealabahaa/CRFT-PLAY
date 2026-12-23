'use strict';

// The options ticked in the open dialog, in the order they are shown.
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
  if (scan && !scan.custom) return pushLine(item, scan.opts, '', scan.size);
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
function canAddStock(item, size) {
  if (state.settings.block_when_out !== '1' || item?.barcode_stock == null || pos.edit) return true;
  const pieces = (name) => sizeOf(item, name)?.factor || 1;
  const used = pos.cart.reduce((sum, l) => sum + (l.item_id === item.id ? l.qty * pieces(l.size) : 0), 0);
  if (used + pieces(size) <= item.barcode_stock) return true;
  toast(item.name + ' · ' + tr('Not enough stock'), 'err');
  return false;
}
function pushLine(item, opts, note, size = '') {
  if (!canAddStock(item, size)) return;
  const line = cartLine(item, opts, note, 1, size);
  const l = pos.cart.find((x) => x.key === line.key);
  if ((l && l.qty >= 99) || (!l && pos.cart.length >= 40)) return toast(tr('Basket limit reached'), 'err');
  if (l) l.qty++;
  else pos.cart.push(line);
  drawCart();
}
