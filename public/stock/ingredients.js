'use strict';

// Ingredient editing, prepared products and batch production.
/* ------------------------------ new / edit item ------------------------------ */
function ingModal(g, opts = {}) {
  // opts: { name, unit, single, onSaved(id) } — lets the Recipes window create an item and get it back
  const isNew = !g;
  let unit = g?.unit || opts.unit || 'g';
  const locked = !!g && !!g.has_history; // the measuring unit can't change once stock has moved
  let priceDirty = false;
  const DEF_PU = { g: tr('Bag'), ml: tr('Carton'), pcs: tr('Piece') };
  const m = modal({
    wide: true,
    title: isNew ? tr('New inventory item') : tr('Edit — ') + g.name,
    body: ui`
    <div class="field"><label>What is it called?</label><input name="name" placeholder="e.g. Coffee beans" value="${esc(g?.name || opts.name || '')}"></div>
    ${catSelect(g?.category_id ?? '')}
    <div class="field"><label>How do you measure it?</label><div class="chips" id="kinds">${UNIT_KINDS.map(([u, ic, t, s]) => `<div class="chip ${u === unit ? 'on' : ''}" data-u="${u}" style="${locked && u !== unit ? 'opacity:.4;pointer-events:none' : ''}"><b>${ic} ${tr(t)}</b><br><small class="muted">${tr(s)}</small></div>`).join('')}</div>
      ${locked ? ui('<small class="muted">Can’t be changed — this item already has stock history.</small>') : ''}</div>
    <div class="grid2">${isNew ? ui('<div class="field"><label>How much do you have right now?</label><div data-slot="stock"></div></div>') : ''}
      <div class="field"><label>Warn me when it drops below</label><div data-slot="min"></div></div></div>
    <div class="existing"><div class="field" style="margin-bottom:0"><label id="pricelbl"></label><div class="row"><input name="price" type="number" step="any" min="0" inputmode="decimal" class="grow" placeholder="what you pay the supplier"><span class="muted">${currency()}</span></div>
        <small class="muted" style="display:block;margin-top:4px">Not sure? Check the supplier’s invoice, or divide what you paid by how many you got. crft Play needs this to work out what each drink costs you and your profit. It updates by itself (average) every time you receive a delivery.</small>
        ${isNew ? ui('<label class="check" style="margin:10px 0 0"><input type="checkbox" name="unpaid"> I haven’t paid for it yet <span class="muted">(add it to Bills to pay)</span></label><div id="unpaid-box" class="field hidden" style="margin:8px 0 0"><input name="supplier" list="sups-i" placeholder="Which supplier do you owe?" autocomplete="off"><datalist id="sups-i"></datalist><small class="muted">The stock goes in now; the amount waits under Inventory → Bills to pay until you pay it.</small></div>') : ''}</div></div>
    <div class="field" style="margin-top:12px"><label>Usable after trimming / cooking</label><div class="row" style="max-width:220px"><input name="yield" type="number" min="1" max="100" step="any" inputmode="decimal" class="grow" value="${g?.yield_pct ?? 100}"><span class="muted">%</span></div>
      <small class="muted">1 kg of meat that loses 200 g when it is trimmed = 80%. Recipes then say how much ends up on the plate, and crft Play takes the extra off stock and counts it in the cost. Leave 100 if nothing is lost.</small></div>
    ${state.settings.stock_tracking === 'key' ? ui`<label class="check" style="margin-top:4px"><input type="checkbox" name="key" ${!g || g.key_item ? 'checked' : ''}> ⭐ Track and count this item <span class="muted">(you track only the important items)</span></label>` : ''}
    ${g ? ui`<label class="check" style="margin-top:12px"><input type="checkbox" name="active" ${g.active ? 'checked' : ''}> Active <span class="muted">(untick to hide it — its history is kept)</span></label>` : ''}`,
    footer: ui`${g ? ui('<button class="btn danger" id="del">Delete</button><button class="btn" id="prep">Made in-house…</button>') : ''}<span class="grow"></span><button class="btn" data-close>Cancel</button><button class="btn primary" id="save">${isNew ? tr('Add item') : tr('Save')}</button>`,
  });
  const el = m.el;
  bindCat(el);
  const factor = () => (bigUnit(unit) || [0, 1])[1]; // price is asked for 1 kg / 1 L / 1 piece
  const perName = () => tr((bigUnit(unit) || [unit === 'pcs' ? 'piece' : unit])[0]);
  let built = false;
  const label = () => {
    $('#pricelbl', el).textContent = ui`What does 1 ${perName()} cost you?`;
  };
  const slots = () => {
    // (re)build the quantity boxes for the current unit, keeping anything already typed
    const old = {};
    if (built)
      $$('[data-slot]', el).forEach((s) => {
        old[s.dataset.slot] = s.querySelector('input').value;
      });
    const init = { stock: 0, min: g?.min_stock ?? 0 };
    $$('[data-slot]', el).forEach((s) => {
      const n = s.dataset.slot;
      s.innerHTML = qtyHTML(n, unit, built ? '' : init[n]);
      if (built) s.querySelector('input').value = old[n] ?? '';
    });
    if (isNew) {
      const bg = bigUnit(unit);
      if (bg)
        ['stock', 'min'].forEach((n) => {
          const s = el.querySelector(`[name=${n}_u]`);
          if (s) s.value = String(bg[1]);
        });
    }
    built = true;
    label();
  };
  slots();
  if (g) {
    const p = g.cost * factor();
    el.querySelector('[name=price]').value = p ? roundMoney(p) : '';
  }
  if (isNew) {
    // the unpaid box: show the supplier field, and suggest suppliers used before
    el.addEventListener('change', (e) => {
      if (e.target.name === 'unpaid') {
        $('#unpaid-box', el).classList.toggle('hidden', !e.target.checked);
        if (e.target.checked) el.querySelector('[name=supplier]').focus();
      }
    });
    api('/api/purchases?from=9999-12-31&to=9999-12-31')
      .then((r) => {
        const dl = $('#sups-i', el);
        if (dl) dl.innerHTML = r.suppliers.map((s) => `<option value="${esc(s)}">`).join('');
      })
      .catch(() => {});
  }
  $('#kinds', el).onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c || locked) return;
    unit = c.dataset.u;
    $$('#kinds .chip', el).forEach((x) => x.classList.toggle('on', x === c));
    slots();
  };
  el.addEventListener('input', (e) => {
    if (e.target.name === 'price') priceDirty = true;
  });
  $('#save', el).onclick = safe(async () => {
    const name = val(el, 'name').trim();
    if (!name) throw new Error(tr('Give the item a name'));
    let cost = g ? g.cost : 0;
    if (isNew || priceDirty) {
      const price = Number(val(el, 'price')) || 0;
      if (!(price > 0)) throw new Error(ui`Enter what 1 ${perName()} costs you`);
      cost = price / factor();
    }
    const unpaid = isNew && checked(el, 'unpaid'),
      startStock = isNew ? readQty(el, 'stock') : 0,
      supplier = isNew ? val(el, 'supplier').trim() : '';
    if (unpaid && !(startStock > 0))
      throw new Error(tr('Say how much you received (it can’t be on account with 0 in stock)'));
    if (unpaid && !supplier) throw new Error(tr('Say which supplier you owe'));
    const b = {
      name,
      unit,
      category_id: catValue(el),
      min_stock: readQty(el, 'min'),
      cost,
      purchase_unit: g?.purchase_unit || DEF_PU[unit] || tr('Pack'),
      purchase_size: g?.purchase_size || factor(),
      stock: isNew && !unpaid ? startStock : isNew ? 0 : undefined,
    };
    if (g) b.active = checked(el, 'active');
    const yp = Number(val(el, 'yield'));
    if (!(yp >= 1 && yp <= 100)) throw new Error(tr('Usable after trimming is a % from 1 to 100'));
    b.yield_pct = yp;
    if (el.querySelector('[name=key]')) b.key_item = checked(el, 'key');
    const saved = await api(g ? '/api/ingredients/' + g.id : '/api/ingredients', g ? 'PUT' : 'POST', b);
    if (unpaid) {
      // the stock it starts with was received but not paid for: record it as a delivery on account, so it waits in Bills to pay
      const size = b.purchase_size;
      await api('/api/purchases', 'POST', {
        on_account: true,
        supplier,
        lines: [
          {
            ingredient_id: saved.id,
            purchase_unit: b.purchase_unit,
            purchase_qty: startStock / size,
            size,
            total_cost: roundMoney(cost * startStock),
          },
        ],
      });
    }
    state.menu = null;
    m.close();
    toast(
      unpaid
        ? name + tr(' added — the bill is under Bills to pay')
        : isNew
          ? name + tr(' added')
          : tr('Saved')
    );
    afterChange();
    if (opts.onSaved) await opts.onSaved(saved.id);
  });
  if (g) {
    $('#del', el).onclick = safe(async () => {
      if (!(await confirmDelete(g.name))) return;
      await api('/api/ingredients/' + g.id, 'DELETE');
      state.menu = null;
      m.close();
      afterChange();
    });
    $('#prep', el).onclick = () => {
      m.close();
      batchSetupModal(g);
    };
  }
}

/* a ready-made product's stock (a can of Pepsi): only its cost and warning level can be edited here — its name follows the menu item */
function readyModal(g) {
  const m = modal({
    title: tr('Edit — ') + g.name,
    body: ui`<p class="muted" style="margin-top:0">This is the stock of a ready-made product. Its name follows the menu item (change it in <b>Menu</b>). To add stock use <b>Receive delivery</b>; to correct the amount use <b>Fix the amount</b>.</p>
    ${catSelect(g.category_id ?? '')}
    <div class="grid2"><div class="field"><label>What does one cost you?</label><div class="row"><input name="cost" type="number" min="0" step="any" inputmode="decimal" class="grow" value="${g.cost}"><span class="muted">${currency()}</span></div></div>
      <div class="field"><label>Warn me when fewer than</label><input name="min" type="number" min="0" step="1" value="${g.min_stock}"></div></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>'
    ),
  });
  bindCat(m.el);
  $('#save', m.el).onclick = safe(async () => {
    await api('/api/ingredients/' + g.id, 'PUT', {
      category_id: catValue(m.el),
      name: g.name,
      unit: g.unit,
      min_stock: Number(val(m.el, 'min')) || 0,
      cost: Number(val(m.el, 'cost')) || 0,
      purchase_unit: g.purchase_unit,
      purchase_size: g.purchase_size,
      active: true,
    });
    state.menu = null;
    m.close();
    toast(tr('Saved'));
    afterChange();
  });
}

/* made-in-house items (sub-recipes): e.g. Caramel Syrup from sugar + water */
function batchSetupModal(g) {
  const others = activeIngs().filter((x) => x.id !== g.id && !x.product_id); // ready-made products are never ingredients
  let comps = g.components.length
    ? g.components.map((c) => ({ ingredient_id: c.component_id, qty: c.qty }))
    : [{ ingredient_id: '', qty: '' }];
  const m = modal({
    wide: true,
    title: ui`Made in-house — ${g.name}`,
    body: ui`<p class="muted" style="margin-top:0">For things you prepare yourself (e.g. Caramel Syrup from sugar + water). Each time you make a batch the ingredients are used up and ${esc(g.name)} is added to stock. Products can then use ${esc(g.name)} like any other ingredient.</p>
    <label class="check"><input type="checkbox" name="en" ${g.is_prepared ? 'checked' : ''}> ${esc(g.name)} is made in-house</label><div id="bx" style="margin-top:12px"></div>
    <label class="check" id="od-row" style="margin-top:10px"><input type="checkbox" name="od" ${g.on_demand ? 'checked' : ''}> <span><b>Made when it is sold</b> <span class="muted">— you don’t record batches: each sale takes its ingredients off stock straight away (for a sauce or dough made fresh all day)</span></span></label>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>'
    ),
  });
  const draw = () => {
    $('#bx', m.el).classList.toggle('hidden', !checked(m.el, 'en'));
    $('#od-row', m.el).classList.toggle('hidden', !checked(m.el, 'en'));
    $('#bx', m.el).innerHTML =
      ui`<div class="field"><label>One batch makes how much ${esc(g.name)}?</label>${qtyHTML('yield', g.unit, g.batch_yield || '')}</div>
      <label>What goes into ONE batch?</label>${comps.map((c, i) => ui`<div class="row" style="margin-bottom:6px"><select class="grow" data-i="${i}" data-f="ing">${ingOptions(others, c.ingredient_id)}</select><input data-i="${i}" data-f="qty" type="number" step="any" min="0" style="width:110px" value="${c.qty}" placeholder="amount"><span class="muted" style="width:40px">${esc(invById(c.ingredient_id)?.unit || '')}</span><button class="btn small" data-rm="${i}">×</button></div>`).join('')}
      <button class="btn small" id="bx-add">＋ Ingredient</button>`;
  };
  m.el.addEventListener('change', (e) => {
    if (e.target.name === 'en') return draw();
    const i = e.target.dataset.i;
    if (i === undefined) return;
    comps[i][e.target.dataset.f === 'ing' ? 'ingredient_id' : 'qty'] = e.target.value;
    if (e.target.dataset.f === 'ing') draw();
  });
  m.el.addEventListener('input', (e) => {
    const i = e.target.dataset.i;
    if (i !== undefined && e.target.dataset.f === 'qty') comps[i].qty = e.target.value;
  });
  m.el.addEventListener('click', (e) => {
    if (e.target.id === 'bx-add') {
      comps.push({ ingredient_id: '', qty: '' });
      draw();
    }
    const r = e.target.closest('[data-rm]');
    if (r) {
      comps.splice(+r.dataset.rm, 1);
      if (!comps.length) comps.push({ ingredient_id: '', qty: '' });
      draw();
    }
  });
  draw();
  $('#save', m.el).onclick = safe(async () => {
    const en = checked(m.el, 'en');
    await api(`/api/ingredients/${g.id}/batch`, 'PUT', {
      enabled: en,
      yield: en ? readQty(m.el, 'yield') : 0,
      on_demand: en && checked(m.el, 'od'),
      components: en ? comps.filter((c) => c.ingredient_id && Number(c.qty) > 0) : [],
    });
    m.close();
    toast(tr('Saved'));
    afterChange();
  });
}
function makeBatchModal(g) {
  const m = modal({
    title: ui`Make a batch — ${g.name}`,
    body: ui`<div class="field"><label>How many batches did you make?</label><input name="n" type="number" step="any" min="0" value="1"></div><div id="prev" class="existing"></div>${fieldHTML(tr('Note (optional)'), 'note')}`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="go">Record batch</button>'
    ),
  });
  const upd = () => {
    const n = Number(val(m.el, 'n')) || 0;
    $('#prev', m.el).innerHTML =
      ui`<b>Uses:</b> ${g.components.map((c) => `${fmtQty(c.qty * n, c.unit)} ${esc(c.name)}`).join(' · ')}<br><b>Makes:</b> ${fmtQty(g.batch_yield * n, g.unit)} of ${esc(g.name)}`;
  };
  m.el.addEventListener('input', upd);
  upd();
  $('#go', m.el).onclick = safe(async () => {
    const r = await api(`/api/ingredients/${g.id}/produce`, 'POST', {
      batches: val(m.el, 'n'),
      note: val(m.el, 'note'),
    });
    m.close();
    toast(tr('Batch recorded'));
    if (r.warnings?.length) toast('⚠ ' + r.warnings.join('; '), 'err');
    afterChange();
  });
}
