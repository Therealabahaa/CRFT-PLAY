'use strict';

// Recipe cards and the searchable recipe book.
// ---- the recipe book (cashiers / baristas): every item on the menu, searchable, and how each one is made ----
const book = { cat: 'all', q: '' };
async function recipeBook(el) {
  const d = await api('/api/recipe-book');
  el.innerHTML = ui`<div class="page-head"><div><h2>${views.menu.title}</h2><div class="muted">Tap an item to see how it is made.</div></div></div>
    <input id="rb-q" type="search" placeholder="🔍 Search the menu…" value="${esc(book.q)}" style="margin-bottom:10px" aria-label="Search the menu">
    <div class="cats" id="rb-cats" style="flex-wrap:wrap;margin-bottom:10px"></div><div class="rb-grid" id="rb-items"></div>`;
  const cats = [
    { id: 'all', name: tr('All') },
    ...d.categories.filter((c) => d.items.some((i) => i.category_id === c.id)),
  ];
  const draw = () => {
    const q = book.q.trim().toLowerCase();
    $('#rb-cats', el).innerHTML = cats
      .map(
        (c) =>
          `<div class="cat ${String(c.id) === String(book.cat) ? 'active' : ''}" data-c="${c.id}">${esc(c.name)}</div>`
      )
      .join('');
    const list = d.items.filter(
      (i) =>
        (book.cat === 'all' || String(i.category_id) === String(book.cat)) &&
        (!q ||
          i.name.toLowerCase().includes(q) ||
          i.recipe.some((r) => r.name.toLowerCase().includes(q)) ||
          i.options.some((o) => o.name.toLowerCase().includes(q)))
    ); // "mango" also finds what has mango in it
    $('#rb-items', el).innerHTML = list.length
      ? list
          .map(
            (
              i
            ) => `<button class="tile rb-tile" data-i="${i.id}"><div class="n" dir="auto">${esc(i.name)}</div>
      <div class="muted" style="font-size:12px;margin-top:4px" dir="auto">${i.ready ? tr('ready-made') : i.recipe.length ? esc(i.recipe.map((r) => r.name).join(' · ')) : tr('no recipe yet')}</div>
      <div class="p">${money(i.price)}</div></button>`
          )
          .join('')
      : ui('<div class="empty" style="grid-column:1/-1">Nothing matches</div>');
  };
  draw();
  $('#rb-q', el).oninput = (e) => {
    book.q = e.target.value;
    draw();
  };
  $('#rb-cats', el).onclick = (e) => {
    const c = e.target.closest('.cat');
    if (c) {
      book.cat = c.dataset.c;
      draw();
    }
  };
  $('#rb-items', el).onclick = (e) => {
    const t = e.target.closest('[data-i]');
    if (t)
      recipeCard(
        d.items.find((i) => i.id == t.dataset.i),
        d.categories
      );
  };
}
function recipeCard(i, categories) {
  const amt = (q, u) => (q == null ? '' : fmtQty(q, u));
  const picks = i.options.filter((o) => o.pick),
    extras = i.options.filter((o) => !o.pick);
  const opt = (o) =>
    `<tr><td><b dir="auto">${esc(o.name)}</b>${o.ingredient ? ` <span class="muted">· ${esc(o.ingredient)}</span>` : ''}</td><td class="right nowrap">${o.ingredient ? esc(amt(o.qty, o.unit)) : '<span class="muted">—</span>'}</td><td class="right nowrap muted">${o.price ? '+' + money(o.price) : ''}</td></tr>`;
  modal({
    title: i.name,
    body: ui`
    <div class="row spread" style="margin-bottom:10px"><span class="muted">${esc(categories.find((c) => c.id === i.category_id)?.name || '')}</span><b style="font-size:18px">${money(i.price)}${deliveryPriceList(i)}</b></div>
    ${i.description ? `<p class="existing" dir="auto" style="margin-top:0">${esc(i.description)}</p>` : ''}
    <h4 style="margin:6px 0">What goes into one</h4>
    ${
      i.ready
        ? ui('<p class="muted" style="margin:0">Bought ready to sell — nothing to make.</p>')
        : i.recipe.length && i.sizes?.length
          ? `<table><thead><tr><th></th>${i.sizes.map((z) => `<th class="right" dir="auto">${esc(z.name)}</th>`).join('')}</tr></thead><tbody>${i.recipe.map((r) => `<tr><td><b dir="auto">${esc(r.name)}</b></td>${(r.sizes || []).map((q) => `<td class="right nowrap">${q ? esc(amt(q, r.unit)) : '<span class="muted">—</span>'}</td>`).join('')}</tr>`).join('')}</tbody></table>`
          : i.recipe.length
            ? `<table><tbody>${i.recipe.map((r) => `<tr><td><b dir="auto">${esc(r.name)}</b></td><td class="right nowrap">${esc(amt(r.qty, r.unit))}</td></tr>`).join('')}</tbody></table>`
            : ui('<p class="muted" style="margin:0">No recipe set up yet — ask the manager.</p>')
    }
    ${i.sizes?.length ? ui`<h4 style="margin:14px 0 6px">Sizes</h4><table><tbody>${i.sizes.map((z) => `<tr><td><b dir="auto">${esc(z.name)}</b></td><td class="right nowrap">${money(z.price)}</td></tr>`).join('')}</tbody></table>` : ''}
    ${picks.length ? ui`<h4 style="margin:14px 0 6px">Customer chooses ${picks.some((o) => o.multi) ? tr('one or more (a mix)') : tr('exactly one')}</h4><table><tbody>${picks.map(opt).join('')}</tbody></table>` : ''}
    ${extras.length ? `<h4 style="margin:14px 0 6px">${picks.length ? tr('Extras') : tr('Add-ons')}</h4><table><tbody>${extras.map(opt).join('')}</tbody></table>` : ''}`,
    footer: ui('<button class="btn primary" data-close>Close</button>'),
  });
}
