'use strict';

// Outstanding bills and supplier settlement actions.
// how a delivery stands, in the reports: paid, not paid, or paid in part with what is left of it
const supplierPaid = (p, bold = true) => {
  if (p.paid) return tr('Paid');
  const left = p.owed < (p.bill_total ?? p.total_cost),
    text = left
      ? loungeUI.t(`Part paid, ${moneyN(p.owed)} left`, `اتدفع جزء، باقي ${moneyN(p.owed)}`)
      : tr('Unpaid');
  return bold ? `<b>${text}</b>` : text;
};

// Paying a supplier, all of it or a part. bills: [{ id, owed }]; done() draws the page again.
const paySupplier = safe(async (supplier, bills, done) => {
  const t = (en, ar) => loungeUI.t(en, ar);
  const { shift } = await api('/api/shifts/current'),
    ids = bills.map((b) => b.id),
    owed = roundMoney(bills.reduce((a, b) => a + b.owed, 0));
  const m = modal({
    title: ui`Pay ${supplier}`,
    body: `<div class="row spread" style="margin-bottom:12px"><span class="muted">${ui`${ids.length} deliver${ids.length === 1 ? 'y' : 'ies'}`} · ${t('You owe', 'عليك')}</span><b style="font-size:26px;color:var(--maroon)">${moneyN(owed)}</b></div>
      <div class="field"><label for="bp-amount">${t('How much are you paying now?', 'هتدفع كام دلوقتي؟')}</label>
        <input id="bp-amount" name="amount" type="number" inputmode="decimal" min="0" max="${owed}" step="${moneyStep()}" value="${owed}" aria-describedby="bp-left">
        <small class="muted" id="bp-left" aria-live="polite"></small></div>
      ${MoneySource.html(shift, 'bp')}`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary big" id="bp-go">Confirm payment</button>'
    ),
  });
  const source = MoneySource.bind(m.el, shift, 'bp');
  const box = $('#bp-amount', m.el);
  const left = () => {
    const rest = roundMoney(owed - (Number(box.value) || 0)),
      note = $('#bp-left', m.el);
    note.style.color = rest < 0 ? 'var(--bad)' : '';
    note.textContent =
      rest < 0
        ? t(`That is more than the ${moneyN(owed)} you owe`, `ده أكتر من اللي عليك (${moneyN(owed)})`)
        : rest
          ? t(`${moneyN(rest)} will be left`, `هيفضل ${moneyN(rest)}`) +
            (ids.length > 1
              ? ' · ' + t('the oldest bills are paid first', 'الفواتير الأقدم بتتدفع الأول')
              : '')
          : t('Nothing will be left', 'مش هيفضل حاجة');
  };
  box.oninput = left;
  left();
  if (!TOUCH()) box.select();
  $('#bp-go', m.el).onclick = safe(async () => {
    const from = source.get();
    const r = await api('/api/payables/pay', 'POST', {
      purchase_ids: ids,
      amount: Number(box.value) || 0,
      owed, // if somebody paid them meanwhile, nothing is paid twice
      method: from,
    }).catch((e) => {
      if (e.status === 409) {
        m.close();
        done();
      }
      throw e;
    });
    m.close();
    toast(
      ui`Paid ${moneyN(r.total)} ✔` +
        (r.left ? ' · ' + t(`${moneyN(r.left)} left`, `باقي ${moneyN(r.left)}`) : '')
    );
    done();
  });
});

/* ------------------------------ bills to pay: deliveries received on account ------------------------------ */
TAB_RENDER.bills = async (el) => {
  const t = (en, ar) => loungeUI.t(en, ar);
  const d = await api('/api/payables');
  const day = (v) => esc(dLong ? dLong(v) : v);
  const billRow = (b, si) =>
    `<label class="row spread bill-row"><span class="row"><input type="checkbox" data-s="${si}" data-b="${b.id}" checked><span><button type="button" class="bill-open" data-delivery="${b.id}" title="${t('Open the delivery, to correct or remove it', 'افتح التوريد، تعدّله أو تمسحه')}">#${b.id}</button> <small class="muted">${day(b.date)}</small><br><small>${b.lines.map((l) => `${esc(l.name)} ${fmtQty(l.qty, l.unit)}`).join(', ')}</small>${b.payments
      .map(
        (p) =>
          `<br><small class="muted">✔ ${t('Paid', 'اتدفع')} ${moneyN(p.amount)} · <bdi>${esc(ExpenseUI.source(p.method, p.paid_with))}</bdi> · ${day(p.date)}${p.by_name ? ' · ' + esc(p.by_name) : ''}</small>`
      )
      .join(
        ''
      )}</span></span><span class="right nowrap"><b>${moneyN(b.owed)}</b>${b.owed < b.total_cost ? `<br><small class="muted">${t('left of', 'باقي من')} ${moneyN(b.total_cost)}</small>` : ''}</span></label>`;
  // the last payments, each as it was made, so one typed wrong can be taken back
  const paymentRow = (p, i) =>
    `<div class="row spread bill-row pay-row"><span><b>${moneyN(p.amount)}</b> ${esc(p.suppliers.join(', '))}<br><small class="muted"><bdi>${esc(ExpenseUI.source(p.method, p.paid_with))}</bdi>${p.shift_id ? ` · ${t('shift', 'وردية')} #${p.shift_id}` : ''} · ${fmtDT(p.at)}${p.by_name ? ' · ' + esc(p.by_name) : ''}<br>${p.bills.length > 1 ? t('Deliveries', 'توريدات') : t('Delivery', 'توريد')} ${p.bills.map((b) => '#' + b).join(', ')}</small></span>${
      p.closed
        ? `<small class="muted right">${t('That drawer is counted and closed', 'الدرج ده اتقفل واتعد')}</small>`
        : `<button class="btn small" data-undo="${i}">${t('Undo', 'امسح الدفعة')}</button>`
    }</div>`;
  const paidList = d.payments?.length
    ? `<div class="card" style="margin-top:12px"><h3 style="margin-bottom:8px">${t('Last payments to suppliers', 'آخر الدفعات للموردين')}</h3>${d.payments.map(paymentRow).join('')}</div>`
    : '';
  el.innerHTML =
    (d.suppliers.length
      ? ui`<div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr))"><div class="card kpi"><div class="l">You owe suppliers</div><div class="v" style="color:var(--bad)">${moneyN(d.total)}</div><small class="muted">${d.suppliers.length} supplier${d.suppliers.length === 1 ? '' : 's'}</small></div></div>
    ${d.suppliers
      .map(
        (
          s,
          si
        ) => ui`<div class="card" style="margin-top:12px"><div class="row spread" style="margin-bottom:6px"><h3>${s.id ? `<button type="button" class="bill-open" data-account="${s.id}" title="${t('Open their account', 'افتح حسابه')}">${esc(s.supplier)}</button>` : esc(s.supplier)}</h3><b style="font-size:20px;color:var(--bad)">${moneyN(s.owed)}</b></div>
      ${s.bills.map((b) => billRow(b, si)).join('')}
      <div class="row spread" style="margin-top:10px"><span class="muted" id="sel-${si}"></span><button class="btn primary" data-pay="${si}">${t('Pay all or part', 'ادفع الكل أو جزء')}</button></div></div>`
      )
      .join('')}`
      : ui(
          '<div class="card"><div class="empty"><b>Nothing owed 👍</b><br>When you receive a delivery and choose <b>Pay later</b>, it appears here until you pay it.</div></div>'
        )) + paidList;
  const picked = (si) =>
    $$(`[data-s="${si}"]`, el)
      .filter((c) => c.checked)
      .map((c) => Number(c.dataset.b));
  const owedOf = (si) =>
    roundMoney(
      d.suppliers[si].bills.filter((b) => picked(si).includes(b.id)).reduce((a, b) => a + b.owed, 0)
    );
  const upd = () =>
    d.suppliers.forEach((s, si) => {
      const line = $('#sel-' + si, el);
      if (!line) return; // another tab is shown in the same place
      line.textContent = `${t('Selected', 'المختار')}: ${moneyN(owedOf(si))}`;
      $(`[data-pay="${si}"]`, el).disabled = !picked(si).length;
    });
  el.onchange = upd;
  upd();
  el.onclick = (e) => {
    const b = e.target.closest('[data-pay]');
    if (b) {
      const s = d.suppliers[Number(b.dataset.pay)],
        ids = picked(Number(b.dataset.pay));
      paySupplier(
        s.supplier,
        s.bills.filter((x) => ids.includes(x.id)),
        () => TAB_RENDER.bills(el)
      );
    }
    const account = e.target.closest('[data-account]');
    if (account) StockPages.open('suppliers', Number(account.dataset.account));
    const u = e.target.closest('[data-undo]');
    if (u) undo(d.payments[Number(u.dataset.undo)]);
    const bill = e.target.closest('[data-delivery]');
    if (bill) DeliveryWindow.open(bill.dataset.delivery);
  };

  const undo = safe(async (p) => {
    const who = p.suppliers.join(', '),
      back = p.shift_id
        ? t(` and goes back into the drawer of shift #${p.shift_id}`, ` ويرجع لدرج وردية #${p.shift_id}`)
        : '';
    if (
      !(await confirmBox(
        t(
          `Undo the payment of ${moneyN(p.amount)} to ${who}? You will owe it again${back}.`,
          `تمسح دفعة ${moneyN(p.amount)} لـ ${who}؟ المبلغ هيرجع عليك للمورد${back}.`
        ),
        t('Undo payment', 'امسح الدفعة')
      ))
    )
      return;
    try {
      await api('/api/payables/undo', 'POST', { ids: p.ids, amount: p.amount, at: p.at });
      toast(t('Payment undone ✔', 'الدفعة اتمسحت ✔'));
    } finally {
      TAB_RENDER.bills(el);
    }
  });
};
