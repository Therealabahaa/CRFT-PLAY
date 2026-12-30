'use strict';

// Waste, stock counts and corrections.
/* ------------------------------ waste ------------------------------ */
// Used by the manager (Inventory) and by cashiers (their Shift screen). A cashier only gets names + units, never quantities or costs.
const wasteModal = safe(async (preId, done) => {
  const admin = isAdmin();
  let list;
  if (admin) {
    if (!inv.ings.length) await loadIngs();
    list = activeIngs();
  } else list = await api('/api/waste-items');
  if (!list.length) return toast(tr('No inventory items yet'), 'err');
  list = [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  let item = list.find((g) => g.id == preId);
  const m = modal({
    title: tr('Record waste'),
    body: ui`<div class="waste-form">
      <div class="combo">
        <label for="w-q">Item</label>
        <input id="w-q" autocomplete="off" placeholder="Search or choose an item" value="${esc(item?.name || '')}"
          role="combobox" aria-expanded="false" aria-controls="w-options" aria-autocomplete="list" required>
        <div id="w-options" class="combo-list" role="listbox" aria-label="Item" hidden></div>
      </div>
      <div class="waste-fields">
        <div><label for="w-qty">Quantity wasted</label><div id="wq"></div></div>
        <label><span>Reason</span>${reasonSelect(WASTE_REASONS)}</label>
      </div>
      <div><label for="w-note">Note (optional)</label><input id="w-note" name="note" maxlength="200"></div>
      ${admin ? ui`<div id="w-preview" aria-live="polite">
        <div>In stock<b id="w-stock">—</b></div>
        <div>After waste<b id="w-after">—</b></div>
        <div>Waste cost<b id="w-cost">—</b></div>
        <span id="w-warning" hidden>Stock will fall below zero.</span>
      </div>` : ui('<small class="muted">It is saved in your current shift.</small>')}
    </div>`,
    footer: ui`<button class="btn" data-close>Cancel</button><button class="btn primary" id="w-go">Record waste</button>`,
  });
  const search = $('#w-q', m.el),
    options = $('#w-options', m.el),
    quantity = $('#wq', m.el),
    reason = $('[name=cat]', m.el),
    note = $('#w-note', m.el);
  const preview = () => {
    if (!admin) return;
    const stocked = item && hasStock(item),
      qty = Math.round((readQty(m.el, 'qty') + Number.EPSILON) * 10000) / 10000,
      remaining = stocked ? item.stock - qty : 0;
    $('#w-stock', m.el).textContent = stocked ? fmtQty(item.stock, item.unit) : item ? tr('Not tracked') : '—';
    $('#w-after', m.el).textContent = stocked && qty > 0 ? fmtQty(remaining, item.unit) : '—';
    $('#w-cost', m.el).textContent = item && qty > 0 ? moneyN(roundMoney(qty * item.cost)) : '—';
    $('#w-warning', m.el).hidden = !(qty > 0 && remaining < 0);
  };
  const slot = () => {
    quantity.innerHTML = item
      ? qtyHTML('qty', item.unit, '', '0')
      : ui('<input disabled placeholder="Choose an item…">');
    $('input', quantity).id = 'w-qty';
    if (item) {
      $('input', quantity).required = true;
      $('select', quantity).setAttribute('aria-label', tr('Unit'));
    }
    preview();
  };
  quantity.oninput = quantity.onchange = preview;
  reason.onchange = () => {
    note.required = reason.value === 'other';
    $('label[for=w-note]', m.el).textContent = note.required ? tr('Reason (required)') : tr('Note (optional)');
  };
  slot();
  // Keep keyboard focus in the search box while navigating the results.
  let hits = [], active = -1;
  const hide = () => {
    options.hidden = true;
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
  };
  const highlight = (index) => {
    options.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const row = options.children[index];
    row.setAttribute('aria-selected', 'true');
    search.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  };
  const show = (filter = false) => {
    const q = filter || !item ? search.value.trim().toLowerCase() : '';
    hits = list.filter((g) => g.name.toLowerCase().includes(q));
    // A single match enables the quantity field immediately, including when tabbing.
    if (filter) {
      const match = hits.length === 1 ? hits[0] : undefined;
      if (match !== item) {
        item = match;
        slot();
      }
    }
    options.innerHTML = hits.length
      ? hits.map((g, i) => `<div class="combo-it" role="option" id="w-opt-${i}" data-index="${i}">${esc(g.name)}</div>`).join('')
      : ui('<div class="combo-it muted" role="option" aria-disabled="true">Nothing matches</div>');
    options.hidden = false;
    search.setAttribute('aria-expanded', 'true');
    if (hits.length) highlight(Math.max(0, hits.indexOf(item)));
    else search.removeAttribute('aria-activedescendant');
  };
  const pick = (g) => {
    if (item !== g) {
      item = g;
      slot();
    }
    search.value = g.name;
    hide();
    $('#w-qty', m.el).focus();
  };
  search.onclick = () => {
    search.select();
    show();
  };
  search.oninput = () => show(true);
  search.onblur = () => {
    if (item) search.value = item.name;
    hide();
  };
  options.onmousedown = (e) => e.preventDefault();
  options.onclick = (e) => {
    const row = e.target.closest('[data-index]');
    if (row) pick(hits[row.dataset.index]);
  };
  search.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (options.hidden) show();
      else if (hits.length) highlight((active + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length);
    } else if (!options.hidden && e.key === 'Enter' && hits.length) {
      e.preventDefault();
      pick(hits[active]);
    } else if (!options.hidden && e.key === 'Escape') {
      e.stopPropagation();
      hide();
    }
  };
  if (item && !TOUCH()) $('#w-qty', m.el).focus();
  $('#w-go', m.el).onclick = safe(async () => {
    const g = item;
    if (!g) throw new Error(tr('Choose what was wasted'));
    const qty = readQty(m.el, 'qty');
    if (!(qty > 0)) throw new Error(tr('Enter how much was wasted'));
    if (note.required && !note.value.trim()) {
      note.focus();
      throw new Error(tr('Describe the reason'));
    }
    const r = await api('/api/inventory/waste', 'POST', {
      ingredient_id: g.id,
      qty,
      category: val(m.el, 'cat'),
      note: val(m.el, 'note'),
    });
    m.close();
    toast(ui`Recorded: ${fmtQty(qty, g.unit)} of ${g.name} wasted`);
    if (r.warnings?.length) toast('⚠ ' + r.warnings.join('; '), 'err');
    done ? done() : afterChange();
  });
});
/* ------------------------------ count the shelf ------------------------------ */
// متوسط السعر under an item's name
const averageLine = (g) =>
  g.cost > 0
    ? `${loungeUI.t('Average price', 'متوسط السعر')} ${StockPages.priceOf(g.cost, g.unit)}`
    : loungeUI.t('No price recorded yet', 'لسه مفيش سعر مسجل');
// What a difference is worth: at the item's average price now, the same as the server records. Minus = missing
const countValue = (g, diff) => roundMoney(diff * (g.cost || 0));
const signedMoney = (v) => `<bdi dir="ltr">${v < 0 ? '−' : v > 0 ? '+' : ''}${moneyN(Math.abs(v))}</bdi>`;
// all the differences of a count together: what is missing, what was found, and the two against each other
const countTotals = (values) => {
  const t = loungeUI.t,
    sum = (list) => roundMoney(list.reduce((a, v) => a + v, 0)),
    missing = sum(values.filter((v) => v < 0)),
    found = sum(values.filter((v) => v > 0));
  return [
    missing && `${t('Loss', 'الخسارة')} <b style="color:var(--bad)">${signedMoney(missing)}</b>`,
    found && `${t('Found extra', 'زيادة')} <b style="color:var(--info)">${signedMoney(found)}</b>`,
    missing && found && `${t('Net', 'الصافي')} <b>${signedMoney(roundMoney(missing + found))}</b>`,
  ].filter(Boolean).join(' · ');
};
const countNote = (inProfit) =>
  inProfit
    ? loungeUI.t(
        'Worked out at the average price now. What is missing is counted as a cost, so the profit goes down by it; extra raises it.',
        'محسوبة بمتوسط السعر دلوقتي. الناقص بيتحسب تكلفة فالربح بيقل بقيمته، والزيادة بتزوّده.'
      )
    : loungeUI.t(
        'Worked out at the average price now. This count corrects the stock; it does not change the reported profit.',
        'محسوبة بمتوسط السعر دلوقتي. الجرد ده بيصحح المخزون ومش بيغيّر الربح في التقارير.'
      );
// Was it really used or lost, or was only the number wrong? The last answer is offered again (the server keeps it as count_profit).
const profitBox = () =>
  `<label class="check" style="margin:8px 0 4px"><input type="checkbox" name="profit" ${settingOn('count_profit') ? 'checked' : ''}> <b>${loungeUI.t('Put the difference in the profit', 'دخّل الفرق في الربح')}</b></label>`;
const inProfit = (el) => !!$('[name=profit]', el)?.checked;
// sent with a count
function profitAnswer(el) {
  state.settings.count_profit = inProfit(el) ? '1' : '0';
  return { profit: inProfit(el) };
}
// after a count, wherever it was opened from (Inventory, a delivery)
async function countSaved(done) {
  if (state.view === views.inventory) await afterChange();
  else {
    await loadMenu(true);
    if (state.view === views.pos) drawItems();
    else await state.view?.refresh?.();
  }
  if (typeof done === 'function') await done();
}
async function countModal({ done } = {}) {
  if (state.view !== views.inventory || !inv.ings.length) await loadIngs();
  const list = stockedIngs().sort(countOrder); // same order as the printed count sheet, so you can type it in from top to bottom (what is not tracked is not counted)
  if (!list.length) return toast(tr('No inventory items yet'), 'err');
  const m = modal({
    wide: true,
    title: tr('🔢 Count stock'),
    body: ui`<p class="muted" style="margin-top:0">Count what is really on the shelf and type it in. <b>Leave an item empty to skip it.</b> Best done when nobody is buying.</p>
    <input id="cnt-q" placeholder="🔍 Search…" style="width:220px;margin-bottom:8px">
    <div class="tbl-wrap"><table class="cnt-table"><thead><tr><th>Item</th><th class="right">System says</th><th style="width:230px">You counted</th><th class="right">Difference</th></tr></thead><tbody id="cnt-rows"></tbody></table></div>
    <div class="existing" style="margin-top:10px"><div id="cnt-sum" aria-live="polite"></div>${profitBox()}<small class="muted" id="cnt-note">${countNote(settingOn('count_profit'))}</small></div>
    <div class="grid2" style="margin-top:12px"><div class="field"><label>If something doesn’t match, why?</label>${reasonSelect(ADJUST_REASONS)}</div>${fieldHTML(tr('Note (optional)'), 'note')}</div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary big" id="cnt-go">Save the count</button>'
    ),
  });
  const el = m.el;
  $('#cnt-rows', el).innerHTML = list.map((g, i) => (inv.cats.length && catName(g) !== (i ? catName(list[i - 1]) : null) ? `<tr data-n="" class="cnt-cat"><td colspan="4" class="muted"><b>— ${esc(catName(g) || tr('Other'))} —</b></td></tr>` : '') + `<tr data-n="${esc(g.name.toLowerCase())}"><td><b>${esc(g.name)}</b><br><small class="muted">${averageLine(g)}</small></td><td class="right" data-label="${esc(tr('System says'))}">${fmtQty(g.stock, g.unit)}</td><td><div class="row"><input data-id="${g.id}" type="number" step="any" min="0" inputmode="decimal" class="grow"><select data-cf="${g.id}" style="width:84px"><option value="1" ${Math.abs(g.stock) >= 1000 && bigUnit(g.unit) ? '' : 'selected'}>${esc(tr(g.unit))}</option>${bigUnit(g.unit) ? `<option value="1000" ${Math.abs(g.stock) >= 1000 ? 'selected' : ''}>${esc(tr(bigUnit(g.unit)[0]))}</option>` : ''}</select></div></td><td class="right" id="cd-${g.id}">—</td></tr>`).join('');
  const counted = (id) => {
    const i = el.querySelector(`input[data-id="${id}"]`),
      f = el.querySelector(`select[data-cf="${id}"]`);
    return i.value === '' ? null : Number(i.value) * Number(f.value);
  };
  const showDiff = (id) => {
    const g = invById(id),
      c = $('#cd-' + id, el),
      v = counted(id);
    if (v === null) {
      c.textContent = '—';
      c.style.color = '';
      return;
    }
    const d = Math.round((v - g.stock) * 10000) / 10000;
    c.innerHTML = d === 0 ? tr('✓ matches') : `<b>${fmtSigned(d, g.unit)}</b>${g.cost > 0 ? `<br>${signedMoney(countValue(g, d))}` : ''}`;
    c.style.color = d === 0 ? 'var(--ok)' : d < 0 ? 'var(--bad)' : 'var(--info)';
  };
  // what everything typed so far comes to
  const values = () =>
    $$('#cnt-rows input', el)
      .filter((i) => i.value !== '')
      .map((i) => invById(i.dataset.id))
      .map((g) => countValue(g, Math.round((counted(g.id) - g.stock) * 10000) / 10000));
  const showSum = () => {
    $('#cnt-sum', el).innerHTML = countTotals(values()) || loungeUI.t('No difference in money yet', 'مفيش فرق في الفلوس لحد دلوقتي');
  };
  $('#cnt-q', el).oninput = () => {
    const q = $('#cnt-q', el).value.trim().toLowerCase();
    $$('#cnt-rows tr', el).forEach((tr) =>
      tr.classList.toggle(
        'hidden',
        tr.classList.contains('cnt-cat')
          ? !!q
          : !!q && !tr.dataset.n.includes(q)
      )
    );
  };
  $('[name=profit]', el).onchange = () => ($('#cnt-note', el).textContent = countNote(inProfit(el)));
  showSum();
  $('#cnt-rows', el).addEventListener('input', (e) => {
    if (e.target.dataset.id) showDiff(e.target.dataset.id);
    showSum();
  });
  $('#cnt-rows', el).addEventListener('change', (e) => {
    if (e.target.dataset.cf) showDiff(e.target.dataset.cf);
    showSum();
  });
  $('#cnt-go', el).onclick = safe(async () => {
    const lines = $$('#cnt-rows input', el)
      .filter((i) => i.value !== '')
      .map((i) => ({ ingredient_id: i.dataset.id, counted: counted(i.dataset.id) }));
    if (!lines.length) throw new Error(tr('Enter the counted amount for at least one item'));
    const diffs = lines.filter((l) => Math.abs(l.counted - invById(l.ingredient_id).stock) > 0.00001).length;
    if (
      !(await confirmBox(
        ui`Save this count? ${lines.length} item(s) counted, ${diffs} different from what the system expected. Each difference is recorded so it can be traced.` + (values().some(Boolean) ? ' ' + $('#cnt-sum', el).textContent + (inProfit(el) ? ' — ' + loungeUI.t('it goes into the profit.', 'داخل في الربح.') : '') : ''),
        tr('Save the count')
      ))
    )
      return;
    const r = await api('/api/inventory/count', 'POST', {
      category: val(el, 'cat'),
      note: val(el, 'note'),
      ...profitAnswer(el),
      lines,
    });
    m.close();
    toast(tr('Count saved ✔'));
    modal({
      title: tr('Count result'),
      body: `<table><tbody>${r.lines.map((l) => `<tr><td><b>${esc(l.name)}</b></td><td class="right">${fmtQty(l.system, l.unit)} → ${fmtQty(l.counted, l.unit)}</td><td class="right" style="color:${l.difference < 0 ? 'var(--bad)' : l.difference > 0 ? 'var(--info)' : 'var(--ok)'}"><b>${l.difference ? fmtSigned(l.difference, l.unit) : '✓'}</b>${l.cost ? `<br>${signedMoney(l.cost)}` : ''}</td></tr>`).join('')}</tbody></table>${countTotals(r.lines.map((l) => l.cost || 0)) ? `<div class="existing" style="margin-top:10px">${countTotals(r.lines.map((l) => l.cost || 0))}<br><small class="muted">${countNote(r.profit)}</small></div>` : ''}`,
      footer: ui('<button class="btn" data-close>Close</button>'),
    });
    await countSaved(done);
  });
}

/* fix the amount of ONE item */
function fixModal(g) {
  let mode = 'exact';
  const m = modal({
    title: tr('Fix the amount — ') + g.name,
    body: ui`<p class="muted" style="margin-top:0">The system says <b>${fmtQty(g.stock, g.unit)}</b>. The fix is recorded with a reason, so you can always see why.</p>
    <div class="chips" id="fm" style="margin-bottom:12px"><div class="chip on" data-m="exact"><b>I counted it</b><br><small class="muted">set the exact amount</small></div>${isAdmin() ? ui('<div class="chip" data-m="entry"><b>✏️ Entered wrong</b><br><small class="muted">fix a typing mistake</small></div>') : ''}</div>
    <div id="fq"></div><div class="grid2" id="fwhy" style="margin-top:12px"><div class="field"><label>Why?</label>${reasonSelect(ADJUST_REASONS)}</div>${fieldHTML(tr('Details (needed for “Other”)'), 'note')}</div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary big" id="fx">Save</button>'
    ),
  });
  const draw = () => {
    $$('#fm .chip', m.el).forEach((c) => c.classList.toggle('on', c.dataset.m === mode));
    // "entered wrong": no reason needed — it is not a loss or a gain, just the number that should have been typed when the item was added
    $('#fwhy', m.el).classList.toggle('hidden', mode === 'entry');
    $('#fq', m.el).innerHTML =
      mode === 'exact'
        ? ui`<div class="field"><label>How much is really there?</label>${qtyHTML('amt', g.unit, '')}<small class="muted">${averageLine(g)}</small><div id="fx-diff" aria-live="polite"></div></div>${profitBox()}`
        : mode === 'entry'
          ? ui`<div class="existing" style="margin:0 0 12px">Use this when the number was <b>typed wrong</b> (for example when the item was added). The stock is set to the right number <b>as if it had been typed correctly from the start</b> — it is <b>not</b> counted as a loss or a gain, and doesn’t show under corrections. The change is still noted in the item’s history.</div>
          <div class="field"><label>What should it say? <span class="muted" style="font-weight:400">(how much there is now)</span></label>${qtyHTML('amt', g.unit, '')}</div>${fieldHTML(tr('Note (optional)'), 'enote', '', 'placeholder="e.g. typed 1049 instead of 49"')}`
          : '';
    $('#fx', m.el).textContent = mode === 'entry' ? tr('Fix the number') : tr('Save');
  };
  $('#fm', m.el).onclick = (e) => {
    const c = e.target.closest('.chip');
    if (c) {
      mode = c.dataset.m;
      draw();
    }
  };
  draw();
  const showValue = () => {
    const box = $('#fx-diff', m.el);
    if (!box) return; // "entered wrong" is not a loss or a gain
    const d = val(m.el, 'amt') === '' ? 0 : Math.round((readQty(m.el, 'amt') - g.stock) * 10000) / 10000;
    box.innerHTML = d ? `${fmtSigned(d, g.unit)}${g.cost > 0 ? ' · ' + countTotals([countValue(g, d)]) : ''}` : '';
  };
  m.el.addEventListener('input', showValue);
  m.el.addEventListener('change', showValue);
  $('#fx', m.el).onclick = safe(async () => {
    if (val(m.el, 'amt') === '') throw new Error(tr('Enter an amount'));
    const amt = readQty(m.el, 'amt');
    if (mode === 'entry') {
      await api(`/api/ingredients/${g.id}/fix-start`, 'POST', { stock: amt, note: val(m.el, 'enote') });
      m.close();
      toast(ui`${g.name} now shows ${fmtQty(amt, g.unit)} ✔ (not counted as a loss or gain)`);
      return afterChange();
    }
    await api('/api/inventory/count', 'POST', {
      category: val(m.el, 'cat'),
      note: val(m.el, 'note'),
      ...profitAnswer(m.el),
      lines: [{ ingredient_id: g.id, counted: amt }],
    });
    m.close();
    toast(tr('Saved ✔'));
    afterChange();
  });
}
