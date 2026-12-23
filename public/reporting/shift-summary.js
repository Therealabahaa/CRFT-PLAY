'use strict';

// Shift reconciliation and historical shift report presentation and printing.
const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + money(Math.abs(n));
const diffColor = (d) => (d === 0 ? 'var(--ok)' : d > 0 ? 'var(--info)' : 'var(--bad)');
const diffLabel = (d) => (d === 0 ? tr('Balanced ✓') : d > 0 ? ui`Over ${money(d)}` : ui`Short ${money(-d)}`);

const wasteWhy = (w) => [reasonLabel(w.category), wasteNote(w)].filter(Boolean).join(' — ');

const splitCounted = (s) => s.expected_card !== null && s.expected_card !== undefined; // closed with card and online counted apart
// Talabat apart from the café's own sales: cash (already in the drawer, inside "cash sales" below) and visa (Talabat pays it at the end of the month)
const transferRows = (t, row, pad = '') =>
  (t.transfers || []).map((m) => row(pad + esc(salesMethodName(m.id)), money(m.amount))).join('');
const talabatRows = (t, row, pad = '') =>
  (t.talabat_cash ? row(pad + tr('Delivery cash (in the drawer)'), money(t.talabat_cash)) : '') +
  (t.talabat ? row(pad + tr('Paid through delivery platforms'), money(t.talabat)) : '');
const transferCounts = (s, row) =>
  (s.transfer_counts || [])
    .map((m) => row(esc(salesMethodName(m.id)) + ' · ' + tr('Counted'), cashLine(m.counted, m.difference)))
    .join('');
const cashLine = (counted, diff) =>
  counted === null || counted === undefined
    ? tr('not counted')
    : money(counted) + (diff ? ' (' + (diff < 0 ? 'short ' : 'over ') + money(Math.abs(diff)) + ')' : ' ✓');
// 🙈 a blind count (👑 Who can do what → "See the shift’s money" off): only what was counted, never what it should have been
const blindRows = (s, row) =>
  row(tr('Cash counted'), cashLine(s.counted_cash)) +
  row(tr('Card counted'), cashLine(s.counted_card ?? s.counted_online)) +
  row(tr('Online counted'), cashLine(s.counted_other));
// ⏱ a named shift (Settings → Sales → Shifts: Morning, Evening, Night…): its name, then who started it; otherwise the cashier, as before
const whoRows = (s, row) =>
  s.label
    ? row(tr('Shift'), esc(s.shift_name)) + row(tr('Started by'), esc(s.user_name))
    : row(tr('Cashier'), esc(s.user_name));
const shiftTitle = (s) => s.shift_name || s.user_name;
// 🍽 tables still open when the shift ended, handed on to the next shift (their money goes to the shift that takes it)
const movedList = (s) => (s.moved_tables || []).map((x) => `${esc(x.name)} (${money(x.total)})`).join(' · ');
const movedSlip = (s) =>
  s.moved_tables?.length ? `<hr><div>${tr('Tables moved to the next shift:')} ${movedList(s)}</div>` : '';
const movedNote = (s) =>
  s.moved_tables?.length
    ? `<p class="sh-note">🍽 ${tr('Tables moved to the next shift:')} ${movedList(s)}</p>`
    : '';
// which named shift starts now (the same rule as the server's shiftPeriodNow; the server decides)
const shiftsList = () => state.settings.shifts || [];
function periodNow() {
  const m = (t) => {
      const [h, mm] = String(t).split(':').map(Number);
      return h * 60 + mm;
    },
    d = new Date(),
    now = d.getHours() * 60 + d.getMinutes(),
    list = shiftsList();
  const inside = list.find((s) => {
    const a = m(s.from),
      b = m(s.to);
    return a < b ? now >= a && now < b : now >= a || now < b;
  });
  return (
    inside ||
    [...list].sort((x, y) => ((now - m(x.from) + 1440) % 1440) - ((now - m(y.from) + 1440) % 1440))[0]
  )?.name;
}
function shiftProfitRows(t, row) {
  if (t.gross === undefined) return '';
  const breakdown = t.breakdown
    ? CafeReports.sources(t.breakdown)
        .map(([name, v]) => row(name, '−' + money(v)))
        .join('') + (t.breakdown.delivery_fees ? row(cafeUI.fee(), money(t.breakdown.delivery_fees)) : '')
    : '';
  return (
    breakdown +
    row(tr('Net sales'), money(t.sales)) +
    (t.variance ? row(tr('Verified measurement'), money(t.variance)) : '') +
    row(tr('Food cost'), money(t.cogs)) +
    row(tr('Gross profit'), money(t.gross), 'total') +
    (t.missing_costs
      ? `<div class="muted">${tr('Some item costs are missing. Profit may be overstated.')}</div>`
      : '')
  );
}
function allocationRows(s, row) {
  if (s.needs_tenders) return row(tr('To allocate'), money(s.totals.deferred));
  if (!s.tenders?.length) return '';
  const entered = roundMoney(s.tenders.reduce((total, x) => total + x.amount, 0));
  return (
    row(tr('To allocate'), money(roundMoney(entered - s.payment_difference))) +
    row(tr('Entered'), money(entered)) +
    row(tr('Payment difference'), diffLabel(s.payment_difference), 'total')
  );
}
async function printShiftReport(s) {
  const row = (l, v) => `<div class="r"><span>${l}</span><span>${v}</span></div>`;
  const t = s.totals,
    closed = !!s.closed_at,
    ins = s.moves.filter((m) => m.amount > 0).reduce((a, m) => a + m.amount, 0),
    outs = s.moves.filter((m) => m.amount < 0).reduce((a, m) => a - m.amount, 0);
  const inner = s.blind
    ? ui`<div class="c">${slipLogo()}<b style="font-size:16px">${esc(state.settings.cafe_name)}</b><br>CASH-UP SHEET · SHIFT #${s.id}</div><hr>
    ${whoRows(s, row)}${row(tr('Opened'), fmtDT(s.opened_at))}${row(tr('Closed'), closed ? fmtDT(s.closed_at) : tr('still open'))}${row(tr('Orders'), t.orders)}<hr>
    ${ins ? row(tr('+ Cash in'), money(ins)) : ''}${outs ? row(tr('− Cash out'), money(outs)) : ''}${closed ? blindRows(s, row) : ''}
    ${closed && s.note ? ui`<hr><div>Note: ${esc(s.note)}</div>` : ''}${movedSlip(s)}
    <hr><div class="c">Signature: ______________</div>`
    : ui`<div class="c">${slipLogo()}<b style="font-size:16px">${esc(state.settings.cafe_name)}</b><br>CASH-UP SHEET · SHIFT #${s.id}</div><hr>
    ${whoRows(s, row)}${row(tr('Opened'), fmtDT(s.opened_at))}${row(tr('Closed'), closed ? fmtDT(s.closed_at) : tr('still open'))}<hr>
    ${row(tr('Sales (') + t.orders + ')', money(t.revenue))}${row(tr('  Cash'), money(t.cash - (t.talabat_cash || 0)))}${acceptsCard() || t.card ? row(tr('  Card'), money(t.card)) : ''}${transferRows(t, row, '  ')}${talabatRows(t, row, '  ')}
    ${s.tabs && s.tabs.n ? row(tr('Put on tabs (') + s.tabs.n + ')', money(s.tabs.amount)) : ''}
    ${t.refunds ? row(tr('Refunds (') + t.refunds + ')', money(t.refunds_amount)) : ''}${s.drawer_opens ? row(tr('Drawer opened, no sale'), s.drawer_opens + ' ×') : ''}<hr>
    ${s.needs_tenders || s.tenders?.length ? '<b>' + tr('Recorded at shift close') + '</b>' + allocationRows(s, row) + '<hr>' : ''}
    ${t.gross !== undefined ? shiftProfitRows(t, row) + '<hr>' : ''}
    ${s.opening_cash ? row(tr('Opening cash'), money(s.opening_cash)) : ''}${row(t.talabat_cash ? tr('+ Cash sales (with delivery cash)') : tr('+ Cash sales'), money(t.cash))}${ins ? row(tr('+ Cash in'), money(ins)) : ''}${outs ? row(tr('− Cash out'), money(outs)) : ''}
    <div class="r"><b>${tr(s.needs_tenders ? 'Cash before allocation' : 'Drawer should hold')}</b><b>${money(closed ? s.expected_cash : s.expected_now)}</b></div>
    ${closed ? row(tr('Cash counted'), cashLine(s.counted_cash, s.difference)) : ''}<hr>
    ${
      closed && !splitCounted(s)
        ? ui`<div class="r"><b>Card / transfers should be</b><b>${money(s.expected_online ?? s.expected_online_now)}</b></div>${row(tr('Counted'), cashLine(s.counted_online, s.online_difference))}`
        : ui`<div class="r"><b>Card should be</b><b>${money(closed ? s.expected_card : s.expected_card_now)}</b></div>${closed ? row(tr('Counted'), cashLine(s.counted_card, s.card_difference)) : ''}
    <div class="r"><b>Online should be</b><b>${money(closed ? s.expected_other : s.expected_other_now)}</b></div>${closed ? transferCounts(s, row) || row(tr('Counted'), cashLine(s.counted_other, s.other_difference)) : ''}`
    }
    ${s.waste.length ? ui`<hr><div><b>Waste recorded</b></div>${s.waste.map((w) => row(esc(w.name) + ' (' + esc(wasteWhy(w)) + ')', fmtQty(w.qty, w.unit))).join('')}` : ''}
    ${closed && s.note ? ui`<hr><div>Note: ${esc(s.note)}</div>` : ''}${movedSlip(s)}
    <hr><div class="c">Signature: ______________</div>`;
  const paper = state.settings.paper === '58' ? '58' : '80';
  if (window.kurDesktop) {
    // straight to the receipt printer, no window
    const res = await window.kurDesktop.print([{ title: 'cash-up-' + s.id, html: printDoc(inner, paper) }], {
      printer: state.settings.printer,
      paper,
      direct: state.settings.print_mode !== 'driver',
    });
    const bad = res.find((r) => !r.ok);
    if (bad) throw new Error(tr('Could not print: ') + bad.error);
    return;
  }
  $('#print-area').innerHTML = inner;
  setTimeout(() => window.print(), 100);
}

function shiftReportModal(s, title) {
  if (s.blind) {
    const row = (l, v) => `<div class="sh-row"><span>${l}</span><strong>${v}</strong></div>`;
    const m = modal({
      title: title || ui`Shift #${s.id} · ${shiftTitle(s)}`,
      body: ui`<p class="sh-sub">${fmtDT(s.opened_at)} → ${s.closed_at ? fmtDT(s.closed_at) : tr('still open')} · ${s.hours} h · ${s.totals.orders} order${s.totals.orders === 1 ? '' : 's'}${''}</p>
      <div class="sh-box">${blindRows(s, row)}</div><p class="muted">The manager checks your count against the sales.</p>${s.note ? ui`<p class="sh-note">Notes: ${esc(s.note)}</p>` : ''}${movedNote(s)}`,
      footer: ui(
        '<button class="btn" data-close>Close</button><button class="btn primary" id="sp">🖨 Print cash-up sheet</button>'
      ),
    });
    $('#sp', m.el).onclick = () => printShiftReport(s).catch((e) => toast(e.message, 'err'));
    return m;
  }
  // laid out like the Iki till's shift window: a one-line summary, tinted boxes (money in / money out / the drawer), a plain-words verdict, then every cash movement
  const t = s.totals,
    closed = !!s.closed_at,
    row = (l, v, cls = '') => `<div class="sh-row ${cls}"><span>${l}</span><strong>${v}</strong></div>`;
  const diffWords = (d) =>
    d === 0 ? tr('balances exactly') : d > 0 ? tr('over by ') + money(d) : tr('short by ') + money(-d);
  const verdicts = [],
    bad = [];
  if (!closed) verdicts.push(tr('Still open - nothing counted yet.'));
  else {
    if (s.payment_difference) {
      verdicts.push(tr('Payment difference') + ' · ' + diffLabel(s.payment_difference));
      bad.push(1);
    }
    if (s.counted_cash === null) verdicts.push(tr('Ended without counting the drawer.'));
    else {
      verdicts.push(tr('Cash drawer ') + diffWords(s.difference || 0) + '.');
      if (s.difference < 0) bad.push(1);
    }
    if (splitCounted(s)) {
      if (s.counted_card !== null) {
        verdicts.push(
          tr('Card counted ') +
            diffWords(s.card_difference || 0) +
            tr(' against ') +
            money(s.expected_card) +
            tr(' of card sales.')
        );
        if (s.card_difference < 0) bad.push(1);
      }
      if (s.transfer_counts?.length) {
        for (const m of s.transfer_counts) {
          verdicts.push(
            esc(salesMethodName(m.id)) +
              ' · ' +
              (m.counted === null ? tr('not counted') : diffWords(m.difference)) +
              '.'
          );
          if (m.difference) bad.push(1);
        }
      } else if (s.counted_other !== null) {
        verdicts.push(
          tr('Online payments counted ') +
            diffWords(s.other_difference || 0) +
            tr(' against ') +
            money(s.expected_other) +
            tr(' of online sales.')
        );
        if (s.other_difference < 0) bad.push(1);
      }
    } else if (s.counted_online !== null && s.counted_online !== undefined) {
      verdicts.push(
        tr('Card / transfers counted ') +
          diffWords(s.online_difference || 0) +
          tr(' against the ') +
          money(s.expected_online ?? s.expected_online_now) +
          tr(' of card / transfers sales.')
      );
      if (s.online_difference < 0) bad.push(1);
    }
  }
  const outTotal = s.cash_out || 0;
  const m = modal({
    wide: true,
    title: title || ui`Shift #${s.id} · ${shiftTitle(s)}`,
    body: ui`
    <p class="sh-sub">${fmtDT(s.opened_at)} → ${closed ? fmtDT(s.closed_at) : tr('still open')} · ${s.hours} h · ${t.orders} order${t.orders === 1 ? '' : 's'}${s.worked_by && s.worked_by.length > 1 ? tr(' · worked by ') + esc(s.worked_by.join(tr(', '))) : ''}</p>
    <div class="sh-grid"><section>
      <h4 class="sh-h">Money in</h4><div class="sh-box">${row(tr('Cash sales'), money(t.cash - (t.talabat_cash || 0)))}${acceptsCard() || t.card ? row(tr('Card'), money(t.card)) : ''}${transferRows(t, row)}${talabatRows(t, row)}${row(tr('Takings'), money(t.revenue), 'total')}${row(tr('Cash put in'), money(s.cash_in || 0))}</div>
      ${s.needs_tenders || s.tenders?.length ? `<h4 class="sh-h">${tr('Recorded at shift close')}</h4><div class="sh-box">${allocationRows(s, row)}</div>` : ''}
      ${t.gross !== undefined ? ui`<h4 class="sh-h">Profit after food cost</h4><div class="sh-box">${shiftProfitRows(t, row)}</div>` : ''}
      <h4 class="sh-h">Money out</h4><div class="sh-box">${row(tr('Cash taken out'), money(s.cash_out || 0))}${t.refunds ? row(tr('Refunds (') + t.refunds + ')', money(t.refunds_amount)) : ''}${s.tabs && s.tabs.n ? row(tr('Put on tabs (not paid yet)'), money(s.tabs.amount)) : ''}${row(tr('Out of the drawer'), money(outTotal), 'total')}</div>
    </section><section>
      <h4 class="sh-h">The drawer</h4><div class="sh-box">${s.opening_cash ? row(tr('Opening cash'), money(s.opening_cash)) : ''}${row(tr(s.needs_tenders ? 'Cash before allocation' : 'Should hold'), money(closed ? s.expected_cash : s.expected_now), 'total')}${row(tr('Cash counted'), s.counted_cash === null || !closed ? tr('not counted') : money(s.counted_cash))}${s.drawer_opens ? row(tr('Opened without a sale'), s.drawer_opens + ' ' + tr(s.drawer_opens === 1 ? 'time' : 'times')) : ''}</div>
      ${
        closed && !splitCounted(s)
          ? ui`<h4 class="sh-h">Card / transfers</h4><div class="sh-box">${row(tr('Should be'), money(s.expected_online ?? s.expected_online_now), 'total')}${row(tr('Counted'), s.counted_online === null || s.counted_online === undefined ? tr('not counted') : money(s.counted_online))}</div>`
          : ui`<h4 class="sh-h">Card machine</h4><div class="sh-box">${row(tr('Should be'), money(closed ? s.expected_card : s.expected_card_now), 'total')}${row(tr('Counted'), !closed || s.counted_card === null ? tr('not counted') : money(s.counted_card))}</div>
      <h4 class="sh-h">${tr('Transfers and wallets')}</h4><div class="sh-box">${row(tr('Should be'), money(closed ? s.expected_other : s.expected_other_now), 'total')}${transferCounts(s, row) || row(tr('Counted'), !closed || s.counted_other === null ? tr('not counted') : money(s.counted_other))}</div>`
      }
      <p class="sh-verdict ${bad.length ? 'warn' : ''}">${verdicts.join(' ')}</p>
      ${s.note ? ui`<p class="sh-note">Notes: ${esc(s.note)}</p>` : ''}${movedNote(s)}
    </section></div>
    <h4 class="sh-h">Cash in and out</h4>
    <div class="sh-table">${s.moves.length ? ui`<table><thead><tr><th>What</th><th>Kind</th><th>When</th><th>Who</th><th class="right">Amount</th></tr></thead><tbody>${s.moves.map((x) => `<tr><td><b>${esc(ExpenseUI.movementName(x))}</b></td><td class="muted">${x.amount > 0 ? tr('cash in') : tr('cash out')}</td><td class="nowrap muted">${esc(fmtDT(x.created_at))}</td><td class="muted">${esc(x.user_name || '—')}</td><td class="right nowrap" style="color:${x.amount < 0 ? 'var(--bad)' : 'var(--ok)'}"><b>${x.amount < 0 ? '−' : '+'}${money(Math.abs(x.amount))}</b></td></tr>`).join('')}</tbody></table>` : ui('<p class="sh-empty">Nothing was put in or taken out on this shift.</p>')}</div>
    ${s.waste.length ? ui`<h4 class="sh-h">Waste recorded${s.waste_cost !== undefined ? ' · ' + money(s.waste_cost) : ''}</h4><div class="sh-box">${s.waste.map((w) => row(`${esc(w.name)} <small>${esc(wasteWhy(w))}</small>`, fmtQty(w.qty, w.unit))).join('')}</div>` : ''}
    ${s.taken_by && s.taken_by.length > 1 ? ui`<h4 class="sh-h">Who took the orders</h4><div class="sh-box">${s.taken_by.map((p) => row(`${esc(p.name)}${p.role === 'waiter' ? ` <small>${tr('waiter')}</small>` : ''} <small>${ui`${p.orders} order${p.orders === 1 ? '' : 's'}`}</small>`, money(p.sales))).join('')}</div>` : ''}
    ${s.top.length ? ui`<h4 class="sh-h">Top items</h4><div class="sh-box">${s.top.map((i) => row(esc(i.name), i.qty + ' ' + tr('sold'))).join('')}</div>` : ''}`,
    footer: ui(
      '<button class="btn" data-close>Close</button><button class="btn primary" id="sp">🖨 Print cash-up sheet</button>'
    ),
  });
  m.el.querySelector('.modal').classList.add('sh-modal');
  $('#sp', m.el).onclick = () => printShiftReport(s).catch((e) => toast(e.message, 'err'));
  return m;
}
