'use strict';

// Keep scanner timing, lookup, ambiguous matches and item entry in the same workflow.
/* 🛒 Barcodes (Settings → Stock, or any item given a barcode). A scanner is a keyboard that types very fast and ends with Enter:
   on the till, a code typed into the search box, or typed that fast anywhere else on the screen, adds its item to the order. A code that isn't
   on the menu yet: whoever may change the menu adds it there and then (name, price, stock); anyone else is told. */
const barcodeSalesOn = () => state.settings.barcode_sales === '1';
function barcodeMatches(items, code) {
  const key = code.trim().toLowerCase();
  return key
    ? items.filter((i) => [i.barcode, ...(i.more_barcodes || [])].some((c) => c && c.toLowerCase() === key))
    : [];
}
// One product = one barcode. A product that was already given more keeps them working; they are listed here and can only be removed.
function oldBarcodes(slot, codes) {
  slot.innerHTML = codes
    .map(
      (c) =>
        `<div class="row" style="margin-top:6px"><input class="grow" data-more readonly dir="ltr" aria-label="${esc(tr('Barcode'))}" value="${esc(c)}"><button type="button" class="btn small" data-more-del aria-label="${esc(tr('Remove this barcode'))}">✕</button></div>`
    )
    .join('');
  slot.onclick = (e) => e.target.closest('[data-more-del]')?.parentElement.remove();
  return () => $$('[data-more]', slot).map((x) => x.value);
}
// ⚠ a barcode another item already has: said as soon as it is typed or scanned (with a way to open that item), and asked again before saving.
// Not refused: two items may share a barcode on purpose, and the till then asks which one is being sold.
function barcodeTaken(box, code, items, open) {
  const hits = barcodeMatches(items, code);
  box.hidden = !hits.length;
  box.innerHTML = hits.length
    ? `<div class="existing" style="border:1px solid var(--warn);margin:8px 0"><b>${tr('⚠ This barcode is already on:')}</b>${hits.map((i, n) => `<div class="row spread" style="margin-top:6px"><span dir="auto">${esc(i.name)} · ${money(i.price)}</span>${open ? `<button type="button" class="btn small" data-taken="${n}">${tr('Open this item')}</button>` : ''}</div>`).join('')}</div>`
    : '';
  $$('[data-taken]', box).forEach((b) => (b.onclick = () => open(hits[b.dataset.taken])));
  return hits;
}
const addAnyway = (hits) =>
  confirmBox(
    ui`This barcode is already on ${hits.map((i) => i.name).join(', ')}. Save another item with the same barcode?`,
    tr('Save anyway')
  );
function chooseBarcodeItem(code, items, choose, create) {
  const m = modal({
    title: create ? tr('⚠ This item already exists') : tr('Choose an item'),
    body: `<p class="muted" dir="ltr">${esc(code)}</p>${create ? `<p>${tr('This barcode is already in your products. Press the item to open it.')}</p>` : ''}
      ${items
        .map(
          (
            it,
            n
          ) => `<button type="button" class="btn row spread" style="width:100%;margin-bottom:8px;white-space:normal" data-match="${n}">
        <span>${esc(it.name)}${it.active ? '' : ' · ' + tr('Inactive')}</span>
        <b class="nowrap">${money(create ? it.price : priceOf(it))}</b></button>`
        )
        .join('')}`,
    footer: create
      ? `<button class="btn" id="barcode-add">${tr('Add another item with this barcode')}</button>`
      : '',
  });
  $$('[data-match]', m.el).forEach((btn) => {
    btn.onclick = () => {
      m.close();
      choose(items[btn.dataset.match]);
    };
  });
  if (create)
    $('#barcode-add', m.el).onclick = () => {
      m.close();
      create();
    };
}
// One barcode can be on several items, sizes or flavours: one choice goes straight in, more are offered.
// A choice always points back to its own item, even when two of them read the same.
function addScanned(code, items) {
  const choices = [];
  for (const item of items) {
    const picks = item.options.filter((o) => o.pick);
    if (picks.length > 1 && picks.some((o) => o.multi)) {
      choices.push({ item, custom: true, name: item.name, price: tilePrice(item) });
      continue;
    }
    for (const size of item.sizes?.length ? item.sizes.map((z) => z.name) : [''])
      for (const opts of picks.length ? picks.map((o) => [o.name]) : [[]])
        choices.push({
          item,
          size,
          opts,
          name: [item.name, size, ...opts].filter(Boolean).join(' · '),
          price: money(lineUnit(item, opts, size)),
        });
  }
  if (choices.length === 1) return addToCart(choices[0].item, choices[0]);
  const stock = (item) =>
    item.barcode_untracked
      ? tr('Stock not set up')
      : item.barcode_stock == null
        ? ''
        : tr('In stock') + ' · ' + item.barcode_stock;
  const m = modal({
    title: tr('Choose an item'),
    body: `<p class="muted" dir="ltr">${esc(code)}</p>${choices
      .map(
        (c, i) =>
          `<button type="button" class="btn scan-choice" data-match="${i}"><span>${esc(c.name)}<small>${stock(c.item)}</small></span><b>${c.price}</b></button>`
      )
      .join('')}`,
  });
  $$('[data-match]', m.el).forEach((b, i) => {
    b.onclick = () => {
      m.close();
      addToCart(choices[i].item, choices[i]);
    };
  });
}
const looksLikeBarcode = (code) => /^[0-9A-Za-z-]{4,40}$/.test(code) && /\d/.test(code);
function scanCode(code, typed = false) {
  // true = handled (the box can be cleared)
  if (!barcodeSalesOn()) return false;
  const matches = barcodeMatches(state.menu?.items || [], code).filter((i) => i.active);
  if (matches.length) {
    addScanned(code, matches);
    return true;
  }
  if (!looksLikeBarcode(code)) return false;
  if (typed && state.menu.items.some((i) => i.active && i.name.toLowerCase().includes(code.toLowerCase())))
    return false; // a name being searched for
  if (hasPerm('menu') && !isWaiter()) barcodeItemModal(code, (it) => addToCart(it));
  else {
    beep();
    toast(ui`No item has the barcode ${code} — ask a manager to add it to the menu`, 'err', 6000);
  }
  return true;
}
// ready for the next scan: the box is emptied and keeps the cursor
function clearSearch() {
  const q = $('#pos-q');
  if (!q) return;
  q.value = '';
  if (pos.q) {
    pos.q = '';
    drawItems();
  }
  if (!TOUCH()) q.focus();
}
// A scanner types far faster than a person, but a cheap or wireless one can hesitate in the middle of a code. So keys are kept until a
// clear silence, and the whole run is judged when it ends: it is a scan when most gaps between its keys are scanner-fast. Keys a person typed
// just before the scan (slowly) are not part of the code. Each key remembers the box it went into and what the box held before it.
const SCAN_FAST = 60, // ms: a scanner's usual gap between keys; people are slower
  SCAN_PERSON = 120, // ms: a gap this long before the scan's first key means that key was typed by a person
  SCAN_SILENCE = 300; // ms: a pause this long ends a run (and is when a scanner that sends no Enter is read)
function scanReader() {
  let keys = [];
  return {
    add(e, box = null) {
      const last = keys[keys.length - 1];
      if (last && (e.timeStamp - last.t > SCAN_SILENCE || last.box !== box)) keys = [];
      keys.push({ key: e.key, t: e.timeStamp, box, before: box?.value ?? '' });
    },
    reset() {
      keys = [];
    },
    // the scanned code, the box it was typed into and what that box held before it, or null for keys typed at a person's pace
    take() {
      let run = keys;
      keys = [];
      while (run.length > 1 && run[1].t - run[0].t > SCAN_PERSON) run = run.slice(1);
      if (run.length < 3) return null;
      const gaps = run.slice(1).map((k, i) => k.t - run[i].t);
      if (gaps.filter((g) => g <= SCAN_FAST).length * 3 < gaps.length * 2) return null;
      return { code: run.map((k) => k.key).join(''), box: run[0].box, before: run[0].before };
    },
  };
}
const scanBuf = scanReader();
let scanTimer = 0;
// Collects the keys of a scan. Returns the code when Enter ends it; a scanner that sends no Enter is handled after a short silence.
function scanKey(e) {
  if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) {
    scanBuf.reset();
    return '';
  } // a key held down, or a shortcut
  clearTimeout(scanTimer);
  if (e.key === 'Enter') return scanBuf.take()?.code || '';
  if (e.key.length !== 1) return ''; // Shift and other keys a scanner sends between characters
  scanBuf.add(e);
  scanTimer = setTimeout(() => {
    const code = scanBuf.take()?.code || '';
    if (!looksLikeBarcode(code) || state.view !== views.pos || !$('#pos-items') || $('#modal-root .overlay'))
      return;
    if (code.length < 8 && !barcodeMatches(state.menu?.items || [], code).some((i) => i.active)) return; // a short code must be on the menu
    if (scanCode(code)) clearSearch();
  }, SCAN_SILENCE);
  return '';
}
document.addEventListener('keydown', (e) => {
  if (!barcodeSalesOn() || state.view !== views.pos || !$('#pos-items') || $('#modal-root .overlay')) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return; // the search box handles its own Enter
  const code = scanKey(e);
  if (code.length >= 3) {
    e.preventDefault();
    if (scanCode(code)) clearSearch();
  }
});
function packetFields() {
  return `<div class="grid2">
    <div class="field"><label for="bk">${tr('Unit cost')}</label><input id="bk" name="bk" type="number" required min="0" step="${moneyStep()}" inputmode="decimal"><small class="muted">${tr('Enter 0 for free stock.')}</small></div>
    <div class="field"><label for="bq">${tr('Opening stock')}</label><input id="bq" name="bq" type="number" required min="0" step="1" inputmode="numeric"><small class="muted">${state.settings.block_when_out === '1' ? tr('At zero stock, sales are blocked.') : tr('Sales can take stock below zero')}</small></div>
  </div><div class="field"><label>${tr('Expiry date (optional)')}</label><input type="date" name="expiry"></div><p class="muted" style="font-size:13px">${tr('Opening stock × unit cost is recorded as a purchase.')}</p>`;
}
function packetValues(el) {
  return { expiry: val(el, 'expiry'), unit_cost: val(el, 'bk'), opening_qty: val(el, 'bq') };
}

function itemPhotoField() {
  return ui`<div class="field item-photo">
    <label for="item-photo-file">Online menu photo (optional)</label>
    <div class="row wrap">
      <img width="76" height="76" alt="" hidden>
      <input id="item-photo-file" type="file" accept="image/jpeg,image/png,image/webp,image/avif">
      <button type="button" class="btn small danger" hidden>Remove photo</button>
    </div>
  </div>`;
}
async function itemThumbnail(file) {
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    for (const edge of [320, 240, 160, 112]) {
      const scale = Math.min(1, edge / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/webp', 0.76);
      if (data.startsWith('data:image/webp;base64,') && data.length <= 16000) return data;
    }
    throw new Error('Thumbnail too large');
  } finally {
    image.close();
  }
}
function itemPhotoEditor(el, save, item) {
  const field = $('.item-photo', el),
    input = $('input', field),
    preview = $('img', field),
    remove = $('button', field);
  let change;
  function show(data) {
    if (data) preview.src = data;
    else preview.removeAttribute('src');
    preview.hidden = remove.hidden = !data;
  }
  if (item?.photo) {
    api('/api/items/' + item.id + '/photo')
      .then(({ photo }) => {
        if (change === undefined) show(photo);
      })
      .catch((e) => toast(e.message, 'err'));
  }
  remove.onclick = () => {
    change = null;
    input.value = '';
    show(null);
  };
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    input.disabled = remove.disabled = save.disabled = true;
    try {
      change = await itemThumbnail(file);
      show(change);
    } catch {
      input.value = '';
      toast(tr('Choose a valid item photo.'), 'err');
    } finally {
      input.disabled = remove.disabled = save.disabled = false;
    }
  };
  return () => change;
}
async function barcodeItemModal(code, then) {
  const market = barcodeSalesOn();
  const cats = state.menu?.categories || views.menu?.data?.categories || [];
  const m = modal({
    title: tr('🛒 New item from a barcode'),
    body: ui`<p class="muted" style="margin:0 0 10px">Barcode <b dir="ltr" class="selectable">${esc(code)}</b></p>
    <div class="field"><label for="bn">${market ? tr('Name (optional)') : tr('Name')}</label><input id="bn" name="bn" maxlength="80" placeholder="${market ? esc(code) : ''}"></div>
    <div class="grid2"><div class="field"><label>Customer price</label><input name="bp" required type="number" min="0" step="${moneyStep()}" inputmode="decimal"></div>
      <div class="field"><label>${tr('👤 Staff price (optional)')}</label><input name="bs" type="number" min="0" step="${moneyStep()}" inputmode="decimal" placeholder="${esc(tr('Same as customers'))}"></div></div>
    <div class="field"><label>Category</label><select name="bc"><option value="">—</option>${cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div>
    ${itemPhotoField()}
    ${
      market
        ? packetFields()
        : planOk('pro')
          ? ui`<div class="grid2"><div class="field"><label>How many do you have? <small class="muted">(optional)</small></label><input name="bq" type="number" min="0" step="1" inputmode="numeric"></div>
      <div class="field"><label>What does one cost you? <small class="muted">(optional)</small></label><input name="bk" type="number" min="0" step="${moneyStep()}" inputmode="decimal"></div></div>`
          : ''
    }`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="bn-save">Add</button>'
    ),
  });
  const photo = itemPhotoEditor(m.el, $('#bn-save', m.el));
  if (!TOUCH()) $(market ? '[name=bp]' : '[name=bn]', m.el).focus();
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'file') {
      e.preventDefault();
      const next = market && { bn: 'bp', bp: 'bs', bs: 'bk', bk: 'bq' }[e.target.name];
      if (next) m.el.querySelector('[name=' + next + ']').focus();
      else $('#bn-save', m.el).click();
    }
  });
  $('#bn-save', m.el).onclick = safe(async () => {
    if (!$$('input', m.el).every((input) => input.reportValidity())) return;
    const r = await api('/api/items', 'POST', {
      ...(market ? packetValues(m.el) : {}),
      photo: photo(),
      name: val(m.el, 'bn'),
      price: val(m.el, 'bp'),
      staff_price: val(m.el, 'bs'),
      category_id: val(m.el, 'bc') || null,
      barcode: code,
      active: true,
      sizes: [],
    });
    const qty = Number(val(m.el, 'bq')) || 0,
      cost = Number(val(m.el, 'bk')) || 0;
    if (!market && planOk('pro') && (qty > 0 || cost > 0))
      await api(`/api/items/${r.id}/ready`, 'PUT', {
        bought: qty,
        ...(qty > 0 && cost > 0 ? { total_paid: cost * qty } : cost > 0 ? { cost } : {}),
      }); // counted as bought ready to sell
    m.close();
    state.menu = null;
    await loadMenu(true);
    const it = state.menu.items.find((i) => i.id === r.id);
    toast(ui`${it?.name || code} added to the menu`);
    if (it) then?.(it);
  });
}
