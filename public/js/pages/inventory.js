// Inventory — crft Workspace's stock system (src/stock.js), in crft Play.
//
// One table of everything that is sold or kept: products bought ready (a Pepsi), products made from a recipe
// (a tea = 10 g sugar + a tea bag + a cup), products not counted (shisha), and ingredients (sugar in grams, cups).
// Price and cost are a click on the figure; everything else is on the row's menu (right-click, or ⋯).
// Tabs: the stock, deliveries & bills to pay, counts, and the history (every movement, or opening → closing per item).
// No money is worked out here that the server doesn't already send: margin, worth and the summary come from it.
import { t, lang } from '../i18n.js';
import { state, get, post, put, del, esc, money, moneyText, icon, modal, field, opt, toast, toastErr, delegate, fmtDateTime, dayKey, can, busy, confirmBox, formBox } from '../core.js';
import { printSlip, slipHead, slipLine, slipMoney, slipStamp } from '../print.js';

const THIN_MARGIN = 15; // a margin under this % reads as thin and is worth a second look
const WASTE_CATS = ['spillage', 'expired', 'damaged', 'preparation', 'other'];
const ADJUST_CATS = ['counting', 'measurement', 'unknown', 'other'];
const ui = { tab: 'stock', q: '', cat: '', inStock: false, ingredients: false, showOff: false, sort: { f: 'name', desc: false }, hist: 'moves' };
let data = { items: [], products: [], categories: [], summary: {} };
let manage = false;

/* ---------------------------------------------------------------- formatting -- */
const r3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const unitName = (u) => t('unit.' + u);
// 2400 g -> "2.4 كجم", 750 ml -> "750 مل", 12 pcs -> "12"
function qtyText(q, unit, { bare = true } = {}) {
  const v = Number(q) || 0;
  if (unit === 'g' && Math.abs(v) >= 1000) return `${r3(v / 1000)} ${t('unit.kg')}`;
  if (unit === 'ml' && Math.abs(v) >= 1000) return `${r3(v / 1000)} ${t('unit.l')}`;
  if (unit === 'pcs' && bare) return String(r3(v));
  return `${r3(v)} ${unitName(unit)}`;
}
// cost per base unit, shown the way it is bought: per kilo / litre / piece
function costText(cost, unit) {
  if (unit === 'g') return `${moneyText(cost * 1000)}/${t('unit.kg')}`;
  if (unit === 'ml') return `${moneyText(cost * 1000)}/${t('unit.l')}`;
  return moneyText(cost);
}
const signed = (q, unit) => `${q > 0 ? '+' : q < 0 ? '−' : ''}${qtyText(Math.abs(q), unit)}`;
const pill = (cls, text) => `<span class="pill ${cls}"><span class="dot"></span>${text}</span>`;
const levelPill = (lv) => ({ ok: pill('good', t('stk.ok')), low: pill('warn', t('stk.low')), out: pill('crit', t('stk.out')), below_zero: pill('crit', t('inv.below_zero')) }[lv] || '');
const err = (code) => Object.assign(new Error(), { code });

/* ---------------------------------------------------------------- the rows -- */
const itemById = (id) => data.items.find((i) => i.id === Number(id));
const productById = (id) => data.products.find((p) => p.id === Number(id));
function rows() {
  const out = [];
  for (const p of data.products) {
    const it = p.kind === 'ready' ? itemById(p.stock_item_id) : null;
    out.push({
      key: 'p' + p.id, type: 'product', kind: p.kind, id: p.id, name: p.name, category: p.category || '', active: !!p.active, product: p, item: it,
      price: p.sell_price, cost: p.cost_price, margin: p.margin, margin_pct: p.margin_pct, unit: 'pcs',
      qty: p.kind === 'plain' ? null : p.stock, value: it ? it.value : null, lasts: it ? it.lasts_days : null,
      level: it ? it.level : p.kind === 'made' ? (p.stock <= 0 ? 'out' : 'ok') : 'ok',
    });
  }
  for (const i of data.items) {
    if (i.product_id) continue;
    out.push({
      key: 'i' + i.id, type: 'item', kind: i.is_prepared ? 'prepared' : 'ingredient', id: i.id, name: i.name, category: i.category || '', active: !!i.is_active, item: i,
      price: null, cost: i.cost, margin: null, margin_pct: null, unit: i.unit, qty: i.on_hand, value: i.value, lasts: i.lasts_days, level: i.level,
    });
  }
  return out;
}
const stockItemsForMoves = () => data.items.filter((i) => i.is_active); // what can be received, wasted, counted
const itemLabel = (i) => (i.product_id ? `${productById(i.product_id)?.name || i.name}` : i.name);

/* ---------------------------------------------------------------- the screen -- */
export async function render(root) {
  manage = can('inventory');
  async function load() { data = await get('/stock?all=1'); }

  async function draw() {
    const tabs = manage ? [['stock', `📦 ${t('stock')}`], ['deliveries', `📥 ${t('inv.deliveries')}`], ['counts', `🔢 ${t('inv.counts')}`], ['history', `🕑 ${t('history')}`]] : [['stock', `📦 ${t('stock')}`]];
    const head = `<div class="page-head"><h1>${t('nav.inventory')}</h1>
      ${tabs.length > 1 ? `<div class="seg">${tabs.map(([k, l]) => `<button data-act="tab" data-t="${k}" class="${ui.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>` : ''}</div>`;
    await load();
    if (ui.tab === 'deliveries') return drawDeliveries(head);
    if (ui.tab === 'counts') return drawCounts(head);
    if (ui.tab === 'history') return drawHistory(head);
    drawStock(head);
  }

  /* ---------- 📦 stock ---------- */
  function drawStock(head) {
    const s = data.summary;
    const all = rows();
    const q = ui.q.trim().toLowerCase();
    const list = all.filter((r) => (ui.showOff || r.active)
      && (!ui.cat || r.category === ui.cat)
      && (!ui.ingredients || r.type === 'item')
      && (!ui.inStock || r.qty == null || r.qty > 0)
      && (!q || r.name.toLowerCase().includes(q) || r.category.toLowerCase().includes(q)));
    const sortVal = (r) => {
      const f = ui.sort.f;
      if (f === 'status') return r.active ? ({ below_zero: 0, out: 1, low: 2, ok: 3 }[r.level] ?? 3) : -1;
      if (f === 'margin') return r.margin_pct == null ? Infinity : r.margin_pct;
      if (f === 'qty') return r.qty == null ? Infinity : r.qty;
      const v = r[f];
      return typeof v === 'string' ? v.toLowerCase() : v ?? -Infinity;
    };
    list.sort((a, b) => { const x = sortVal(a), y = sortVal(b); return x === y ? a.name.localeCompare(b.name) : (x > y ? 1 : -1) * (ui.sort.desc ? -1 : 1); });
    const attention = all.filter((r) => r.active && r.qty != null && r.type !== 'product' ? r.level !== 'ok' : r.active && r.kind === 'ready' && r.level !== 'ok');
    const cats = data.categories;
    const tile = (label, value, cls = '', act = '') => `<div class="kpi ${act ? 'clickable' : ''}" ${act ? `data-act="${act}"` : ''}><div class="label">${label}</div><div class="value num" style="${cls === 'bad' ? 'color:var(--crit-ink)' : cls === 'warn' ? 'color:var(--warn-ink)' : ''}">${value}</div></div>`;
    const th = (f, label, n = false) => `<th class="${n ? 'n ' : ''}sortable ${ui.sort.f === f ? 'sorted' : ''}" data-act="sort" data-f="${f}">${label}${ui.sort.f === f ? (ui.sort.desc ? ' ▼' : ' ▲') : ''}</th>`;
    root.innerHTML = head + `
      ${attention.length ? `<div class="banner warn">${icon('alert')} <b>${t('time_to_restock')}:</b> ${attention.slice(0, 12).map((r) => `<b>${esc(r.name)}</b> (${qtyText(Math.max(0, r.qty), r.unit, { bare: false })})`).join(' · ')}</div>` : ''}
      <div class="kpis">
        ${tile(t('inv.items'), s.items)}
        ${manage ? tile(t('stock_value'), money(s.stock_value)) + tile(t('inv.at_retail'), money(s.retail_value)) : ''}
        ${tile(t('stk.out'), s.out, s.out ? 'bad' : '')}
        ${tile(t('stk.low'), s.low, s.low ? 'warn' : '')}
        ${manage ? tile(t('inv.below_cost'), s.below_cost, s.below_cost ? 'bad' : '') + tile(t('inv.bills_to_pay'), money(s.owed), s.owed ? 'warn' : '', s.owed ? 'go-bills' : '') : ''}
      </div>
      <div class="card">
        <div class="card-head">
          <input type="search" data-q placeholder="${t('search')}" value="${esc(ui.q)}" style="max-width:220px">
          <span class="spacer"></span>
          ${manage ? `<button class="btn btn-primary" data-act="new">${icon('plus')} ${t('inv.new_item')}</button>
            <button class="btn btn-good" data-act="receive">📥 ${t('receive_delivery')}</button>` : ''}
          <button class="btn" data-act="waste">🗑 ${t('record_waste')}</button>
          ${manage ? `<button class="btn" data-act="count">🔢 ${t('count_stock')}</button>
            ${data.items.some((i) => i.is_prepared && i.is_active) ? `<button class="btn" data-act="produce">⚙️ ${t('inv.make_batch')}</button>` : ''}
            <button class="btn" data-act="print">🖨 ${t('print_stock')}</button><button class="btn" data-act="csv">⬇ Excel</button>` : ''}
        </div>
        <div class="row" style="margin-bottom:10px">
          ${cats.length > 1 ? `<div class="quickpick">${['', ...cats].map((c) => `<button class="btn btn-sm ${ui.cat === c ? 'on' : ''}" data-act="cat" data-c="${esc(c)}">${esc(c || t('all'))}</button>`).join('')}
            ${manage ? `<button class="btn btn-sm" data-act="cats" style="border-style:dashed">✏️ ${t('categories')}</button>` : ''}</div>` : manage ? `<button class="btn btn-sm" data-act="cats" style="border-style:dashed">✏️ ${t('categories')}</button>` : ''}
          <span class="spacer" style="flex:1"></span>
          <label class="check small"><input type="checkbox" data-flag="inStock" ${ui.inStock ? 'checked' : ''}> ${t('inv.in_stock_only')}</label>
          <label class="check small"><input type="checkbox" data-flag="ingredients" ${ui.ingredients ? 'checked' : ''}> ${t('inv.ingredients_only')}</label>
          <label class="check small"><input type="checkbox" data-flag="showOff" ${ui.showOff ? 'checked' : ''}> ${t('inv.show_off')}</label>
        </div>
        <div class="table-wrap"><table class="inv-table">
          <thead><tr>${th('name', t('inv.item'))}${th('category', t('category'))}
            ${manage ? th('price', t('price'), true) + th('cost', t('cost'), true) + th('margin', t('margin'), true) : ''}
            ${th('qty', t('in_stock'), true)}<th class="n">${t('lasts_about')}</th>${manage ? th('value', t('worth'), true) : ''}${th('status', t('status'))}<th></th></tr></thead>
          <tbody>${list.map(rowHtml).join('') || `<tr><td colspan="10" class="empty">${all.length ? t('nothing_matches') : t('inv.start_adding')}</td></tr>`}</tbody>
        </table></div>
        <p class="muted small" style="margin:8px 0 0">${t(manage ? 'inv.table_hint' : 'inv.table_hint_cashier')}</p>
      </div>`;
    const sEl = root.querySelector('[data-q]');
    sEl.addEventListener('input', () => {
      ui.q = sEl.value;
      clearTimeout(sEl._t);
      sEl._t = setTimeout(() => { drawStock(head); const n = root.querySelector('[data-q]'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 180);
    });
    root.querySelectorAll('[data-flag]').forEach((c) => c.addEventListener('change', () => { ui[c.dataset.flag] = c.checked; drawStock(head); }));
  }

  function rowHtml(r) {
    const kindTag = { made: `<span class="pill info">${t('inv.kind.made')}</span>`, plain: `<span class="pill">${t('inv.kind.plain')}</span>`,
      ingredient: `<span class="pill">${t('inv.kind.ingredient')}</span>`, prepared: `<span class="pill warn">${t('inv.kind.prepared')}</span>` }[r.kind] || '';
    const margin = () => {
      if (r.margin_pct == null || r.price == null) return '<span class="muted">—</span>';
      const cls = r.margin < 0 ? 'crit-ink' : r.margin_pct < THIN_MARGIN ? 'warn-ink' : 'good-ink';
      return `<span style="color:var(--${cls});font-weight:700">${moneyText(r.margin)}</span> <span class="muted small">${r.margin_pct}%</span>`;
    };
    const qty = () => {
      if (r.kind === 'plain') return `<b>∞</b><div class="muted small">${t('inv.not_counted')}</div>`;
      if (r.kind === 'made') return `<b class="num">${r.qty}</b><div class="muted small" title="${esc((r.product.recipe || []).map((x) => `${qtyText(x.qty, x.unit, { bare: false })} ${x.name}`).join(' + '))}">${t('inv.can_make')}</div>`;
      const low = r.item?.min_level ? `<div class="muted small">${t('warn_below')} ${qtyText(r.item.min_level, r.unit, { bare: false })}</div>` : '';
      return `<b class="num" style="font-size:16px;${r.qty <= 0 ? 'color:var(--crit-ink)' : ''}">${qtyText(r.qty, r.unit, { bare: r.unit === 'pcs' })}</b>${low}`;
    };
    const lasts = r.lasts == null ? '<span class="muted">—</span>' : r.lasts < 1 ? `<span style="color:var(--crit-ink)">${t('less_than_day')}</span>` : `${r.lasts} ${t('days')}`;
    // price and cost: a click on the figure edits it (managers); a made product's cost comes from its recipe
    const editable = (field) => manage && r.active && (field === 'price' ? r.type === 'product' : r.kind !== 'made');
    const costCell = r.cost == null ? '—' : r.type === 'item' ? costText(r.cost, r.unit) : moneyText(r.cost);
    return `<tr class="clickable ${r.active ? '' : 'is-off'}" data-act="card" data-key="${r.key}">
      <td><b>${esc(r.name)}</b> ${kindTag}${r.active ? '' : ` <span class="pill">${t('inactive')}</span>`}</td>
      <td class="muted">${esc(r.category)}</td>
      ${manage ? `<td class="n num">${r.price == null ? '<span class="muted">—</span>' : `<span class="${editable('price') ? 'quick-edit' : ''}" ${editable('price') ? `data-act="quick" data-f="price" data-key="${r.key}" title="${t('inv.click_to_edit')}"` : ''}>${moneyText(r.price)}</span>`}</td>
        <td class="n num"><span class="${editable('cost') ? 'quick-edit' : ''}" ${editable('cost') ? `data-act="quick" data-f="cost" data-key="${r.key}" title="${t('inv.click_to_edit')}"` : ''}>${costCell}</span></td>
        <td class="n num">${margin()}</td>` : ''}
      <td class="n">${qty()}</td><td class="n">${r.qty == null || r.kind === 'made' ? '<span class="muted">—</span>' : lasts}</td>
      ${manage ? `<td class="n num">${r.value == null ? '<span class="muted">—</span>' : money(r.value)}</td>` : ''}
      <td>${r.active ? (r.kind === 'plain' ? pill('good', t('inv.always')) : levelPill(r.level)) : pill('', t('inactive'))}</td>
      <td style="text-align:end"><button class="icon-btn" data-act="menu" data-key="${r.key}" aria-label="${t('more')}">⋯</button></td></tr>`;
  }

  const rowByKey = (k) => rows().find((r) => r.key === k);
  const after = () => draw();
  const run = (p) => p.then((ok) => ok && after()).catch(toastErr); // a failed save says why

  // the row menu: right-click, or the ⋯ button (touch screens)
  function openMenu(r, x, y) {
    closeMenu();
    const counted = r.type === 'item' || r.kind === 'ready';
    const it = r.item;
    const acts = manage ? [
      ['edit', '✏️', t('edit')],
      counted && r.active && r.kind !== 'prepared' && ['receive', '📥', t('inv.receive')],
      r.kind === 'prepared' && r.active && ['produce', '⚙️', t('inv.make_batch')],
      r.type === 'item' && ['batch', '🧪', t('inv.batch_recipe')],
      null,
      counted && r.active && ['waste', '🗑', t('record_waste')],
      counted && r.active && ['adjust', '±', t('inv.correct')],
      counted && ['fix', '✍️', t('inv.fix_start')],
      counted && ['days', '📅', t('inv.by_day')],
      null,
      ['toggle', r.active ? '⏸' : '▶', r.active ? t('inv.switch_off') : t('inv.switch_on')],
      ['delete', '🗑', t('delete')],
    ] : [counted && r.active && ['waste', '🗑', t('record_waste')]];
    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    // false = not offered for this row; null = a divider (shown only between two offered actions)
    const shown = acts.filter((a) => a !== false);
    menu.innerHTML = `<div class="ctx-title">${esc(r.name)}</div>${shown.filter((a, i) => a || (i > 0 && shown[i - 1] && shown.slice(i + 1).some(Boolean))).map((a) => (a ? `<button data-a="${a[0]}"><span>${a[1]}</span>${esc(a[2])}</button>` : '<hr>')).join('')}`;
    document.body.appendChild(menu);
    const b = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(x, innerWidth - b.width - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - b.height - 8)) + 'px';
    menu.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-a]');
      if (!btn) return;
      closeMenu();
      rowAction(r, btn.dataset.a, it);
    });
  }
  const closeMenu = () => document.querySelectorAll('.ctx-menu').forEach((m) => m.remove());
  function rowAction(r, a, it = r.item) {
    const itemId = it ? it.id : null;
    ({
      edit: () => run(itemDialog(r)),
      receive: () => run(receiveDialog(itemId)),
      produce: () => run(produceDialog(itemId)),
      batch: () => run(batchDialog(it)),
      waste: () => run(wasteDialog(itemId)),
      adjust: () => run(adjustDialog(it)),
      fix: () => run(fixDialog(it)),
      days: () => daysDialog(it),
      toggle: () => run(toggleActive(r)),
      delete: () => run(deleteRow(r)),
    })[a]?.();
  }

  root.addEventListener('contextmenu', (e) => {
    const tr = e.target.closest('tr[data-key]');
    if (!tr) return;
    e.preventDefault();
    openMenu(rowByKey(tr.dataset.key), e.clientX, e.clientY);
  });
  const onDown = (e) => { if (!e.target.closest('.ctx-menu')) closeMenu(); };
  document.addEventListener('mousedown', onDown);

  delegate(root, {
    tab: (b) => { ui.tab = b.dataset.t; draw(); },
    cat: (b) => { ui.cat = b.dataset.c; draw(); },
    sort: (b) => { ui.sort = { f: b.dataset.f, desc: ui.sort.f === b.dataset.f ? !ui.sort.desc : false }; draw(); },
    'go-bills': () => { ui.tab = 'deliveries'; draw(); },
    cats: () => run(categoriesDialog()),
    new: () => run(itemDialog(null)),
    receive: () => run(receiveDialog()),
    waste: () => run(wasteDialog()),
    count: () => run(countDialog()),
    produce: () => run(produceDialog()),
    print: () => printStockDialog(),
    csv: () => downloadCSV(),
    menu: (b, e) => { e.stopPropagation(); const r = b.getBoundingClientRect(); openMenu(rowByKey(b.dataset.key), r.left, r.bottom); },
    quick: (el, e) => { e.stopPropagation(); run(quickEdit(rowByKey(el.dataset.key), el.dataset.f)); },
    card: (tr, e) => { if (e.target.closest('button, .quick-edit')) return; itemCard(rowByKey(tr.dataset.key), (a) => rowAction(rowByKey(tr.dataset.key), a)); },
    // deliveries tab
    'bill-pay': (b) => run(payBillsDialog(b)),
    'to-drawer': (b) => busy(b, async () => {
      if (!(await confirmBox(t('inv.to_drawer_confirm'), { okText: t('inv.to_drawer') }))) return;
      await post(`/stock/purchases/${b.dataset.id}/to-drawer`); toast(t('saved')); window.dispatchEvent(new Event('psm:shift')); after();
    }),
    'fix-line': (b) => run(correctLineDialog(JSON.parse(b.dataset.line))),
    // counts tab
    'count-open': (b) => countDetails(JSON.parse(decodeURIComponent(b.dataset.count))),
  });

  /* ---------- 📥 deliveries & bills to pay ---------- */
  async function drawDeliveries(head) {
    if (!ui.dFrom) { const d = new Date(); d.setDate(d.getDate() - 30); ui.dFrom = dayKey(d); ui.dTo = dayKey(); }
    const [list, owed] = await Promise.all([get(`/stock/purchases?from=${ui.dFrom}&to=${ui.dTo}`), get('/stock/payables')]);
    const how = (p) => (!p.paid ? pill('warn', t('inv.on_account')) : p.method === 'drawer' ? pill('good', t('inv.paid_drawer')) : pill('', t('inv.paid_outside')));
    root.innerHTML = head + `
      <div class="card stack">
        <div class="card-head"><h2>🧾 ${t('inv.bills_to_pay')}</h2><span class="spacer"></span><b class="num" style="font-size:18px">${money(owed.total)}</b></div>
        ${owed.suppliers.length ? owed.suppliers.map((s) => `<div class="bill-group"><div class="row"><b>${esc(s.supplier || t('inv.no_supplier'))}</b><span class="muted small">${s.bills.length} ${t('inv.deliveries_n')}</span><span class="spacer" style="flex:1"></span><b class="num">${money(s.owed)}</b></div>
            ${s.bills.map((bl) => `<label class="check bill-line"><input type="checkbox" data-bill="${bl.id}" data-amt="${bl.total_cost}"> <span>#${bl.id} · ${fmtDateTime(bl.created_at)} · <span class="muted small">${esc(bl.lines.map((l) => `${l.name} ${qtyText(l.qty, l.unit, { bare: false })}`).join('، '))}</span></span><b class="num" style="margin-inline-start:auto">${money(bl.total_cost)}</b></label>`).join('')}</div>`).join('')
          + `<div class="row"><span class="muted small" data-bill-sum></span><span class="spacer" style="flex:1"></span>
              <button class="btn btn-good" data-act="bill-pay" data-method="drawer">🗄 ${t('inv.pay_from_drawer')}</button><button class="btn" data-act="bill-pay" data-method="outside">🏦 ${t('inv.pay_outside')}</button></div>`
          : `<p class="muted" style="margin:0">${t('inv.nothing_owed')}</p>`}
      </div>
      <div class="card">
        <div class="card-head"><h2>📥 ${t('inv.deliveries')}</h2>
          <label class="row small">${t('from')} <input type="date" data-df value="${ui.dFrom}" style="width:auto"></label>
          <label class="row small">${t('to')} <input type="date" data-dt value="${ui.dTo}" style="width:auto"></label>
          <span class="spacer"></span><button class="btn btn-good" data-act="receive">📥 ${t('receive_delivery')}</button></div>
        <div class="table-wrap"><table><thead><tr><th>#</th><th>${t('time')}</th><th>${t('supplier')}</th><th>${t('inv.what_came')}</th><th class="n">${t('total')}</th><th>${t('inv.paid')}</th><th>${t('by')}</th><th></th></tr></thead>
        <tbody>${list.purchases.map((p) => `<tr><td class="num">#${p.id}</td><td class="num">${fmtDateTime(p.created_at)}</td><td>${esc(p.supplier || '—')}</td>
          <td class="small">${p.lines.map((l) => `<div>${p.can_correct ? `<button class="link-btn" data-act="fix-line" data-line='${esc(JSON.stringify({ id: l.id, name: l.name, unit: l.unit, packs: l.packs, pack_size: l.pack_size, pack_name: l.pack_name, total_cost: l.total_cost }))}' title="${t('inv.correct_line')}">✏️</button> ` : ''}<b>${esc(l.name)}</b> ${l.pack_size !== 1 ? `${l.packs} × ${esc(l.pack_name || '')} ${qtyText(l.pack_size, l.unit, { bare: false })} = ` : ''}${qtyText(l.base_qty, l.unit, { bare: false })} <span class="muted">· ${money(l.total_cost)}</span></div>`).join('')}${p.note ? `<div class="muted">${esc(p.note)}</div>` : ''}</td>
          <td class="n num"><b>${money(p.total_cost)}</b></td><td>${how(p)}</td><td class="muted">${esc(p.user_name || '')}</td>
          <td>${p.can_move_to_drawer ? `<button class="btn btn-sm" data-act="to-drawer" data-id="${p.id}" title="${t('inv.to_drawer_hint')}">🗄 ${t('inv.to_drawer')}</button>` : ''}</td></tr>`).join('')
          || `<tr><td colspan="8" class="empty">${t('no_records')}</td></tr>`}</tbody></table></div>
        <p class="muted small" style="margin:8px 0 0">${t('inv.deliveries_hint')}</p>
      </div>`;
    const sum = () => {
      const ticked = [...root.querySelectorAll('[data-bill]:checked')];
      const box = root.querySelector('[data-bill-sum]');
      if (box) box.textContent = ticked.length ? `${ticked.length} · ${moneyText(ticked.reduce((s, c) => s + Number(c.dataset.amt), 0))}` : t('inv.tick_bills');
    };
    root.querySelectorAll('[data-bill]').forEach((c) => c.addEventListener('change', sum)); sum();
    root.querySelectorAll('[data-df],[data-dt]').forEach((i) => i.addEventListener('change', () => { ui.dFrom = root.querySelector('[data-df]').value || ui.dFrom; ui.dTo = root.querySelector('[data-dt]').value || ui.dTo; draw(); }));
  }
  async function payBillsDialog(b) {
    const ids = [...root.querySelectorAll('[data-bill]:checked')].map((c) => Number(c.dataset.bill));
    if (!ids.length) { toast(t('inv.tick_bills'), true); return false; }
    const total = [...root.querySelectorAll('[data-bill]:checked')].reduce((s, c) => s + Number(c.dataset.amt), 0);
    const drawer = b.dataset.method === 'drawer';
    if (!(await confirmBox(`${t('inv.pay_bills_confirm')} ${moneyText(total)} — ${drawer ? t('inv.pay_from_drawer') : t('inv.pay_outside')}`, { okText: t('inv.pay') }))) return false;
    await post('/stock/payables/pay', { ids, method: drawer ? 'drawer' : 'outside' });
    toast(t('saved'));
    if (drawer) window.dispatchEvent(new Event('psm:shift'));
    return true;
  }

  /* ---------- 🔢 counts ---------- */
  async function drawCounts(head) {
    const list = await get('/stock/counts');
    root.innerHTML = head + `<div class="card">
      <div class="card-head"><h2>🔢 ${t('inv.counts')}</h2><span class="spacer"></span><button class="btn btn-primary" data-act="count">🔢 ${t('count_stock')}</button></div>
      <div class="table-wrap"><table><thead><tr><th>#</th><th>${t('time')}</th><th>${t('by')}</th><th>${t('inv.reason')}</th><th class="n">${t('inv.counted')}</th><th class="n">${t('different')}</th><th class="n">${t('value')}</th></tr></thead>
      <tbody>${list.map((c) => `<tr class="clickable" data-act="count-open" data-count="${encodeURIComponent(JSON.stringify(c))}"><td class="num">#${c.id}</td><td class="num">${fmtDateTime(c.created_at)}</td><td>${esc(c.user_name || '')}</td>
        <td>${t('inv.adj.' + c.category)}${c.note ? ` <span class="muted small">${esc(c.note)}</span>` : ''}</td><td class="n num">${c.lines.length}</td><td class="n num">${c.lines.filter((l) => l.difference).length}</td>
        <td class="n num" style="color:${c.value < 0 ? 'var(--crit-ink)' : c.value > 0 ? 'var(--good-ink)' : 'inherit'}">${c.value > 0 ? '+' : ''}${money(c.value)}</td></tr>`).join('')
        || `<tr><td colspan="7" class="empty">${t('inv.no_counts')}</td></tr>`}</tbody></table></div></div>`;
  }
  function countDetails(c) {
    modal({
      title: `🔢 ${t('inv.count')} #${c.id} · ${fmtDateTime(c.created_at)}`, wide: true,
      body: `<div class="table-wrap"><table><thead><tr><th>${t('inv.item')}</th><th class="n">${t('system_says')}</th><th class="n">${t('you_counted')}</th><th class="n">${t('difference')}</th></tr></thead>
        <tbody>${c.lines.map((l) => `<tr><td><b>${esc(l.name)}</b></td><td class="n num">${qtyText(l.system_qty, l.unit, { bare: false })}</td><td class="n num">${qtyText(l.counted_qty, l.unit, { bare: false })}</td>
          <td class="n num" style="color:${l.difference < 0 ? 'var(--crit-ink)' : l.difference > 0 ? 'var(--accent)' : 'var(--good-ink)'}">${l.difference ? signed(l.difference, l.unit) : '✓'}</td></tr>`).join('')}</tbody></table></div>`,
      foot: `<button class="btn btn-primary" data-close>${t('close')}</button>`,
    });
  }

  /* ---------- 🕑 history: every movement, or the summary per item ---------- */
  async function drawHistory(head) {
    if (!ui.hFrom) { const d = new Date(); d.setDate(d.getDate() - 6); ui.hFrom = dayKey(d); ui.hTo = dayKey(); }
    const groups = { '': t('all'), purchase: t('move.purchase'), sale: t('move.sale'), waste: t('move.waste'), adjustments: t('counts_fixes'), production: t('inv.batches'), opening: t('inv.kind_opening') };
    const sub = `<div class="seg seg-sm"><button data-act="hist" data-h="moves" class="${ui.hist === 'moves' ? 'on' : ''}">${t('inv.movements')}</button><button data-act="hist" data-h="trace" class="${ui.hist === 'trace' ? 'on' : ''}">${t('inv.summary_by_item')}</button></div>`;
    const filters = `<label class="row small">${t('from')} <input type="date" data-hf value="${ui.hFrom}" style="width:auto"></label>
      <label class="row small">${t('to')} <input type="date" data-ht value="${ui.hTo}" style="width:auto"></label>`;
    if (ui.hist === 'trace') {
      const tr = await get(`/stock/trace?from=${ui.hFrom}&to=${ui.hTo}`);
      const tot = (k) => tr.rows.reduce((s, r) => s + (r[k] || 0), 0);
      root.innerHTML = head + `<div class="card"><div class="card-head">${sub}${filters}</div>
        <p class="muted small" style="margin:0 0 8px">${t('inv.trace_hint')}</p>
        <div class="table-wrap"><table><thead><tr><th>${t('inv.item')}</th><th class="n">${t('inv.opening')}</th><th class="n">${t('inv.bought')}</th><th class="n">${t('inv.made')}</th><th class="n">${t('inv.used_in_batches')}</th><th class="n">${t('inv.sold')}</th><th class="n">${t('move.waste')}</th><th class="n">${t('counts_fixes')}</th><th class="n">${t('inv.closing')}</th><th>${t('inv.last_count')}</th></tr></thead>
        <tbody>${tr.rows.map((r) => `<tr><td><b>${esc(r.name)}</b></td>${['opening', 'purchased', 'produced', 'batch_use', 'sold', 'waste', 'adjustments', 'closing'].map((k) => `<td class="n num ${k === 'closing' ? '' : 'muted'}" style="${k === 'closing' ? 'font-weight:700' : ''}">${r[k] ? qtyText(r[k], r.unit, { bare: false }) : '—'}</td>`).join('')}
          <td class="small">${r.last_count ? `${fmtDateTime(r.last_count.created_at)} ${r.last_count.difference ? `<span style="color:${r.last_count.difference < 0 ? 'var(--crit-ink)' : 'var(--accent)'}">(${signed(r.last_count.difference, r.unit)})</span>` : '✓'}` : `<span class="muted">${t('never')}</span>`}</td></tr>`).join('')
          || `<tr><td colspan="10" class="empty">${t('no_records')}</td></tr>`}</tbody>
        <tfoot><tr><td>${t('total')}</td><td colspan="4"></td><td class="n num">${money(tot('sold_cost'))}</td><td class="n num">${money(tot('waste_cost'))}</td><td colspan="3" class="muted small">${t('inv.at_cost')}</td></tr></tfoot></table></div></div>`;
    } else {
      const moves = await get(`/stock/moves?from=${ui.hFrom}&to=${ui.hTo}${ui.hKind ? `&kinds=${ui.hKind}` : ''}${ui.hItem ? `&item_id=${ui.hItem}` : ''}${ui.hNoSales ? '&no_sales=1' : ''}`);
      root.innerHTML = head + `<div class="card"><div class="card-head">${sub}${filters}
          <select data-hkind style="width:auto">${Object.entries(groups).map(([k, l]) => opt(k, l, ui.hKind || '')).join('')}</select>
          <select data-hitem style="width:auto">${opt('', t('inv.all_items'), ui.hItem || '')}${data.items.map((i) => opt(i.id, itemLabel(i), ui.hItem || '')).join('')}</select>
          <label class="check small"><input type="checkbox" data-hns ${ui.hNoSales ? 'checked' : ''}> ${t('inv.hide_sales')}</label></div>
        <div class="table-wrap"><table><thead><tr><th>${t('time')}</th><th>${t('inv.item')}</th><th>${t('type')}</th><th class="n">${t('qty')}</th><th class="n">${t('inv.balance_after')}</th><th>${t('details')}</th><th>${t('by')}</th></tr></thead>
        <tbody>${moves.map((m) => `<tr><td class="num">${fmtDateTime(m.created_at)}</td><td><b>${esc(m.item_name)}</b></td>
          <td>${t('inv.mk.' + m.kind)}${m.category ? ` <span class="muted small">· ${t((m.kind === 'waste' ? 'inv.wc.' : 'inv.adj.') + m.category) || esc(m.category)}</span>` : ''}</td>
          <td class="n num" style="color:${m.qty < 0 ? 'var(--crit-ink)' : m.qty > 0 ? 'var(--good-ink)' : 'inherit'}"><b>${signed(m.qty, m.unit)}</b></td>
          <td class="n num">${qtyText(m.balance_after, m.unit, { bare: false })}</td><td class="muted small">${esc([m.ref, m.note].filter(Boolean).join(' — '))}</td><td class="muted">${esc(m.user_name || '')}</td></tr>`).join('')
          || `<tr><td colspan="7" class="empty">${t('no_records')}</td></tr>`}</tbody></table></div></div>`;
      root.querySelector('[data-hkind]').addEventListener('change', (e) => { ui.hKind = e.target.value; draw(); });
      root.querySelector('[data-hitem]').addEventListener('change', (e) => { ui.hItem = e.target.value; draw(); });
      root.querySelector('[data-hns]').addEventListener('change', (e) => { ui.hNoSales = e.target.checked; draw(); });
    }
    root.querySelectorAll('[data-hf],[data-ht]').forEach((i) => i.addEventListener('change', () => { ui.hFrom = root.querySelector('[data-hf]').value || ui.hFrom; ui.hTo = root.querySelector('[data-ht]').value || ui.hTo; draw(); }));
    root.querySelectorAll('[data-act="hist"]').forEach((b) => b.addEventListener('click', () => { ui.hist = b.dataset.h; draw(); }));
  }

  await draw();
  return () => { document.removeEventListener('mousedown', onDown); closeMenu(); };
}

/* ---------------------------------------------------------------- item card: everything about one row -- */
async function itemCard(r, act) {
  const it = r.item;
  const counted = r.type === 'item' || r.kind === 'ready';
  const moves = counted && manage ? await get(`/stock/moves?item_id=${it.id}&limit=10`) : [];
  const stat = (l, v) => `<div class="kpi"><div class="label">${l}</div><div class="value" style="font-size:19px">${v}</div></div>`;
  const kindLine = t('inv.kind_note.' + (r.kind === 'prepared' ? 'ingredient' : r.kind));
  return modal({
    title: r.name, wide: true,
    body: `<div class="row" style="justify-content:space-between"><div>${counted
        ? `<span style="font-size:34px;font-weight:800;color:var(--accent)" class="num">${qtyText(r.qty, r.unit, { bare: false })}</span> <span class="muted">${t('in_stock')}</span>`
        : r.kind === 'made' ? `<span style="font-size:34px;font-weight:800;color:var(--accent)" class="num">${r.qty}</span> <span class="muted">${t('inv.can_make')}</span>` : `<b style="font-size:28px">∞</b> <span class="muted">${t('inv.not_counted')}</span>`}</div>
        ${r.kind === 'plain' ? '' : levelPill(r.level)}</div>
      <p class="muted small" style="margin:0">${kindLine}</p>
      ${manage ? `<div class="kpis">
        ${counted ? stat(t('warn_below'), qtyText(it.min_level, r.unit, { bare: false })) + stat(t('lasts_about'), r.lasts == null ? '—' : `${r.lasts} ${t('days')}`) + stat(t('worth'), money(r.value)) : ''}
        ${r.price != null ? stat(t('price'), money(r.price)) : ''}${stat(t('cost'), r.type === 'item' ? costText(r.cost, r.unit) : money(r.cost))}
        ${r.margin_pct != null ? stat(t('margin'), `${r.margin_pct}%`) : ''}
        ${it && it.pack_size !== 1 ? stat(t('inv.pack'), `${esc(it.pack_name || '')} ${qtyText(it.pack_size, it.unit, { bare: false })}`) : ''}</div>` : ''}
      ${r.kind === 'made' ? `<h3>${t('inv.recipe')}</h3><div class="paylines">${(r.product.recipe || []).map((x) => `<p class="payline"><span><b>${esc(x.name)}</b> <em>${qtyText(x.qty, x.unit, { bare: false })}</em></span>${manage ? `<strong>${moneyText(x.qty * x.cost)}</strong>` : ''}</p>`).join('')}</div>` : ''}
      ${it && it.components && it.components.length ? `<h3>🧪 ${t('inv.batch_recipe')} <span class="muted small">${t('inv.one_batch_makes')} ${qtyText(it.batch_yield, it.unit, { bare: false })}</span></h3>
        <div class="paylines">${it.components.map((c) => `<p class="payline"><span><b>${esc(c.name)}</b></span><strong>${qtyText(c.qty, c.unit, { bare: false })}</strong></p>`).join('')}</div>` : ''}
      ${it && it.used_in && it.used_in.length ? `<p class="muted small" style="margin:0">${t('inv.used_in')}: ${esc(it.used_in.join('، '))}</p>` : ''}
      ${counted ? `<div class="muted small">${t('last_counted')}: ${it.last_count ? fmtDateTime(it.last_count) : t('never')}${r.category ? ` · ${t('category')}: ${esc(r.category)}` : ''}</div>` : ''}
      <div class="row">${manage ? `<button class="btn" data-a="edit">${icon('edit')} ${t('edit')}</button>` : ''}
        ${counted && r.active && manage && r.kind !== 'prepared' ? `<button class="btn btn-good" data-a="receive">📥 ${t('inv.receive')}</button>` : ''}
        ${r.kind === 'prepared' && r.active && manage ? `<button class="btn btn-good" data-a="produce">⚙️ ${t('inv.make_batch')}</button>` : ''}
        ${counted && r.active ? `<button class="btn" data-a="waste">🗑 ${t('record_waste')}</button>` : ''}
        ${counted && manage ? `<button class="btn" data-a="adjust">± ${t('inv.correct')}</button><button class="btn" data-a="days">📅 ${t('inv.by_day')}</button>` : ''}</div>
      ${moves.length ? `<h3>${t('what_happened')}</h3><div class="paylines">${moves.map((m) => `<p class="payline"><span><b>${t('inv.mk.' + m.kind)}</b>${m.category ? ` · ${t((m.kind === 'waste' ? 'inv.wc.' : 'inv.adj.') + m.category)}` : ''} <em>${esc([m.ref, m.note].filter(Boolean).join(' — '))}</em><br><em>${fmtDateTime(m.created_at)}${m.user_name ? ' · ' + esc(m.user_name) : ''}</em></span>
        <strong style="color:${m.qty < 0 ? 'var(--crit-ink)' : 'var(--good-ink)'}">${signed(m.qty, m.unit)}</strong></p>`).join('')}</div>` : ''}`,
    foot: `<button class="btn" data-close>${t('close')}</button>`,
    onMount: (el, close) => el.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (!b) return; close(); act(b.dataset.a); }),
  });
}

/* ---------------------------------------------------------------- quick edit: a click on the price or the cost -- */
function quickEdit(r, f) {
  const isCost = f === 'cost';
  const perKilo = isCost && r.type === 'item' && r.unit !== 'pcs'; // typed per kg / L, stored per gram / ml
  const cur = isCost ? (perKilo ? r.cost * 1000 : r.cost) : r.price;
  return formBox(`${isCost ? t('cost') : t('price')} — ${r.name}`,
    field(isCost ? (perKilo ? `${t('cost')} / ${t(r.unit === 'g' ? 'unit.kg' : 'unit.l')}` : r.type === 'item' ? `${t('cost')} / ${unitName(r.unit)}` : t('inv.cost_one')) : t('price'),
      `<input name="v" type="number" min="0" step="any" value="${Math.round(cur * 10000) / 10000}" autofocus>`)
    + (isCost ? `<p class="muted small" style="grid-column:1/-1;margin:0">${t('inv.cost_edit_hint')}</p>` : ''), { okText: t('save') })
    .then(async (v) => {
      if (!v) return false;
      const n = Number(v.v);
      if (!(n >= 0)) { toast(t('err.invalid_amount'), true); return false; }
      if (isCost) await post('/stock/cost', { [r.type === 'item' ? 'stock_item_id' : 'product_id']: r.id, cost: perKilo ? n / 1000 : n });
      else await post(`/stock/products/${r.id}/price`, { price: n });
      toast(t('saved'));
      return true;
    });
}

/* ---------------------------------------------------------------- new / edit item -- */
// One form for the four kinds. A new item's cost is read off what was paid for its first stock (paid ÷ quantity), not guessed.
function itemDialog(r) {
  const isNew = !r;
  let kind = r ? (r.type === 'item' ? 'ingredient' : r.kind) : 'ready';
  const p = r?.product, it = r?.item;
  const hasHistory = !!(it && it.has_history);
  const ingredients = () => data.items.filter((i) => i.is_active && !i.product_id && i.id !== it?.id);
  const recipe = (p?.recipe || []).map((x) => ({ stock_item_id: x.stock_item_id, qty: x.qty }));
  const catList = data.categories;
  const kinds = [['ready', `🥤 ${t('inv.kind.ready')}`], ['made', `🍵 ${t('inv.kind.made')}`], ['plain', `♾ ${t('inv.kind.plain')}`], ['ingredient', `🧂 ${t('inv.kind.ingredient')}`]];
  const allowed = isNew ? kinds : r.type === 'item' ? kinds.filter(([k]) => k === 'ingredient') : kinds.filter(([k]) => k !== 'ingredient');
  return modal({
    title: isNew ? t('inv.new_item') : `${t('edit')} — ${r.name}`, wide: true,
    body: `${allowed.length > 1 ? field(t('inv.what_kind'), `<div class="segmented segmented--wide" data-kind>${allowed.map(([k, l]) => `<button type="button" class="segmented__opt ${k === kind ? 'is-active' : ''}" data-k="${k}">${l}</button>`).join('')}</div>`) : ''}
      <p class="muted small" style="margin:0" data-kind-note></p>
      <div class="form-grid">
        ${field(t('what_called'), `<input name="name" value="${esc(r?.name || '')}" placeholder="${t('product_name_ph')}">`)}
        ${field(t('category'), `<div class="row" style="flex-wrap:nowrap"><select name="category">${opt('', '—', r?.category || ui.cat || '')}${catList.map((c) => opt(c, c, r?.category || ui.cat || '')).join('')}</select>
          <button type="button" class="btn" data-newcat title="${t('new_category')}">${icon('plus')}</button></div>`)}
        <div data-show="ready made plain">${field(t('sell_price_q'), `<input name="price" type="number" step="any" min="0" value="${p?.sell_price ?? ''}" placeholder="${t('egp')}">`)}</div>
        <div data-show="ingredient">${field(t('inv.counted_in'), `<select name="unit" ${hasHistory ? 'disabled' : ''}>${['g', 'ml', 'pcs'].map((u) => opt(u, `${unitName(u)} (${t('inv.unit_hint.' + u)})`, it?.unit || 'g')).join('')}</select>`)}</div>
        <div data-show="ingredient">${field(t('inv.pack_name'), `<input name="pack_name" value="${esc(it?.pack_name || '')}" placeholder="${t('inv.pack_name_ph')}">`)}</div>
        <div data-show="ingredient">${field(t('inv.pack_size'), `<div class="row" style="flex-wrap:nowrap"><input name="pack_size" type="number" step="any" min="0" value="${it?.pack_size ?? 1000}"><span class="muted" data-u></span></div>`)}</div>
        <div data-show="ready ingredient">${field(t('warn_me_below'), `<div class="row" style="flex-wrap:nowrap"><input name="min_level" type="number" step="any" min="0" value="${it?.min_level ?? (kind === 'ingredient' ? '' : 5)}"><span class="muted" data-u></span></div>`)}</div>
        ${!isNew ? `<div data-show="ready plain ingredient">${field(t('inv.cost_now'), `<div class="row" style="flex-wrap:nowrap"><input name="cost" type="number" step="any" min="0" value=""><span class="muted" data-cu></span></div>`)}</div>` : ''}
        ${isNew ? `<div data-show="plain">${field(t('inv.cost_one'), '<input name="plain_cost" type="number" step="any" min="0" value="0">')}</div>` : ''}
      </div>
      <div data-show="made" class="stack">
        <h3>${t('inv.recipe')} <span class="muted small">${t('inv.recipe_hint')}</span></h3>
        <div data-recipe class="stack"></div>
        <div class="row"><button type="button" class="btn btn-sm" data-add-line>${icon('plus')} ${t('inv.add_ingredient')}</button><span class="muted small" data-no-ingredients></span></div>
      </div>
      ${isNew ? `<div data-show="ready ingredient" class="card stack" style="box-shadow:none">
        <h3>${t('inv.first_stock')} <span class="muted small">${t('inv.first_stock_hint')}</span></h3>
        <div class="form-grid">${field(t('inv.how_much_now'), `<div class="row" style="flex-wrap:nowrap"><input name="opening_qty" type="number" step="any" min="0" value="0"><span class="muted" data-u></span></div>`)}
          ${field(t('total_paid'), `<input name="opening_paid" type="number" step="any" min="0" placeholder="${t('egp')}">`)}
          ${field(t('inv.paid_from'), `<select name="opening_method">${opt('outside', t('inv.paid_outside'))}${opt('drawer', t('inv.paid_drawer'))}</select>`)}</div>
        <p class="muted small" style="margin:0" data-unit-cost></p></div>` : ''}
      <p class="small" style="margin:0" data-margin></p>
      ${!isNew ? `<label class="check"><input type="checkbox" name="active" ${r.active ? 'checked' : ''}> ${t('active')} <span class="muted">${t('untick_hide')}</span></label>` : ''}
      ${hasHistory ? `<p class="muted small" style="margin:0">${t('inv.unit_locked')}</p>` : ''}`,
    foot: `<button class="btn" data-close>${t('cancel')}</button><button class="btn btn-primary" data-ok>${isNew ? t('add') : t('save')}</button>`,
    onMount: (el, close) => {
      const q = (n) => el.querySelector(`[name=${n}]`);
      const num = (n) => (q(n) ? Number(q(n).value) || 0 : 0);
      const unitOf = () => (kind === 'ingredient' ? q('unit').value : 'pcs');
      const lineCost = (l) => { const i = itemById(l.stock_item_id); return i ? i.cost * (Number(l.qty) || 0) : 0; };
      const drawRecipe = () => {
        const box = el.querySelector('[data-recipe]');
        const ings = ingredients();
        el.querySelector('[data-no-ingredients]').textContent = ings.length ? '' : t('inv.no_ingredients_yet');
        box.innerHTML = recipe.map((l, i) => { const ing = itemById(l.stock_item_id); return `<div class="row recipe-row" data-i="${i}" style="flex-wrap:nowrap">
          <select data-rf="stock_item_id" style="flex:2">${opt('', t('inv.choose_ingredient'))}${ings.map((x) => opt(x.id, x.name, l.stock_item_id)).join('')}</select>
          <input data-rf="qty" type="number" step="any" min="0" value="${l.qty || ''}" placeholder="${t('inv.eg_10')}" style="flex:1;max-width:110px">
          <span class="muted" style="min-width:44px">${ing ? unitName(ing.unit) : ''}</span>
          ${manage ? `<span class="muted small num" style="min-width:70px">${ing && l.qty ? moneyText(lineCost(l)) : ''}</span>` : ''}
          <button type="button" class="icon-btn" data-rm="${i}" aria-label="${t('remove')}">${icon('x')}</button></div>`; }).join('');
        paintMargin();
      };
      const paintMargin = () => {
        const box = el.querySelector('[data-margin]');
        const price = num('price');
        let cost = null;
        if (kind === 'made') cost = recipe.reduce((s, l) => s + lineCost(l), 0);
        else if (kind === 'plain') cost = isNew ? num('plain_cost') : (q('cost').value !== '' ? num('cost') : p?.cost_price || 0);
        else if (kind === 'ready') cost = isNew ? (num('opening_qty') > 0 && num('opening_paid') > 0 ? num('opening_paid') / num('opening_qty') : null) : (q('cost').value !== '' ? num('cost') : r.cost);
        if (isNew && (kind === 'ready' || kind === 'ingredient')) {
          const qn = num('opening_qty'), paid = num('opening_paid');
          el.querySelector('[data-unit-cost]').textContent = qn > 0 && paid > 0 ? `${t('inv.unit_cost_is')} ${kind === 'ingredient' ? costText(paid / qn, unitOf()) : moneyText(paid / qn)}` : '';
        }
        if (kind === 'ingredient' || !price || cost == null) { box.innerHTML = kind === 'made' && cost ? `${t('inv.one_costs')} <b>${moneyText(cost)}</b>` : ''; return; }
        const m = Math.round((price - cost) * 100) / 100;
        box.innerHTML = `${t('inv.one_costs')} <b>${moneyText(cost)}</b> · ${m < 0 ? `<b style="color:var(--crit-ink)">${t('inv.below_cost_loses')} ${moneyText(-m)}</b>`
          : `${t('margin')} <b style="color:var(--${(m / price) * 100 < THIN_MARGIN ? 'warn-ink' : 'good-ink'})">${moneyText(m)} (${Math.round((m / price) * 1000) / 10}%)</b>`}`;
      };
      const paintKind = () => {
        el.querySelectorAll('[data-show]').forEach((d) => { d.hidden = !d.dataset.show.split(' ').includes(kind); });
        el.querySelector('[data-kind-note]').textContent = t('inv.kind_note.' + kind);
        const u = unitOf();
        el.querySelectorAll('[data-u]').forEach((s) => { s.textContent = unitName(u); });
        el.querySelectorAll('[data-cu]').forEach((s) => { s.textContent = kind === 'ingredient' && u !== 'pcs' ? `/ ${t(u === 'g' ? 'unit.kg' : 'unit.l')}` : `/ ${unitName(u)}`; });
        if (q('cost') && q('cost').value === '' && !isNew) q('cost').placeholder = String(kind === 'ingredient' && u !== 'pcs' ? Math.round(r.cost * 1000 * 100) / 100 : Math.round((r.cost || 0) * 100) / 100);
        if (kind === 'made' && !recipe.length) recipe.push({ stock_item_id: '', qty: '' });
        drawRecipe();
      };
      el.querySelector('[data-kind]')?.addEventListener('click', (e) => {
        const b = e.target.closest('[data-k]'); if (!b) return;
        kind = b.dataset.k;
        el.querySelectorAll('[data-k]').forEach((x) => x.classList.toggle('is-active', x === b));
        paintKind();
      });
      const box = el.querySelector('[data-recipe]');
      box.addEventListener('input', (e) => { const row = e.target.closest('[data-i]'); if (!row || !e.target.dataset.rf) return; recipe[row.dataset.i][e.target.dataset.rf] = e.target.value; paintMargin(); });
      box.addEventListener('change', (e) => { if (e.target.dataset.rf === 'stock_item_id') { recipe[e.target.closest('[data-i]').dataset.i].stock_item_id = Number(e.target.value) || ''; drawRecipe(); } });
      box.addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (!b) return; recipe.splice(Number(b.dataset.rm), 1); drawRecipe(); });
      el.querySelector('[data-add-line]').addEventListener('click', () => { recipe.push({ stock_item_id: '', qty: '' }); drawRecipe(); });
      el.addEventListener('input', (e) => { if (!e.target.closest('[data-recipe]')) paintMargin(); });
      q('unit')?.addEventListener('change', paintKind);
      el.querySelector('[data-newcat]').addEventListener('click', async () => {
        const v = await formBox(t('new_category'), field(t('name'), `<input name="cat" placeholder="${t('category_ph')}">`), { okText: t('add') });
        const name = v && v.cat.trim();
        if (!name) return;
        const sel = q('category');
        if (![...sel.options].some((o) => o.value === name)) sel.insertAdjacentHTML('beforeend', opt(name, name));
        sel.value = name;
      });
      paintKind();
      const ok = el.querySelector('[data-ok]');
      ok.addEventListener('click', () => busy(ok, async () => {
        const name = q('name').value.trim();
        if (!name) throw err('name_required');
        const base = { name, category: q('category').value };
        if (kind === 'ingredient') {
          const u = q('unit').value;
          const body = { ...base, unit: u, pack_name: q('pack_name').value, pack_size: q('pack_size').value || 1, min_level: q('min_level').value || 0 };
          if (isNew) Object.assign(body, { opening_qty: q('opening_qty').value, opening_paid: q('opening_paid').value, opening_method: q('opening_method').value });
          else {
            body.is_active = q('active').checked;
            if (q('cost').value !== '') body.cost = u === 'pcs' ? Number(q('cost').value) : Number(q('cost').value) / 1000;
          }
          if (isNew) await post('/stock/items', body); else await put(`/stock/items/${it.id}`, body);
        } else {
          if (!(num('price') > 0)) throw err('sell_price_required');
          const body = { ...base, kind, sell_price: q('price').value };
          if (kind === 'made') {
            body.recipe = recipe.filter((l) => l.stock_item_id && Number(l.qty) > 0).map((l) => ({ stock_item_id: l.stock_item_id, qty: Number(l.qty) }));
            if (!body.recipe.length) throw err('recipe_required');
          }
          if (kind === 'ready') body.low_stock = q('min_level').value;
          if (kind === 'plain') body.cost_price = isNew ? q('plain_cost').value : (q('cost').value !== '' ? q('cost').value : p?.kind === 'plain' ? p.cost_price : 0);
          if (kind === 'ready' && !isNew && q('cost').value !== '') body.cost_price = q('cost').value;
          if (kind === 'ready' && isNew) Object.assign(body, { opening_qty: q('opening_qty').value, opening_paid: q('opening_paid').value, opening_method: q('opening_method').value });
          if (!isNew) body.active = q('active').checked;
          if (isNew) await post('/stock/products', body); else await put(`/stock/products/${p.id}`, body);
        }
        toast(t('saved'));
        close(true);
      }));
    },
  });
}

/* ---------------------------------------------------------------- categories -- */
function categoriesDialog() {
  const count = (c) => rows().filter((r) => r.category === c).length;
  return modal({
    title: t('categories'),
    body: `<p class="muted small" style="margin:0">${t('rename_cat_hint')}</p>
      ${data.categories.map((c) => `<div class="row" style="flex-wrap:nowrap"><input data-cat="${esc(c)}" value="${esc(c)}"><span class="muted small" style="min-width:24px">${count(c)}</span>
        <button type="button" class="icon-btn" data-del="${esc(c)}" aria-label="${t('delete')}">${icon('trash')}</button></div>`).join('')}
      <div class="row" style="flex-wrap:nowrap"><input data-new placeholder="${t('category_ph')}"><span class="muted small">${t('new_category')}</span></div>`,
    foot: `<button class="btn" data-close>${t('cancel')}</button><button class="btn btn-primary" data-ok>${t('save')}</button>`,
    onMount: (el, close) => {
      el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-del]'); if (!b) return;
        if (!(await confirmBox(`${t('inv.delete_category')} “${b.dataset.del}”`, { danger: true, okText: t('delete') }))) return;
        await del(`/stock/categories?name=${encodeURIComponent(b.dataset.del)}`);
        b.closest('.row').remove();
      });
      const ok = el.querySelector('[data-ok]');
      ok.addEventListener('click', () => busy(ok, async () => {
        for (const i of el.querySelectorAll('[data-cat]')) if (i.value.trim() && i.value.trim() !== i.dataset.cat) await post('/stock/categories', { from: i.dataset.cat, name: i.value.trim() });
        const n = el.querySelector('[data-new]').value.trim();
        if (n) await post('/stock/categories', { name: n });
        toast(t('saved'));
        close(true);
      }));
    },
  });
}

/* ---------------------------------------------------------------- receive a delivery -- */
// Typed the way it arrives — 3 bags of 1 kg — with the total paid for each line; the cost per unit is worked out.
async function receiveDialog(preItemId) {
  const [shift, sup] = await Promise.all([get('/shifts/current'), get('/stock/purchases?from=2000-01-01&to=2000-01-01')]);
  const list = stockItemsForMoves().filter((i) => !i.is_prepared);
  const pre = preItemId ? itemById(preItemId) : null;
  const lines = [{ id: pre ? pre.id : '', packs: '', size: pre ? pre.pack_size : '', total: '' }];
  let method = shift ? 'drawer' : 'outside';
  return modal({
    title: `📥 ${t('receive_delivery')}`, xl: true,
    body: `<p class="muted" style="margin:0">${t('inv.receive_hint')}</p>
      <div class="table-wrap"><table><thead><tr><th>${t('inv.item')}</th><th>${t('how_many')}</th><th>${t('inv.each_is')}</th><th>${t('total_paid')}</th><th>${t('adds_to_stock')}</th><th></th></tr></thead><tbody data-lines></tbody></table></div>
      <div><button class="btn btn-sm" data-add>${icon('plus')} ${t('another_item')}</button></div>
      <div class="form-grid">${field(t('supplier'), `<input name="supplier" list="inv-sups" autocomplete="off"><datalist id="inv-sups">${sup.suppliers.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>`)}${field(t('notes'), '<input name="note">')}</div>
      ${field(t('inv.how_paid'), `<div class="segmented segmented--wide" data-method>
        <button type="button" class="segmented__opt ${method === 'drawer' ? 'is-active' : ''}" data-m="drawer" ${shift ? '' : 'disabled'}>🗄 ${t('inv.paid_drawer')}${shift ? ` (#${shift.id})` : ''}</button>
        <button type="button" class="segmented__opt ${method === 'outside' ? 'is-active' : ''}" data-m="outside">🏦 ${t('inv.paid_outside')}</button>
        <button type="button" class="segmented__opt" data-m="account">🧾 ${t('inv.on_account')}</button></div>`)}
      <p class="muted small" style="margin:0" data-method-note></p>`,
    foot: `<span style="margin-inline-end:auto">${t('total_paid')}: <b data-sum style="font-size:18px"></b></span><button class="btn" data-close>${t('cancel')}</button><button class="btn btn-good btn-lg" data-ok>📥 ${t('receive_stock')}</button>`,
    onMount: (el, close) => {
      const tbody = el.querySelector('[data-lines]');
      const redraw = () => {
        tbody.innerHTML = lines.map((l, i) => { const g = itemById(l.id); return `<tr data-i="${i}">
          <td><select data-f="id" style="min-width:190px">${opt('', '—')}${list.map((x) => opt(x.id, `${itemLabel(x)} (${qtyText(x.on_hand, x.unit, { bare: false })})`, l.id)).join('')}</select></td>
          <td><input data-f="packs" type="number" min="0" step="any" value="${l.packs}" style="width:80px" placeholder="0"></td>
          <td><div class="row" style="flex-wrap:nowrap"><input data-f="size" type="number" min="0" step="any" value="${l.size}" style="width:90px" placeholder="1"><span class="muted small">${g ? unitName(g.unit) : ''}</span></div></td>
          <td><input data-f="total" type="number" min="0" step="any" value="${l.total}" style="width:100px" placeholder="${t('egp')}"></td>
          <td class="small" data-info></td><td><button class="icon-btn" data-rm="${i}" aria-label="${t('remove')}">${icon('x')}</button></td></tr>`; }).join('');
        derived();
      };
      const derived = () => {
        let sum = 0;
        lines.forEach((l, i) => {
          const g = itemById(l.id), packs = Number(l.packs) || 0, size = Number(l.size) || (g ? g.pack_size : 1), tot = Number(l.total) || 0, base = packs * size;
          sum += tot;
          tbody.querySelector(`tr[data-i="${i}"] [data-info]`).innerHTML = g && base ? `<b>${qtyText(g.on_hand, g.unit, { bare: false })} → ${qtyText(g.on_hand + base, g.unit, { bare: false })}</b>${tot ? `<br><span class="muted">${costText(tot / base, g.unit)}${Math.abs(tot / base - g.cost) > 0.0001 ? ` (${t('was')} ${costText(g.cost, g.unit)})` : ''}</span>` : ''}` : '<span class="muted">—</span>';
        });
        el.querySelector('[data-sum]').textContent = moneyText(sum);
      };
      tbody.addEventListener('input', (e) => { const i = e.target.closest('tr')?.dataset.i; if (i == null || !e.target.dataset.f || e.target.dataset.f === 'id') return; lines[i][e.target.dataset.f] = e.target.value; derived(); });
      tbody.addEventListener('change', (e) => {
        const i = e.target.closest('tr')?.dataset.i; if (i == null || e.target.dataset.f !== 'id') return;
        const g = itemById(e.target.value);
        lines[i].id = g ? g.id : ''; lines[i].size = g ? g.pack_size : '';
        redraw(); el.querySelector(`tr[data-i="${i}"] [data-f=packs]`).focus();
      });
      tbody.addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (!b) return; lines.splice(Number(b.dataset.rm), 1); if (!lines.length) lines.push({ id: '', packs: '', size: '', total: '' }); redraw(); });
      el.querySelector('[data-add]').addEventListener('click', () => { lines.push({ id: '', packs: '', size: '', total: '' }); redraw(); tbody.querySelector('tr:last-child select').focus(); });
      const paintMethod = () => { el.querySelector('[data-method-note]').textContent = t('inv.method_note.' + method); };
      el.querySelector('[data-method]').addEventListener('click', (e) => {
        const b = e.target.closest('[data-m]'); if (!b || b.disabled) return;
        method = b.dataset.m; el.querySelectorAll('[data-m]').forEach((x) => x.classList.toggle('is-active', x === b)); paintMethod();
      });
      redraw(); paintMethod();
      const ok = el.querySelector('[data-ok]');
      ok.addEventListener('click', () => busy(ok, async () => {
        const send = lines.filter((l) => l.id && Number(l.packs) > 0);
        if (!send.length) throw err('empty_delivery');
        const supplier = el.querySelector('[name=supplier]').value.trim();
        if (method === 'account' && !supplier) { el.querySelector('[name=supplier]').focus(); throw err('supplier_required'); }
        await post('/stock/purchases', { supplier, note: el.querySelector('[name=note]').value, method,
          lines: send.map((l) => ({ stock_item_id: l.id, packs: Number(l.packs), pack_size: Number(l.size) || itemById(l.id).pack_size, total_cost: Number(l.total) || 0 })) });
        toast(`${t('delivery_received')} — ${el.querySelector('[data-sum]').textContent}`);
        if (method === 'drawer') window.dispatchEvent(new Event('psm:shift'));
        close(true);
      }));
    },
  });
}
// fix a delivery line typed wrong
function correctLineDialog(l) {
  return formBox(`✏️ ${t('inv.correct_line')} — ${l.name}`,
    field(`${t('how_many')}${l.pack_size !== 1 ? ` (× ${qtyText(l.pack_size, l.unit, { bare: false })})` : ` (${unitName(l.unit)})`}`, `<input name="packs" type="number" step="any" min="0" value="${l.packs}">`)
    + field(t('total_paid'), `<input name="total_cost" type="number" step="any" min="0" value="${l.total_cost}">`)
    + `<p class="muted small" style="grid-column:1/-1;margin:0">${t('inv.correct_line_hint')}</p>`, { okText: t('save') })
    .then(async (v) => { if (!v) return false; await post(`/stock/purchase-lines/${l.id}/correct`, v); toast(t('saved')); return true; });
}

/* ---------------------------------------------------------------- waste -- */
function wasteDialog(preId) {
  const list = stockItemsForMoves();
  return modal({
    title: `🗑 ${t('record_waste')}`,
    body: `<p class="muted" style="margin:0">${t('waste_hint')}</p>
      ${field(t('what_wasted'), `<select name="id">${list.map((i) => opt(i.id, `${itemLabel(i)}${manage ? ` (${qtyText(i.on_hand, i.unit, { bare: false })})` : ''}`, preId)).join('')}</select>`)}
      <div class="form-grid">${field(t('how_many'), '<div class="row" style="flex-wrap:nowrap"><input name="qty" type="number" min="0" step="any" value="1"><span class="muted" data-u></span></div>')}
        ${field(t('why'), `<select name="category">${WASTE_CATS.map((c) => opt(c, t('inv.wc.' + c))).join('')}</select>`)}</div>
      ${field(t('notes'), '<input name="note">')}
      <p class="muted small" style="margin:0" data-cost></p>`,
    foot: `<button class="btn" data-close>${t('cancel')}</button><button class="btn btn-danger" data-ok>🗑 ${t('record_waste')}</button>`,
    onMount: (el, close) => {
      const q = (n) => el.querySelector(`[name=${n}]`);
      const paint = () => {
        const g = itemById(q('id').value);
        el.querySelector('[data-u]').textContent = g ? unitName(g.unit) : '';
        el.querySelector('[data-cost]').textContent = g && manage && g.cost != null ? `${t('inv.about')} ${moneyText((Number(q('qty').value) || 0) * g.cost)}` : '';
        q('note').placeholder = q('category').value === 'other' ? t('inv.say_why') : '';
      };
      el.addEventListener('input', paint); el.addEventListener('change', paint); paint();
      const ok = el.querySelector('[data-ok]');
      ok.addEventListener('click', () => busy(ok, async () => {
        const g = itemById(q('id').value);
        const qty = Number(q('qty').value);
        if (q('category').value === 'other' && !q('note').value.trim()) { q('note').focus(); throw err('describe_reason'); }
        const r = await post('/stock/waste', { stock_item_id: g.id, qty, category: q('category').value, note: q('note').value });
        toast(`${t('waste_recorded')}: ${qtyText(qty, g.unit, { bare: false })} ${itemLabel(g)}`);
        warn(r.warnings);
        close(true);
      }));
    },
  });
}
const warn = (list) => { if (list && list.length) toast(list.map((w) => `${w.name}: ${t('inv.lv.' + w.level)}`).join(' · '), true); };

/* ---------------------------------------------------------------- correct (add or take off by hand) -- */
function adjustDialog(it) {
  let sign = -1;
  return modal({
    title: `± ${t('inv.correct')} — ${itemLabel(it)}`,
    body: `<p class="muted" style="margin:0">${t('inv.correct_hint')}</p>
      <div class="segmented segmented--wide" data-sign><button type="button" class="segmented__opt" data-s="1">➕ ${t('inv.add')}</button><button type="button" class="segmented__opt is-active" data-s="-1">➖ ${t('inv.take_off')}</button></div>
      <div class="form-grid">${field(`${t('how_many')} (${unitName(it.unit)})`, '<input name="qty" type="number" min="0" step="any">')}
        ${field(t('why'), `<select name="category">${ADJUST_CATS.map((c) => opt(c, t('inv.adj.' + c))).join('')}</select>`)}</div>
      ${field(t('notes'), '<input name="note">')}
      <p class="small" style="margin:0" data-preview></p>`,
    foot: `<button class="btn" data-close>${t('cancel')}</button><button class="btn btn-primary" data-ok>${t('save')}</button>`,
    onMount: (el, close) => {
      const q = (n) => el.querySelector(`[name=${n}]`);
      const paint = () => { const d = sign * (Number(q('qty').value) || 0); el.querySelector('[data-preview]').innerHTML = d ? `${qtyText(it.on_hand, it.unit, { bare: false })} → <b>${qtyText(it.on_hand + d, it.unit, { bare: false })}</b>` : ''; };
      el.querySelector('[data-sign]').addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (!b) return; sign = Number(b.dataset.s); el.querySelectorAll('[data-s]').forEach((x) => x.classList.toggle('is-active', x === b)); paint(); });
      el.addEventListener('input', paint);
      const ok = el.querySelector('[data-ok]');
      ok.addEventListener('click', () => busy(ok, async () => {
        const d = sign * (Number(q('qty').value) || 0);
        if (!d) throw err('enter_delta');
        if (q('category').value === 'other' && !q('note').value.trim()) { q('note').focus(); throw err('describe_reason'); }
        await post('/stock/adjust', { stock_item_id: it.id, delta: d, category: q('category').value, note: q('note').value });
        toast(t('saved'));
        close(true);
      }));
    },
  });
}

/* ---------------------------------------------------------------- fix the starting stock ("it was entered wrong") -- */
function fixDialog(it) {
  return formBox(`✍️ ${t('inv.fix_start')} — ${itemLabel(it)}`,
    `<div class="banner info" style="grid-column:1/-1;display:block">${t('entry_hint')}</div>`
    + field(`${t('inv.right_amount')} (${t('system_stock')}: ${qtyText(it.on_hand, it.unit, { bare: false })})`, `<input name="qty" type="number" min="0" step="any" value="${Math.round(it.on_hand * 1000) / 1000}">`)
    + field(t('notes'), '<input name="note">'), { okText: t('save') })
    .then(async (v) => { if (!v) return false; await post(`/stock/items/${it.id}/fix-start`, v); toast(`${itemLabel(it)} ✔ (${t('not_loss')})`); return true; });
}

/* ---------------------------------------------------------------- count the shelf -- */
function countDialog() {
  const list = sheetOrder();
  const grouped = new Set(list.map((i) => i.category || '')).size > 1;
  let lastCat = null;
  const rowsHtml = list.map((g, i) => {
    const cat = g.category || '';
    const headRow = grouped && cat !== lastCat ? `<tr class="sheet-cat" data-cat="${esc(cat)}"><td colspan="5">— ${esc(cat || t('other'))} —</td></tr>` : '';
    lastCat = cat;
    return headRow + `<tr data-n="${esc(itemLabel(g).toLowerCase())}" data-c="${esc(cat)}"><td class="num muted">${i + 1}</td><td><b>${esc(itemLabel(g))}</b></td><td class="n num">${qtyText(g.on_hand, g.unit, { bare: false })}</td>
      <td><div class="row" style="flex-wrap:nowrap"><input data-id="${g.id}" type="number" min="0" step="any" style="max-width:110px"><span class="muted small">${unitName(g.unit)}</span></div></td><td class="n num" data-d="${g.id}">—</td></tr>`;
  }).join('');
  return modal({
    title: `🔢 ${t('count_stock')}`, wide: true,
    body: `<p class="muted" style="margin:0">${t('count_all_hint')}</p>
      <div class="row"><input type="search" data-q placeholder="${t('search')}" style="max-width:220px"><button type="button" class="btn btn-sm" data-print-sheet>🖨 ${t('count_sheet')}</button><span class="muted small">${t('same_order_as_sheet')}</span></div>
      <div class="table-wrap"><table><thead><tr><th>#</th><th>${t('inv.item')}</th><th class="n">${t('system_says')}</th><th>${t('you_counted')}</th><th class="n">${t('difference')}</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>
      <div class="form-grid">${field(t('why_mismatch'), `<select name="category">${ADJUST_CATS.map((c) => opt(c, t('inv.adj.' + c))).join('')}</select>`)}${field(t('notes'), '<input name="note">')}</div>
      <div class="muted small" data-summary></div>`,
    foot: `<button class="btn" data-close>${t('cancel')}</button><button class="btn btn-primary btn-lg" data-ok>${t('save_count')}</button>`,
    onMount: (el, close) => {
      const diffOf = (i) => Math.round((Number(i.value) - itemById(i.dataset.id).on_hand) * 1000) / 1000;
      const summary = () => {
        let n = 0, d = 0, v = 0;
        el.querySelectorAll('[data-id]').forEach((i) => { if (i.value === '') return; const df = diffOf(i); n++; if (df) d++; v += df * (itemById(i.dataset.id).cost || 0); });
        el.querySelector('[data-summary]').textContent = n ? `${n} ${t('counted_items')} · ${d} ${t('different')}${manage ? ` · ${t('value')} ${v >= 0 ? '+' : ''}${moneyText(v)}` : ''}` : '';
      };
      el.querySelector('[data-q]').addEventListener('input', (e) => {
        const q = e.target.value.trim().toLowerCase();
        el.querySelectorAll('tr[data-n]').forEach((tr) => tr.classList.toggle('hidden', !!q && !tr.dataset.n.includes(q)));
        el.querySelectorAll('tr.sheet-cat').forEach((h) => h.classList.toggle('hidden', !!q && ![...el.querySelectorAll(`tr[data-n][data-c="${CSS.escape(h.dataset.cat)}"]`)].some((tr) => !tr.classList.contains('hidden'))));
      });
      el.querySelector('[data-print-sheet]').addEventListener('click', () => printStock('sheet'));
      el.addEventListener('input', (e) => {
        const id = e.target.dataset.id; if (!id) return;
        const g = itemById(id), c = el.querySelector(`[data-d="${id}"]`);
        if (e.target.value === '') { c.textContent = '—'; c.style.color = ''; summary(); return; }
        const d = diffOf(e.target);
        c.innerHTML = d === 0 ? `✓ ${t('matches')}` : `<b>${signed(d, g.unit)}</b>`;
        c.style.color = d === 0 ? 'var(--good-ink)' : d < 0 ? 'var(--crit-ink)' : 'var(--accent)';
        summary();
      });
      const ok = el.querySelector('[data-ok]');
      ok.addEventListener('click', () => busy(ok, async () => {
        const lines = [...el.querySelectorAll('[data-id]')].filter((i) => i.value !== '').map((i) => ({ stock_item_id: Number(i.dataset.id), counted: Number(i.value) }));
        if (!lines.length) throw err('empty_count');
        const diffs = lines.filter((l) => Math.abs(l.counted - itemById(l.stock_item_id).on_hand) > 0.0001).length;
        if (!(await confirmBox(t('confirm_count').replace('{n}', lines.length).replace('{d}', diffs), { okText: t('save_count') }))) return;
        const r = await post('/stock/count', { category: el.querySelector('[name=category]').value, note: el.querySelector('[name=note]').value, lines });
        close(true);
        toast(t('count_saved'));
        const lost = r.lines.reduce((s, l) => s + l.value, 0);
        modal({
          title: t('count_result'),
          body: `<div class="paylines">${r.lines.map((l) => `<p class="payline"><span><b>${esc(l.name)}</b> <em>${qtyText(l.system, l.unit, { bare: false })} → ${qtyText(l.counted, l.unit, { bare: false })}</em></span>
            <strong style="color:${l.difference < 0 ? 'var(--crit-ink)' : l.difference > 0 ? 'var(--accent)' : 'var(--good-ink)'}">${l.difference ? signed(l.difference, l.unit) : '✓'}</strong></p>`).join('')}
            ${manage ? `<p class="payline payline--total"><span>${t('value')}</span><strong>${lost >= 0 ? '+' : ''}${moneyText(lost)}</strong></p>` : ''}</div>`,
          foot: `<button class="btn btn-primary" data-close>${t('close')}</button>`,
        });
      }));
    },
  });
}

/* ---------------------------------------------------------------- batches: a syrup made in-house -- */
function batchDialog(it) {
  const comps = (it.components || []).map((c) => ({ stock_item_id: c.component_id, qty: c.qty }));
  const others = data.items.filter((i) => i.is_active && !i.product_id && i.id !== it.id);
  return modal({
    title: `🧪 ${t('inv.batch_recipe')} — ${it.name}`, wide: true,
    body: `<p class="muted" style="margin:0">${t('inv.batch_hint')}</p>
      <label class="check"><input type="checkbox" name="enabled" ${it.is_prepared ? 'checked' : ''}> <b>${t('inv.made_in_house')}</b></label>
      <div data-on class="stack">
        ${field(`${t('inv.one_batch_makes')} (${unitName(it.unit)})`, `<input name="yield" type="number" step="any" min="0" value="${it.batch_yield || ''}" style="max-width:160px">`)}
        <h3>${t('inv.one_batch_uses')}</h3><div data-comps class="stack"></div>
        <div><button type="button" class="btn btn-sm" data-add>${icon('plus')} ${t('inv.add_ingredient')}</button></div></div>`,
    foot: `<button class="btn" data-close>${t('cancel')}</button><button class="btn btn-primary" data-ok>${t('save')}</button>`,
    onMount: (el, close) => {
      const box = el.querySelector('[data-comps]');
      const draw = () => {
        if (!comps.length) comps.push({ stock_item_id: '', qty: '' });
        box.innerHTML = comps.map((c, i) => `<div class="row" data-i="${i}" style="flex-wrap:nowrap"><select data-cf="stock_item_id" style="flex:2">${opt('', t('inv.choose_ingredient'))}${others.map((x) => opt(x.id, x.name, c.stock_item_id)).join('')}</select>
          <input data-cf="qty" type="number" step="any" min="0" value="${c.qty || ''}" style="max-width:110px"><span class="muted" style="min-width:44px">${itemById(c.stock_item_id) ? unitName(itemById(c.stock_item_id).unit) : ''}</span>
          <button type="button" class="icon-btn" data-rm="${i}" aria-label="${t('remove')}">${icon('x')}</button></div>`).join('');
        el.querySelector('[data-on]').hidden = !el.querySelector('[name=enabled]').checked;
      };
      box.addEventListener('input', (e) => { const r = e.target.closest('[data-i]'); if (r && e.target.dataset.cf) comps[r.dataset.i][e.target.dataset.cf] = e.target.value; });
      box.addEventListener('change', (e) => { if (e.target.dataset.cf === 'stock_item_id') draw(); });
      box.addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (!b) return; comps.splice(Number(b.dataset.rm), 1); draw(); });
      el.querySelector('[data-add]').addEventListener('click', () => { comps.push({ stock_item_id: '', qty: '' }); draw(); });
      el.querySelector('[name=enabled]').addEventListener('change', draw);
      draw();
      const ok = el.querySelector('[data-ok]');
      ok.addEventListener('click', () => busy(ok, async () => {
        await post(`/stock/items/${it.id}/batch`, { enabled: el.querySelector('[name=enabled]').checked, yield: el.querySelector('[name=yield]').value,
          components: comps.filter((c) => c.stock_item_id && Number(c.qty) > 0).map((c) => ({ stock_item_id: Number(c.stock_item_id), qty: Number(c.qty) })) });
        toast(t('saved'));
        close(true);
      }));
    },
  });
}
function produceDialog(preId) {
  const list = data.items.filter((i) => i.is_prepared && i.is_active);
  if (!list.length) { toast(t('inv.no_prepared'), true); return Promise.resolve(false); }
  return modal({
    title: `⚙️ ${t('inv.make_batch')}`,
    body: `${field(t('inv.what_made'), `<select name="id">${list.map((i) => opt(i.id, i.name, preId)).join('')}</select>`)}
      ${field(t('inv.how_many_batches'), '<input name="batches" type="number" step="any" min="0" value="1">')}
      <div class="paylines" data-preview></div>${field(t('notes'), '<input name="note">')}`,
    foot: `<button class="btn" data-close>${t('cancel')}</button><button class="btn btn-good" data-ok>⚙️ ${t('inv.record_batch')}</button>`,
    onMount: (el, close) => {
      const q = (n) => el.querySelector(`[name=${n}]`);
      const paint = () => {
        const g = itemById(q('id').value), n = Number(q('batches').value) || 0;
        el.querySelector('[data-preview]').innerHTML = g ? g.components.map((c) => { const ci = itemById(c.component_id); return `<p class="payline"><span>− ${esc(c.name)}</span><strong style="color:var(--crit-ink)">${qtyText(c.qty * n, c.unit, { bare: false })}${ci ? ` <span class="muted small">(${t('inv.left')} ${qtyText(ci.on_hand - c.qty * n, ci.unit, { bare: false })})</span>` : ''}</strong></p>`; }).join('')
          + `<p class="payline payline--total"><span>+ ${esc(g.name)}</span><strong style="color:var(--good-ink)">${qtyText(g.batch_yield * n, g.unit, { bare: false })}</strong></p>` : '';
      };
      el.addEventListener('input', paint); el.addEventListener('change', paint); paint();
      const ok = el.querySelector('[data-ok]');
      ok.addEventListener('click', () => busy(ok, async () => {
        const r = await post(`/stock/items/${q('id').value}/produce`, { batches: q('batches').value, note: q('note').value });
        toast(t('saved')); warn(r.warnings); close(true);
      }));
    },
  });
}

/* ---------------------------------------------------------------- history by day -- */
async function daysDialog(it) {
  const d = await get(`/stock/items/${it.id}/days`);
  modal({
    title: `📅 ${itemLabel(it)} — ${t('inv.by_day')}`, wide: true,
    body: `<p class="muted small" style="margin:0">${t('inv.days_hint')}</p>
      <div class="table-wrap"><table><thead><tr><th>${t('date')}</th><th class="n">${t('inv.received')}</th><th class="n">${t('inv.used')}</th><th class="n">${t('move.waste')}</th><th class="n">${t('counts_fixes')}</th><th class="n">${t('inv.end_of_day')}</th></tr></thead>
      <tbody>${d.days.map((x) => `<tr><td class="num">${x.date}</td>${['received', 'used', 'waste', 'adjust'].map((k) => `<td class="n num muted">${x[k] ? (k === 'adjust' ? signed(x[k], it.unit) : qtyText(x[k], it.unit, { bare: false })) : '—'}</td>`).join('')}
        <td class="n num"><b>${qtyText(x.end_balance, it.unit, { bare: false })}</b></td></tr>`).join('') || `<tr><td colspan="6" class="empty">${t('no_records')}</td></tr>`}</tbody></table></div>`,
    foot: `<button class="btn btn-primary" data-close>${t('close')}</button>`,
  });
}

/* ---------------------------------------------------------------- switch off / delete -- */
async function toggleActive(r) {
  const on = !r.active;
  if (r.type === 'product') await post(`/stock/products/${r.id}/active`, { active: on });
  else await put(`/stock/items/${r.id}`, { is_active: on });
  toast(on ? t('inv.switched_on') : t('inv.switched_off'));
  return true;
}
async function deleteRow(r) {
  if (!(await confirmBox(`${t('confirm_delete')} — ${r.name}`, { danger: true, okText: t('delete') }))) return false;
  if (r.type === 'product') await del(`/stock/products/${r.id}`); else await del(`/stock/items/${r.id}`);
  toast(t('deleted'));
  return true;
}

/* ---------------------------------------------------------------- print & Excel -- */
// The count sheet and the Count screen list items in the same order — by category, then name, numbered — to copy line by line.
const sheetOrder = () => stockItemsForMoves().sort((a, b) => (a.category || '￿').localeCompare(b.category || '￿') || itemLabel(a).localeCompare(itemLabel(b)));
function printStockDialog() {
  let kind = 'list';
  return modal({
    title: `🖨 ${t('print_stock')}`,
    body: `<p class="muted" style="margin:0">${t('print_stock_hint')}</p>
      <div class="lang-choices">
        <button type="button" class="lang-choice on" data-k="list"><b>📋 ${t('stock_list')}</b><span class="muted small">${t('stock_list_hint')}</span></button>
        <button type="button" class="lang-choice" data-k="sheet"><b>✍️ ${t('count_sheet')}</b><span class="muted small">${t('count_sheet_hint')}</span></button></div>`,
    foot: `<button class="btn" data-close>${t('cancel')}</button><button class="btn btn-primary btn-lg" data-ok>🖨 ${t('print')}</button>`,
    onMount: (el, close) => {
      el.querySelectorAll('[data-k]').forEach((b) => b.addEventListener('click', () => { kind = b.dataset.k; el.querySelectorAll('[data-k]').forEach((x) => x.classList.toggle('on', x === b)); }));
      const ok = el.querySelector('[data-ok]');
      ok.addEventListener('click', () => busy(ok, async () => { await printStock(kind); close(true); }));
    },
  });
}
async function printStock(kind) {
  const list = sheetOrder();
  const sheet = kind === 'sheet';
  const total = list.reduce((a, i) => a + (i.value || 0), 0);
  const multi = new Set(list.map((i) => i.category || '')).size > 1;
  let lastCat = null;
  const body = list.map((g, i) => {
    const headRow = multi && (g.category || '') !== lastCat ? `<div class="sec">— ${esc(g.category || t('other'))} —</div>` : '';
    lastCat = g.category || '';
    return headRow + (sheet
      ? `<div class="l"><span><b>${i + 1}. ${esc(itemLabel(g))}</b><br>${t('system')}: ${qtyText(g.on_hand, g.unit, { bare: false })}</span><span class="box"></span></div>`
      : slipLine(`${i + 1}. ${esc(itemLabel(g))}${g.level !== 'ok' ? ' ⚠' : ''}`, `<b>${qtyText(g.on_hand, g.unit, { bare: false })}</b>`));
  }).join('');
  const inner = `${slipHead(sheet ? t('count_sheet') : t('stock_list'))}<hr><div>${slipStamp(Date.now())}</div><div>${t('by')}: ${esc(state.user.name)}</div><hr>
    ${body}<hr>${slipLine(`${list.length} ${t('inv.items')}`, sheet || !manage ? '' : `<b>${t('worth')} ${slipMoney(total)}</b>`)}
    ${sheet ? `<hr><div class="c">${t('counted_by')}: ____________</div>` : ''}`;
  const r = await printSlip(inner, sheet ? 'count-sheet' : 'stock-list');
  if (r && r.ok) toast(t('sent_to_printer'));
}
// CSV with a BOM so Arabic opens right in Excel
function downloadCSV() {
  const kindName = (r) => t('inv.kind.' + (r.kind === 'prepared' ? 'ingredient' : r.kind));
  const head = [t('inv.item'), t('inv.what_kind'), t('category'), t('in_stock'), t('inv.unit'), t('warn_below'), t('status'), t('price'), t('cost'), t('margin') + ' %', t('worth')];
  const lines = [head];
  for (const r of rows().filter((x) => x.active)) {
    lines.push([r.name, kindName(r), r.category, r.qty == null ? '' : r3(r.qty), unitName(r.unit), r.item ? r.item.min_level : '', r.kind === 'plain' ? '' : t('stk.' + (r.level === 'below_zero' ? 'out' : r.level)),
      r.price ?? '', r.cost == null ? '' : Math.round(r.cost * 10000) / 10000, r.margin_pct ?? '', r.value ?? '']);
  }
  const csv = '﻿' + lines.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `stock-${dayKey()}.csv`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
void lang;
