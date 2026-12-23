'use strict';

// Account list, creation and outstanding order details.
/* crft Play Café — staff & manager tabs ("pay later").
   A drink is rung up in the POS with Pay later → the ingredients come off the stock at once and the drink is added to that person's tab.
   Here the person (or a cashier) settles one or several drinks in a single payment whenever they like. */

async function loadAccounts() {
  state.accounts = await api('/api/accounts');
  state.settings.tabs_owing = state.accounts.some((a) => a.balance > 0);
  return state.accounts;
}

views.tabs = {
  title: tr('Tabs'),
  icon: '🧾',
  roles: ['cashier'],
  hidden: () => !tabsOn() && !state.settings.tabs_owing, // switched off in Settings: here only until everyone has paid
  async render(el) {
    const accts = await loadAccounts(),
      owed = accts.reduce((a, x) => a + x.balance, 0);
    el.innerHTML = ui`<div class="page-head"><div><h2>Tabs</h2><div class="muted">Drinks taken now, paid for later. ${owed > 0 ? ui`<b style="color:var(--maroon)">${money(owed)}</b> still to collect.` : tr('Nothing is owed right now.')}</div></div>
      ${hasPerm('tabs') && tabsOn() ? ui('<div class="row wrap"><button class="btn" id="t-staff">＋ Add all staff</button><button class="btn primary" id="t-add">＋ Tab for someone outside</button></div>') : ''}</div>
      <div class="card tbl-wrap">${
        accts.length
          ? ui`<table><thead><tr><th>Name</th><th class="right">Open drinks</th><th class="right">Owes</th><th></th></tr></thead><tbody>
        ${accts
          .map(
            (
              a
            ) => `<tr data-id="${a.id}" style="cursor:pointer;${a.active ? '' : 'opacity:.55'}"><td><b>${esc(a.name)}</b>${a.active ? '' : ui(' <span class="pill completed">inactive</span>')}</td><td class="right">${a.open_orders || '—'}</td>
          <td class="right"><b style="color:${a.balance > 0 ? 'var(--bad)' : 'var(--muted)'}">${a.balance > 0 ? money(a.balance) : '—'}</b></td><td class="right"><button class="btn small ${a.balance > 0 ? 'gold' : ''}" data-open="${a.id}">${a.balance > 0 ? tr('Settle') : tr('Open')}</button></td></tr>`
          )
          .join('')}</tbody></table>`
          : ui`<div class="empty"><b>No tabs yet.</b><br>${hasPerm('tabs') ? ui('Press <b>＋ Add all staff</b> to give everyone a tab, or <b>＋ New tab</b> for one person.') : tr('Ask the manager to set up the tabs.')}</div>`
      }</div>`;
    $('.card', el).onclick = (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (tr) tabModal(tr.dataset.id);
    };
    if (!tabsOn())
      $('.page-head', el).insertAdjacentHTML(
        'afterend',
        `<div class="existing" style="margin-bottom:12px">${tr('Tabs are switched off, so nothing new can be added. Take the payments that are left here.')}</div>`
      );
    if ($('#t-add')) {
      $('#t-add').onclick = () => accountModal();
      $('#t-staff').onclick = safe(async () => {
        const r = await api('/api/accounts/from-staff', 'POST');
        toast(r.added ? ui`${r.added} tab${r.added > 1 ? 's' : ''} added` : tr('Everyone already has a tab'));
        this.refresh();
      });
    }
  },
  async refresh() {
    if ($('#main .page-head')) return this.render($('#main'));
  },
};

function accountModal(a) {
  const m = modal({
    title: a ? tr('Edit tab') : tr('New tab (anyone — staff or not)'),
    body:
      fieldHTML(tr('Name'), 'name', a?.name || '', 'placeholder="e.g. Sara (barista)"') +
      (a
        ? ui`<label class="check"><input type="checkbox" name="active" ${a.active ? 'checked' : ''}> Active <span class="muted">(untick when they leave — only possible once they owe nothing)</span></label>`
        : ''),
    footer: ui(
      '<button class="btn" data-close>Cancel</button><button class="btn primary" id="save">Save</button>'
    ),
  });
  $('#save', m.el).onclick = safe(async () => {
    const body = { name: val(m.el, 'name') };
    if (a) body.active = checked(m.el, 'active');
    await api(a ? '/api/accounts/' + a.id : '/api/accounts', a ? 'PUT' : 'POST', body);
    m.close();
    toast(tr('Saved'));
    await loadAccounts();
    views.tabs.refresh();
  });
}

// one person's tab: pick the drinks being paid for now, then settle them in one payment
async function tabModal(id) {
  const a = await api('/api/accounts/' + id);
  const total = a.balance ?? a.open.reduce((s, o) => s + o.total, 0); // what is still owed (💰 an amount paid earlier is already taken off)
  const picked = new Set(a.open.map((o) => o.id)); // everything is ticked by default; untick what isn't being paid today
  const m = modal({
    wide: true,
    title: a.name,
    body: `
    <div class="row wrap spread" style="margin-bottom:12px"><div><span style="font-size:30px;font-weight:800;color:${total > 0 ? 'var(--bad)' : 'var(--ok)'}">${total > 0 ? money(total) : tr('Nothing owed')}</span>${total > 0 ? ui` <span class="muted">across ${a.open.length} drink${a.open.length > 1 ? 's' : ''}</span>` : ''}</div>
      <div class="row">${a.open.length ? ui('<button class="btn" id="stmt">🖨 Print statement</button>') : ''}${hasPerm('tabs') ? ui('<button class="btn" id="ed">Edit tab</button>') : ''}</div></div>
    ${
      a.open.length
        ? ui`<h3 style="margin-bottom:4px">Open drinks</h3><p class="muted" style="margin:0 0 6px;font-size:13px">Tick the ones being paid for now.</p>
      <div class="tbl-wrap"><table><thead><tr><th style="width:34px"><input type="checkbox" id="all" checked></th><th>Order</th><th>When</th><th>Drinks</th><th>Rung up by</th><th class="right">Price</th></tr></thead><tbody>
      ${a.open.map((o) => `<tr><td><input type="checkbox" data-o="${o.id}" checked></td><td><b>${orderNo(o.number)}</b></td><td class="nowrap">${fmtDT(o.created_at)}</td><td>${esc(o.summary || '')}</td><td>${esc(o.staff_name || '')}</td><td class="right">${o.owed < o.total ? ui`${money(o.owed)}<br><small class="muted">of ${money(o.total)} · part paid</small>` : money(o.total)}</td></tr>`).join('')}</tbody></table></div>
      <div id="settle" class="existing" style="margin-top:12px"></div>`
        : ui('<div class="empty" style="padding:14px">All settled 👍</div>')
    }
    ${a.amounts?.length ? ui`<h3 style="margin:16px 0 4px">💰 Amounts paid on the tab</h3>${a.amounts.map((p) => `<div class="row spread" style="padding:6px 0;border-bottom:1px solid var(--line)"><span>${esc(fmtDT(p.paid_at))} <small class="muted">${esc(p.cashier_name || '')}</small></span><span><b>${money(p.amount)}</b> <small class="muted">${esc(p.method === 'other' ? transferLabel() : paymentName(p.method))}</small></span></div>`).join('')}` : ''}
    ${a.paid.length ? ui`<h3 style="margin:16px 0 4px">Recently paid</h3>${a.paid.map((o) => `<div class="row spread" style="padding:6px 0;border-bottom:1px solid var(--line)"><span>${esc(o.summary || '')} <small class="muted">${fmtDT(o.paid_at)}</small></span><span><b>${money(o.paid_total)}</b> <small class="muted">${o.payment_method === 'payroll' ? tr('off salary') : esc(o.payment_method === 'other' ? transferLabel() : paymentName(o.payment_method || ''))}</small></span></div>`).join('')}` : ''}`,
    footer:
      ui('<button class="btn" data-close>Close</button>') +
      (a.open.length
        ? ui(
            '<button class="btn" id="amt" title="e.g. 300 now: it pays the oldest drinks first, the rest stays on the tab">💰 Pay an amount</button><button class="btn primary big" id="pay">Settle selected</button>'
          )
        : ''),
  });
  const sum = () => a.open.filter((o) => picked.has(o.id)).reduce((s, o) => s + (o.owed ?? o.total), 0);
  const upd = () => {
    const s = sum();
    $('#settle', m.el).innerHTML =
      ui`Paying now: <b style="font-size:18px">${money(s)}</b> <span class="muted">(${picked.size} of ${a.open.length} drink${a.open.length > 1 ? 's' : ''})</span>`;
    if ($('#pay', m.el)) $('#pay', m.el).disabled = !picked.size;
  };
  if (a.open.length) {
    upd();
    m.el.addEventListener('change', (e) => {
      if (e.target.id === 'all') {
        picked.clear();
        if (e.target.checked) a.open.forEach((o) => picked.add(o.id));
        $$('[data-o]', m.el).forEach((c) => (c.checked = e.target.checked));
      } else if (e.target.dataset.o) {
        const n = +e.target.dataset.o;
        e.target.checked ? picked.add(n) : picked.delete(n);
        $('#all', m.el).checked = picked.size === a.open.length;
      }
      upd();
    });
    if ($('#pay', m.el)) $('#pay', m.el).onclick = () => settleModal(a, [...picked], sum(), m);
    if ($('#amt', m.el)) $('#amt', m.el).onclick = () => settleModal(a, null, total, m);
    $('#stmt', m.el).onclick = () => printTabStatement(a);
  }
  if ($('#ed', m.el))
    $('#ed', m.el).onclick = () => {
      m.close();
      accountModal(a);
    };
}
