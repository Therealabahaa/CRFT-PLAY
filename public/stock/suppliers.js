'use strict';

// Outstanding bills and supplier settlement actions.
/* ------------------------------ bills to pay: deliveries received on account ------------------------------ */
TAB_RENDER.bills = async (el) => {
  const d = await api('/api/payables');
  el.innerHTML = d.suppliers.length
    ? ui`<div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr))"><div class="card kpi"><div class="l">You owe suppliers</div><div class="v" style="color:var(--bad)">${moneyN(d.total)}</div><small class="muted">${d.suppliers.length} supplier${d.suppliers.length === 1 ? '' : 's'}</small></div></div>
    ${d.suppliers
      .map(
        (
          s,
          si
        ) => ui`<div class="card" style="margin-top:12px"><div class="row spread" style="margin-bottom:6px"><h3>${esc(s.supplier)}</h3><b style="font-size:20px;color:var(--bad)">${moneyN(s.owed)}</b></div>
      ${s.bills.map((b) => `<label class="row spread" style="padding:8px 0;border-top:1px solid var(--line);gap:10px;cursor:pointer"><span class="row" style="gap:10px;align-items:flex-start"><input type="checkbox" data-s="${si}" data-b="${b.id}" checked style="margin-top:4px"><span><b>#${b.id}</b> <small class="muted">${esc(dLong ? dLong(b.date) : b.date)}</small><br><small>${b.lines.map((l) => `${esc(l.name)} ${fmtQty(l.qty, l.unit)}`).join(', ')}</small></span></span><b class="nowrap">${moneyN(b.total_cost)}</b></label>`).join('')}
      <div class="row spread" style="margin-top:10px"><span class="muted" id="sel-${si}"></span><button class="btn primary" data-pay="${si}">Pay selected</button></div></div>`
      )
      .join('')}`
    : ui(
        '<div class="card"><div class="empty"><b>Nothing owed 👍</b><br>When you receive a delivery and choose <b>Pay later</b>, it appears here until you pay it.</div></div>'
      );
  if (!d.suppliers.length) return;
  const picked = (si) =>
    $$(`[data-s="${si}"]`, el)
      .filter((c) => c.checked)
      .map((c) => Number(c.dataset.b));
  const sumOf = (si) =>
    d.suppliers[si].bills.filter((b) => picked(si).includes(b.id)).reduce((a, b) => a + b.total_cost, 0);
  const upd = () =>
    d.suppliers.forEach((_s, si) => {
      $('#sel-' + si, el).textContent = ui`Paying now: ${moneyN(sumOf(si))}`;
      $(`[data-pay="${si}"]`, el).disabled = !picked(si).length;
    });
  el.addEventListener('change', upd);
  upd();
  el.onclick = (e) => {
    const b = e.target.closest('[data-pay]');
    if (!b) return;
    const si = Number(b.dataset.pay),
      ids = picked(si),
      total = sumOf(si);
    const m = modal({
      title: ui`Pay ${d.suppliers[si].supplier}`,
      body: ui`<div class="row spread" style="margin-bottom:12px"><span class="muted">${ids.length} deliver${ids.length === 1 ? 'y' : 'ies'}</span><b style="font-size:30px;color:var(--maroon)">${moneyN(total)}</b></div>
      <div class="field"><label>Paid by</label><div class="chips" id="bp-m"><div class="chip on" data-m="cash">💵 Cash</div><div class="chip" data-m="transfer">🏦 Bank / wallet transfer</div></div></div>
      <p class="muted" style="font-size:13px;margin:0">This records ${moneyN(total)} as an ingredients expense today.</p>`,
      footer: ui(
        '<button class="btn" data-close>Cancel</button><button class="btn primary big" id="bp-go">Confirm payment</button>'
      ),
    });
    let method = 'cash';
    $('#bp-m', m.el).onclick = (ev) => {
      const c = ev.target.closest('.chip');
      if (!c) return;
      method = c.dataset.m;
      $$('.chip', m.el).forEach((x) => x.classList.toggle('on', x === c));
    };
    $('#bp-go', m.el).onclick = safe(async () => {
      await api('/api/payables/pay', 'POST', { purchase_ids: ids, method });
      m.close();
      toast(ui`Paid ${moneyN(total)} ✔`);
      TAB_RENDER.bills(el);
    });
  };
};
