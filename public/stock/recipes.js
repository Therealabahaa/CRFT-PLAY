'use strict';

// Product recipe list, add-on editor and ingredient quantities.
TAB_RENDER.recipes = async (el) => {
  const { items, categories } = await api('/api/menu?all=1');
  state.menu = null;
  const t = loungeUI.t,
    view = (inv.recipes ||= { sort: 'menu', show: 'all' });
  // what each product costs and leaves, worked out once
  for (const i of items) {
    i.tracked = i.inventory_mode !== 'none';
    i.costs = i.tracked
      ? costOfLines(i.recipe.map((r) => ({ ingredient_id: r.ingredient_id, qty: r.qty })))
      : null;
    i.share = i.tracked && i.price > 0 ? i.costs / i.price : null;
    // a recipe with nothing in it, or that costs nothing, says nothing about the profit
    i.missing = !i.tracked || !(i.costs > 0);
  }
  const SHOW = [
    ['all', t('All', 'الكل'), () => true],
    ['missing', t('Not set up or no cost', 'من غير وصفة أو تكلفة'), (i) => i.missing],
    ['dear', t('Cost over 40%', 'تكلفته فوق 40%'), (i) => i.share > 0.4],
  ];
  const SORT = [
    ['menu', t('Menu order', 'ترتيب المنيو'), () => 0],
    ['share', t('Highest cost % first', 'الأعلى تكلفة الأول'), (a, b) => (b.share ?? -1) - (a.share ?? -1)],
    [
      'profit',
      t('Lowest profit first', 'الأقل ربح الأول'),
      (a, b) => (a.missing ? 1e12 : a.price - a.costs) - (b.missing ? 1e12 : b.price - b.costs),
    ],
  ];
  el.innerHTML = ui`<div class="card"><h3>What does each product use?</h3><p class="rp-about">Click a product to set its recipe. After that, every sale takes those amounts out of stock automatically — and you see what each product costs you.</p>
    <div class="row wrap stk-tools"><input id="rc-q" type="search" placeholder="🔍 Search products…"><div class="seg" id="rc-show" role="group">${SHOW.map(([k, name, is]) => `<button type="button" data-k="${k}">${name} ${items.filter(is).length}</button>`).join('')}</div><select id="rc-sort" aria-label="${t('Sort', 'الترتيب')}">${SORT.map(([k, name]) => `<option value="${k}" ${k === view.sort ? 'selected' : ''}>${name}</option>`).join('')}</select></div>
    <div class="tbl-wrap"><table class="tbl-cards stk-press stk-recipes"><thead><tr><th>Product</th><th>Stock tracking</th><th>Uses</th><th class="right">Costs you</th><th class="right">Price</th><th class="right">You make</th><th class="right">Cost %</th></tr></thead><tbody id="rc-rows"></tbody></table></div>
    <p class="muted" style="font-size:13px;margin:12px 0 0">“Costs you” uses what you paid for each ingredient. Changing a recipe only affects future sales — past sales keep what was already recorded.</p></div>`;
  const draw = () => {
    const q = $('#rc-q', el).value.trim().toLowerCase();
    for (const b of $$('#rc-show button', el)) {
      b.classList.toggle('on', b.dataset.k === view.show);
      b.setAttribute('aria-pressed', String(b.dataset.k === view.show));
    }
    const list = items
      .filter((i) => !q || i.name.toLowerCase().includes(q))
      .filter(SHOW.find(([k]) => k === view.show)[2])
      .sort(SORT.find(([k]) => k === view.sort)[2]);
    $('#rc-rows', el).innerHTML =
      list
        .map((i) => {
          const { tracked, costs: cost } = i;
          return `<tr data-id="${i.id}" style="cursor:pointer"><td><b>${esc(i.name)}</b><br><small class="muted">${esc(categories.find((c) => c.id === i.category_id)?.name || '')}</small></td>
        <td>${i.inventory_mode === 'recipe' ? pill('new', tr('Ingredients')) : i.inventory_mode === 'simple' ? pill('preparing', tr('Ready-made')) : pill('unpaid', tr('Not set up'))}</td>
        <td class="wide"><small>${i.inventory_mode === 'simple' ? ui`Own stock: ${fmtQty(invById(i.recipe[0]?.ingredient_id)?.stock ?? 0, 'pcs')}` : tracked ? i.recipe.map((r) => `<bdi>${esc(r.name)}</bdi> <bdi>${fmtQty(r.qty, r.unit)}</bdi>`).join(' · ') || ui('<span class="muted">nothing yet</span>') : '<span class="muted">—</span>'}</small></td>
        <td class="right">${tracked ? moneyN(cost) : '—'}</td><td class="right">${moneyN(i.price)}</td>
        <td class="right" style="color:${tracked && i.price - cost < 0 ? 'var(--bad)' : ''}">${tracked ? moneyN(i.price - cost) : '—'}</td><td class="right">${tracked && i.price > 0 ? `${i.share > 0.4 ? '<b class="rp-warn">⚠ ' : ''}${Math.round((cost / i.price) * 100)}%${i.share > 0.4 ? '</b>' : ''}` : '—'}</td></tr>`;
        })
        .join('') ||
      (items.length
        ? `<tr><td colspan="7" class="empty">${tr('Nothing matches')}</td></tr>`
        : ui('<tr><td colspan="7" class="empty">No products yet — add them in Menu</td></tr>'));
    StockPages.label(el);
  };
  $('#rc-show', el).onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    view.show = b.dataset.k;
    draw();
  };
  $('#rc-sort', el).onchange = (e) => {
    view.sort = e.target.value;
    draw();
  };
  $('#rc-q', el).oninput = draw;
  draw();
  $('#rc-rows', el).onclick = (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) recipeModal(items.find((i) => i.id == tr.dataset.id));
  };
};
// add-ons (extra syrup, oat milk): search and pick an ingredient, say how much one add-on uses and what it costs the customer. Picking fills the name
// the cashier sees ("Extra RedBull"), which can be changed; that amount is taken off stock every time it is sold. Old add-ons with no ingredient keep their name.
// Put `html` in the form, call draw() once it is on screen, and read() when saving (it checks the amounts).
// One choice for the whole item: the add-ons are optional extras (''), or the customer must choose EXACTLY ONE of them ('one') — like the flavour of a
// Mojito (Mango / Strawberry, often +0), so one menu item covers every flavour — or must choose ONE OR MORE ('many'), for a drink that can be a mix.
// (Saved as pick: true on each add-on, plus multi: true for 'many'.) Each row shows what one add-on costs you.
function addonEditor(root, item, onChange) {
  // onChange: called whenever the add-ons change (the recipe window redraws its profit table)
  // extras (Extra shot…) are their own menu items now, so a drink's add-ons are a choice: exactly one, or one or more. A drink that still has optional
  // extras from before ('') keeps them, and only it is shown that third option, until they are moved to the menu.
  const opts0 = item?.options || [],
    legacy = opts0.length > 0 && !opts0.some((o) => o.pick);
  let choose = opts0.some((o) => o.multi) ? 'many' : opts0.some((o) => o.pick) ? 'one' : legacy ? '' : 'one';
  let mustPick = !!choose;
  const autoName = (g, pick = mustPick) => (pick ? g.name : tr('Extra ') + g.name); // a flavour is just "Mango"; an extra is "Extra RedBull"
  const noExtra = (n) => String(n || '').replace(/^\s*extra\s+/i, ''); // a choice is never "Extra …", however the name was typed
  const list = (item?.options || []).map((o) => {
    const g = invById(o.ingredient_id); // an extra named just "RedBull" (made by the earlier version of this form) becomes "Extra RedBull"
    return {
      name: mustPick ? noExtra(o.name) : g && o.name === g.name ? autoName(g) : o.name,
      price: o.price,
      ingredient_id: o.ingredient_id || '',
      qty: o.qty ?? '',
    };
  });
  const usable = () => activeIngs().filter((g) => !g.product_id);
  const label = (o) => invById(o.ingredient_id)?.name || '';
  const costOf = (o) => {
    const g = invById(o.ingredient_id);
    return g && Number(o.qty) > 0 ? Number(o.qty) * ucost(g) : null;
  };
  const costTxt = (o) => {
    const c = costOf(o);
    return c === null ? '' : ui`costs ${moneyN(c)}`;
  };
  const draw = () => {
    const box = $('#addons', root);
    if (!box) return;
    box.innerHTML = list
      .map(
        (o, i) => ui`<div class="row" style="margin-bottom:6px" data-arow="${i}">
      <div class="combo" style="width:190px"><input data-ai="${i}" data-af="q" autocomplete="off" placeholder="🔍 Search ingredient…" value="${esc(label(o))}" style="width:100%"><div class="combo-list hidden"></div></div>
      <input data-ai="${i}" data-af="name" class="grow" maxlength="40" placeholder="${o.ingredient_id ? '' : tr('Name on the menu')}" title="What the cashier sees" value="${esc(o.name)}">
      ${
        o.ingredient_id
          ? ui`<input data-ai="${i}" data-af="qty" type="number" step="any" min="0" inputmode="decimal" style="width:80px" placeholder="amount" value="${o.qty}"><span class="muted" style="width:34px">${esc(tr(invById(o.ingredient_id)?.unit || ''))}</span>`
          : `<span class="muted" style="width:118px;font-size:12px">${o.name ? tr('uses no stock') : ''}</span>`
      }
      <input data-ai="${i}" data-af="price" type="number" step="${moneyStep()}" min="0" inputmode="decimal" style="width:90px" placeholder="+ Price" title="Extra the customer pays (0 for a flavour that costs the same)" value="${o.price === 0 || o.price === '' ? '' : o.price}">
      <span class="muted nowrap" data-acost="${i}" style="width:100px;text-align:right;font-size:12px" title="What one add-on costs you (its ingredient)">${costTxt(o)}</span>
      <button class="btn small" type="button" data-arm="${i}" title="Remove">×</button></div>`
      )
      .join('');
    onChange?.();
  };
  const listOf = inventoryComboList;
  const openCombo = (inp) => {
    const q = inp.value.trim().toLowerCase(),
      box = listOf(inp),
      r = inp.getBoundingClientRect();
    const hits = usable()
      .filter((g) => !q || g.name.toLowerCase().includes(q))
      .slice(0, 12);
    box.innerHTML = hits.length
      ? hits
          .map(
            (g, k) =>
              ui`<div class="combo-it ${k === 0 ? 'on' : ''}" data-apick="${g.id}"><b>${esc(g.name)}</b> <small class="muted">${fmtQty(g.stock, g.unit)} in stock</small></div>`
          )
          .join('')
      : ui('<div class="combo-it muted">No ingredient matches</div>');
    Object.assign(box.style, {
      position: 'fixed',
      left: r.left + 'px',
      top: r.bottom + 2 + 'px',
      width: Math.max(r.width, 260) + 'px',
    });
    box.classList.remove('hidden');
  };
  const pick = (i, id) => {
    const g = invById(id),
      was = invById(list[i].ingredient_id);
    if (!g) return;
    const typed = list[i].name && !(was && list[i].name === autoName(was)); // a name the user wrote themselves is kept
    list[i] = { ...list[i], ingredient_id: g.id, name: typed ? list[i].name : autoName(g) };
    draw();
    $(`#addons input[data-ai="${i}"][data-af=qty]`, root)?.focus();
  };
  root.addEventListener('focusin', (e) => {
    if (e.target.dataset.af === 'q') {
      e.target.select();
      openCombo(e.target);
    }
  });
  root.addEventListener('input', (e) => {
    const i = e.target.dataset.ai,
      f = e.target.dataset.af;
    if (i === undefined || !f) return;
    if (f === 'q') return openCombo(e.target);
    list[i][f] = e.target.value;
    if (f === 'qty') {
      const c = $(`#addons [data-acost="${i}"]`, root);
      if (c) c.textContent = costTxt(list[i]);
    }
    onChange?.();
  });
  root.addEventListener('keydown', (e) => {
    if (e.target.dataset.af !== 'q') return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const first = listOf(e.target).querySelector('[data-apick]');
      if (first) pick(+e.target.dataset.ai, first.dataset.apick);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      listOf(e.target).classList.add('hidden');
    }
  });
  root.addEventListener('mousedown', (e) => {
    const p = e.target.closest('[data-apick]');
    if (p) {
      e.preventDefault();
      pick(+p.closest('[data-arow]').dataset.arow, p.dataset.apick);
    }
  }); // before the search box loses focus
  root.addEventListener('focusout', (e) => {
    if (e.target.dataset.af !== 'q') return;
    const inp = e.target;
    setTimeout(() => {
      if (!inp.isConnected) return;
      listOf(inp).classList.add('hidden');
      inp.value = label(list[+inp.dataset.ai] || {});
    }, 120); // typed but not picked: show the chosen one again
  });
  root.addEventListener('change', (e) => {
    // the one choice: auto-named "Extra Mango" become the flavours "Mango" (and back)
    if (e.target.name !== 'addon-choose') return;
    const pickNow = !!e.target.value;
    for (const o of list) {
      const g = invById(o.ingredient_id);
      if (pickNow) o.name = noExtra(o.name);
      else if (g && o.name === g.name) o.name = autoName(g, false);
    }
    choose = e.target.value;
    mustPick = pickNow;
    draw();
  });
  root.addEventListener('click', (e) => {
    if (e.target.id === 'addon-add') {
      list.push({ name: '', price: '', ingredient_id: '', qty: '' });
      draw();
      $$('#addons input[data-af=q]', root).pop()?.focus();
    }
    const r = e.target.closest('[data-arm]');
    if (r) {
      list.splice(+r.dataset.arm, 1);
      draw();
    }
  });
  const read = () => {
    const options = list
      .filter((o) => o.ingredient_id || String(o.name).trim())
      .map((o) => ({
        name: (mustPick
          ? noExtra(String(o.name).trim()) || autoName(invById(o.ingredient_id))
          : String(o.name).trim() || autoName(invById(o.ingredient_id))
        ).slice(0, 40),
        price: Math.max(0, Number(o.price) || 0),
        ingredient_id: o.ingredient_id ? Number(o.ingredient_id) : null,
        qty: Number(o.qty) || 0,
        pick: mustPick,
        ...(choose === 'many' ? { multi: true } : {}),
      }));
    const bad = options.find((o) => o.ingredient_id && !(o.qty > 0));
    if (bad) throw new Error(ui`Enter how much ${invById(bad.ingredient_id)?.name || ''} “${bad.name}” uses`);
    const seen = new Set();
    for (const o of options) {
      const k = o.name.toLowerCase();
      if (seen.has(k)) throw new Error(ui`Two add-ons are called “${o.name}” — give each its own name`);
      seen.add(k);
    }
    if (mustPick && options.length === 1)
      throw new Error(
        ui`“Customer must choose ${choose === 'many' ? tr('one or more') : 'one'}” needs at least two add-ons to choose from (e.g. Mango and Strawberry)`
      );
    return options;
  };
  const html = ui`<div class="field" style="margin-top:18px"><label>Choices <span class="muted" style="font-weight:400">(optional — e.g. the sauce or flavour of this drink)</span></label>
    <small class="muted" style="display:block;margin:-2px 0 8px">Search the ingredient → the name the cashier sees → how much one uses → the extra price (0 is fine). Its ingredient comes off stock every time it is chosen. Extras like an extra shot are their own items on the menu.</small>
    <div class="existing" style="margin:0 0 10px">${[
      ...(legacy
        ? [
            [
              '',
              tr('Optional extras (from before)'),
              tr(
                'the customer may add any of them, or none — better: make each extra its own menu item, then choose one of the options below'
              ),
            ],
          ]
        : []),
      [
        'one',
        tr('Customer must choose exactly one'),
        tr('e.g. the sauce of a drink: Mango OR Strawberry — one menu item covers every flavour'),
      ],
      [
        'many',
        tr('Customer must choose one or more'),
        tr('for a drink that can be a mix: Mango, or Mango + Strawberry… — each one chosen comes off stock'),
      ],
    ]
      .map(
        ([v, l, d]) =>
          `<label class="check" style="display:flex;margin:2px 0"><input type="radio" name="addon-choose" value="${v}" ${choose === v ? 'checked' : ''}> <span><b>${l}</b> <span class="muted">— ${d}</span></span></label>`
      )
      .join('')}</div>
    <div id="addons"></div><button class="btn small" id="addon-add" type="button">＋ Add-on</button></div>`;
  return {
    html,
    draw,
    read,
    costs: () => list.map(costOf).filter((c) => c !== null),
    // every add-on with what the customer pays extra and what it costs you — for "If the customer takes an add-on" (profit per add-on)
    rows: () =>
      list
        .filter((o) => o.ingredient_id || String(o.name).trim())
        .map((o) => ({
          name: String(o.name).trim() || label(o),
          price: Number(o.price) || 0,
          cost: costOf(o) ?? 0,
        })),
    choosesOne: () => choose === 'one',
  }; // exactly one: there is no "with all add-ons" price
}

async function recipeModal(item, startMode) {
  // startMode '' = a brand-new product: nothing chosen yet
  await loadIngs(); // always fresh: we must know whether this product already has its own stock
  let mode = startMode === undefined ? item.inventory_mode : startMode;
  if (mode === 'none') mode = ''; // an old item that was never set up: ask where its stock comes from
  const linked = () => inv.ings.find((g) => g.product_id == item.id); // a ready-made product's own stock item
  const isIngredient = (id) => !invById(id)?.product_id;
  const sizes = item.sizes || []; // with sizes, every ingredient has one amount per size (Small 150 ml, Large 250 ml…)
  const sizeAmt = (r, z) =>
    +(z?.recipe?.[r.ingredient_id] != null ? z.recipe[r.ingredient_id] : r.qty * (z?.factor || 1)).toFixed(4); // same rule as sizeQty in server.js
  const blank = () => ({ ingredient_id: '', qty: '', sq: {} });
  let lines = item.recipe
    .filter((r) => isIngredient(r.ingredient_id))
    .map((r) => ({
      ingredient_id: r.ingredient_id,
      qty: sizes.length ? sizeAmt(r, sizes[0]) : r.qty,
      sq: Object.fromEntries(sizes.slice(1).map((z) => [z.name, sizeAmt(r, z)])),
    }));
  if (!lines.length) lines = [blank()];
  const amountsFor = (n) =>
    lines
      .filter((l) => l.ingredient_id)
      .map((l) => ({ ingredient_id: l.ingredient_id, qty: n ? l.sq[sizes[n].name] : l.qty })); // size n's recipe
  const ready = {
    stock: '',
    total: '',
    cost: linked() ? +(linked().cost).toFixed(4) : '',
    min: linked() ? +(linked().min_stock).toFixed(3) : '',
  }; // stock = how many bought, total = what was paid
  const usable = (id) =>
    activeIngs()
      .filter((g) => !g.product_id)
      .concat(invById(id) && !invById(id).active ? [invById(id)] : []); // ready-made items are never ingredients
  const m = modal({
    wide: true,
    title: ui`Stock — ${item.name}`,
    body: ui`
    <div class="field"><label>Where does this product’s stock come from?</label><div class="chips" id="modes">
      <div class="chip" data-m="recipe"><b>Made from ingredients</b><br><small class="muted">a latte, a sandwich</small></div>
      <div class="chip" data-m="simple"><b>Bought ready to sell</b><br><small class="muted">a can of Pepsi, a packaged cookie</small></div></div></div>
    <div id="rbody"></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>'
    ),
  });
  const addons = addonEditor(m.el, item, () => summary());
  const eachCost = () =>
    linked()
      ? Number(ready.cost) || 0
      : Number(ready.stock) > 0
        ? (Number(ready.total) || 0) / Number(ready.stock)
        : 0; // cost of ONE
  const costNow = () => (mode === 'simple' ? eachCost() : costOfLines(lines.filter((l) => l.ingredient_id)));
  const summary = () => {
    const el = $('#rsum', m.el);
    if (!el) return;
    const cost = costNow(),
      missing =
        mode === 'simple'
          ? cost > 0
            ? []
            : [item.name]
          : lines
              .filter((l) => l.ingredient_id && !(ucost(invById(l.ingredient_id)) > 0))
              .map((l) => invById(l.ingredient_id)?.name);
    // what you make when the customer takes an add-on: the extra price they pay − what its ingredient costs you (and, when several can be taken, all of them)
    const ar = mode === 'simple' ? [] : addons.rows();
    const prow = (labelHtml, pays, costs, strong) => {
      const mk = pays - costs;
      return `<tr${strong ? ' style="font-weight:700"' : ''}><td>${labelHtml}</td><td class="right">${moneyN(pays)}</td><td class="right">${moneyN(costs)}</td><td class="right" style="color:${mk < 0 ? 'var(--bad)' : 'var(--ok)'};font-weight:700">${moneyN(mk)}</td><td class="right muted">${pays > 0 ? Math.round((costs / pays) * 100) + '%' : '—'}</td></tr>`;
    };
    const addonTable = ar.length
      ? ui`<div style="margin-top:10px;font-weight:700">If the customer takes an add-on</div>
      <table class="rp-addons" style="font-size:13px;margin-top:4px"><thead><tr><th>Add-on</th><th class="right">Customer pays</th><th class="right">It costs you</th><th class="right">You make</th><th class="right">Cost %</th></tr></thead><tbody>
      ${ar.map((r) => prow(`+ <bdi>${esc(r.name)}</bdi>${r.price ? ` <span class="muted">(+${moneyN(r.price)})</span>` : ''}`, item.price + r.price, cost + r.cost)).join('')}
      ${!addons.choosesOne() && ar.length > 1 ? prow(tr('With all add-ons'), item.price + ar.reduce((a, r) => a + r.price, 0), cost + ar.reduce((a, r) => a + r.cost, 0), true) : ''}</tbody></table>`
      : '';
    const sizeTable =
      mode !== 'simple' && sizes.length
        ? ui`<table style="font-size:13px"><thead><tr><th>Size</th><th class="right">Customer pays</th><th class="right">It costs you</th><th class="right">You make</th><th class="right">Cost %</th></tr></thead><tbody>
      ${sizes.map((z, n) => prow(`<b dir="auto">${esc(z.name)}</b>`, z.price, costOfLines(amountsFor(n)))).join('')}</tbody></table>`
        : '';
    el.innerHTML = sizeTable
      ? ui`${sizeTable}${addonTable}
      ${missing.length ? ui`<div style="color:var(--warn);margin-top:6px">⚠ No price known yet for ${esc(missing.join(', '))} — receive a delivery (or set its price) so the cost is right.</div>` : ''}`
      : ui`<div class="row spread"><span>It costs you</span><b>${moneyN(cost)}</b></div><div class="row spread"><span>You sell it for</span><b>${moneyN(item.price)}</b></div>
      <div class="row spread"><span>You make</span><b style="color:${item.price - cost < 0 ? 'var(--bad)' : 'var(--ok)'}">${moneyN(item.price - cost)}</b></div><div class="row spread"><span>Cost % of price</span><b>${item.price > 0 ? Math.round((cost / item.price) * 100) + '%' : '—'}</b></div>${addonTable}
      ${missing.length ? `<div style="color:var(--warn);margin-top:6px">⚠ ${mode === 'simple' ? tr('Enter how many you bought and what you paid, so your profit is right.') : ui`No price known yet for ${esc(missing.join(', '))} — receive a delivery (or set its price) so the cost is right.`}</div>` : ''}`;
    if (!sizes.length)
      $$('.lcost', m.el).forEach((s, i) => {
        s.textContent = lines[i]?.ingredient_id
          ? moneyN((Number(lines[i].qty) || 0) * ucost(invById(lines[i].ingredient_id)))
          : '';
      });
  };
  const each = () => {
    // "= EGP 12.00 each" under the two boxes
    const el = $('#each', m.el);
    if (!el) return;
    const n = Number(ready.stock) || 0,
      t = Number(ready.total) || 0;
    el.innerHTML =
      n > 0 && t > 0
        ? ui`<span style="color:var(--maroon)">That’s ${moneyN(t / n)} each</span>`
        : ui('<span class="muted">Enter both and I’ll show what one costs you.</span>');
  };
  // an ingredient that isn't in inventory yet: open the normal new-item form and link it back here when saved
  const newIngredient = () =>
    ingModal(null, {
      onSaved: async (id) => {
        await loadIngs();
        const empty = lines.find((l) => !l.ingredient_id);
        if (empty) empty.ingredient_id = id;
        else lines.push({ ...blank(), ingredient_id: id });
        draw();
      },
    });
  const draw = () => {
    $$('#modes .chip', m.el).forEach((c) => c.classList.toggle('on', c.dataset.m === mode));
    const body = $('#rbody', m.el),
      g = linked();
    if (!mode) {
      body.innerHTML = ui('<div class="muted">Choose one of the options above to continue.</div>');
      return;
    }
    if (mode === 'simple') {
      body.innerHTML = ui`<p class="muted" style="margin-top:0">You buy it already made and sell it as it is. Its stock and cost belong to this product — it won’t appear as an ingredient anywhere.</p>
        ${
          g
            ? ui`<div class="existing" style="margin-bottom:12px">In stock now: <b>${fmtQty(g.stock, 'pcs')}</b> — to add more, use <b>Inventory → Receive delivery</b>.</div>
            <div class="grid2"><div class="field"><label>${tr('What does one cost you?')}</label><div class="row"><input name="r_cost" type="number" min="0" step="any" inputmode="decimal" class="grow" value="${ready.cost}"><span class="muted">${currency()}</span></div></div>
              <div class="field"><label>${tr('Warn me when fewer than')}</label><input name="r_min" type="number" min="0" step="any" inputmode="decimal" placeholder="0" value="${ready.min}"></div></div>`
            : ui`<div class="grid2"><div class="field"><label>${tr('How many did you buy?')}</label><input name="r_stock" type="number" min="0" step="1" inputmode="numeric" placeholder="e.g. 24" value="${ready.stock}"></div>
              <div class="field"><label>How much did you pay in total?</label><div class="row"><input name="r_total" type="number" min="0" step="any" inputmode="decimal" class="grow" placeholder="e.g. 288" value="${ready.total}"><span class="muted">${currency()}</span></div></div></div>
            <div id="each" style="font-weight:700;margin:-4px 0 12px"></div>
            <div class="field"><label>${tr('Warn me when fewer than')}</label><input name="r_min" type="number" min="0" step="any" inputmode="decimal" placeholder="0" value="${ready.min}"></div>`
        }
        <div id="rsum" class="existing" style="margin-top:6px"></div>`;
      each();
      summary();
      return;
    }
    const w = sizes.length > 2 ? 80 : 96; // one amount box per size
    body.innerHTML = ui`<label>${sizes.length ? tr('What goes into ONE serving of each size?') : tr('What goes into ONE serving?')}</label>
      ${sizes.length ? `<div class="row muted" style="margin-bottom:4px;font-size:13px"><span class="grow"></span>${sizes.map((z) => `<b dir="auto" style="width:${w}px;text-align:center">${esc(z.name)}</b>`).join('')}<span style="width:44px"></span><span style="width:34px"></span></div>` : ''}
      ${lines
        .map(
          (
            l,
            i
          ) => ui`<div class="row" style="margin-bottom:6px"><select class="grow" data-i="${i}" data-f="ing">${ingOptions(usable(l.ingredient_id), l.ingredient_id)}</select>
        <input data-i="${i}" data-f="qty" type="number" step="any" min="0" style="width:${sizes.length ? w : 110}px" value="${l.qty}" placeholder="${sizes.length ? esc(sizes[0].name) : esc(tr('amount'))}">${sizes
          .slice(1)
          .map(
            (z) =>
              `<input data-i="${i}" data-f="sq" data-z="${esc(z.name)}" type="number" step="any" min="0" style="width:${w}px" value="${l.sq[z.name] ?? ''}" placeholder="${esc(z.name)}">`
          )
          .join(
            ''
          )}<span class="muted" style="width:44px">${esc(tr(invById(l.ingredient_id)?.unit || ''))}</span>
        ${sizes.length ? '' : '<span class="lcost nowrap muted" style="width:90px;text-align:right"></span>'}<button class="btn small" data-rm="${i}">×</button></div>`
        )
        .join('')}
      ${sizes.length ? ui('<p class="muted" style="margin:2px 0 8px;font-size:13px">Put 0 where a size doesn’t use that ingredient.</p>') : planOk('pro') ? ui('<p class="muted" style="margin:2px 0 8px;font-size:13px">Sold in sizes (Small / Medium / Large)? Add the sizes in <b>Edit item</b>, then each size gets its own amounts here.</p>') : ''}
      <button class="btn small" id="r-add">＋ Ingredient</button> <button class="btn small" id="r-new">＋ New ingredient</button><div id="rsum" class="existing" style="margin-top:14px"></div>
      ${addons.html}`;
    addons.draw();
    summary();
  };
  m.el.addEventListener('click', (e) => {
    const c = e.target.closest('#modes .chip');
    if (c) {
      mode = c.dataset.m;
      draw();
    }
    if (e.target.id === 'r-add') {
      lines.push(blank());
      draw();
    }
    if (e.target.id === 'r-new') newIngredient();
    const r = e.target.closest('[data-rm]');
    if (r) {
      lines.splice(+r.dataset.rm, 1);
      if (!lines.length) lines.push(blank());
      draw();
    }
  });
  m.el.addEventListener('input', (e) => {
    const i = e.target.dataset.i;
    if (i !== undefined && e.target.dataset.f === 'qty') {
      lines[i].qty = e.target.value;
      summary();
    }
    if (i !== undefined && e.target.dataset.f === 'sq') {
      lines[i].sq[e.target.dataset.z] = e.target.value;
      summary();
    }
    if (e.target.name === 'r_stock' || e.target.name === 'r_total') {
      ready[e.target.name === 'r_stock' ? 'stock' : 'total'] = e.target.value;
      each();
      summary();
    }
    if (e.target.name === 'r_cost') {
      ready.cost = e.target.value;
      summary();
    }
    if (e.target.name === 'r_min') ready.min = e.target.value;
  });
  m.el.addEventListener('change', (e) => {
    const i = e.target.dataset.i;
    if (i !== undefined && e.target.dataset.f === 'ing') {
      lines[i].ingredient_id = e.target.value;
      draw();
    }
  });
  draw();
  $('#save', m.el).onclick = safe(async () => {
    if (!mode) throw new Error(tr('Choose where this product’s stock comes from'));
    if (mode === 'simple')
      await api(
        `/api/items/${item.id}/ready`,
        'PUT',
        linked()
          ? { cost: Number(ready.cost) || 0, min_stock: Number(ready.min) || 0 }
          : {
              bought: Number(ready.stock) || 0,
              total_paid: Number(ready.total) || 0,
              min_stock: Number(ready.min) || 0,
            }
      );
    else {
      const options = addons.read(); // checked before anything is saved
      const used = (l) => Number(l.qty) > 0 || sizes.slice(1).some((z) => Number(l.sq[z.name]) > 0);
      await api(`/api/items/${item.id}/recipe`, 'PUT', {
        mode,
        lines: lines
          .filter((l) => l.ingredient_id && used(l))
          .map((l) => ({
            ingredient_id: l.ingredient_id,
            qty: Number(l.qty) || 0,
            ...(sizes.length
              ? { sizes: Object.fromEntries(sizes.slice(1).map((z) => [z.name, Number(l.sq[z.name]) || 0])) }
              : {}),
          })),
      });
      await api(`/api/items/${item.id}`, 'PUT', { options });
    }
    state.menu = null;
    m.close();
    toast(tr('Saved'));
    if (state.view === views.menu) views.menu.refresh();
    else afterChange();
  });
}
