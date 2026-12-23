'use strict';

// Category and item editors, including sizes, price lists and barcode entry.
function catModal(c) {
  const stations = CafeSlips.stationList(state.settings);
  const m = modal({
    title: c ? tr('Edit category') : tr('New category'),
    body:
      fieldHTML(tr('Name'), 'name', c?.name) +
      fieldHTML(tr('Sort order (lower shows first)'), 'sort', c?.sort ?? 0, 'type="number"') +
      (stations.length
        ? ui`<div class="field"><label>Prints at</label><select name="station"><option value="">${esc(tr('The ticket printer'))}</option>${stations.map((x) => `<option value="${esc(x.id)}" ${c?.station === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
        <small class="muted">Its items' tickets print at this station (Settings → Receipts &amp; printer → Kitchen &amp; bar printers).</small></div>`
        : ''),
    footer: ui`${c ? ui('<button class="btn danger" id="del">Delete</button><span class="grow"></span>') : ''}<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>`,
  });
  $('#save', m.el).onclick = safe(async () => {
    const b = { name: val(m.el, 'name'), sort: val(m.el, 'sort') };
    if (stations.length) b.station = val(m.el, 'station');
    await api(c ? '/api/categories/' + c.id : '/api/categories', c ? 'PUT' : 'POST', b);
    state.menu = null;
    m.close();
    views.menu.refresh();
  });
  if (c)
    $('#del', m.el).onclick = safe(async () => {
      if (!(await confirmDelete(tr('this category')))) return;
      await api('/api/categories/' + c.id, 'DELETE');
      state.menu = null;
      m.close();
      views.menu.refresh();
    });
}
function deliveryPriceList(item) {
  return activePlatforms()
    .filter((p) => item.delivery_prices?.[p.id] != null && item.delivery_prices[p.id] !== item.price)
    .map((p) => `<br><small class="muted">${esc(p.name)} ${money(item.delivery_prices[p.id])}</small>`)
    .join('');
}
// Sizes (Small / Medium / Large…): each with its own price; how much of each ingredient a size uses is set on the recipe screen (Recipe & stock).
// With sizes, the item's own price is the first size's price, so the price box is locked while there are sizes.
function sizeEditor(root, it) {
  const slot = $('#sizes-slot', root),
    priceBox = $('[name=price]', root);
  const packs = barcodeSalesOn() && (!it || (it.barcode && it.inventory_mode === 'simple'));
  let rows = (it?.sizes || []).map((z) => ({ ...z }));
  const fromDom = () =>
    $$('.sz-row', slot).forEach((r, n) =>
      Object.assign(rows[n], {
        name: $('[data-f=name]', r).value,
        price: $('[data-f=price]', r).value,
        ...(packs ? { factor: Number($('[data-f=pieces]', r).value) } : {}),
      })
    ); // rows keep their amounts (recipe)
  const read = () => {
    fromDom();
    return rows.map((z) => ({ ...z, name: String(z.name).trim() })).filter((z) => z.name);
  };
  const lock = () => {
    const on = rows.length > 0;
    priceBox.disabled = on;
    $('#staff-slot', root).hidden = on;
    priceBox.title = on ? tr('Set by the sizes below (the first size’s price)') : '';
    if (on && rows[0].price !== '' && rows[0].price != null) priceBox.value = rows[0].price;
  };
  const draw = () => {
    slot.innerHTML = ui`<div class="field"><label>Sizes (optional)</label>
      ${
        rows.length
          ? ui`<p class="muted" style="margin:0 0 6px;font-size:13px">The first size is picked by default at the till. How much of each ingredient a size uses is set in <b>Recipe & stock</b>.</p>
      <table><thead><tr><th>Size</th><th>Price</th>${packs ? `<th>${tr('Pieces per pack')}</th>` : ''}<th></th></tr></thead><tbody>${rows
        .map(
          (
            z,
            n
          ) => `<tr class="sz-row"><td><input data-f="name" maxlength="30" value="${esc(z.name || '')}" placeholder="${esc(tr(['Small', 'Medium', 'Large'][n] || 'Size'))}"></td>
        <td><input data-f="price" type="number" step="${moneyStep()}" min="0" value="${esc(z.price ?? '')}"></td>
         ${packs ? `<td><input data-f="pieces" type="number" min="1" max="10000" step="1" value="${esc(z.factor ?? 1)}"></td>` : ''}
        <td><button class="btn small" type="button" data-sz-del="${n}" title="${esc(tr('Remove'))}">✕</button></td></tr>`
        )
        .join('')}</tbody></table>`
          : ui(
              '<p class="muted" style="margin:0 0 6px;font-size:13px">Sell it in Small / Medium / Large, each with its own price.</p>'
            )
      }
      <button class="btn small" type="button" id="sz-add">+ Add size</button>
      ${packs && !rows.length ? ui('<button class="btn small" type="button" id="sz-packs">Piece + carton</button>') : ''}</div>`;
    lock();
  };
  slot.addEventListener('input', () => {
    fromDom();
    lock();
  });
  slot.addEventListener('click', (e) => {
    const del = e.target.closest('[data-sz-del]');
    if (del) {
      fromDom();
      rows.splice(Number(del.dataset.szDel), 1);
      draw();
      return;
    }
    if (e.target.closest('#sz-packs')) {
      rows = [
        { name: tr('Piece'), price: priceBox.value, factor: 1 },
        { name: tr('Carton'), price: '', factor: 24 },
      ];
      draw();
      $$('.sz-row [data-f=price]', slot)[1].focus();
      return;
    }
    if (e.target.closest('#sz-add')) {
      fromDom();
      if (!rows.length) rows.push({ name: '', price: priceBox.value }); // two rows to start: the first at today's price
      rows.push({ name: '', price: '' });
      draw();
      $$('.sz-row [data-f=name]', slot)
        .find((x) => !x.value)
        ?.focus();
    }
  });
  draw();
  return { read };
}
// Menu → Scan to add also lets the manager reuse an existing barcode.
function scanToAdd() {
  const m = modal({
    title: tr('🛒 Scan to add'),
    body: ui`<p class="muted" style="margin:0 0 10px">Scan the packet’s barcode now (or type it and press Enter).</p><input id="sc-code" maxlength="40" dir="ltr" autocomplete="off" style="font-size:20px;letter-spacing:2px">`,
  });
  const box = $('#sc-code', m.el);
  box.focus();
  box.onkeydown = (e) => {
    if (e.key !== 'Enter' || !box.value.trim()) return;
    e.preventDefault();
    const code = box.value.trim(),
      matches = barcodeMatches(views.menu.data.items, code);
    m.close();
    const create = () =>
      barcodeItemModal(code, async () => {
        await views.menu.refresh();
        scanToAdd();
      });
    if (matches.length) chooseBarcodeItem(code, matches, (it) => itemModal(it), create);
    else create();
  };
}
async function itemModal(it, catId = null) {
  // catId: a new item starts in the category being looked at
  const { categories } = views.menu.data;
  // add-ons of a product made from ingredients are set next to its recipe (Recipe & stock…); a new item gets there right after saving
  const addonsHere = it && it.inventory_mode !== 'recipe';
  if (addonsHere) await loadIngs().catch(() => {});
  const m = modal({
    wide: true,
    title: it ? tr('Edit item') : tr('New item'),
    body: ui`
    <div class="grid3">${fieldHTML(barcodeSalesOn() ? tr('Name (optional with barcode)') : tr('Name'), 'name', it?.name)}${fieldHTML(tr('Customer price'), 'price', it?.price ?? '', 'type="number" step="0.01" min="0"')}<div id="staff-slot" title="${esc(tr('Used when the cashier presses 👤 Staff sale. Same barcode, same stock.'))}">${fieldHTML(tr('👤 Staff price (optional)'), 'staff_price', it?.staff_price ?? '', `type="number" step="${moneyStep()}" min="0" placeholder="${esc(tr('Same as customers'))}"`)}</div>${
      planOk('pro')
        ? activePlatforms()
            .map((p) =>
              fieldHTML(
                ui`${esc(p.name)} price (optional)`,
                'delivery-price-' + p.id,
                it?.delivery_prices?.[p.id] ?? '',
                `type="number" step="${moneyStep()}" min="0" placeholder="${esc(tr('Same as in-store'))}"`
              )
            )
            .join('')
        : ''
    }</div>
    <div class="grid2"><div class="field"><label>Category</label><select name="cat"><option value="">—</option>${categories.map((c) => `<option value="${c.id}" ${c.id === (it ? it.category_id : catId) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      ${fieldHTML(tr('Description (optional)'), 'desc', it?.description)}</div>
    ${itemPhotoField()}
    ${barcodeSalesOn() || it?.barcode ? ui`<div class="field" style="max-width:360px"><label>🛒 Barcode <small class="muted">(scan it into this box, or type it)</small></label><input name="barcode" maxlength="40" dir="ltr" autocomplete="off" value="${esc(it?.barcode || '')}"><div id="code-taken" hidden></div><div id="more-slot"></div></div>` : ''}
    ${state.settings.weight_sales === '1' || it?.by_weight ? ui`<label class="check" style="margin:0 0 12px"><input type="checkbox" name="by_weight" ${it?.by_weight ? 'checked' : ''}> <span>⚖️ Sold by weight — the price is for 1 kg; the cashier types the grams</span></label>` : ''}
    <div id="sizes-slot"></div>
    <div id="addons-slot"></div>
    ${!addonsHere ? ui`<p class="muted" style="margin:0 0 12px">➕ <b>Add-ons</b> (Extra shot, Oat milk…) are set with the ingredients they use in <b>${it ? tr('Recipe & stock') : tr('the recipe screen that opens after you save')}</b>.${it?.options.length ? ui` Now: ${esc(it.options.map((o) => o.name).join(', '))}` : ''}</p>` : ''}
    <div class="existing row spread"><span>📦 <b>Stock:</b> ${it ? { recipe: tr('made from ingredients'), simple: tr('bought ready to sell'), none: tr('not set up yet') }[it.inventory_mode] : tr('you’ll choose right after you save (made from ingredients, or bought ready to sell)')}</span>${it ? ui('<button class="btn small" id="recipe">Recipe & stock…</button>') : ''}</div>
    <label class="check" style="margin-top:12px"><input type="checkbox" name="active" ${it?.active !== 0 ? 'checked' : ''}> Show on menu</label>`,
    footer: ui`${it ? ui('<button class="btn danger" id="del">Delete</button><button class="btn" id="dup" title="A copy with the same price, choices and recipe — e.g. Chicken burger → Spicy chicken burger">📋 Duplicate</button><span class="grow"></span>') : ''}<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>`,
  });
  if (it && cafeUI.on('packaging_on')) {
    $('#recipe', m.el).insertAdjacentHTML(
      'beforebegin',
      `<button class="btn small" id="mn-pack">${cafeUI.packaging()}</button>`
    );
    $('#mn-pack', m.el).onclick = safe(() => cafeUI.packing(it));
  }
  const photo = itemPhotoEditor(m.el, $('#save', m.el), it);
  const addons = addonsHere ? addonEditor(m.el, it) : null;
  if (addons) {
    $('#addons-slot', m.el).innerHTML = addons.html;
    addons.draw();
  }
  const sizes = sizeEditor(m.el, it);
  const barcodeBox = $('[name=barcode]', m.el);
  const more =
    barcodeBox && it?.more_barcodes?.length ? oldBarcodes($('#more-slot', m.el), it.more_barcodes) : null;
  const others = views.menu.data.items.filter((i) => i.id !== it?.id),
    taken = () => (barcodeBox ? barcodeMatches(others, barcodeBox.value) : []);
  const warnTaken = () =>
    barcodeTaken($('#code-taken', m.el), barcodeBox.value, others, (other) => {
      m.close();
      itemModal(other);
    });
  if (barcodeBox) {
    barcodeBox.addEventListener('input', warnTaken);
    warnTaken();
  }
  const packet = () => !it && barcodeSalesOn() && !!barcodeBox?.value.trim();
  if (!it && barcodeBox) {
    barcodeBox.parentElement.insertAdjacentHTML(
      'afterend',
      '<div id="packet-fields" hidden>' + packetFields() + '</div>'
    );
    barcodeBox.parentElement.oninput = () => {
      $('#packet-fields', m.el).hidden = !packet();
    };
  }
  const weightBox = m.el.querySelector('[name=by_weight]'),
    byWeight = () => !!weightBox?.checked;
  const showWeight = () => {
    // ⚖️ an item sold by weight has one price, for 1 kg, and no sizes
    $('#sizes-slot', m.el).hidden = byWeight();
    if ($('#packet-fields', m.el)) {
      $('#bq', m.el).step = byWeight() ? '0.001' : '1';
      $('#bq', m.el).inputMode = byWeight() ? 'decimal' : 'numeric';
      $('label[for=bq]', m.el).textContent = byWeight() ? tr('Opening stock (kg)') : tr('Opening stock');
      $('label[for=bk]', m.el).textContent = byWeight() ? tr('Cost per kg') : tr('Unit cost');
    }
    const lab = m.el.querySelector('[name=price]')?.closest('.field')?.querySelector('label');
    if (lab) lab.textContent = byWeight() ? tr('Price for 1 kg') : tr('Customer price');
  };
  if (weightBox) {
    weightBox.onchange = showWeight;
    showWeight();
  }
  $('#save', m.el).onclick = safe(async () => {
    const options = addons ? addons.read() : undefined; // undefined = leave the add-ons as they are
    const body = {
      name: val(m.el, 'name'),
      price: val(m.el, 'price'),
      sizes: byWeight() ? [] : sizes.read(),
      ...(weightBox ? { by_weight: byWeight() } : {}),
      category_id: val(m.el, 'cat') || null,
      description: val(m.el, 'desc'),
      ...(m.el.querySelector('[name=barcode]')
        ? { barcode: val(m.el, 'barcode'), ...(more ? { more_barcodes: more() } : {}) }
        : {}),
      options,
      staff_price: val(m.el, 'staff_price'),
      active: checked(m.el, 'active'),
      delivery_prices: Object.fromEntries(
        $$('[name^="delivery-price-"]', m.el).map((input) => [input.name.slice(15), input.value])
      ),
    };
    body.photo = photo();
    if (packet()) {
      if (!$$('#packet-fields input', m.el).every((input) => input.reportValidity())) return;
      Object.assign(body, packetValues(m.el));
    }
    if (
      taken().length &&
      (!it || barcodeBox.value.trim().toLowerCase() !== (it.barcode || '').toLowerCase()) &&
      !(await addAnyway(taken()))
    )
      return;
    const r = await api(it ? '/api/items/' + it.id : '/api/items', it ? 'PUT' : 'POST', body);
    state.menu = null;
    m.close();
    toast(tr('Saved'));
    await views.menu.refresh();
    const saved = it && views.menu.data.items.find((i) => i.id === it.id);
    if (saved?.barcode_untracked && planOk('pro')) {
      // a barcode on an item whose stock is not set up: the till cannot sell it until it is, so set it up now
      toast(tr('Set up this item’s stock so its barcode can be sold'), 'err', 6000);
      return recipeModal(saved, saved.inventory_mode === 'none' ? 'simple' : undefined);
    }
    if (!it && !packet()) {
      // a brand-new item: go straight to its recipe so stock tracking is set up right away
      const created = views.menu.data.items.find((i) => i.id === r.id);
      if (created && planOk('pro')) recipeModal(created, ''); // nothing pre-chosen: ingredients, ready-made, or don't track (stock is in Pro)
    }
  });
  if (it) {
    $('#recipe', m.el).onclick = () => {
      if (!planOk('pro'))
        return toast(tr('Recipes and stock are in the Pro bundle — ask crft to upgrade'), 'err');
      m.close();
      recipeModal(it);
    }; // the single recipe editor lives in Inventory → Recipes
    $('#del', m.el).onclick = safe(async () => {
      if (!(await confirmDelete(it.name))) return;
      await api('/api/items/' + it.id, 'DELETE');
      state.menu = null;
      m.close();
      views.menu.refresh();
    });
    $('#dup', m.el).onclick = safe(async () => {
      const r = await api(`/api/items/${it.id}/duplicate`, 'POST', {});
      state.menu = null;
      m.close();
      await views.menu.refresh();
      toast(ui`${r.name} made — hidden from the menu until you show it`);
      const copy = views.menu.data.items.find((i) => i.id === r.id);
      if (copy) itemModal(copy); // straight on to rename it and change what differs
    });
  }
}
