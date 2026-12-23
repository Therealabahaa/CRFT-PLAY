'use strict';

// Business type, station configuration and waiter counts.
// 🏪 Settings → General → Shop type: café, restaurant, or both. Written with trPlain: these words must not be switched by the choice they describe.
function shopTypeCard(s) {
  const t = trPlain,
    cur = s.business_type || 'cafe',
    pt = state.planType || 'both';
  const allowed = {
    cafe: ['cafe', 'supermarket', 'bakery'],
    restaurant: ['restaurant'],
    both: ['cafe', 'restaurant', 'supermarket', 'bakery'],
  }[pt] || ['cafe'];
  const opt = (v, label, hint) =>
    `<label class="check" style="margin-bottom:4px${allowed.includes(v) ? '' : ';opacity:.55'}"><input type="radio" name="business_type" value="${v}" ${cur === v ? 'checked' : ''} ${allowed.includes(v) ? '' : 'disabled'}> <span><b>${esc(t(label))}</b> — ${esc(t(hint))}${allowed.includes(v) ? '' : ' 🔒'}</span></label>`;
  // crft Play is a lounge: no choice to make, only the barcode switch
  if (cur === 'lounge')
    return `<h3 style="margin-bottom:10px">${cafeUI.t('Barcodes', 'الباركود')}</h3><label class="check"><input type="checkbox" name="barcode_sales" ${s.barcode_sales === '1' ? 'checked' : ''}> ${cafeUI.t('Sell with a barcode scanner', 'البيع بقارئ الباركود')}</label>`;
  return `<h3 style="margin-bottom:10px">${esc(t('🏪 Shop type'))}</h3>
    <div class="field" style="margin-bottom:6px"><label>${esc(t('What kind of place is this?'))}</label>
      ${opt('cafe', '☕ Café', 'drinks made by a barista')}${opt('restaurant', '🍽 Restaurant', 'food and drinks from the kitchen and bar')}${opt('bakery', '🥐 Bakery', 'sell by piece or weight, scan packaged goods and track batches')}${opt('supermarket', '🛒 Supermarket', 'scan products and pay at the counter')}</div>
    ${pt === 'both' ? '' : `<p class="muted" style="font-size:13px;margin:0 0 8px">${esc(t('Your plan:'))} <b>${esc(t(PLAN_TYPE_NAMES[pt]))}</b>. ${esc(t('The 🔒 types need another plan — ask crft (crft.live/buy).'))}</p>`}
    ${
      cur === 'supermarket'
        ? `<p class="muted">${esc(t('Barcode scanning is always on. To serve a café corner at tables, switch on table service in Settings → Sales.'))}</p>`
        : `<label class="check" style="border-top:1px solid var(--line);padding-top:12px;margin-top:12px"><input type="checkbox" name="barcode_sales" ${s.barcode_sales === '1' ? 'checked' : ''}> ${esc(t('Sell packaged products using barcodes'))}</label>`
    }`;
}
// 🍽 Kitchen & bar printers: each station has a name and a printer; every menu category prints at one (Menu → edit the category → Prints at).
// An order with food and drinks prints a kitchen ticket with the food and a bar ticket with the drinks. No stations = one ticket, as before.
async function stationsCard(card) {
  if (!card) return;
  if (!restoOk()) {
    card.innerHTML =
      ui`<h3 style="margin-bottom:6px">🍽 Kitchen &amp; bar printers</h3>` +
      restoLocked(tr('Kitchen & bar printing'));
    return;
  }
  let list = CafeSlips.stationList(state.settings).map((x) => ({ ...x }));
  const printers = window.kurDesktop ? await window.kurDesktop.printers().catch(() => []) : null;
  const pick = (cur, i) =>
    printers
      ? `<select data-sp="${i}" style="flex:1.3;width:auto;min-width:0"><option value="">${esc(tr('Same as the ticket printer'))}</option>${cur && !printers.some((p) => p.name === cur) ? `<option value="${esc(cur)}" selected>${esc(cur)} ${esc(tr('(not found)'))}</option>` : ''}${printers.map((p) => `<option value="${esc(p.name)}" ${cur === p.name ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select>`
      : `<input data-sp="${i}" style="flex:1.3;width:auto;min-width:0" value="${esc(cur || '')}" placeholder="${esc(tr('Printer name'))}">`;
  const draw = () => {
    card.innerHTML = ui`<h3 style="margin-bottom:6px">🍽 Kitchen &amp; bar printers</h3>
      <p class="muted" style="font-size:13px;margin:0 0 10px">For a place with a kitchen and a bar: each station gets a ticket with <b>only its own items</b>, on its own printer. Choose where each menu category prints in <b>Menu → edit the category → Prints at</b>. Categories not given a station print on the ticket printer above.</p>
      ${
        list.length
          ? list
              .map(
                (x, i) =>
                  ui`<div class="row" style="gap:8px;margin-bottom:8px"><input data-sn="${i}" maxlength="30" value="${esc(x.name)}" placeholder="${esc(tr('e.g. Kitchen'))}" style="flex:1;width:auto;min-width:0">${pick(x.printer, i)}<button class="btn small" data-sx="${i}" title="Remove">✕</button></div>`
              )
              .join('')
          : ui(
              '<div class="existing" style="margin-bottom:10px">No stations yet — every ticket prints on the ticket printer.</div>'
            )
      }
      <div class="row wrap">${list.length < 6 ? ui('<button class="btn" id="st-add">＋ Add a station</button>') : ''}<button class="btn primary" id="st-save">Save</button></div>`;
    card.querySelectorAll('[data-sn]').forEach(
      (i) =>
        (i.oninput = () => {
          list[+i.dataset.sn].name = i.value;
        })
    );
    card.querySelectorAll('[data-sp]').forEach(
      (i) =>
        (i.onchange = i.oninput =
          () => {
            list[+i.dataset.sp].printer = i.value;
          })
    );
    card.querySelectorAll('[data-sx]').forEach(
      (b) =>
        (b.onclick = () => {
          list.splice(+b.dataset.sx, 1);
          draw();
        })
    );
    if ($('#st-add', card))
      $('#st-add', card).onclick = () => {
        list.push({ id: '', name: list.length ? '' : tr('Kitchen'), printer: '' });
        draw();
        card.querySelector(`[data-sn="${list.length - 1}"]`)?.focus();
      };
    $('#st-save', card).onclick = safe(async () => {
      state.settings = await api('/api/settings', 'PUT', { stations: list.filter((x) => x.name.trim()) });
      list = CafeSlips.stationList(state.settings).map((x) => ({ ...x }));
      state.menu = null;
      draw();
      toast(
        list.length
          ? ui`Saved — now choose where each menu category prints (Menu → edit the category)`
          : tr('Saved — every ticket prints on the ticket printer'),
        'ok',
        6000
      );
    });
  };
  draw();
}
async function waiterCount(box) {
  box.innerHTML = '';
  if (!hasPerm('staff') || state.settings.tables_on !== '1' || state.settings.waiters_on !== '1') return;
  const users = await api('/api/users').catch(() => null);
  if (!users || !box.isConnected || state.settings.waiters_on !== '1') return;
  const waiters = users.filter((u) => u.role === 'waiter' && u.active).length;
  box.innerHTML = waiters
    ? ui`<div style="margin-bottom:6px">👤 ${waiters} waiter account${waiters === 1 ? '' : 's'}</div>`
    : ui(
        '<div style="margin-bottom:6px">👤 No waiter accounts yet — add them in <b>Staff</b> with the role <b>Waiter</b>.</div>'
      );
}
