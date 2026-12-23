'use strict';

// Shared units, movement labels, stock cache, category controls and quantity inputs.
const inventoryComboList = (inp) => inp.parentElement.querySelector('.combo-list');

/* crft Play Café — Inventory.
   Tabs: Stock · Recipes (with what each product costs) · Bills to pay · History (deliveries, waste, counts, stock check) · Reports (stock check, product costs). The everyday jobs (receive a delivery, record waste, count the shelf, fix an amount)
   are buttons on the Stock screen. Behind the scenes every change is still a recorded movement, so nothing is ever "just changed". */

/* ------------------------------ words & helpers ------------------------------ */
const MOVE_LABEL = {
  initial: tr('Starting stock'),
  opening: tr('Starting balance'),
  purchase: tr('Delivery received'),
  sale: tr('Sold'),
  sale_reversal: tr('Sale cancelled — stock returned'),
  staff_drink: tr('Free drinks'),
  waste: tr('Waste'),
  adjustment: tr('Corrected'),
  count: tr('Counted the shelf'),
  production: tr('Batch made'),
  production_use: tr('Used to make a batch'),
};
const WASTE_REASONS = [
  ['spillage', tr('Spilled')],
  ['expired', tr('Expired')],
  ['damaged', tr('Damaged')],
  ['preparation', tr('Preparation waste')],
  ['other', tr('Other')],
];
const ADJUST_REASONS = [
  ['counting', tr('Counting mistake')],
  ['measurement', tr('Measuring error')],
  ['unknown', tr('Unknown loss')],
  ['other', tr('Other')],
];
// a remake's waste note starts with its reason, saved in English ("Spilled / dropped — note"): shown in the app's language
const wasteNote = (x) => {
  const n = x.note || '',
    i = n.indexOf(' — ');
  return x.category !== 'remake' ? n : tr(i < 0 ? n : n.slice(0, i)) + (i < 0 ? '' : n.slice(i));
};
const reasonLabel = (c) =>
  ([
    ...WASTE_REASONS,
    ...ADJUST_REASONS,
    ['portion', tr('Verified measurement')],
    ['packing_unit', tr('Packaging')],
    ['packing_once', tr('Packaging')],
    ['remake', tr('Remade order')],
    ['return', tr('Returned order')],
  ].find((r) => r[0] === c) || [0, ''])[1];
const UNIT_KINDS = [
  ['g', '⚖️', 'Weight', 'grams / kg'],
  ['ml', '🥛', 'Liquid', 'ml / litres'],
  ['pcs', '🔢', 'Pieces', 'cups, cans, bags…'],
];
const BUY_UNITS = [
  tr('Bag'),
  tr('Box'),
  tr('Carton'),
  tr('Bottle'),
  tr('Can'),
  tr('Pack'),
  tr('Tray'),
  tr('Sack'),
  tr('Jar'),
  tr('Piece'),
];
// what a stock movement refers to, saved by the server in English ("Order #007 · Latte", "Purchase #4 · supplier", "Stock count #1"…):
// shown in the app's language; the names after the number (items, suppliers) are kept as typed
const REF_AR = [
  [/^Remake of Order #(\d+)/, 'ريماك الطلب #$1'],
  [/^Return of Order #(\d+)/, 'مرتجع الطلب #$1'],
  [/^Order #(\d+) returned$/, 'الطلب #$1 مرتجع'],
  [/^Order #(\d+) refunded$/, 'الطلب #$1 مُسترجع'],
  [/^Order #(\d+) cancelled$/, 'الطلب #$1 ملغى'],
  [/^Order #(\d+)/, 'طلب #$1'],
  [/^Purchase #(\d+)/, 'توريد #$1'],
  [/^Shift #(\d+)/, 'الوردية #$1'],
  [/^Stock count #(\d+)/, 'جرد #$1'],
  [/^Batch of (.+) ×(\d+)$/, 'تحضير $1 ×$2'],
  [/^Set up (.+)$/, 'إعداد $1'],
  [/^Opening stock$/, 'رصيد أول المدة'],
  [/^Manual adjustment$/, 'تصحيح يدوي'],
];
const refText = (t) => {
  if (!t || document.documentElement.lang !== 'ar') return t || '';
  for (const [re, ar] of REF_AR) if (re.test(t)) return t.replace(re, ar);
  return t;
};
function describeMove(x) {
  const why = [reasonLabel(x.category), refText(wasteNote(x))].filter(Boolean).join(' — ');
  const ref =
    x.ref && !['Waste', 'Manual adjustment', tr('Waste'), tr('Manual adjustment')].includes(x.ref)
      ? refText(x.ref)
      : '';
  return { title: MOVE_LABEL[x.type] || x.type, detail: [why, ref].filter(Boolean).join(' · ') };
}

function fmtQty(v, unit) {
  // grams → kg, ml → L when large
  const n = Number(v) || 0;
  if ((unit === 'g' || unit === 'ml') && Math.abs(n) >= 1000)
    return (
      (Math.round(n) / 1000).toLocaleString(document.documentElement.lang, { maximumFractionDigits: 3 }) +
      ' ' +
      tr(unit === 'g' ? 'kg' : 'L')
    );
  return n.toLocaleString(document.documentElement.lang, { maximumFractionDigits: 3 }) + ' ' + tr(unit);
}
const fmtSigned = (v, unit) => (v > 0 ? '+' : v < 0 ? '−' : '') + fmtQty(Math.abs(v), unit);
const moneyN = (n, d = moneyDigits()) => {
  n = Number(n) || 0;
  return (
    (n < 0 ? '-' : '') +
    currency() +
    ' ' +
    Math.abs(n).toLocaleString(document.documentElement.lang, {
      minimumFractionDigits: d,
      maximumFractionDigits: d,
    })
  );
};
const lasts = (g) =>
  g.daily_use > 0.0001
    ? g.stock <= 0
      ? tr('out now')
      : Math.max(1, Math.floor(g.stock / g.daily_use)) + tr(' days')
    : '—';

const inv = {
  tab: null,
  ings: [],
  cats: [],
  q: '',
  filter: 'all',
  availability: null,
  hType: '',
  hItem: '',
  rtab: 'trace',
  rFrom: null,
  rTo: null,
};
const invById = (id) => inv.ings.find((g) => g.id == id);
const activeIngs = () => inv.ings.filter((g) => g.active);
async function loadIngs() {
  [inv.ings, inv.cats] = await Promise.all([api('/api/ingredients'), api('/api/ing-categories')]);
  return inv.ings;
}
const catName = (g) => inv.cats.find((c) => c.id === g.category_id)?.name || '';
const countOrder = (a, b) =>
  (catName(a) || '￿').localeCompare(catName(b) || '￿') || a.name.localeCompare(b.name); // by category, then name — the printed count sheet and Count stock use the same order
/* categories: the café's own groups for stock items. Pick one in the item form (or make a new one on the spot); filter the Stock list by it. */
const catOptions = (sel) =>
  ui`<option value="">No category</option>${inv.cats.map((c) => `<option value="${c.id}" ${String(c.id) === String(sel) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}${isAdmin() ? ui('<option value="__new">＋ New category…</option>') : ''}`;
const catSelect = (sel) =>
  ui`<div class="field"><label>Category <small class="muted">(optional)</small></label><select name="cat" data-prev="${sel ?? ''}">${catOptions(sel)}</select></div>`;
const catValue = (el) => {
  const v = val(el, 'cat');
  return v && v !== '__new' ? Number(v) : null;
};
function askName(title, placeholder, value = '') {
  // a tiny "type a name" window; resolves with the name, or '' if it was closed
  return new Promise((resolve) => {
    let res = '';
    const m = modal({
      title,
      body: `<div class="field" style="margin:0"><input name="nm" maxlength="40" placeholder="${esc(placeholder)}" value="${esc(value)}"></div>`,
      footer: ui(
        '<button class="btn" data-close>Cancel</button><button class="btn primary" id="nm-ok">Save</button>'
      ),
    });
    const ok = () => {
      res = val(m.el, 'nm').trim();
      if (res) m.close();
    };
    $('#nm-ok', m.el).onclick = ok;
    m.el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') ok();
    });
    const obs = new MutationObserver(() => {
      if (!m.el.isConnected) {
        obs.disconnect();
        resolve(res);
      }
    });
    obs.observe($('#modal-root'), { childList: true });
  });
}
function bindCat(el) {
  // "＋ New category…" inside an item form
  el.addEventListener('change', async (e) => {
    const s = e.target;
    if (s.name !== 'cat') return;
    if (s.value !== '__new') {
      s.dataset.prev = s.value;
      return;
    }
    const name = await askName(tr('New category'), tr('e.g. Milk & dairy'));
    if (!name) {
      s.value = s.dataset.prev || '';
      return;
    }
    try {
      const r = await api('/api/ing-categories', 'POST', { name });
      inv.cats = await api('/api/ing-categories');
      s.innerHTML = catOptions(r.id);
      s.dataset.prev = String(r.id);
    } catch (err) {
      toast(err.message, 'err');
      s.value = s.dataset.prev || '';
    }
  });
}
function manageCats() {
  // rename or delete categories
  const draw = () => {
    $('#mc-list', m.el).innerHTML = inv.cats.length
      ? inv.cats
          .map(
            (c) =>
              ui`<div class="row" style="gap:8px;margin-bottom:8px"><input class="grow" data-c="${c.id}" value="${esc(c.name)}" maxlength="40"><small class="muted nowrap">${inv.ings.filter((g) => g.category_id === c.id).length} items</small><button class="btn small" data-del="${c.id}" title="Delete">✕</button></div>`
          )
          .join('')
      : ui('<div class="muted">No categories yet.</div>');
  };
  const m = modal({
    title: tr('Categories'),
    body: ui(
      '<p class="muted" style="margin-top:0">Groups for your stock items. Deleting a category does not delete its items — they just have no category.</p><div id="mc-list"></div><div class="row" style="gap:8px;margin-top:12px"><input class="grow" name="newcat" maxlength="40" placeholder="New category name"><button class="btn primary" id="mc-add">Add</button></div>'
    ),
    footer: ui('<button class="btn" data-close>Done</button>'),
  });
  const after = async () => {
    await loadIngs();
    draw();
    if ($('#stk-rows')) {
      drawStockTop();
      drawStockRows();
    }
  };
  draw();
  $('#mc-add', m.el).onclick = safe(async () => {
    await api('/api/ing-categories', 'POST', { name: val(m.el, 'newcat') });
    m.el.querySelector('[name=newcat]').value = '';
    await after();
  });
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.name === 'newcat') {
      e.preventDefault();
      $('#mc-add', m.el).click();
    }
  });
  m.el.addEventListener(
    'change',
    safe(async (e) => {
      if (e.target.dataset.c) {
        await api('/api/ing-categories/' + e.target.dataset.c, 'PUT', { name: e.target.value });
        toast(tr('Renamed'));
        await after();
      }
    })
  );
  m.el.addEventListener(
    'click',
    safe(async (e) => {
      const d = e.target.closest('[data-del]');
      if (
        d &&
        (await confirmBox(tr('Delete this category? Its items stay, with no category.'), tr('Delete')))
      ) {
        await api('/api/ing-categories/' + d.dataset.del, 'DELETE');
        await after();
      }
    })
  );
}
const statusOf = (g) =>
  !g.active
    ? 'disabled'
    : g.is_prepared && g.on_demand
      ? 'ondemand'
      : g.stocked === false
        ? 'untracked'
        : g.stock < 0
          ? 'negative'
          : g.stock === 0
            ? 'out'
            : g.stock <= g.min_stock
              ? 'low'
              : 'ok';
const statusPill = (s) =>
  ({
    disabled: pill('completed', tr('Disabled')),
    ondemand: pill('new', tr('Made when sold')),
    untracked: pill('completed', tr('Not tracked')),
    negative: pill('low', tr('Below zero')),
    out: pill('low', tr('Out of stock')),
    low: pill('unpaid', tr('Running low')),
    ok: pill('okk', tr('Stock OK')),
  })[s];
// 📦 what has a stock number: tracked (Inventory → What to track) and not made when sold. The rest is left out of counts, alerts and stock worth.
const hasStock = (g) => g.stocked !== false;
const stockedIngs = () => activeIngs().filter(hasStock);
const ucost = (g) => (g ? (g.use_cost ?? g.cost ?? 0) : 0); // one usable unit: with the trim loss; a made-when-sold item: what its ingredients cost
const ingOptions = (list, sel, ph = tr('Choose an item…')) =>
  `<option value="">${ph}</option>` +
  list
    .map((g) => `<option value="${g.id}" ${g.id == sel ? 'selected' : ''}>${esc(g.name)}</option>`)
    .join('');
const reasonSelect = (list, name = 'cat') =>
  `<select name="${name}">${list.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>`;

// a number box with a unit picker next to it (g/kg, ml/L, pcs) — everything is stored in the small unit
const bigUnit = (unit) => (unit === 'g' ? ['kg', 1000] : unit === 'ml' ? ['L', 1000] : null);
function splitQty(unit, v) {
  v = Number(v) || 0;
  const b = bigUnit(unit);
  if (b && Math.abs(v) >= b[1]) {
    const x = v / b[1];
    if (Math.abs(x * 1000 - Math.round(x * 1000)) < 1e-6) return [x, b[1]];
  }
  return [v, 1];
}
function qtyHTML(name, unit, base, ph = '') {
  const empty = base === '' || base == null,
    [n, f] = empty ? ['', 1] : splitQty(unit, base),
    b = bigUnit(unit);
  return `<div class="row"><input name="${name}" type="number" step="any" min="0" inputmode="decimal" class="grow" placeholder="${ph}" value="${n}">
    <select name="${name}_u" style="width:84px"><option value="1" ${f === 1 ? 'selected' : ''}>${esc(tr(unit))}</option>${b ? `<option value="${b[1]}" ${f === b[1] ? 'selected' : ''}>${tr(b[0])}</option>` : ''}</select></div>`;
}
const readQty = (el, name) => (Number(val(el, name)) || 0) * (Number(val(el, name + '_u')) || 1);

const downloadCSV = downloadExcel; // the lists download as real Excel workbooks (see xlsxBlob in workbook.js)
const csvBtn = (id) => ui`<button class="btn" id="${id}">⬇ Excel</button>`;
const rowLine = (l, r) =>
  `<div class="row spread" style="padding:7px 0;border-bottom:1px solid var(--line)"><span>${l}</span><span class="right">${r}</span></div>`;
const afterChange = () => views.inventory.refresh(true);
