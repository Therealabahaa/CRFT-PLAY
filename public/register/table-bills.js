'use strict';

// Table moves, item splitting, settlement and bill printing.
function tableMoveModal(t, parent) {
  const others = (state.tables || []).filter((x) => x.id !== t.id);
  if (!others.length) return toast(tr('There is no other table to move to'), 'err');
  const m = modal({
    title: ui`Move ${esc(t.name)}`,
    body: ui`<div class="field"><label>Move every open order to</label><select name="to">${others.map((x) => `<option value="${x.id}">${esc(x.name)}${x.open_orders ? ' · ' + tr('open bill') + ' ' + money(x.total) : ''}</option>`).join('')}</select>
      <small class="muted">If that table already has a bill, the two become one bill.</small></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="mv-ok">Move</button>'
    ),
  });
  $('#mv-ok', m.el).onclick = safe(async () => {
    const to = Number(val(m.el, 'to'));
    await api(`/api/tables/${t.id}/move`, 'POST', { to });
    m.close();
    parent.close();
    toast(ui`Moved to ${esc(others.find((x) => x.id === to).name)} ✔`);
    await views.tables.refresh();
  });
}

// take the payment for the ticked orders: one payment, then one receipt for the table — or 🧾 pay later: they go on someone's tab (a name typed here opens one)
// ✂ one guest pays for what they had: the items picked move to a separate bill (a new order on the same table), then tick it and pay it on its own
function splitOrderModal(t, o) {
  const take = new Map(o.items.map((i) => [i.id, 0])),
    all = o.items.reduce((a, i) => a + i.qty, 0);
  const m = modal({
    title: ui`✂ Split order ${orderNo(o.number)} — ${esc(t.name)}`,
    returnTo: () => $(`[data-table="${t.id}"]`),
    body: ui`
    <p class="muted" style="margin-top:0">Pick what goes on the separate bill. Nothing is made again or printed: the items just move to their own bill on this table.</p>
    <div id="sp-lines">${o.items
      .map(
        (
          i
        ) => `<div class="row spread" style="padding:6px 0;border-bottom:1px solid var(--line)"><span><b>${esc(i.name)}</b>${i.options.length ? ' <small class="muted">+ ' + esc(i.options.map((x) => x.name).join(', ')) + '</small>' : ''}${i.note ? ` <small>“${esc(i.note)}”</small>` : ''} <span class="muted">× ${i.qty}</span></span>
      <span class="row" style="gap:6px"><button class="btn small" data-dn="${i.id}" aria-label="${esc(ui`One less ${i.name} on the separate bill`)}">−</button><b style="min-width:22px;text-align:center" data-q="${i.id}">0</b><button class="btn small" data-up="${i.id}" aria-label="${esc(ui`One more ${i.name} on the separate bill`)}">＋</button></span></div>`
      )
      .join('')}</div>
    <div class="existing" id="sp-sum" style="margin-top:10px" aria-live="polite"></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="sp-ok" disabled>✂ Move to a separate bill</button>'
    ),
  });
  const ok = $('#sp-ok', m.el),
    sum = $('#sp-sum', m.el);
  const lines = () => [...take].filter(([, q]) => q).map(([id, qty]) => ({ id, qty }));
  let seq = 0;
  const detail = (x) =>
    [
      x.discount ? ui`discount −${money(x.discount)}` : '',
      x.service ? ui`service ${money(x.service)}` : '',
      x.tax ? ui`tax ${money(x.tax)}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
  const preview = async () => {
    const my = ++seq,
      n = lines().reduce((a, l) => a + l.qty, 0);
    ok.disabled = true;
    if (!n) {
      sum.innerHTML = ui('Nothing picked yet.');
      return;
    }
    if (n >= all) {
      sum.innerHTML = ui('Leave at least one item on this order — or just pay this order on its own');
      return;
    }
    try {
      const r = await api(`/api/orders/${o.id}/split`, 'POST', { lines: lines(), preview: true });
      if (my !== seq || !m.el.isConnected) return;
      sum.innerHTML = ui`<div class="row spread"><span>Moving to the separate bill (${n} item${n > 1 ? 's' : ''})</span><b>${money(r.moving.total)}</b></div>${detail(r.moving) ? `<small class="muted">${detail(r.moving)}</small>` : ''}
        <div class="row spread" style="margin-top:6px"><span>Staying on ${orderNo(o.number)}</span><b>${money(r.staying.total)}</b></div>${detail(r.staying) ? `<small class="muted">${detail(r.staying)}</small>` : ''}
        <div class="muted" style="font-size:12px;margin-top:6px">${ui`Together ${money(roundMoney(r.moving.total + r.staying.total))} — the same as before`}</div>`;
      ok.disabled = false;
    } catch (e) {
      if (my === seq) sum.textContent = e.message;
    }
  };
  m.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-up],[data-dn]');
    if (!b) return;
    const lid = +(b.dataset.up || b.dataset.dn),
      line = o.items.find((x) => x.id === lid);
    take.set(lid, Math.max(0, Math.min(line.qty, take.get(lid) + (b.dataset.up ? 1 : -1))));
    $(`[data-q="${lid}"]`, m.el).textContent = take.get(lid); // only the number changes: the button keeps the focus
    preview();
  });
  preview();
  ok.onclick = safe(async () => {
    const r = await api(`/api/orders/${o.id}/split`, 'POST', { lines: lines() });
    m.close();
    toast(
      ui`Separate bill ${orderNo(r.split.number)}: ${money(r.split.total)} · ${orderNo(r.order.number)} now ${money(r.order.total)} — tick only the one being paid`,
      'ok',
      7000
    );
    tableModal(t.id);
  });
}
async function tablePayModal(t, orders, total, parent) {
  let method = 'cash',
    heldChoice = null;
  const held = orders.filter((o) => o.prep === 'held'); // ⏸ courses not sent yet: the cashier decides what happens to them
  const paying = () => (heldChoice === 'leave' ? orders.filter((o) => o.prep !== 'held') : orders);
  const due = () => roundMoney(paying().reduce((a, o) => a + (o.owed ?? o.total), 0)); // ✂ part of a bill already paid: only the rest
  const accounts = (await api('/api/accounts').catch(() => [])).filter((a) => a.active);
  const m = modal({
    title: ui`Pay — ${esc(t.name)}`,
    returnTo: () => $(`[data-table="${t.id}"]`),
    body: ui`
    <div class="row spread" style="margin-bottom:14px"><span class="muted">Amount due</span><b style="font-size:32px;color:var(--maroon)" id="tp-due">${money(total)}</b></div>
    ${
      held.length
        ? ui`<fieldset class="existing" style="border:2px solid var(--info);margin:0 0 12px"><legend style="font-weight:700;padding:0 4px">⏸ On hold — not sent to the barista yet</legend>
      <div class="muted" style="font-size:13px;margin-bottom:6px">${held.map((o) => `${orderNo(o.number)} · ${esc(o.items.map((i) => i.qty + '× ' + i.name).join(', '))} · ${money(o.total)}`).join('<br>')}</div>
      <label class="check" style="margin-bottom:4px"><input type="radio" name="tp-held" value="send"> 🔥 Send to the barista now, and pay for it</label>
      <label class="check"><input type="radio" name="tp-held" value="leave"> Leave it on the table — pay the rest now</label></fieldset>`
        : ''
    }
    <div class="row wrap" style="gap:8px;margin:-6px 0 12px"><button class="btn" type="button" id="tp-split" title="Part cash, part card · split equally · each pays for what they had">✂ Split the bill</button>${orders.some((o) => o.paid_so_far) ? ui`<span class="muted">Already paid: ${money(roundMoney(orders.reduce((a, o) => a + (o.paid_so_far || 0), 0)))}</span>` : ''}</div>
    <div class="field"><label>Payment method</label><div class="chips" id="tp-m">${[...paymentChoices(), ...(tabsOn() ? [['tab', tr('🧾 Pay later')]] : [])].map(([k, l]) => `<div class="chip ${k === method ? 'on' : ''}" data-m="${k}">${l}</div>`).join('')}</div></div>
    <div id="tp-tab" class="field hidden"><label for="tp-name">Who pays later?</label><input id="tp-name" name="tabname" list="tp-names" maxlength="60" autocomplete="off" placeholder="Type a name, or pick someone who already has a tab">
      <datalist id="tp-names">${accounts.map((a) => `<option value="${esc(a.name)}">${a.balance ? esc(tr('owes ') + money(a.balance)) : ''}</option>`).join('')}</datalist>
      <small class="muted" id="tp-who">A new name opens a tab for that person. Nothing is counted as sales until the tab is paid, from the Tabs screen.</small></div>`,
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary big" id="tp-ok">Confirm payment</button>'
    ),
  });
  const nameBox = $('#tp-name', m.el),
    known = () => accounts.find((a) => a.name.trim().toLowerCase() === nameBox.value.trim().toLowerCase());
  const upd = () => {
    const ok = $('#tp-ok', m.el),
      tab = method === 'tab';
    ok.textContent = tab ? tr('🧾 Put on tab') : tr('Confirm payment');
    ok.disabled = (tab && !nameBox.value.trim()) || (held.length && !heldChoice) || !paying().length;
    $('#tp-due', m.el).textContent = money(due());
    $('#tp-split', m.el).disabled = (held.length && !heldChoice) || !paying().length;
    const a = known();
    $('#tp-who', m.el).textContent =
      !tab || !nameBox.value.trim()
        ? tr(
            'A new name opens a tab for that person. Nothing is counted as sales until the tab is paid, from the Tabs screen.'
          )
        : a
          ? a.balance
            ? ui`Added to ${a.name}’s tab (already owes ${money(a.balance)}).`
            : ui`Added to ${a.name}’s tab.`
          : ui`A new tab is opened for ${nameBox.value.trim()}.`;
  };
  upd();
  if (!matchMedia('(pointer:coarse)').matches)
    (held.length ? $('[name=tp-held]', m.el) : $('#tp-ok', m.el)).focus();
  $$('[name=tp-held]', m.el).forEach(
    (r) =>
      (r.onchange = () => {
        heldChoice = r.value;
        upd();
      })
  );
  $('#tp-m', m.el).onclick = (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    method = c.dataset.m;
    $$('#tp-m .chip', m.el).forEach((x) => x.classList.toggle('on', x === c));
    $('#tp-tab', m.el).classList.toggle('hidden', method !== 'tab');
    upd();
    if (method === 'tab') nameBox.focus();
    else $('#tp-ok', m.el).focus();
  };
  nameBox.oninput = upd;
  // ✂ split: each part is paid across the bill's orders, oldest first; the table stays open until the last part
  $('#tp-split', m.el).onclick = () => {
    const list = paying(),
      sent = heldChoice === 'send' ? held.map((o) => o.id) : [];
    let ids = list.map((o) => o.id),
      first = true,
      last = null;
    m.close();
    splitPayModal({
      title: ui`Split — ${t.name}`,
      owed: due(),
      total: roundMoney(list.reduce((a, o) => a + o.total, 0)),
      lines: list.flatMap((o) => o.items.map((i) => ({ name: i.name, qty: i.qty, unit: i.unit_price }))),
      pay: async (parts) => {
        const body = {
          order_ids: ids,
          parts,
          ...(first
            ? {
                seen: Object.fromEntries(list.map((o) => [o.id, { rev: o.rev, total: o.total }])),
                ...(sent.length ? { held: 'send' } : {}),
              }
            : {}),
        };
        let r;
        try {
          r = await api(`/api/tables/${t.id}/pay`, 'POST', body);
        } catch (e) {
          if (e.status !== 409) throw e;
          parent.close();
          toast(e.message, 'err', 8000);
          tableModal(t.id, e.message);
          throw e;
        }
        if (first && sent.length && state.settings.auto_print === '1' && window.kurDesktop)
          for (const o of r.orders.filter((x) => sent.includes(x.id)))
            printSale(o, 'ticket').catch((e) => toast(e.message, 'err'));
        first = false;
        last = r;
        ids = r.orders.filter((o) => o.payment_status === 'unpaid').map((o) => o.id); // the orders still open on this bill
        return { owed: r.owed };
      },
      finish: async () => {
        parent.close();
        if (last?.done) {
          const orders = list.map((o) => last.orders.find((x) => x.id === o.id) || o),
            total = roundMoney(orders.reduce((a, o) => a + o.paid_total, 0));
          toast(ui`${esc(t.name)} paid ${money(total)} ✔`);
          if (state.settings.ask_receipt === '1')
            receiptChoice({
              title: tr('Payment complete'),
              body: `<h2 style="text-align:center">${esc(t.name)} · ${money(total)}</h2>`,
              print: () => printTableBill(t, orders, { method: 'mixed', total }),
            });
          else if (state.settings.auto_print === '1' && window.kurDesktop)
            printTableBill(t, orders, { method: 'mixed', total }).catch((e) => toast(e.message, 'err'));
        } else if (last)
          toast(ui`${t.name}: ${money(last.owed)} still to pay — it stays on the table`, 'err', 7000);
        await views.tables.refresh();
      },
    });
  };
  nameBox.onkeydown = (e) => {
    if (e.key === 'Enter') $('#tp-ok', m.el).click();
  };
  $('#tp-ok', m.el).onclick = safe(async () => {
    const list = paying(),
      sent = heldChoice === 'send' ? held.map((o) => o.id) : [];
    // the bill as it was shown: if another device changes any of these orders before this reaches the till, nothing is charged
    const base = {
      order_ids: list.map((o) => o.id),
      seen: Object.fromEntries(list.map((o) => [o.id, { rev: o.rev, total: o.total }])),
      ...(sent.length ? { held: 'send' } : {}),
    };
    let r;
    try {
      r =
        method === 'tab'
          ? await api(`/api/tables/${t.id}/pay`, 'POST', {
              ...base,
              method: 'tab',
              ...(known() ? { account_id: known().id } : { tab_name: nameBox.value.trim() }),
            })
          : await api(`/api/tables/${t.id}/pay`, 'POST', { ...base, method });
    } catch (e) {
      if (e.status !== 409) throw e;
      m.close();
      parent.close();
      toast(e.message, 'err', 8000);
      return tableModal(t.id, e.message); // the bill as it is now, with what changed — the cashier looks again and confirms again
    }
    m.close();
    parent.close();
    // a course sent from here prints its ticket now (the café PC prints for itself; tablets and phones go through the café printer queue on the server)
    if (sent.length && state.settings.auto_print === '1' && window.kurDesktop)
      for (const o of r.orders.filter((x) => sent.includes(x.id)))
        printSale(o, 'ticket').catch((e) => toast(e.message, 'err'));
    if (method === 'tab') {
      toast(
        r.payroll
          ? ui`${t.name}: taken off ${r.tab.name}’s pay ✔`
          : ui`${t.name}: ${money(r.total)} on ${r.tab.name}’s tab ✔` +
              (r.tab.opened ? tr(' (new tab)') : ''),
        '',
        5000
      ); // a toast is plain text: nothing to escape
      return views.tables.refresh();
    }
    if (method === 'cash') kickDrawer();
    toast(ui`${esc(t.name)} paid ${money(r.total)} ✔`);
    const summary = {
      title: tr('Payment complete'),
      body: ui`<div style="text-align:center"><div style="font-size:44px">✅</div><h2>${money(r.total)}</h2>
        <p class="muted">${esc(t.name)} · ${esc(method === 'other' ? transferLabel() : paymentName(method))}${r.left ? ui` · ${r.left} order${r.left > 1 ? 's' : ''} still open on this table` : ''}${r.sent ? ui` · 🔥 ${r.sent} sent to the barista` : ''}</p></div>`,
      returnTo: () => $(`[data-table="${t.id}"]`),
    };
    const print = () => printTableBill(t, r.orders, { method, total: r.total });
    if (state.settings.ask_receipt === '1') {
      receiptChoice({ ...summary, print });
      return views.tables.refresh();
    }
    const done = modal({
      ...summary,
      footer: ui(
        '<button class="btn" data-close>Close</button><button class="btn primary" id="tp-print">🖨 Receipt</button>'
      ),
    });
    $('#tp-print', done.el).onclick = safe(print);
    if (state.settings.auto_print === '1' && window.kurDesktop) print().catch((e) => toast(e.message, 'err'));
    await views.tables.refresh();
  });
}
// the table's bill on one slip: every item of the chosen orders, then the total. paid = { method, total } once it has been paid (= the receipt)
async function printTableBill(t, orders, paid = null) {
  if (!orders.length) throw new Error(tr('Tick at least one order'));
  const s = state.settings,
    paper = s.paper === '58' ? '58' : '80';
  const lines = new Map(); // the same drink with the same add-ons from several rounds is one line
  for (const o of orders)
    for (const i of o.items) {
      const opts = i.options.map((x) => x.name).join(', '),
        key = [i.name, opts, i.unit_price].join('|');
      const l = lines.get(key) || { name: i.name, opts, unit: i.unit_price, qty: 0 };
      l.qty += i.qty;
      lines.set(key, l);
    }
  const add = (k) => roundMoney(orders.reduce((a, o) => a + (o[k] || 0), 0));
  const sub = add('subtotal'),
    disc = add('discount'),
    service = add('service'),
    tax = add('tax'),
    total = paid ? paid.total : add('total');
  const rates = [...new Set(orders.filter((o) => o.service).map((o) => Number(o.service_rate)))];
  const row = (l, v) => `<div class="r"><span>${l}</span><span>${v}</span></div>`;
  const inner = ui`<div class="c">${slipLogo()}<b style="font-size:16px">${esc(s.cafe_name)}</b><br>${paid ? '' : ui('BILL')}</div><hr>
    <div class="r" style="font-size:16px"><b>🍽 ${esc(t.name)}</b><span>${new Date().toLocaleString(document.documentElement.lang, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></div>
    <div>${tr('Dine in')} · ${orders.map((o) => orderNo(o.number)).join(' · ')}</div><hr>
    ${[...lines.values()].map((l) => `<div class="r"><span>${l.qty} × ${esc(l.name)}</span><span>${money(l.unit * l.qty)}</span></div>${l.opts ? `<div>&nbsp;&nbsp;+ ${esc(l.opts)}</div>` : ''}`).join('')}<hr>
    ${row(tr('Subtotal'), money(sub))}${disc ? row(tr('Discount'), '-' + money(disc)) : ''}${service ? row(rates.length === 1 ? ui`Service (${rates[0]}%)` : tr('Service'), money(service)) : ''}${tax ? row(tr('Tax'), money(tax)) : ''}
    <div class="r" style="font-size:16px"><b>TOTAL</b><b>${money(total)}</b></div>
    ${
      paid
        ? `<hr>${
            paid.method === 'mixed'
              ? orders
                  .flatMap((o) => o.payments || [])
                  .map((p) =>
                    row(
                      tr('Paid (') +
                        esc(p.method === 'other' ? transferLabel() : paymentName(p.method)) +
                        ')',
                      money(p.amount + (p.tip || 0))
                    )
                  )
                  .join('') // ✂ each part
              : row(
                  tr('Paid (') +
                    esc(paid.method === 'other' ? transferLabel() : paymentName(paid.method)) +
                    ')',
                  money(paid.total)
                )
          }`
        : ''
    }
    ${!paid && add('paid_so_far') ? `<hr>${row(tr('Already paid'), '-' + money(add('paid_so_far')))}<div class="r" style="font-size:16px"><b>${esc(tr('LEFT TO PAY'))}</b><b>${money(add('owed'))}</b></div>` : ''}
    ${paid && s.receipt_footer ? `<hr><div class="c">${esc(s.receipt_footer).replace(/\n/g, '<br>')}</div>` : ''}${paid ? CafeSlips.slipPicture(s) : ''}`;
  if (window.kurDesktop) {
    const res = await window.kurDesktop.print([{ title: 'table-' + t.name, html: printDoc(inner, paper) }], {
      printer: s.printer,
      paper,
      direct: s.print_mode !== 'driver',
    });
    if (res.some((r) => !r.ok)) throw new Error(tr('Could not print: ') + res.find((r) => !r.ok).error);
  } else {
    $('#print-area').innerHTML = inner;
    setTimeout(() => window.print(), 100);
  }
}
