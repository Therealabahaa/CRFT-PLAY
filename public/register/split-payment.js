'use strict';

// Tender labels, payment summaries and split-bill interaction.
// 💵 200 + 💳 100: how a bill paid in parts was paid
// Use the same payment methods for the counter, tables, tabs, splits and corrections.
function paymentName(id) {
  if (id === 'shift') return tr('Recorded at shift close');
  if (id === 'card') return tr('Card');
  if (id === 'instapay') return tr('InstaPay');
  if (id === 'vodafone') return tr('Vodafone Cash');
  const entry = state.settings.payment_methods?.find((m) => m.id === id);
  if (entry) return id === 'other' && entry.name === 'Bank transfer' ? tr('Bank transfer') : entry.name;
  return id === 'other' ? state.settings.transfer_label || tr('Bank transfer') : tr(id);
}
const acceptsCard = () => state.settings.payment_methods.some((m) => m.active && m.id === 'card');
const acceptsTransfer = () => state.settings.payment_methods.some((m) => m.active && m.id !== 'card');
const paymentChoices = (escaped = true) => [
  ['cash', tr('💵 Cash')],
  ...state.settings.payment_methods
    .filter((m) => m.active)
    .map(({ id }) => [id, id === 'card' ? tr('💳 Card') : escaped ? esc(paymentName(id)) : paymentName(id)]),
];
const feeLabels = () => ({
  card: tr('Card machine fees'),
  instapay: tr('InstaPay fees'),
  vodafone: tr('Vodafone Cash fees'),
  other: tr('Transfer / wallet fees'),
  ...Object.fromEntries(
    state.settings.payment_methods
      .filter((m) => m.id.startsWith('pm_'))
      .map((m) => [m.id, m.name + ' · ' + tr('Payment fees')])
  ),
});
const methodIcon = (m) =>
  ({ cash: tr('💵 Cash'), card: tr('💳 Card'), other: transferLabel() })[m] || paymentName(m);
const paymentsText = (ps) =>
  (ps || []).map((p) => `${methodIcon(p.method)} ${money(p.amount + (p.tip || 0))}`).join(' + ');
// ✂ Split the bill, one person (or one part) at a time: ÷ equally between N people, ✂ by item (tick what this person had), or any amount
// (part cash, part card). Each part is paid on its own with its own method; the bill stays open until the last part.
// opts: { title, owed, total, lines: [{ name, qty, unit }], pay: async parts => ({ owed }), finish: () => void }
function splitPayModal(opts) {
  let owed = roundMoney(opts.owed),
    mode = 'equal',
    method = 'cash',
    people = 2,
    paidPeople = 0,
    base = owed,
    took = [],
    busy = false,
    finished = false;
  const all = opts.lines.reduce((a, l) => a + l.unit * l.qty, 0),
    scale = all > 0 ? (opts.total || owed) / all : 0;
  const units = opts.lines.flatMap((l, i) =>
    Array.from({ length: Math.max(1, Math.round(l.qty)) }, (_, k) => ({
      key: i + ':' + k,
      name: l.name,
      value: l.unit * (l.qty / Math.max(1, Math.round(l.qty))) * scale,
      paid: false,
    }))
  );
  const picked = new Set();
  const m = modal({
    title: opts.title,
    body: ui`
    <div class="row spread" style="margin-bottom:10px"><span class="muted">Still to pay</span><b style="font-size:30px;color:var(--maroon)" id="sp-owed"></b></div>
    <div class="chips" id="sp-mode" style="margin-bottom:10px"><div class="chip on" data-mode="equal">÷ Equally</div><div class="chip" data-mode="items">✂ By item</div><div class="chip" data-mode="amount">💵+💳 Amounts</div></div>
    <div id="sp-equal" class="field"><div class="row wrap" style="gap:8px"><label for="sp-n" class="muted">Between</label><input id="sp-n" type="number" min="2" max="30" value="2" style="width:70px"><span class="muted">people</span></div><small class="muted" id="sp-who"></small></div>
    <div id="sp-items" class="field hidden"><small class="muted">Tick what this person had:</small><div id="sp-list" style="max-height:220px;overflow:auto;margin-top:6px"></div></div>
    <div id="sp-amount-hint" class="field hidden"><small class="muted">e.g. 200 by card now, then the rest in cash.</small></div>
    <div class="field"><label for="sp-amt">This person pays</label><input id="sp-amt" type="number" min="0" step="any" inputmode="decimal" style="font-size:22px;font-weight:700"></div>
    <div class="field"><label>Payment method</label><div class="chips" id="sp-m">${paymentChoices()
      .map(([k, l]) => `<div class="chip ${k === method ? 'on' : ''}" data-m="${k}">${l}</div>`)
      .join('')}</div></div>
    <div id="sp-took" class="existing hidden" style="margin-top:6px"></div>`,
    footer: ui(
      '<button class="btn" id="sp-close">Close</button><button class="btn primary big" id="sp-ok">Take payment</button>'
    ),
    onClose: () => {
      if (took.length && !finished) {
        finished = true;
        opts.finish();
      }
    },
  }); // however it is closed, once something was paid
  const el = m.el,
    amt = $('#sp-amt', el);
  const share = () => (paidPeople >= people - 1 ? owed : Math.min(owed, roundMoney(base / people)));
  const itemsSum = () => {
    const left = units.filter((u) => !u.paid);
    return left.length && left.every((u) => picked.has(u.key))
      ? owed
      : Math.min(owed, roundMoney(left.filter((u) => picked.has(u.key)).reduce((a, u) => a + u.value, 0)));
  };
  const fill = () => {
    if (mode === 'equal') amt.value = share();
    else if (mode === 'items') amt.value = itemsSum();
    upd();
  };
  const drawList = () => {
    $('#sp-list', el).innerHTML = units
      .map(
        (u) =>
          `<label class="check" style="${u.paid ? 'opacity:.45' : ''}"><input type="checkbox" data-u="${u.key}" ${u.paid ? 'disabled checked' : picked.has(u.key) ? 'checked' : ''}> ${esc(u.name)} <span class="muted">${money(u.value)}</span>${u.paid ? ' ✓' : ''}</label>`
      )
      .join('');
  };
  const upd = () => {
    $('#sp-owed', el).textContent = money(owed);
    const a = roundMoney(Number(amt.value) || 0);
    $('#sp-ok', el).disabled = busy || !(a > 0) || a > owed + 0.0001 || owed <= 0;
    $('#sp-ok', el).textContent = a > 0 ? ui`Take ${money(a)}` : tr('Take payment');
    $('#sp-who', el).textContent =
      owed > 0
        ? ui`Person ${Math.min(paidPeople + 1, people)} of ${people} · each ${money(roundMoney(base / people))}`
        : '';
    $('#sp-took', el).classList.toggle('hidden', !took.length);
    $('#sp-took', el).innerHTML = took.length
      ? ui`<b>Paid so far</b>` +
        took.map((t) => `<div>✓ ${esc(methodIcon(t.method))} ${money(t.amount)}</div>`).join('')
      : '';
  };
  $('#sp-mode', el).onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    mode = c.dataset.mode;
    $$('#sp-mode .chip', el).forEach((x) => x.classList.toggle('on', x === c));
    $('#sp-equal', el).classList.toggle('hidden', mode !== 'equal');
    $('#sp-items', el).classList.toggle('hidden', mode !== 'items');
    $('#sp-amount-hint', el).classList.toggle('hidden', mode !== 'amount');
    if (mode === 'equal') {
      base = owed;
      paidPeople = 0;
    }
    if (mode === 'items') drawList();
    if (mode === 'amount') amt.value = owed;
    fill();
    if (mode === 'amount') {
      amt.focus();
      amt.select();
    }
  };
  $('#sp-n', el).oninput = () => {
    people = Math.min(30, Math.max(2, parseInt($('#sp-n', el).value) || 2));
    base = owed;
    paidPeople = 0;
    fill();
  };
  $('#sp-list', el).onchange = (e) => {
    const k = e.target.dataset.u;
    if (!k) return;
    e.target.checked ? picked.add(k) : picked.delete(k);
    fill();
  };
  $('#sp-m', el).onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    method = c.dataset.m;
    $$('#sp-m .chip', el).forEach((x) => x.classList.toggle('on', x === c));
  };
  amt.oninput = upd;
  $('#sp-ok', el).onclick = safe(async () => {
    const a = roundMoney(Number(amt.value) || 0);
    if (!(a > 0)) return;
    busy = true;
    upd();
    try {
      const r = await opts.pay([{ method, amount: a }]);
      owed = roundMoney(r.owed);
      took.push({ method, amount: a });
      if (method === 'cash') kickDrawer();
      if (mode === 'equal') paidPeople++;
      if (mode === 'items') {
        units.forEach((u) => {
          if (picked.has(u.key)) u.paid = true;
        });
        picked.clear();
        drawList();
      }
      if (mode === 'amount') amt.value = owed;
      toast(ui`${money(a)} paid ✔` + (owed > 0 ? ' · ' + ui`${money(owed)} left` : ''));
    } finally {
      busy = false;
    }
    if (owed <= 0) {
      m.close();
      return;
    }
    fill();
  });
  $('#sp-close', el).onclick = async () => {
    if (
      took.length &&
      owed > 0 &&
      !(await confirmBox(ui`${money(owed)} is still to pay. Close and take the rest later?`, tr('Close')))
    )
      return;
    m.close();
  };
  fill();
}
