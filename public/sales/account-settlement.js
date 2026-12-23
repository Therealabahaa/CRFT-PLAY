'use strict';

// Settle outstanding orders and print the customer or staff statement.
// take the payment for the ticked drinks (cash goes into the cashier's shift drawer; the person needs an open shift).
// ids = null: 💰 an amount ("300 now") — it pays the oldest drinks first; a drink only partly covered keeps the rest on the tab
function settleModal(a, ids, total, parent) {
  let method = 'cash';
  const need = roundMoney(total),
    byAmount = !ids;
  const m = modal({
    title: byAmount ? ui`Pay an amount — ${a.name}` : ui`Settle — ${a.name}`,
    body: ui`
    <div class="row spread" style="margin-bottom:14px"><span class="muted">${byAmount ? tr('Owes now') : tr('Amount due')}</span><b style="font-size:32px;color:var(--maroon)">${money(need)}</b></div>
    ${byAmount ? ui`<div class="field"><label for="st-amt">Paying now</label><input id="st-amt" type="number" min="0" step="any" inputmode="decimal" style="font-size:22px;font-weight:700"><small class="muted" id="st-left"></small></div>` : ''}
    <div class="field"><label>Payment method</label><div class="chips" id="methods">${paymentChoices()
      .map(([k, l]) => `<div class="chip ${k === method ? 'on' : ''}" data-m="${k}">${l}</div>`)
      .join('')}</div></div>
    `,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary big" id="confirm">Confirm payment</button>'
    ),
  });
  const el = m.el;
  const amt = $('#st-amt', el),
    paying = () => (byAmount ? roundMoney(Number(amt.value) || 0) : need);
  const upd = () => {
    if (!byAmount) return;
    const p = paying();
    $('#confirm', el).disabled = !(p > 0) || p > need + 0.0001;
    $('#st-left', el).textContent =
      p > need + 0.0001
        ? ui`That is more than ${a.name} owes`
        : p > 0
          ? ui`Still owed after this: ${money(roundMoney(need - p))}`
          : '';
  };
  if (byAmount) {
    amt.oninput = upd;
    amt.onkeydown = (e) => {
      if (e.key === 'Enter' && !$('#confirm', el).disabled) $('#confirm', el).click();
    };
    upd();
    amt.focus();
  } else if (!matchMedia('(pointer:coarse)').matches) $('#confirm', el).focus(); // cash is the exact amount due: Enter completes the payment
  $('#methods', el).onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    method = c.dataset.m;
    $$('.chip', el).forEach((x) => x.classList.toggle('on', x === c));
    (byAmount ? amt : $('#confirm', el)).focus();
  };
  $('#confirm', el).onclick = safe(async () => {
    const r = await api(
      `/api/accounts/${a.id}/settle`,
      'POST',
      byAmount ? { amount: paying(), method } : { order_ids: ids, method }
    );
    m.close();
    parent?.close();
    toast(
      ui`${a.name} paid ${money(r.total)} ✔` +
        (byAmount && r.owed > 0 ? ' · ' + ui`still owes ${money(r.owed)}` : ''),
      '',
      5000
    );
    if (method === 'cash') kickDrawer(); // cash was handed over
    await loadAccounts();
    views.tabs.refresh();
  });
}

// a printed list of what someone owes (80 mm slip, or the print window in a plain browser)
async function printTabStatement(a) {
  const total = a.balance ?? a.open.reduce((s, o) => s + o.total, 0),
    paper = state.settings.paper === '58' ? '58' : '80';
  const inner = ui`<div class="c">${slipLogo()}<b style="font-size:16px">${esc(state.settings.cafe_name)}</b><br>TAB STATEMENT</div><hr>
    <div><b>${esc(a.name)}</b></div><div>${new Date().toLocaleString()}</div><hr>
    ${a.open.map((o) => ui`<div class="r"><span><b>${orderNo(o.number)}</b> ${fmtDT(o.created_at)}</span><span>${money(o.owed ?? o.total)}</span></div><div>&nbsp;&nbsp;${esc(o.summary || '')}${o.owed < o.total ? ui` (part paid, of ${money(o.total)})` : ''}</div>`).join('')}<hr>
    <div class="r"><b>TOTAL OWED</b><b>${money(total)}</b></div><hr><div class="c">Signature: ______________</div>`;
  if (window.kurDesktop) {
    const res = await window.kurDesktop.print([{ title: 'tab-' + a.name, html: printDoc(inner, paper) }], {
      printer: state.settings.printer,
      paper,
      direct: state.settings.print_mode !== 'driver',
    });
    if (res.some((r) => !r.ok)) toast(tr('Could not print: ') + res.find((r) => !r.ok).error, 'err');
  } else {
    $('#print-area').innerHTML = inner;
    setTimeout(() => window.print(), 100);
  }
}
