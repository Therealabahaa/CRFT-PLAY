'use strict';

// Recipe costs and the controls for choosing which ingredients to track.
/* ------------------------------ RECIPES ------------------------------ */
const costOfLines = (lines) =>
  lines.reduce((a, l) => a + (Number(l.qty) || 0) * ucost(invById(l.ingredient_id)), 0);
/* 📦 What to track: everything (as always), only the ⭐ important items, or nothing (recipes for the cost only). Tracking only the 15–20 items that
   cost the most gives most of the value: the weekly count takes minutes, and the food cost still includes everything. */
async function trackingModal() {
  const d = await api('/api/inventory/tracking');
  let mode = d.mode;
  const picked = new Set(d.items.filter((g) => g.key_item).map((g) => g.id));
  if (!picked.size)
    d.items
      .filter((g) => !g.on_demand)
      .slice(0, 20)
      .forEach((g) => picked.add(g.id)); // a first time: the 20 that cost the most are ticked
  const m = modal({
    wide: true,
    title: tr('📦 What to track'),
    body: ui`
    <div class="field">${[
      [
        'all',
        tr('Everything'),
        tr('every ingredient comes off stock with each sale — counts and alerts for all of them'),
      ],
      [
        'key',
        tr('Only the important items'),
        tr(
          'e.g. meat, chicken, cheese, oil: tracked, counted and alerted; the rest (salt, spices, garnish) only count in the cost'
        ),
      ],
      ['off', tr('Turn off ingredient tracking'), tr('Recipes still calculate costs.')],
    ]
      .map(
        ([v, l, h]) =>
          `<label class="check" style="display:flex;margin:4px 0"><input type="radio" name="tm" value="${v}" ${mode === v ? 'checked' : ''}> <span><b>${l}</b> <span class="muted">— ${h}</span></span></label>`
      )
      .join('')}</div>
    <p class="muted">Packaged barcode products always track stock. Turn off sale refusal in Settings → Products & inventory to allow negative stock.</p>
    <div id="tm-list"></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="tm-save">Save</button>'
    ),
  });
  const draw = () => {
    const box = $('#tm-list', m.el);
    if (mode !== 'key') {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = ui`<div class="row wrap spread" style="margin:6px 0"><b>Tick what to keep tracking <span class="muted" id="tm-n"></span></b><span><button class="btn small" id="tm-top">Tick the top 20</button> <button class="btn small" id="tm-none">Untick all</button></span></div>
      <p class="muted" style="margin:0 0 6px;font-size:13px">Sorted by what each one cost you in sales over the last 30 days.</p>
      <div class="tbl-wrap" style="max-height:340px;overflow:auto"><table><thead><tr><th></th><th>Item</th><th class="right">Used in 30 days</th><th class="right">In stock worth</th></tr></thead><tbody>
      ${d.items.map((g) => `<tr><td><input type="checkbox" data-k="${g.id}" ${picked.has(g.id) ? 'checked' : ''} ${g.on_demand ? 'disabled' : ''}></td><td><b>${esc(g.name)}</b>${g.on_demand ? ` <small class="muted">${tr('made when sold')}</small>` : ''}</td><td class="right">${moneyN(g.used_30)}</td><td class="right muted">${moneyN(g.worth)}</td></tr>`).join('')}</tbody></table></div>`;
    const n = () => {
      $('#tm-n', m.el).textContent = ui`(${picked.size} ticked)`;
    };
    n();
    box.onchange = (e) => {
      const k = e.target.dataset.k;
      if (k) {
        e.target.checked ? picked.add(Number(k)) : picked.delete(Number(k));
        n();
      }
    };
    $('#tm-top', m.el).onclick = () => {
      picked.clear();
      d.items
        .filter((g) => !g.on_demand)
        .slice(0, 20)
        .forEach((g) => picked.add(g.id));
      draw();
    };
    $('#tm-none', m.el).onclick = () => {
      picked.clear();
      draw();
    };
  };
  m.el.addEventListener('change', (e) => {
    if (e.target.name === 'tm') {
      mode = e.target.value;
      draw();
    }
  });
  draw();
  $('#tm-save', m.el).onclick = safe(async () => {
    const was = state.settings.stock_tracking || 'all';
    await api('/api/inventory/tracking', 'PUT', {
      mode,
      ...(mode === 'key' ? { key_ids: [...picked] } : {}),
    });
    state.settings.stock_tracking = mode;
    state.menu = null;
    m.close();
    toast(
      was !== mode && (was === 'off' || (was === 'key' && mode === 'all'))
        ? tr('Saved ✔ — count the stock once so the numbers are right again')
        : tr('Saved ✔')
    );
    if (state.view === views.inventory) afterChange();
  });
}
