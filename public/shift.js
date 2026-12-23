'use strict';

// Current shift, history filters, movement dialogs and closing workflow.
/* the sidebar always says which shift is running ("Shift #5 · Dana"), like the Iki till's top bar */
async function refreshShiftTag() {
  if (!can(['cashier'])) return; // a waiter's tablet has no shift of its own
  try {
    const { shift } = await api('/api/shifts/current');
    const el = $('#me-shift');
    if (el) el.textContent = shift ? ui`Shift #${shift.id} · ${shiftTitle(shift)}` : tr('No shift open');
  } catch {
    /* the tag is a courtesy */
  }
}
const shHist = { from: null, to: null };
function shHistInit() {
  if (!shHist.from || shHist.day !== today()) {
    shHist.day = today();
    shHist.from = shiftDay(29);
    shHist.to = today();
  }
}
const shPeriod = () =>
  shHist.from === shHist.to
    ? shHist.from === today()
      ? 'today'
      : dLong(shHist.from)
    : `${dLong(shHist.from)} – ${dLong(shHist.to)}`;
// the server stores the reason in English (old rows too), so it is translated when shown
const loginReason = (s) => {
  const j = /^Joined (.+)'s shift$/.exec(s);
  return j ? ui`Joined ${esc(j[1])}'s shift` : esc(tr(s));
};
async function loginLogModal() {
  // every sign-in, failed attempt and sign-out
  const rows = await api('/api/login-log');
  modal({
    wide: true,
    title: tr('Sign-in log'),
    body: rows.length
      ? ui`<div class="tbl-wrap"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Shift</th></tr></thead><tbody>${rows
          .map(
            (
              r
            ) => `<tr><td class="nowrap muted">${esc(fmtDT(r.created_at))}</td><td><b>${esc(r.user_name || '')}</b></td>
    <td>${r.action === 'logout' ? tr('Signed out') : r.success ? tr('Signed in') : ui('<span style="color:var(--bad)">Failed sign-in</span>')}${r.reason ? ` <small class="muted">${loginReason(r.reason)}</small>` : ''}</td><td class="muted">${r.shift_id ? '#' + r.shift_id : ''}</td></tr>`
          )
          .join('')}</tbody></table></div>`
      : ui('<div class="empty">Nothing yet</div>'),
    footer: ui('<button class="btn" data-close>Close</button>'),
  });
}

const shRangeBar = () => {
  shHistInit();
  return ui`<div class="row wrap" style="margin-bottom:12px"><div class="seg" id="sh-rq" style="width:260px"><button data-d="0">Today</button><button data-d="6">7 days</button><button data-d="29">30 days</button></div><input type="date" id="sh-rf" value="${shHist.from}" style="width:auto"><span>→</span><input type="date" id="sh-rt" value="${shHist.to}" style="width:auto"></div>`;
};
views.shift = {
  title: tr('Shift'),
  icon: '⏱️',
  roles: ['cashier'],
  async render(el) {
    const { shift } = await api('/api/shifts/current');
    state.shift = shift;
    const t = shift?.totals;
    el.innerHTML =
      ui`<div class="page-head"><h2>Shift</h2></div>` +
      (shift
        ? ui`
      <div class="card" style="margin-bottom:16px"><div class="row spread wrap"><div><span class="pill paid">● Shift #${shift.id} open</span> <b>${esc(shiftTitle(shift))}</b><br><span class="muted">since ${fmtDT(shift.opened_at)}${shift.label ? ui` · started by ${esc(shift.user_name)}` : ''}</span>
        ${
          shift.label && shiftsList().length > 1
            ? `<div class="seg" id="sh-label" style="margin-top:8px;width:auto;flex-wrap:wrap">${shiftsList()
                .map(
                  (x) =>
                    `<button data-l="${esc(x.name)}" class="${shift.label === x.name ? 'on' : ''}">${esc(x.name)}</button>`
                )
                .join('')}</div>`
            : ''
        }</div>
        <div class="row wrap">${able('drawer_moves') ? ui('<button class="btn" id="mv">💵 Cash in / out</button>') : ''}${able('remakes') ? ui('<button class="btn" id="wst">🗑 Record waste</button>') : ''}<button class="btn danger" id="end">End shift</button></div></div>${shift.user_id !== state.user.id && !shift.label ? ui`<div class="muted" style="margin-top:6px">${esc(shift.user_name)} started this shift — you are working on it too. Your sales are recorded under your name.</div>` : ''}</div>
      ${
        shift.blind
          ? ui`<div class="cards"><div class="card kpi"><div class="l">Orders</div><div class="v">${t.orders}</div><small class="muted">Count the drawer when you end the shift</small></div></div>`
          : ui`<div class="cards">
        <div class="card kpi"><div class="l">Sales</div><div class="v">${money(t.revenue)}</div><small class="muted">${ui`${t.orders} orders`}</small></div>
        ${t.gross !== undefined ? ui`<div class="card kpi"><div class="l">Gross profit</div><div class="v">${money(t.gross)}</div><small class="muted">${tr('Food cost')} · ${money(t.cogs)}${t.missing_costs ? ' · ' + tr('Some item costs are missing. Profit may be overstated.') : ''}</small></div>` : ''}
        ${shift.needs_tenders ? `<div class="card kpi"><div class="l">${tr('To allocate')}</div><div class="v">${money(t.deferred)}</div><small class="muted">${tr('Recorded at shift close')}</small></div>` : ''}
        <div class="card kpi"><div class="l">Cash sales</div><div class="v">${money(t.cash)}</div></div>
        ${acceptsCard() || t.card ? ui`<div class="card kpi"><div class="l">💳 Card</div><div class="v">${money(t.card)}</div></div>` : ''}
        ${(t.transfers || []).map((m) => `<div class="card kpi"><div class="l">${esc(salesMethodName(m.id))}</div><div class="v">${money(m.amount)}</div></div>`).join('')}
        ${t.talabat ? ui`<div class="card kpi"><div class="l">🛵 Delivery platforms</div><div class="v">${money(t.talabat)}</div><small class="muted">Collected by platforms</small></div>` : ''}
        <div class="card kpi"><div class="l">${shift.needs_tenders ? tr('Cash before allocation') : tr('Cash expected in drawer')}</div><div class="v">${money(shift.expected_now)}</div><small class="muted">${esc([shift.opening_cash ? tr('Opening cash') + ' ' + money(shift.opening_cash) : '', tr('Cash sales') + ' ' + money(t.cash), t.moves ? tr('Cash in / out') + ' ' + signed(t.moves) : ''].filter(Boolean).join(' · '))}</small></div>
        ${shift.drawer_opens ? ui`<div class="card kpi"><div class="l">🗄 Drawer opened, no sale</div><div class="v">${shift.drawer_opens}×</div><small class="muted">recorded for the manager</small></div>` : ''}</div>`
      }
      ${
        shift.moves.length
          ? ui`<div class="card" style="margin-bottom:16px"><h3 style="margin-bottom:8px">Cash in / out</h3><table><tbody id="mv-rows">${shift.moves
              .map(
                (
                  m
                ) => `<tr><td>${fmtTime(m.created_at)}</td><td>${esc(ExpenseUI.movementName(m))}${m.expense_id ? ui(' <small class="muted">(change it in Expenses)</small>') : ''}</td><td class="right" style="color:${m.amount < 0 ? 'var(--bad)' : 'var(--ok)'}"><b>${signed(m.amount)}</b></td>
        <td class="right">${fixedMove(m) || !able('drawer_moves') ? '' : ui`<button class="btn small" data-mv="${m.id}">✏️ Edit</button>`}</td></tr>`
              )
              .join('')}</tbody></table></div>`
          : ''
      }
      ${shift.waste.length ? ui`<div class="card" style="margin-bottom:16px"><h3 style="margin-bottom:8px">🗑 Waste this shift</h3><table><tbody>${shift.waste.map((w) => `<tr><td>${fmtTime(w.created_at)}</td><td><b>${esc(w.name)}</b></td><td>${esc(wasteWhy(w))}</td><td class="right"><b>${fmtQty(w.qty, w.unit)}</b></td></tr>`).join('')}</tbody></table></div>` : ''}`
        : ui`<div class="card" style="max-width:460px;margin-bottom:16px"><h3>Start your shift</h3><p class="muted">The drawer starts empty (0). You can't take payments until a shift is open.</p>
        ${
          state.settings.shift_naming === 'period'
            ? `<div class="row wrap" style="gap:8px">${shiftsList()
                .map(
                  (x) =>
                    `<button class="btn ${periodNow() === x.name ? 'primary' : ''} big grow" data-start="${esc(x.name)}">▶ ${esc(x.name)}<br><small style="font-weight:400" dir="ltr">${esc(x.from)} – ${esc(x.to)}</small></button>`
                )
                .join('')}</div>`
            : ui`<button class="btn primary big block" data-start="">▶ Start shift as ${esc(state.user.name)}</button>`
        }</div>`) +
      // past shifts are for the manager only — cashiers never see them (the server enforces this too)
      (hasPerm('shifts')
        ? ui`<div class="card tbl-wrap"><div class="row wrap spread" style="margin-bottom:10px"><h3 id="sh-title">Shifts</h3><button class="btn" id="sh-log">🔐 Sign-in log</button></div>${shRangeBar()}<div id="sh-list"><div class="empty">Loading…</div></div></div>`
        : '');
    if (shift?.stale)
      el.querySelector('.page-head').insertAdjacentHTML(
        'afterend',
        ui`<div class="card" style="border-color:var(--warn);margin-bottom:12px">⚠ <b>This shift was opened on ${esc(fmtDT(shift.opened_at))} and was never ended.</b> Count the drawer and press <b>End shift</b> before you start today.</div>`
      );
    if (shift) {
      if ($('#mv')) $('#mv').onclick = () => moveModal(shift);
      if ($('#mv-rows'))
        $('#mv-rows').onclick = (e) => {
          const b = e.target.closest('[data-mv]');
          if (b)
            moveModal(
              shift,
              shift.moves.find((x) => x.id == b.dataset.mv)
            );
        };
      if ($('#wst')) $('#wst').onclick = () => wasteModal(undefined, () => views.shift.refresh()); // saved under this shift
      if ($('#end')) $('#end').onclick = () => endModal(shift);
      if ($('#sh-label'))
        $('#sh-label').onclick = safe(async (e) => {
          const b = e.target.closest('[data-l]');
          if (!b || b.dataset.l === shift.label) return;
          await api(`/api/shifts/${shift.id}/label`, 'PUT', { label: b.dataset.l });
          views.shift.render(el);
        });
    } else {
      $$('[data-start]', el).forEach(
        (b) =>
          (b.onclick = safe(async () => {
            await api('/api/shifts/open', 'POST', b.dataset.start ? { label: b.dataset.start } : {});
            toast(tr('Shift started — have a great one!'));
            go('pos');
          }))
      );
    }
    refreshShiftTag();
    if (!hasPerm('shifts')) return;
    $('#sh-log').onclick = safe(() => loginLogModal());
    const drawList = safe(async () => {
      $('#sh-title').textContent = tr('Shifts — ') + shPeriod();
      const list = await api(`/api/shifts?from=${shHist.from}&to=${shHist.to}`);
      const showPaymentDiff = list.some((s) => s.payment_difference != null);
      $('#sh-list').innerHTML = list.length
        ? ui`<table><thead><tr><th>Shift</th><th>${list.some((s) => s.label) ? tr('Name') : tr('Cashier')}</th><th>Started</th><th>Ended</th><th class="right">Orders</th><th class="right">Takings</th>${list[0].totals.gross !== undefined ? ui`<th class="right">Food cost</th><th class="right">Gross profit</th>` : ''}<th class="right">Cash out</th><th class="right">Drawer</th><th class="right">Counted</th><th class="right">Over / short</th>${showPaymentDiff ? `<th class="right">${tr('Payment difference')}</th>` : ''}</tr></thead><tbody>
        ${list
          .map(
            (
              s
            ) => `<tr data-id="${s.id}" style="cursor:pointer"><td><b>#${s.id}</b></td><td>${esc(shiftTitle(s))}</td><td class="nowrap muted">${fmtDT(s.opened_at)}</td><td class="nowrap">${s.closed_at ? `<span class="muted">${fmtDT(s.closed_at)}</span>` : pill('paid', tr('open'))}</td>
        <td class="right">${s.totals.orders}</td><td class="right nowrap"><b>${money(s.totals.revenue)}</b></td>${s.totals.gross !== undefined ? `<td class="right nowrap">${money(s.totals.cogs)}</td><td class="right nowrap"><b>${money(s.totals.gross)}</b>${s.totals.missing_costs ? ` <span title="${tr('Some item costs are missing. Profit may be overstated.')}">⚠</span>` : ''}</td>` : ''}<td class="right nowrap muted">${s.cash_out ? money(s.cash_out) : '—'}</td><td class="right nowrap">${money(s.closed_at ? s.expected_cash : s.expected_now)}</td>
        <td class="right nowrap">${s.closed_at && s.counted_cash !== null ? money(s.counted_cash) : '—'}</td><td class="right nowrap" style="color:${s.closed_at && s.difference !== null ? diffColor(s.difference) : ''}"><b>${s.closed_at && s.difference !== null ? (roundMoney(s.difference) === 0 ? '✓' : signed(s.difference)) : '—'}</b></td>${showPaymentDiff ? `<td class="right nowrap">${s.payment_difference == null ? '—' : diffLabel(s.payment_difference)}</td>` : ''}</tr>`
          )
          .join('')}</tbody></table>`
        : ui('<div class="empty">No shifts in this period</div>');
      $('#sh-list').onclick = (e) => {
        const tr = e.target.closest('tr[data-id]');
        if (tr) shiftReportModal(list.find((s) => s.id == tr.dataset.id));
      };
    });
    $$('#sh-rq button').forEach((b) =>
      b.classList.toggle('on', shHist.to === today() && shHist.from === shiftDay(+b.dataset.d))
    );
    $('#sh-rq').onclick = (e) => {
      const b = e.target.closest('button');
      if (b) {
        shHist.from = shiftDay(+b.dataset.d);
        shHist.to = today();
        views.shift.render($('#main > div') || $('#main'));
      }
    };
    $('#sh-rf').onchange = (e) => {
      shHist.from = e.target.value || shHist.from;
      drawList();
    };
    $('#sh-rt').onchange = (e) => {
      shHist.to = e.target.value || shHist.to;
      drawList();
    };
    drawList();
  },
  refresh() {
    if (state.shift) return this.render($('#main'));
  },
};

// Cash IN (money added to the drawer) or Cash OUT (money taken from it to pay for something). With `mv` it fixes (or deletes) one already recorded on the open shift.
// drawer lines the server writes (deliveries / expenses paid from the counter, refunds) are saved in English: shown in the app's language
function moveReason(r) {
  let m = /^Delivery #(\d+)(.*)$/.exec(r);
  if (m) return ui`Delivery #${m[1]}` + m[2];
  m = /^Refund of order #(\d+)(?: \(shift #(\d+)\))?$/.exec(r);
  if (m) return m[2] ? ui`Refund of order #${m[1]} (shift #${m[2]})` : ui`Refund of order #${m[1]}`;
  const i = r.indexOf(' · '),
    head = i < 0 ? r : r.slice(0, i);
  return tr(head) + (i < 0 ? '' : r.slice(i));
}
const fixedMove = (mv) => !!mv.expense_id || !!mv.is_refund; // changed where it came from, not here
function moveModal(shift, mv, refresh = () => views.shift.refresh()) {
  const kind = mv && (mv.amount < 0 ? tr('cash out') : tr('cash in'));
  const m = modal({
    title: mv ? tr('Edit ') + kind : tr('Cash in / out of the drawer'),
    body: ui`<p class="muted" style="margin-top:0">${mv ? tr('Fix the amount or the reason, or delete it if it was entered by mistake.') : tr('Money added to or taken from the drawer that isn’t a sale — e.g. the owner taking cash to the safe, or adding change. Stock bought with drawer cash (milk, cups…) goes in Inventory → Receive a delivery, paid “Cash from the counter”, so the stock goes up too.')}</p>
    ${mv ? '' : ui('<div class="field"><label>Type</label><select name="type"><option value="out">Cash OUT (paid for something)</option><option value="in">Cash IN (added to drawer)</option></select></div>')}
    ${ExpenseUI.movement(mv)}
    <div class="grid2"><div class="field"><label>Amount</label><input name="amount" type="number" step="${moneyStep()}" min="0" inputmode="decimal" value="${mv ? Math.abs(mv.amount) : ''}"></div><div class="field"><label>Reason</label><input name="reason" placeholder="e.g. taken to the safe" value="${mv ? esc(mv.reason) : ''}"></div></div>`,
    footer: ui`${mv ? ui('<button class="btn danger" id="del" style="margin-right:auto">🗑 Delete</button>') : ''}<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>`,
  });
  ExpenseUI.bindMove(m.el, mv);
  const url = `/api/shifts/${shift.id}/movement` + (mv ? '/' + mv.id : '');
  $('#save', m.el).onclick = safe(async () => {
    await api(url, mv ? 'PUT' : 'POST', {
      ...(mv ? {} : { type: val(m.el, 'type') }),
      amount: val(m.el, 'amount'),
      reason: val(m.el, 'reason'),
      cash_kind: val(m.el, 'cash_kind'),
      cash_category: val(m.el, 'cash_category'),
    });
    m.close();
    refresh();
  });
  if (mv)
    $('#del', m.el).onclick = safe(async () => {
      if (
        !(await confirmBox(
          ui`Delete this ${kind} of ${money(Math.abs(mv.amount))} (${moveReason(mv.reason)})?`,
          tr('Delete')
        ))
      )
        return;
      await api(url, 'DELETE');
      m.close();
      refresh();
    });
}
function endModal(shift) {
  const deferred = shift.needs_tenders;
  const ids = deferred ? paymentChoices(false).map(([id]) => id) : [];
  const entries = () => Object.fromEntries(ids.map((id) => [id, val(m.el, 'tender-' + id)]));
  const cardOn = acceptsCard() || shift.expected_card_now > 0;
  const expected = new Map((shift.totals.transfers || []).map((m) => [m.id, m.amount]));
  const providers = [
    ...new Set([
      ...state.settings.payment_methods.filter((m) => m.active && m.id !== 'card').map((m) => m.id),
      ...expected.keys(),
      ...(shift.blind && acceptsTransfer() ? ['talabat_online'] : []),
    ]),
  ];
  const onlineOn = providers.length > 0;
  const t = shift.totals,
    ins = shift.moves.filter((x) => x.amount > 0).reduce((a, x) => a + x.amount, 0),
    outs = shift.moves.filter((x) => x.amount < 0).reduce((a, x) => a - x.amount, 0);
  const pl = (l, v, cls = '') => `<div class="sumrow ${cls}"><span>${l}</span><span>${v}</span></div>`;
  const m = modal({
    title: tr('End shift'),
    body: ui`
    ${cafeUI.on('variance_on') && hasPerm('inventory') ? `<button class="btn" id="shift-portions">${cafeUI.stockTitle()}</button>` : ''}
    ${
      deferred
        ? ui`
      <h3>${tr('Payment totals')}</h3>
      <p class="muted">${tr('Enter only counter sales recorded at shift close. Exclude other payments, opening cash and cash movements. Use 0 for unused methods.')}</p>
      ${shift.blind ? '' : pl(tr('To allocate'), money(t.deferred), 'total')}
      <div class="grid2">${ids.map((id) => `<div class="field"><label for="tender-${id}">${esc(salesMethodName(id))}</label><input type="number" id="tender-${id}" name="tender-${id}" min="0" required step="${moneyStep()}" placeholder="0" inputmode="decimal"></div>`).join('')}</div>
      <div id="dif" style="margin-bottom:12px"></div>
      <div class="field"><label for="drawer-count">${tr('Cash in drawer (optional)')}</label><input id="drawer-count" name="counted" type="number" min="0" step="${moneyStep()}" inputmode="decimal"></div>
    `
        : ui`${
            shift.blind
              ? ui`<p class="muted" style="margin-top:0">Enter the amounts you counted. The manager compares them with sales.</p>`
              : ui`<div class="existing" style="margin-bottom:14px">${pl(tr('Cash sales'), money(t.cash))}${cardOn ? pl(tr('Card'), money(t.card)) : ''}${transferRows(t, pl)}${t.talabat ? pl(ui('Delivery <small class="muted">(collected by platform)</small>'), money(t.talabat)) : ''}
      ${shift.opening_cash ? pl(tr('Opening cash'), money(shift.opening_cash)) : ''}${ins ? pl(tr('Cash in'), money(ins)) : ''}${outs ? pl(tr('Cash out'), '−' + money(outs)) : ''}
      ${pl(tr('Drawer should hold'), money(shift.expected_now), 'total')}${cardOn ? pl(tr('Card machine should show'), money(shift.expected_card_now)) : ''}${onlineOn ? pl(tr('Online payments should be'), money(shift.expected_other_now)) : ''}</div>`
          }
    <div class="grid2"><div class="field"><label>Cash counted</label><input name="counted" type="number" step="${moneyStep()}" min="0" inputmode="decimal" placeholder="${(0).toFixed(moneyDigits())}"></div>
      ${cardOn ? ui`<div class="field"><label>Card counted <small class="muted">(the machine's total)</small></label><input name="card" type="number" step="${moneyStep()}" min="0" inputmode="decimal" placeholder="${(0).toFixed(moneyDigits())}"></div>` : ''}</div>
    <div class="grid2">${providers.map((id) => `<div class="field"><label for="count-${id}">${esc(salesMethodName(id))} · ${tr('Counted')}</label><input id="count-${id}" name="count-${id}" type="number" step="${moneyStep()}" min="0" inputmode="decimal" placeholder="${(0).toFixed(moneyDigits())}"></div>`).join('')}</div>
    <div id="dif" style="font-weight:800;margin-bottom:12px"></div>`
    }
    <div id="open-tables"></div>
    <div class="field"><label id="closing-note">${tr('Notes (optional)')}</label><input name="note" maxlength="200" placeholder="e.g. gave a customer wrong change"></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn danger" id="close-shift">End shift</button>'
    ),
  });
  if ($('#shift-portions', m.el)) $('#shift-portions', m.el).onclick = safe(cafeUI.portions);
  const one = (label, exp, v) => {
    if (v === '') return '';
    const n = Number(v);
    if (isNaN(n)) return ui`<div style="color:var(--bad)">${label} counted must be a number</div>`;
    const d = roundMoney(n - exp);
    return `<div style="color:${diffColor(d)}">${label}: ${d === 0 ? tr('balances exactly ✓') : d > 0 ? tr('over by ') + money(d) : tr('short by ') + money(-d)}</div>`;
  };
  const upd = () => {
    if (deferred) {
      const amounts = entries(),
        total = roundMoney(Object.values(amounts).reduce((a, v) => a + Number(v), 0));
      const diff = roundMoney(total - t.deferred);
      const complete = ids.every((id) => amounts[id] !== '' && Number(amounts[id]) >= 0);
      $('#dif', m.el).innerHTML =
        pl(tr('Entered'), money(total)) +
        (shift.blind
          ? ''
          : one(complete ? tr('Payment totals') : tr('Entered'), t.deferred, String(total)) +
            pl(tr('Drawer should hold'), money(roundMoney(shift.expected_now + Number(amounts.cash)))));
      const note = complete && !shift.blind && diff !== 0;
      $('#closing-note', m.el).textContent = tr(
        note ? 'Add a note explaining the payment difference' : 'Notes (optional)'
      );
      return;
    }
    if (shift.blind) return;
    const lines =
      one(tr('Cash'), shift.expected_now, val(m.el, 'counted')) +
      one(tr('Card'), shift.expected_card_now, val(m.el, 'card')) +
      providers
        .map((id) => one(esc(salesMethodName(id)), expected.get(id) || 0, val(m.el, 'count-' + id)))
        .join('');
    $('#dif', m.el).innerHTML =
      lines ||
      ui('<span class="muted" style="font-weight:400">Leave a box blank to end without counting it.</span>');
  };
  m.el.addEventListener('input', upd);
  upd();
  // 🍽 tables still eating: move them to the next shift (they stay open; their money goes to the shift that takes it)
  let openTables = [];
  const drawTables = () => {
    const box = $('#open-tables', m.el);
    if (!box) return;
    box.innerHTML = openTables.length
      ? ui`<div class="existing" style="margin-bottom:12px;border:1px solid var(--warn)"><div style="margin-bottom:6px">🍽 <b>Tables not paid yet:</b> ${openTables.map((x) => `${esc(x.name)} <span class="muted">(${money(x.total)})</span>`).join(' · ')}</div>
      <label class="check"><input type="checkbox" id="move-tables" checked> <span><b>Move them to the next shift</b> — they stay open on the Tables screen, and the next shift takes their payment</span></label></div>`
      : '';
  };
  if (state.settings.tables_on === '1')
    api('/api/tables')
      .then((l) => {
        openTables = l.filter((x) => x.open_orders > 0);
        drawTables();
      })
      .catch(() => {});
  m.el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      e.preventDefault();
      $('#close-shift', m.el).click();
    }
  });
  $('#close-shift', m.el).onclick = safe(async () => {
    let r;
    const payment = deferred
      ? { shift_tenders: entries() }
      : {
          counted_card: val(m.el, 'card'),
          transfer_counts: Object.fromEntries(providers.map((id) => [id, val(m.el, 'count-' + id)])),
        };
    try {
      r = await api(`/api/shifts/${shift.id}/close`, 'POST', {
        counted_cash: val(m.el, 'counted'),
        ...payment,
        note: val(m.el, 'note'),
        move_tables: !!$('#move-tables', m.el)?.checked,
      });
    } catch (e) {
      if (e.data?.open_tables && !$('#move-tables', m.el)) {
        openTables = e.data.open_tables;
        drawTables();
      }
      throw e;
    } // a table opened while this window was open: show it, and ask
    m.close();
    toast(tr('Shift closed'));
    if (state.settings.auto_print === '1' && window.kurDesktop)
      printShiftReport(r.shift).catch((e) => toast(e.message, 'err')); // the cash-up sheet prints by itself
    refreshShiftTag();
    const rm = shiftReportModal(r.shift, ui`Shift #${r.shift.id} closed ✔`);
    if (isAdmin()) return views.shift.refresh();
    // a cashier's day is over: the report is shown, then they are signed out (the next cashier signs in to start theirs)
    rm.el.dataset.locked = '1';
    rm.el.querySelectorAll('[data-close]').forEach((b) => b.removeAttribute('data-close'));
    rm.el.querySelector('.x').classList.add('hidden');
    const out = document.createElement('button');
    out.className = 'btn danger';
    out.textContent = tr('Done — sign out');
    rm.el.querySelector('.modal-f').appendChild(out);
    out.onclick = async () => {
      try {
        await api('/api/logout', 'POST');
      } catch {
        /* ignore */
      }
      rm.close();
      localLogout();
    };
  });
}
