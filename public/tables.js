'use strict';

// Table overview, open checks and adding another round.
/* crft Play — 🍽 table service (switched on in Settings → Sales → Tables).
   In the POS an order is sent to a table: it goes to the barista at once (ticket, stock, Orders board) and is not paid yet. Each round the
   table orders is its own order. Here every table shows whether it is free or has a bill; open one to print the bill, take the payment
   (all of it, or only the orders ticked — e.g. two friends paying separately), add another order, or move the guests to another table. */

const tableAge = (since) => {
  const m = Math.max(0, Math.round((Date.now() - utc(since)) / 60000));
  return m < 60 ? m + ' ' + tr('min') : Math.floor(m / 60) + tr('h') + ' ' + String(m % 60).padStart(2, '0');
};

views.tables = {
  title: tr('Tables'),
  icon: '🍽',
  roles: ['cashier', 'waiter'],
  hidden: () => !tablesOn(),
  async render(el) {
    el.innerHTML = ui`<div class="page-head"><div><h2>🍽 Tables</h2><div class="muted" id="tb-sum"></div></div>
      ${hasPerm('settings') ? ui('<button class="btn" id="tb-manage">⚙️ Set up tables</button>') : ''}</div><div id="tb-grid"><div class="empty">Loading…</div></div>`;
    if ($('#tb-manage', el)) $('#tb-manage', el).onclick = () => tablesSetupModal();
    $('#tb-grid', el).onclick = (e) => {
      const c = e.target.closest('[data-table]');
      if (c) tableModal(Number(c.dataset.table));
    };
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if ($('#tb-grid')) this.draw();
    }, 60000); // the "seated for" times
    await this.refresh();
  },
  stop() {
    clearInterval(this.timer);
  },
  async refresh(type) {
    if (!$('#tb-grid') || (type && !['orders', 'tables', 'settings'].includes(type))) return;
    if (!tablesOn()) return go('pos');
    await loadTables();
    this.draw();
  },
  draw() {
    const box = $('#tb-grid');
    if (!box) return;
    const list = state.tables || [],
      busy = list.filter((t) => t.open_orders);
    $('#tb-sum').innerHTML = list.length
      ? ui`${busy.length} of ${list.length} tables have a bill${busy.length ? ui` · ${money(busy.reduce((a, t) => a + t.total, 0))} still to collect` : ''}`
      : '';
    box.innerHTML = list.length
      ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px">${list
          .map(
            (t) => `
      <button class="card table-card" data-table="${t.id}" data-status="${t.open_orders ? 'occupied' : 'free'}">
        <div style="font-size:20px;font-weight:800">${esc(t.name)}</div>
        <div class="table-card-status">${tr(t.open_orders ? 'Occupied' : 'Free')}</div>
        ${
          t.open_orders
            ? `<div style="font-size:18px;font-weight:700;color:var(--maroon);margin-top:6px">${money(t.total)}</div>
          <small class="muted">${ui`${t.open_orders} order${t.open_orders > 1 ? 's' : ''}`} · ${tableAge(t.since)}${t.guests ? ' · 👥 ' + t.guests : ''}</small>${t.held ? `<div><span class="pill unpaid" style="margin-top:4px">${esc(tr('⏸ On hold'))}${t.held > 1 ? ' × ' + t.held : ''}</span></div>` : ''}`
            : `<small class="muted">${t.seats} ${tr('seats')}</small>`
        }</button>`
          )
          .join('')}</div>`
      : ui`<div class="card empty"><b>No tables yet.</b><br>${hasPerm('settings') ? ui('Press <b>⚙️ Set up tables</b> to add them.') : tr('Ask the manager to set up the tables.')}</div>`;
  },
};

// one table: its open orders, the bill, and what can be done with it
// a waiter changes their own order only until the barista starts making it (☕ Start on the 🔔 Orders board); after that the cashier does
const mineToChange = (o) => isWaiter() && o.user_id === state.user?.id && o.prep === 'held'; // once sent to the barista, only the cashier changes it
async function tableModal(id, notice = '') {
  const t = await api('/api/tables/' + id);
  const draft = draftCount(t.id);
  const cashier = can(['cashier']); // a waiter's tablet sees the bill and adds orders; the cashier prints it, moves it and takes the payment
  const picked = new Set(t.orders.map((o) => o.id)); // everything is ticked: untick what is paid separately
  const m = modal({
    wide: true,
    title: loungeUI.icon(t.room?.kind) + ' ' + t.name,
    returnTo: () => $(`[data-table="${t.id}"]`),
    body: `
    ${loungeUI.panel(t)}
    ${notice ? `<div class="existing" role="alert" style="border:2px solid var(--maroon);margin:0 0 12px">⚠ ${esc(notice)}</div>` : ''}
    <div class="row wrap spread" style="margin-bottom:12px"><div><span style="font-size:30px;font-weight:800;color:${t.orders.length ? 'var(--bad)' : 'var(--ok)'}">${t.orders.length ? money(t.total) : tr('Free')}</span>${t.orders.length ? ` <span class="muted">${ui`${t.orders.length} order${t.orders.length > 1 ? 's' : ''}`} · ${tableAge(t.orders[0].created_at)}${t.guests ? ' · 👥 ' + t.guests + (t.total ? ' · ' + ui`${money(t.total / t.guests)} each` : '') : ''}</span>` : ''}</div>
      <div class="row wrap">${t.orders.length && cashier ? ui('<button class="btn" id="tm-bill">🖨 Print bill</button>') : ''}${t.orders.length && able('move_tables') ? ui('<button class="btn" id="tm-move">↔ Move table</button>') : ''}${draft ? ui`<button class="btn" id="tm-add">📝 Continue the unsent order (${draft})</button>` : ui('<button class="btn" id="tm-add">＋ Add order</button>')}</div></div>
    ${
      t.orders.length
        ? ui`${cashier ? ui('<p class="muted" style="margin:0 0 6px;font-size:13px">Tick the orders being paid now (untick to pay some separately).</p>') : ''}
      <div class="tbl-wrap"><table><thead><tr>${cashier ? `<th style="width:34px"><input type="checkbox" id="tm-all" checked aria-label="${esc(tr('Pay all orders of this table'))}"></th>` : ''}<th>Order</th><th>Time</th><th>Taken by</th><th>Items</th><th class="right">Price</th></tr></thead><tbody>
      ${t.orders
        .map(
          (
            o
          ) => `<tr>${cashier ? `<td><input type="checkbox" data-o="${o.id}" checked aria-label="${esc(ui`Pay order ${orderNo(o.number)} (${money(o.total)})`)}"></td><td><a href="#" data-open="${o.id}"><b>${orderNo(o.number)}</b></a></td>` : `<td><b>${orderNo(o.number)}</b></td>`}<td class="nowrap">${fmtTime(o.created_at)}</td><td class="nowrap">${esc(o.staff_name || '—')}${o.captain_name ? '<br>' + cafeUI.captain() + ' · ' + esc(o.captain_name) : ''}</td>
        <td>${prepPill(o)} ${esc(o.items.map((i) => `${i.qty}× ${i.name}`).join(', '))}${o.note ? `<br><small>📝 ${esc(o.note)}</small>` : ''}${mineToChange(o) ? ui`<br><button class="btn small" data-change="${o.id}" style="margin-top:4px">✏️ Change</button>` : ''}${o.prep === 'held' ? ui`<br><button class="btn small primary" data-fire="${o.id}" style="margin-top:4px" title="Send this course to the barista now">🔥 Send now</button>` : ''}${cashier && !o.promo_saving && !o.paid_so_far && o.items.reduce((a, i) => a + i.qty, 0) > 1 ? ui`<br><button class="btn small" data-split="${o.id}" style="margin-top:4px" title="Put some of its items on a separate bill">✂ Split</button>` : ''}</td><td class="right nowrap">${money(o.total)}${o.paid_so_far ? ui`<br><small class="muted">paid ${money(o.paid_so_far)} · left ${money(o.owed)}</small>` : ''}</td></tr>`
        )
        .join('')}</tbody></table></div>
      ${cashier ? '<div id="tm-paying" class="existing" style="margin-top:12px"></div>' : ui('<p class="muted" style="margin:10px 0 0;font-size:13px">The cashier prints the bill and takes the payment. You can change your own order until the barista starts making it.</p>')}`
        : ui(
            '<div class="empty" style="padding:14px">No open orders. Press <b>＋ Add order</b> to start one for this table.</div>'
          )
    }`,
    footer:
      ui('<button class="btn" data-close>Close</button>') +
      (t.orders.length && cashier ? ui('<button class="btn primary big" id="tm-pay">💳 Pay</button>') : ''),
  });
  const chosen = () => t.orders.filter((o) => picked.has(o.id)),
    sum = () => roundMoney(chosen().reduce((a, o) => a + (o.owed ?? o.total), 0));
  const upd = () => {
    if (!$('#tm-paying', m.el)) return;
    $('#tm-paying', m.el).innerHTML =
      ui`Paying now: <b style="font-size:18px">${money(sum())}</b> <span class="muted">(${picked.size} of ${t.orders.length})</span>`;
    if ($('#tm-pay', m.el)) {
      $('#tm-pay', m.el).disabled = !picked.size;
      $('#tm-pay', m.el).textContent = (t.room?.session ? loungeUI.payDrinks() : tr('💳 Pay')) + ' ' + money(sum());
    }
  };
  upd();
  m.el.addEventListener('change', (e) => {
    if (e.target.id === 'tm-all') {
      picked.clear();
      if (e.target.checked) t.orders.forEach((o) => picked.add(o.id));
      $$('[data-o]', m.el).forEach((c) => (c.checked = e.target.checked));
    } else if (e.target.dataset.o) {
      const n = +e.target.dataset.o;
      e.target.checked ? picked.add(n) : picked.delete(n);
      if ($('#tm-all', m.el)) $('#tm-all', m.el).checked = picked.size === t.orders.length;
    }
    upd();
  });
  m.el.addEventListener('click', (e) => {
    const a = e.target.closest('[data-open]');
    if (a) {
      e.preventDefault();
      m.close();
      orderModal(a.dataset.open);
    }
    const c = e.target.closest('[data-change]');
    if (c) {
      m.close();
      editOrder(t.orders.find((o) => o.id === +c.dataset.change));
    }
    const f = e.target.closest('[data-fire]');
    if (f) {
      f.disabled = true;
      safe(async () => {
        await fireOrder(t.orders.find((o) => o.id === +f.dataset.fire));
        m.close();
        tableModal(t.id);
        views.tables.refresh?.();
      })().finally(() => {
        f.disabled = false;
      });
    }
    const sp = e.target.closest('[data-split]');
    if (sp) {
      m.close();
      splitOrderModal(
        t,
        t.orders.find((o) => o.id === +sp.dataset.split)
      );
    }
  });
  loungeUI.bind(t, m);
  $('#tm-add', m.el).onclick = () => {
    m.close();
    tableAddOrder(t);
  };
  if ($('#tm-bill', m.el)) $('#tm-bill', m.el).onclick = safe(() => printTableBill(t, chosen()));
  if ($('#tm-move', m.el)) $('#tm-move', m.el).onclick = () => tableMoveModal(t, m);
  if ($('#tm-pay', m.el)) $('#tm-pay', m.el).onclick = safe(() => tablePayModal(t, chosen(), sum(), m));
}

// back to the POS with this table chosen. An unsent order rung up for ANOTHER table is put aside for that table (never sent here by mistake);
// a pay-now order on the screen is moved here only if the cashier says so
async function tableAddOrder(t) {
  if (pos.edit || pos.phone || cafeUI.direct() || pos.channel === 'talabat') {
    if (
      !(await confirmBox(
        tr('The POS is busy with another order. Empty it and start an order for this table?'),
        tr('Start')
      ))
    )
      return;
    posReset();
    pos.channel = 'store';
  }
  if (pos.table !== t.id) {
    if (pos.cart.length && !pos.table) {
      const n = pos.cart.reduce((a, l) => a + l.qty, 0);
      const move = await new Promise((res) => {
        let v = null;
        const m = modal({
          title: ui`Order on the screen — ${esc(t.name)}`,
          onClose: () => res(v),
          body: ui`<p style="margin:0">The POS has an order that has not been sent or paid (${n} item${n > 1 ? 's' : ''}, no table).</p>`,
          footer: ui`<button class="btn" data-close>Cancel</button><button class="btn" id="dr-keep">Keep it aside, start ${esc(t.name)} empty</button><button class="btn primary" id="dr-move">Move it to ${esc(t.name)}</button>`,
        });
        $('#dr-keep', m.el).onclick = () => {
          v = 'keep';
          m.close();
        };
        $('#dr-move', m.el).onclick = () => {
          v = 'move';
          m.close();
        };
      });
      if (!move) return;
      if (move === 'keep') {
        stashDraft();
        loadDraft(t.id);
      }
      pos.table = t.id;
      pos.attempt = move === 'move' ? '' : pos.attempt;
      return go('pos');
    }
    const from = (state.tables || []).find((x) => x.id === pos.table);
    stashDraft(); // the other table's unsent order waits for that table
    if (pos.cart.length && from) toast(ui`${from.name}’s unsent order is kept for ${from.name}`);
    pos.table = t.id;
    loadDraft(t.id);
  }
  go('pos');
}
