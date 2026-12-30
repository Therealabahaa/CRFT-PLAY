'use strict';

// Supplier receipts and scanner input. Keep scanner state scoped to the receiving dialog.
/* ------------------------------ receive a delivery ------------------------------ */
// where the money came from (deliveries and expenses): from the counter = out of the open shift's drawer (a Cash OUT on that shift)
// counterFirst: a delivery during a shift is usually paid from the till, so it is the first choice there; an expense (rent, salaries…) starts on Cash
// 'bank:<id>' = one of the lounge's own payment methods
const paidFrom = (v) => {
  const [method, id] = String(v).split(':');
  return id ? { method, paid_with: id } : { method };
};
// the lounge's own payment methods (Settings → Payments): the money leaves the bank / online balance, and it says which one it was
const methodSources = () =>
  paymentChoices(false)
    .filter(([id]) => id !== 'cash')
    .map(([id, label]) => ['bank:' + id, label]);
const fromBank = () =>
  loungeUI.t('This comes out of the bank / online balance.', 'المبلغ بيتخصم من رصيد البنك / الأونلاين.');
const payFromOptions = (shift, counterFirst = true) => {
  const counter = shift
    ? ui`<option value="drawer">Cash from the counter (shift #${shift.id})</option>`
    : ui('<option value="drawer" disabled>Cash from the counter — no shift open</option>');
  const rest = ui('<option value="cash">Cash from the owner</option>'),
    methods = methodSources()
      .map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`)
      .join('');
  return (shift && counterFirst ? counter + rest : rest + counter) + methods;
};
// preId: one item to start with, a whole order from the shopping list: { supplier, lines: [{ id, qty, about }] }, or a delivery to correct:
// { fix: what /api/purchases/:id says }
const receiveModal = safe(async (preId) => {
  const order = preId?.lines ? preId : null,
    fix = preId?.fix || null;
  if (order || fix) preId = null;
  const list = activeIngs().filter((g) => !g.is_prepared);
  if (!list.length)
    return toast(
      tr('Add an ingredient first (＋ New ingredient), or set up a ready-made product in the Menu'),
      'err'
    );
  const [accounts, { shift }] = await Promise.all([api('/api/suppliers'), api('/api/shifts/current')]); // the supplier accounts; the open shift (for "from the counter")
  let mode = fix?.account ? 'later' : 'now'; // 'now' = paid when it arrives, 'later' = on account (paid at the end of the month)
  const paidSoFar = fix ? roundMoney(fix.payments.reduce((a, p) => a + p.amount, 0)) : 0,
    // paid in parts, or from a drawer that was counted since: how it was paid is not changed here
    settled =
      !fix || (!(fix.account && paidSoFar) && !fix.payments.some((p) => p.closed))
        ? ''
        : fix.account
          ? loungeUI.t(
              `${moneyN(paidSoFar)} is already paid on this delivery, so the total can’t be less than that. Payments are changed in Bills to pay.`,
              `اتدفع ${moneyN(paidSoFar)} من التوريد ده، فالإجمالي ماينفعش يقل عنهم. الدفعات بتتعدل من «فواتير للدفع».`
            )
          : loungeUI.t(
              `It was paid from a drawer that is counted and closed, so the total has to stay ${moneyN(paidSoFar)}. If that is wrong, remove the delivery and receive it again.`,
              `اتدفع من درج اتعد واتقفل، فالإجمالي لازم يفضل ${moneyN(paidSoFar)}. لو المبلغ غلط، امسح التوريد واستلمه من جديد.`
            );
  // who it came from is needed when it is owed; otherwise it is only asked, for the prices and the shopping list
  const supplierLabel = () =>
    mode === 'later' ? tr('Supplier') : loungeUI.t('Supplier (optional)', 'المورد (اختياري)');
  const blank = () => ({ ingredient_id: '', qty: '', factor: 1, cost: '' });
  const prefill = (g) => ({ ingredient_id: g.id, qty: '', factor: (bigUnit(g.unit) || [0, 1])[1], cost: '' }); // kg / L by default, pieces for pieces
  const scans = list.some((g) => g.barcodes?.length),
    byCode = (code) => {
      const c = code.trim().toLowerCase();
      return c ? list.filter((g) => g.barcodes?.some((b) => b.toLowerCase() === c)) : [];
    };
  const lines = [preId && invById(preId) ? prefill(invById(preId)) : blank()];
  if (order) {
    // the amounts that were ordered; what each one cost is typed from the supplier's bill (its box shows what the last price comes to)
    const ordered = order.lines.filter((l) => list.some((g) => g.id === l.id));
    if (ordered.length)
      lines.splice(
        0,
        1,
        ...ordered.map(({ id, qty, about }) => {
          const [n, factor] = splitQty(invById(id).unit, qty);
          return { ingredient_id: id, qty: +n.toFixed(4), factor, cost: '', about: roundMoney(about || 0) };
        })
      );
  }
  if (fix)
    lines.splice(
      0,
      1,
      ...fix.lines.map((l) => {
        const [n, factor] = splitQty(invById(l.ingredient_id).unit, l.qty);
        return { ingredient_id: l.ingredient_id, qty: +n.toFixed(4), factor, cost: l.cost, free: !l.cost };
      })
    );
  let stopScanning;
  const m = modal({
    onClose: () => stopScanning?.(),
    wide: true,
    title: fix ? loungeUI.t(`Correct delivery #${fix.id}`, `تعديل التوريد #${fix.id}`) : tr('Receive delivery'),
    body: ui`<div class="receive-form">
      ${fix ? `<p>${loungeUI.t('Change what was entered wrong. The stock, the cost and the money follow, as if it had been right from the start.', 'عدّل اللي اتكتب غلط. المخزون والتكلفة والفلوس هيتعدلوا كأنه متسجل صح من الأول.')}</p>` : ''}
      ${settingOn('count_profit') && !fix ? `<div class="existing row wrap spread" id="delivery-check" hidden><span></span><button class="btn small" id="before-receive">${tr('Count stock')}</button></div>` : ''}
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
        <div id="p-sup"><label for="p-supplier" id="p-sup-label">${supplierLabel()}</label>
          ${SupplierAccounts.picker('p-supplier')}
          <small class="muted hidden" id="p-bill">The stock goes in now. It shows under Inventory → Bills to pay until you pay it.</small>
        </div>
        ${settled ? `<p class="muted" id="p-settled">${settled}</p>` : ''}
      </div>
    </div>`,
    footer: ui`<div class="receive-total" aria-live="polite"><span id="p-total-label"></span><b id="ptot"></b></div>
      <button class="btn" data-close>Cancel</button><button class="btn primary" id="p-go">${fix ? loungeUI.t('Save the correction', 'احفظ التعديل') : tr('Receive stock')}</button>`,
  });
  const supplier = SupplierAccounts.bind(
    m.el,
    'p-supplier',
    accounts,
    order?.supplier || fix?.supplier || ''
  );
  const source = $('#p-source', m.el);
  if (fix?.payments.length) {
    const [p] = fix.payments,
      was = p.paid_with ? 'bank:' + p.paid_with : p.method;
    // it was paid in a way that is not on the list any more
    if (![...source.options].some((o) => o.value === was))
      source.add(new Option(ExpenseUI.source(p.method, p.paid_with), was));
    source.value = was;
  }
  const updatePaymentHint = () => {
    $('#p-hint', m.el).textContent = !shift
      ? tr('No shift is open, so it can’t be paid from the counter now.')
      : source.value === 'drawer'
        ? tr('This payment comes out of the shift’s cash drawer.')
        : paidFrom(source.value).method === 'bank'
          ? fromBank()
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
            <input id="p-cost-${i}" data-f="cost" type="number" inputmode="decimal" step="any" min="0" value="${l.cost}" placeholder="${l.about ? '≈ ' + l.about : currency()}">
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
      banner.hidden = !low.length;
      $('span', banner).textContent =
        low.map((g) => g.name + ' ' + fmtQty(g.stock, g.unit)).join(' · ') +
        ' — ' +
        loungeUI.t(
          'If some is still on the shelf, count it before adding the new stock.',
          'لو لسه فيه منه على الرف، اجرده قبل ما تضيف الجديد.'
        );
      $('#before-receive', banner).onclick = safe(() =>
        countModal({
          done: async () => {
            await loadIngs();
            derived();
          },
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
  const showMode = () => {
    $$('#p-mode button', m.el).forEach((x) => {
      x.classList.toggle('on', x.dataset.m === mode);
      x.setAttribute('aria-pressed', String(x.dataset.m === mode));
    });
    $('#p-sup-label', m.el).textContent = supplierLabel();
    $('#p-supplier', m.el).required = mode === 'later';
    $('#p-bill', m.el).classList.toggle('hidden', mode !== 'later' || !!fix);
    $('#p-from', m.el).classList.toggle('hidden', mode === 'later' || !!settled);
    $('#p-mode', m.el).parentElement.classList.toggle('hidden', !!settled);
    derived();
  };
  if (fix) showMode();
  $('#p-mode', m.el).onclick = (e) => {
    const c = e.target.closest('[data-m]');
    if (!c) return;
    mode = c.dataset.m;
    showMode();
    $('.receive-payment', m.el).scrollIntoView({ block: 'nearest' });
    if (mode === 'later') supplier.start();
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
      if (!(Number(l.cost) > 0) && !(l.free && Number(l.cost) === 0))
        // free = it cost nothing when it was received
        throw new Error(ui`Enter what you paid in total for ${invById(l.ingredient_id).name}`);
    }
    if (mode === 'later' && !supplier.get()) {
      supplier.start();
      throw new Error(tr('Say which supplier you owe'));
    }
    const from = paidFrom(val(m.el, 'pay_from'));
    await api('/api/purchases' + (fix ? '/' + fix.id : ''), fix ? 'PUT' : 'POST', {
      version: fix?.version,
      on_account: mode === 'later',
      pay_method: from.method,
      paid_with: from.paid_with,
      supplier: supplier.get(), // no date sent: the server stamps the delivery with today's date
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
    if (fix) {
      toast(loungeUI.t(`Delivery #${fix.id} corrected ✔`, `التوريد #${fix.id} اتعدل ✔`));
      return afterChange();
    }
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
