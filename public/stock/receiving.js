'use strict';

// Supplier receipts and scanner input. Keep scanner state scoped to the receiving dialog.
/* ------------------------------ receive a delivery ------------------------------ */
// where the money came from (deliveries and expenses): from the counter = out of the open shift's drawer (a Cash OUT on that shift)
// counterFirst: a delivery during a shift is usually paid from the till, so it is the first choice there; an expense (rent, salaries…) starts on Cash
const payFromOptions = (shift, counterFirst = true) => {
  const counter = shift
    ? ui`<option value="drawer">Cash from the counter (shift #${shift.id})</option>`
    : ui('<option value="drawer" disabled>Cash from the counter — no shift open</option>');
  const rest = ui('<option value="cash">Cash from the owner</option>'); // the café pays everything in cash (no bank / online choice)
  return shift && counterFirst ? counter + rest : rest + counter;
};
const receiveModal = safe(async (preId) => {
  const list = activeIngs().filter((g) => !g.is_prepared);
  if (!list.length)
    return toast(
      tr('Add an ingredient first (＋ New ingredient), or set up a ready-made product in the Menu'),
      'err'
    );
  const [{ suppliers }, { shift }] = await Promise.all([
    api('/api/purchases?from=9999-12-31&to=9999-12-31'),
    api('/api/shifts/current'),
  ]); // suppliers used before (for "pay later"); the open shift (for "from the counter")
  let mode = 'now'; // 'now' = paid when it arrives, 'later' = on account (paid at the end of the month)
  const blank = () => ({ ingredient_id: '', qty: '', factor: 1, cost: '' });
  const prefill = (g) => ({ ingredient_id: g.id, qty: '', factor: (bigUnit(g.unit) || [0, 1])[1], cost: '' }); // kg / L by default, pieces for pieces
  const scans = list.some((g) => g.barcodes?.length),
    byCode = (code) => {
      const c = code.trim().toLowerCase();
      return c ? list.filter((g) => g.barcodes?.some((b) => b.toLowerCase() === c)) : [];
    };
  const lines = [preId && invById(preId) ? prefill(invById(preId)) : blank()];
  let stopScanning;
  const m = modal({
    onClose: () => stopScanning?.(),
    wide: true,
    title: tr('Receive delivery'),
    body: ui`<div class="receive-form">
      ${cafeUI.on('variance_on') && hasPerm('inventory') ? `<div class="existing row wrap spread" id="delivery-check"><span></span><button class="btn small" id="before-receive">${cafeUI.stockTitle()}</button></div>` : ''}
      <h3>Delivery items</h3>
      <p class="muted">Enter the total cost for each item. Unit costs are calculated automatically.</p>
      <table><thead><tr><th>Item</th><th>Quantity</th><th>Line total</th><th>Adds to stock</th><th></th></tr></thead><tbody id="pl"></tbody></table>
      <button class="btn" id="pl-add">＋ Add item</button>
      <div class="receive-payment">
        <div>
          <div id="p-label">Payment</div>
          <div class="seg" id="p-mode" role="group" aria-labelledby="p-label">
            <button class="on" data-m="now" aria-pressed="true">Paid now</button>
            <button data-m="later" aria-pressed="false">Pay later</button>
          </div>
        </div>
        <div id="p-from"><label for="p-source">Paid from</label>
          <select id="p-source" name="pay_from" aria-describedby="p-hint">${payFromOptions(shift)}</select>
          <small class="muted" id="p-hint"></small>
        </div>
        <div class="hidden" id="p-sup"><label for="p-supplier">Supplier</label>
          <input id="p-supplier" name="supplier" list="sups" placeholder="supplier name" autocomplete="off" required aria-describedby="p-bill">
          <datalist id="sups">${suppliers.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
          <small class="muted" id="p-bill">The stock goes in now. It shows under Inventory → Bills to pay until you pay it.</small>
        </div>
      </div>
    </div>`,
    footer: ui`<div class="receive-total" aria-live="polite"><span id="p-total-label"></span><b id="ptot"></b></div>
      <button class="btn" data-close>Cancel</button><button class="btn primary" id="p-go">Receive stock</button>`,
  });
  const source = $('#p-source', m.el);
  const updatePaymentHint = () => {
    $('#p-hint', m.el).textContent = !shift
      ? tr('No shift is open, so it can’t be paid from the counter now.')
      : source.value === 'drawer'
        ? tr('This payment comes out of the shift’s cash drawer.')
        : tr('The shift’s cash drawer stays unchanged.');
  };
  source.onchange = updatePaymentHint;
  updatePaymentHint();
  const rowsHTML = () =>
    lines
      .map((l, i) => {
        const g = invById(l.ingredient_id),
          b = g && bigUnit(g.unit);
        return ui`<tr data-i="${i}">
          <td><div class="combo">
            <input data-f="item_q" aria-label="Item" autocomplete="off" placeholder="${scans ? tr('🔍 Scan or search…') : tr('🔍 Search item…')}" value="${g ? esc(g.name) : ''}">
            <div class="combo-list hidden"></div>
          </div></td>
          <td><label for="p-qty-${i}">Quantity</label><div class="row">
            <input id="p-qty-${i}" data-f="qty" type="number" inputmode="decimal" step="any" min="0" value="${l.qty}" placeholder="0">
            ${g ? ui`<select data-f="factor" aria-label="Unit">
              <option value="1" ${l.factor === 1 ? 'selected' : ''}>${esc(tr(g.unit))}</option>
              ${b ? `<option value="${b[1]}" ${l.factor === b[1] ? 'selected' : ''}>${esc(tr(b[0]))}</option>` : ''}
            </select>` : ''}
          </div></td>
          <td><label for="p-cost-${i}">Line total</label>
            <input id="p-cost-${i}" data-f="cost" type="number" inputmode="decimal" step="any" min="0" value="${l.cost}" placeholder="${currency()}">
          </td>
          <td id="pb-${i}"></td>
          <td><button class="btn" data-rm="${i}" aria-label="Remove item" title="Remove item">×</button></td>
        </tr>`;
      })
      .join('');
  const derived = () => {
    let total = 0;
    lines.forEach((l, i) => {
      const g = invById(l.ingredient_id),
        base = (Number(l.qty) || 0) * l.factor,
        cost = Number(l.cost) || 0;
      total += cost;
      $('#pb-' + i, m.el).innerHTML =
        g && base && !hasStock(g)
          ? ui('<span class="muted">Not tracked — the cost is recorded, the stock stays as it is</span>') // Inventory → What to track
          : g && base
          ? `<b>${fmtQty(base, g.unit)}</b>${cost > 0 ? ui`<br><small class="muted">${moneyN(cost / (bigUnit(g.unit) ? base / bigUnit(g.unit)[1] : base))} per ${tr(bigUnit(g.unit) ? bigUnit(g.unit)[0] : 'piece')}</small>` : ''}`
          : '';
    });
    const banner = $('#delivery-check', m.el);
    if (banner) {
      const low = lines.map((l) => invById(l.ingredient_id)).filter((g) => g && hasStock(g) && g.stock <= 0);
      $('span', banner).textContent = low.length
        ? low.map((g) => g.name + ' ' + fmtQty(g.stock, g.unit)).join(' · ') +
          ' — ' +
          cafeUI.t('Check before adding new stock.', 'راجع المتبقي قبل الاستلام.')
        : cafeUI.t('Check any leftovers first.', 'راجع الكميات المتبقية أولاً.');
      $('#before-receive', banner).onclick = safe(() =>
        cafeUI.portions(async () => {
          await loadIngs();
          derived();
        })
      );
    }
    $('#ptot', m.el).textContent = moneyN(total);
    $('#p-total-label', m.el).textContent = mode === 'later' ? tr('Total owed') : tr('Total paid');
  };
  const redraw = () => {
    $('#pl', m.el).innerHTML = rowsHTML();
    derived();
  };
  redraw();
  // Rows are created after the modal chooses its initial focus. Start at the items.
  if (!TOUCH()) (preId ? $('[data-f=qty]', m.el) : $('.modal', m.el)).focus({ preventScroll: true });
  $('#pl', m.el).addEventListener('input', (e) => {
    const i = e.target.closest('tr')?.dataset.i;
    if (
      i === undefined ||
      !e.target.dataset.f ||
      e.target.tagName === 'SELECT' ||
      e.target.dataset.f === 'item_q'
    )
      return;
    lines[i][e.target.dataset.f] = e.target.value;
    derived();
  });
  $('#pl', m.el).addEventListener('change', (e) => {
    const i = e.target.closest('tr')?.dataset.i;
    if (i === undefined) return;
    if (e.target.dataset.f === 'ingredient_id') {
      const g = invById(e.target.value);
      lines[i] = g ? { ...prefill(g), qty: lines[i].qty, cost: lines[i].cost } : blank();
      redraw();
    } else if (e.target.dataset.f === 'factor') {
      lines[i].factor = Number(e.target.value);
      derived();
    }
  });
  $('#pl', m.el).onclick = (e) => {
    const r = e.target.closest('[data-rm]');
    if (r) {
      lines.splice(+r.dataset.rm, 1);
      if (!lines.length) lines.push(blank());
      redraw();
    }
  };
  $('#p-mode', m.el).onclick = (e) => {
    const c = e.target.closest('[data-m]');
    if (!c) return;
    mode = c.dataset.m;
    $$('#p-mode button', m.el).forEach((x) => {
      x.classList.toggle('on', x === c);
      x.setAttribute('aria-pressed', String(x === c));
    });
    $('#p-sup', m.el).classList.toggle('hidden', mode !== 'later');
    $('#p-from', m.el).classList.toggle('hidden', mode === 'later');
    derived();
    if (mode === 'later') $('#p-supplier', m.el).focus({ preventScroll: true });
    $('.receive-payment', m.el).scrollIntoView({ block: 'nearest' });
  };
  $('#pl-add', m.el).onclick = () => {
    lines.push(blank());
    redraw();
    $$('[data-f=item_q]', m.el).pop()?.focus();
  };
  // search box instead of a long drop-down: type part of the name, pick from the matches (mouse, or Enter for the first one)
  const comboList = inventoryComboList;
  const openCombo = (inp) => {
    const q = inp.value.trim().toLowerCase(),
      box = comboList(inp),
      r = inp.getBoundingClientRect();
    const exact = byCode(q),
      hits = exact.length
        ? exact
        : list
            .filter(
              (g) =>
                !q || g.name.toLowerCase().includes(q) || g.barcodes?.some((b) => b.toLowerCase().includes(q))
            )
            .slice(0, 12);
    box.innerHTML = hits.length
      ? hits
          .map(
            (g, k) =>
              ui`<div class="combo-it ${k === 0 ? 'on' : ''}" data-pick="${g.id}"><b>${esc(g.name)}</b> <small class="muted">${fmtQty(g.stock, g.unit)} in stock</small></div>`
          )
          .join('')
      : ui('<div class="combo-it muted">No item matches</div>');
    Object.assign(box.style, {
      position: 'fixed',
      left: r.left + 'px',
      top: r.bottom + 2 + 'px',
      width: Math.max(r.width, 260) + 'px',
    });
    box.classList.remove('hidden');
  };
  const pick = (inp, id) => {
    const i = +inp.closest('tr').dataset.i,
      g = invById(id);
    if (!g) return;
    lines[i] = { ...prefill(g), qty: lines[i].qty, cost: lines[i].cost };
    redraw();
    const q = m.el.querySelector(`tr[data-i="${i}"] [data-f=qty]`);
    q?.focus();
  };
  // 🛒 a scanned product: its own line with 1 piece, ready for the real quantity to be typed over it; the same product scanned again is one more piece
  const scanned = (g, inp = null) => {
    const piece = !bigUnit(g.unit),
      at = inp?.dataset.f === 'item_q' ? +inp.closest('tr').dataset.i : -1;
    let i = lines.findIndex((l) => l.ingredient_id == g.id);
    if (i >= 0) {
      if (piece && i !== at) lines[i].qty = (Number(lines[i].qty) || 0) + 1;
    } else {
      i = at >= 0 && !lines[at].ingredient_id ? at : lines.findIndex((l) => !l.ingredient_id);
      if (i < 0) i = lines.push(blank()) - 1;
      lines[i] = { ...prefill(g), qty: lines[i].qty || (piece ? 1 : ''), cost: lines[i].cost };
    }
    redraw();
    const q = m.el.querySelector(`tr[data-i="${i}"] [data-f=qty]`);
    q?.focus();
    q?.select();
    q?.scrollIntoView({ block: 'nearest' });
  };
  const which = (same, inp) => {
    // two products that share this barcode: ask which one arrived
    if (same.length === 1) return scanned(same[0], inp);
    const c = modal({
      title: tr('Choose an item'),
      body: same
        .map(
          (g) =>
            `<button type="button" class="btn row spread" style="width:100%;margin-bottom:8px;white-space:normal" data-g="${g.id}"><span dir="auto">${esc(g.name)}</span><small class="muted">${ui`${fmtQty(g.stock, g.unit)} in stock`}</small></button>`
        )
        .join(''),
    });
    $$('[data-g]', c.el).forEach(
      (b) =>
        (b.onclick = () => {
          c.close();
          scanned(
            same.find((g) => g.id == b.dataset.g),
            inp
          );
        })
    );
  };
  // a scan while the cursor is in a quantity or price box: the scanner's digits are taken out of the box again and the product gets its line
  if (scans) {
    const reader = scanReader(); // in register/barcodes.js: tells a scan from typing, even when the scanner pauses mid-code
    let timer = 0;
    const finish = (scan, enter) => {
      const { code, box, before } = scan,
        same = byCode(code),
        g = same.length;
      if (box?.dataset.f === 'item_q' && (!g || enter)) return false; // the search box handles its own Enter
      if (!g && !(enter && looksLikeBarcode(code) && code.length >= 8)) return false;
      if (box?.isConnected && box.dataset.f !== 'item_q') {
        box.value = before;
        box.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (g) which(same, box);
      else toast(ui`No product has the barcode ${code} — add it in Products first`, 'err');
      return true;
    };
    const onKey = (e) => {
      if (!m.el.isConnected) return document.removeEventListener('keydown', onKey, true);
      if ([...document.querySelectorAll('#modal-root .overlay')].pop() !== m.el) return; // another window is on top
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return reader.reset();
      clearTimeout(timer);
      if (e.key === 'Enter') {
        const scan = reader.take();
        if (scan && finish(scan, true)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.key.length !== 1) return;
      reader.add(e, e.target.matches?.('input') ? e.target : null);
      timer = setTimeout(() => {
        const scan = reader.take();
        if (scan && scan.code.length >= 8 && m.el.isConnected) finish(scan, false);
      }, SCAN_SILENCE); // a scanner that sends no Enter
    };
    document.addEventListener('keydown', onKey, true);
    stopScanning = () => {
      clearTimeout(timer);
      document.removeEventListener('keydown', onKey, true);
    };
    if (!preId) setTimeout(() => $('[data-f=item_q]', m.el)?.focus(), 50);
  }
  $('#pl', m.el).addEventListener('focusin', (e) => {
    if (e.target.dataset.f === 'item_q') {
      e.target.select();
      openCombo(e.target);
    }
  });
  $('#pl', m.el).addEventListener('input', (e) => {
    if (e.target.dataset.f === 'item_q') openCombo(e.target);
  });
  $('#pl', m.el).addEventListener('keydown', (e) => {
    if (e.target.dataset.f !== 'item_q') return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const same = byCode(e.target.value),
        f1 = comboList(e.target).querySelector('[data-pick]');
      if (same.length) which(same, e.target);
      else if (f1) pick(e.target, f1.dataset.pick);
      else e.target.select();
    } else if (e.key === 'Escape') comboList(e.target).classList.add('hidden');
  });
  $('#pl', m.el).addEventListener('mousedown', (e) => {
    const it = e.target.closest('[data-pick]');
    if (it) {
      e.preventDefault();
      pick(it.closest('.combo').querySelector('input'), it.dataset.pick);
    }
  });
  $('#pl', m.el).addEventListener('focusout', (e) => {
    if (e.target.dataset.f !== 'item_q') return;
    const inp = e.target;
    setTimeout(() => {
      if (!inp.isConnected) return;
      comboList(inp).classList.add('hidden');
      const g = invById(lines[+inp.closest('tr').dataset.i]?.ingredient_id);
      inp.value = g ? g.name : '';
    }, 120);
  });
  $('#p-go', m.el).onclick = safe(async () => {
    const send = lines.filter((l) => l.ingredient_id);
    if (!send.length) throw new Error(tr('Choose what you received'));
    for (const l of send) {
      if (!(Number(l.qty) > 0)) throw new Error(ui`Say how much of ${invById(l.ingredient_id).name} you got`);
      if (!(Number(l.cost) > 0))
        throw new Error(ui`Enter what you paid in total for ${invById(l.ingredient_id).name}`);
    }
    if (mode === 'later' && !val(m.el, 'supplier').trim()) throw new Error(tr('Say which supplier you owe'));
    await api('/api/purchases', 'POST', {
      on_account: mode === 'later',
      pay_method: val(m.el, 'pay_from'),
      supplier: mode === 'later' ? val(m.el, 'supplier').trim() : '', // no date sent: the server stamps the delivery with today's date
      lines: send.map((l) => {
        const g = invById(l.ingredient_id),
          size = g.purchase_size > 0 ? g.purchase_size : 1;
        return {
          ingredient_id: l.ingredient_id,
          purchase_unit: g.purchase_unit,
          purchase_qty: (Number(l.qty) * l.factor) / size,
          size,
          total_cost: Number(l.cost),
        };
      }),
    });
    m.close();
    toast(
      mode === 'later'
        ? tr('Delivery received — added to Bills to pay ✔')
        : val(m.el, 'pay_from') === 'drawer'
          ? ui`Delivery received ✔ — taken out of shift #${shift.id}’s drawer`
          : tr('Delivery received ✔')
    );
    afterChange();
  });
});
