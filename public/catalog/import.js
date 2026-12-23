'use strict';

// Bilingual spreadsheet headings, recipe downloads and menu imports.
/* ⬆ Import from Excel / ⬇ Recipe sheet: dishes, prices and recipes in one sheet — one row per ingredient, the dish (with its category and price) on its
   first row. The sheet downloaded is the menu as it is now (or an example), in the columns the import reads, so the owner fills it in and imports it. */
// the column names are written out per language (not through the catalog, where “Amount” is money): the import reads both
const SHEET_HEAD = () =>
  document.documentElement.lang === 'ar'
    ? ['الصنف', 'القسم', 'السعر', 'الخامة', 'الكمية', 'الوحدة', 'سعر الخامة (للكيلو / اللتر / القطعة)']
    : [
        'Dish',
        'Category',
        'Price',
        'Ingredient',
        'Amount',
        'Unit',
        'Ingredient price (1 kg / 1 L / 1 piece)',
      ];
async function downloadRecipeSheet() {
  const r = await api('/api/items/recipe-sheet');
  const rows = r.rows.length
    ? r.rows
    : [
        [tr('Chicken burger'), tr('Burgers'), 120, tr('Chicken breast'), 150, 'g', 300],
        ['', '', '', tr('Burger bun'), 1, 'pcs', 6],
        ['', '', '', tr('Cheese slice'), 1, 'pcs', 5],
        [tr('Lemonade'), tr('Drinks'), 35, tr('Lemon juice'), 50, 'ml', 80],
        [tr('Water'), tr('Drinks'), 10],
      ];
  downloadExcel('recipe-sheet', SHEET_HEAD(), rows);
}
function importMenuModal() {
  const m = modal({
    wide: true,
    title: tr('⬆ Import the menu from Excel'),
    body: ui`
    <p class="muted" style="margin-top:0">One sheet: <b>one row per ingredient</b>. Put the dish name, its category and price on its first row and leave them empty on the rows under it. A dish with no ingredients is just a name and a price.</p>
    <div class="existing" style="margin-bottom:12px;font-size:13px"><b>Columns:</b> Dish · Category · Price · Ingredient · Amount · Unit (g, kg, ml, L or pcs) · Ingredient price for 1 kg / 1 L / 1 piece (optional)<br>
      Dishes and ingredients that already exist are matched by name: a dish gets the new price and its recipe is replaced. New categories and ingredients are made for you.
      <div style="margin-top:6px"><button class="btn small" id="im-sheet">⬇ Download the recipe sheet</button> <span class="muted">— your menu as it is now (or an example) to fill in</span></div></div>
    <div class="field"><label>The Excel file (.xlsx) or .csv</label><input type="file" id="im-file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"></div>
    <div id="im-out"></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="im-go" disabled>Import</button>'
    ),
  });
  let file = '';
  const out = $('#im-out', m.el),
    go = $('#im-go', m.el);
  const list = (title, names) =>
    names.length
      ? `<div style="margin-top:6px"><b>${title}</b> <span class="muted">${esc(names.slice(0, 12).join(', '))}${names.length > 12 ? ui` and ${names.length - 12} more` : ''}</span></div>`
      : '';
  const show = (r) => {
    out.innerHTML =
      (r.errors.length
        ? ui`<div class="existing" style="border:2px solid var(--bad)"><b style="color:var(--bad)">Fix these rows in the sheet, then choose the file again — nothing was imported:</b>
        <table style="margin-top:6px;font-size:13px"><tbody>${r.errors.map((e) => ui`<tr><td class="nowrap muted">Row ${e.row}</td><td>${esc(e.msg)}</td></tr>`).join('')}</tbody></table>${r.error_count > r.errors.length ? ui`<div class="muted">…and ${r.error_count - r.errors.length} more</div>` : ''}</div>`
        : ui`<div class="existing" style="border:2px solid var(--ok)"><b>${r.applied ? tr('Imported ✔') : tr('Ready to import:')}</b>
        ${list(tr('New dishes:'), r.dishes_new)}${list(tr('Dishes updated:'), r.dishes_updated)}${list(tr('New ingredients:'), r.ingredients_new)}
        <div style="margin-top:6px">${ui`${r.recipes} recipe${r.recipes === 1 ? '' : 's'}`}</div>
        ${!r.applied && r.ingredients_new.length ? ui('<div class="muted" style="margin-top:6px;font-size:13px">New ingredients start with 0 in stock — receive a delivery or count the stock in Inventory.</div>') : ''}</div>`) +
      (r.warnings.length
        ? `<div class="existing" style="margin-top:8px;font-size:13px">${r.warnings.map((w) => '⚠ ' + esc(w)).join('<br>')}</div>`
        : '');
    go.disabled = r.applied || !!r.errors.length;
  };
  $('#im-sheet', m.el).onclick = safe(downloadRecipeSheet);
  $('#im-file', m.el).onchange = safe(async (e) => {
    const f = e.target.files[0];
    go.disabled = true;
    out.innerHTML = '';
    if (!f) return;
    if (f.size > 700000)
      throw new Error(tr('That file is too big — keep only the menu sheet (under 700 KB)'));
    file = await new Promise((res, rej) => {
      const rd = new FileReader();
      rd.onload = () => res(String(rd.result).split(',')[1] || '');
      rd.onerror = () => rej(new Error(tr('Could not read the file')));
      rd.readAsDataURL(f);
    });
    out.innerHTML = ui('<div class="muted">Checking the sheet…</div>');
    show(await api('/api/items/import', 'POST', { file }));
  });
  go.onclick = safe(async () => {
    go.disabled = true;
    const r = await api('/api/items/import', 'POST', { file, apply: true });
    show(r);
    state.menu = null;
    await views.menu.refresh();
    if (r.applied) toast(tr('Menu imported ✔'));
  });
}
