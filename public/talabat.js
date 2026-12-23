'use strict';

const scheduleNames = { daily: tr('Daily'), weekly: tr('Weekly'), monthly: tr('Monthly') };
function payoutPeriod(start, schedule) {
  if (!start) return '—';
  const date = new Date(start.slice(0,10) + 'T12:00:00Z');
  const fmt = (d, options) => d.toLocaleDateString(document.documentElement.lang, { timeZone: 'UTC', ...options });
  if (schedule === 'monthly') return fmt(date, { month: 'long', year: 'numeric' });
  if (schedule === 'daily') return fmt(date, { day: 'numeric', month: 'short', year: 'numeric' });
  const end = new Date(date); end.setUTCDate(end.getUTCDate() + 6);
  return fmt(date, { day: 'numeric', month: 'short' }) + ' – ' + fmt(end, { day: 'numeric', month: 'short', year: 'numeric' });
}
const periodKey = r => r.schedule + ':' + r.start;
const talBox = (l, v, sub, color = '') => `<div class="card kpi"><div class="l">${l}</div><div class="v" ${color ? `style="color:${color}"` : ''}>${v}</div>${sub ? `<small class="muted">${sub}</small>` : ''}</div>`;

async function platformModal(platform, saved) {
  const menu = await api('/api/menu?all=1');
  const offer = JSON.parse(platform?.offer_items || '{}') || {};
  const selected = Array.isArray(offer) ? Object.fromEntries(offer.map(id => [id, null])) : offer;
  const m = modal({ title: platform ? tr('Edit delivery platform') : tr('Add delivery platform'), body: ui`
    ${fieldHTML(tr('Platform name'), 'name', platform?.name, 'maxlength="50"')}
    <div class="field"><label for="payout-schedule">Payout schedule for payments collected by the platform</label><select name="schedule" id="payout-schedule">${Object.entries(scheduleNames).map(([key,name]) => `<option value="${key}" ${key === (platform?.payout_schedule || 'monthly') ? 'selected' : ''}>${name}</option>`).join('')}</select><small class="muted">Weekly periods run Monday through Sunday. Changes apply to new orders.</small></div>
    ${fieldHTML(tr('Commission (%)'), 'commission', platform?.commission || 0, 'type="number" min="0" max="100" step="0.01"')}
    <label class="check"><input type="checkbox" name="active" ${!platform || platform.active ? 'checked' : ''}> Available at checkout</label>
    <label class="check"><input type="checkbox" name="offer_on" ${platform?.offer_on && platform.discount ? 'checked' : ''}> Run a menu offer</label>
    <div id="offer-details">
      ${fieldHTML(tr('Usual discount (%)'), 'discount', platform?.discount || 0, 'type="number" min="0" max="100" step="0.01"')}
      <label class="check"><input type="checkbox" name="some" ${Object.keys(selected).length ? 'checked' : ''}> Apply only to selected items</label>
      <div class="offer-pick" id="offer-pick">${menu.items.map(i => ui`<div class="row"><label class="grow"><input type="checkbox" data-item="${i.id}" ${Object.hasOwn(selected, i.id) ? 'checked' : ''}> ${esc(i.name)}</label><input type="number" aria-label="Discount for ${esc(i.name)}" data-rate="${i.id}" min="0" max="100" placeholder="Usual %" value="${esc(selected[i.id] ?? '')}" style="max-width:95px"></div>`).join('')}</div>
    </div>`, footer: ui('<button class="btn" data-close>Cancel</button><button class="btn primary" id="save-platform">Save platform</button>') });
  const draw = () => { $('#offer-details', m.el).hidden = !checked(m.el, 'offer_on'); $('#offer-pick', m.el).hidden = !checked(m.el, 'some'); };
  m.el.onchange = draw; draw();
  $('#save-platform', m.el).onclick = safe(async () => {
    const offer_items = {};
    if (checked(m.el, 'some')) for (const input of $$('[data-item]:checked', m.el)) {
      const value = m.el.querySelector('[data-rate="' + input.dataset.item + '"]').value;
      offer_items[input.dataset.item] = value === '' ? null : Number(value);
    }
    if (checked(m.el, 'offer_on') && checked(m.el, 'some') && !Object.keys(offer_items).length) throw new Error(tr('Select the items for this offer'));
    if (checked(m.el, 'offer_on') && !(Number(val(m.el, 'discount')) > 0)) throw new Error(tr('Enter the usual offer percentage'));
    await api('/api/talabat/platforms' + (platform ? '/' + platform.id : ''), platform ? 'PUT' : 'POST', {
      name: val(m.el, 'name'), active: checked(m.el, 'active'), commission: val(m.el, 'commission'),
      payout_schedule: val(m.el, 'schedule'), offer_on: checked(m.el, 'offer_on'), discount: val(m.el, 'discount'), offer_items
    });
    m.close(); await saved();
  });
}

views.talabat = {
  title: tr('Delivery platforms'), icon: '🛵', roles: [], perm: 'talabat', hidden: () => state.settings.business_type === 'lounge',
  async render(el) {
    const list = platforms();
    if (!list.length) {
      el.innerHTML = ui`<div class="page-head"><h2>Delivery platforms</h2></div><div class="card"><p>Add your first delivery platform to record orders and payouts.</p><button class="btn primary" id="tb-add">Add platform</button></div>`;
      $('#tb-add', el).onclick = safe(() => platformModal(null, async () => { state.settings = (await api('/api/me')).settings; await this.render(el); }));
      return;
    }
    this.platformId = list.find(p => p.id === this.platformId)?.id || list[0]?.id;
    el.innerHTML = ui`<div class="page-head"><div><h2>Delivery platforms</h2><label>Platform <select id="tb-platform">${list.map(p => `<option value="${p.id}" ${p.id === this.platformId ? 'selected' : ''}>${esc(p.name)}${p.active ? '' : tr(' (inactive)')}</option>`).join('')}</select></label></div><button class="btn primary" id="tb-pay" disabled>Record payout</button></div><div id="tb"></div>`;
    $('#tb-platform').onchange = safe(async e => { this.platformId = Number(e.target.value); await this.refresh(); });
    $('#tb-pay').onclick = () => this.payModal();
    await this.refresh();
  },
  async refresh() {
    const box = $('#tb'); if (!box) return;
    const id = this.platformId, pay = $('#tb-pay'); pay.disabled = true; box.onclick = null;
    const d = await api('/api/talabat?platform_id=' + id);
    if (!box.isConnected || id !== this.platformId) return;
    this.data = d; pay.disabled = false;
    const t = d.total, owes = t.balance > 0, owed = t.balance < 0;
    box.innerHTML = ui`<div class="cards" style="margin-bottom:16px">
        ${talBox(owed ? tr('You owe the platform') : tr('Platform owes you'), money(Math.abs(t.balance)), owes ? tr('waiting for the next payment') : owed ? tr('commission on cash orders, taken from the next payment') : tr('✓ nothing outstanding'), owes || owed ? 'var(--bad)' : 'var(--ok)')}
        ${talBox(tr('Collected by platform'), money(t.card_sales), tr('Awaiting payout'))}
        ${talBox(tr('Platform commission'), money(t.commission), tr('on all delivery orders'))}
        ${talBox(tr('Payouts received'), money(t.received), ui`of ${money(t.expected)} due`)}
        ${talBox(tr('Collected by café'), money(t.cash_sales), tr('cash or direct transfer'))}</div>
      <div class="card tbl-wrap" style="margin-bottom:16px"><h3 style="margin-bottom:8px">Payout periods · ${scheduleNames[platforms().find(p => p.id === id).payout_schedule]}</h3>${d.periods.length ? ui`<table><thead><tr><th>Sales period</th><th class="right">Orders</th><th class="right">Collected by platform</th><th class="right">Paid to you (cash / online)</th><th class="right">Commission</th><th class="right">Expected payout</th><th class="right">Received</th><th class="right">Still owed</th><th></th></tr></thead><tbody>
        ${d.periods.map(r => `<tr><td><b>${esc(payoutPeriod(r.start, r.schedule))}</b></td><td class="right">${r.orders}</td><td class="right nowrap">${money(r.card_sales)}</td><td class="right nowrap">${money(r.cash_sales)}</td><td class="right nowrap">−${money(r.commission)}</td><td class="right nowrap"><b>${money(r.expected)}</b></td><td class="right nowrap">${money(r.received)}</td>
          <td class="right nowrap" style="color:${r.owed === 0 ? 'var(--ok)' : 'var(--bad)'}"><b>${r.owed === 0 ? tr('✓ paid') : money(r.owed)}</b></td><td class="right">${r.owed > 0 ? ui`<button class="btn small" data-m="${periodKey(r)}">Record payment</button>` : ''}</td></tr>`).join('')}
        <tr><td><b>Total</b></td><td class="right">${t.orders}</td><td class="right nowrap">${money(t.card_sales)}</td><td class="right nowrap">${money(t.cash_sales)}</td><td class="right nowrap">−${money(t.commission)}</td><td class="right nowrap"><b>${money(t.expected)}</b></td><td class="right nowrap">${money(t.received)}</td><td class="right nowrap"><b>${money(t.balance)}</b></td><td></td></tr></tbody></table>
        <p class="muted" style="font-size:13px;margin:10px 0 0">“Expected payout” = money the platform collected minus its commission on all delivery orders for the period.</p>` : ui('<div class="empty">No delivery orders yet. Record one from the POS (Delivery).</div>')}</div>
      <div class="card tbl-wrap"><h3 style="margin-bottom:8px">Payments received</h3>${d.payouts.length ? ui`<table><thead><tr><th>Date</th><th>For</th><th class="right">Amount</th><th>Received as</th><th>Note</th><th>Recorded by</th><th></th></tr></thead><tbody>
        ${d.payouts.map(p => ui`<tr><td class="nowrap">${esc(p.date)}</td><td>${(p.period_start || p.for_month || p.date) ? esc(payoutPeriod(p.period_start || (p.for_month ? p.for_month + '-01' : p.date), p.payout_schedule)) : '<span class="muted">—</span>'}</td><td class="right nowrap"><b>${money(p.amount)}</b></td><td class="nowrap">${p.method === 'cash' ? tr('💵 Cash') : tr('🏦 Bank / online')}</td><td>${esc(p.note || '')}</td><td class="muted">${esc(p.staff || '')}</td><td class="right"><button class="btn small danger" data-d="${p.id}" title="Remove a payment recorded by mistake">×</button></td></tr>`).join('')}</tbody></table>` : ui('<div class="empty">No payments recorded yet. Use <b>Record payout</b> when a payment arrives.</div>')}</div>`;
    box.onclick = safe(async e => {
      const rec = e.target.closest('[data-m]'); if (rec) return this.payModal(rec.dataset.m);
      const del = e.target.closest('[data-d]');
      if (del && await confirmDelete(tr('this payment'))) { await api('/api/talabat/payouts/' + del.dataset.d, 'DELETE'); toast(tr('Payment removed')); this.refresh(); }
    });
  },
  payModal(month) {
    const ref = crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random();
    const platformId = this.platformId, name = platforms().find(p => p.id === platformId).name;
    const d = this.data || { periods: [] };
    const pending = [...d.periods].filter(r => r.owed > 0).sort((a, b) => a.start.localeCompare(b.start)), target = d.periods.find(r => periodKey(r) === month) || pending[0] || d.periods[0];
    const m = modal({ title: tr('Payout from ') + name, body: ui`<p class="muted" style="margin-top:0">Record the money ${esc(name)} paid you, whether it came into your bank, your wallet or as cash. This reduces its outstanding balance.</p>
      <div class="field"><label>Which sales period is it for?</label><select name="for">${d.periods.length ? d.periods.map(r => `<option value="${periodKey(r)}" ${target && periodKey(r) === periodKey(target) ? 'selected' : ''}>${esc(payoutPeriod(r.start, r.schedule))} — ${r.owed > 0 ? tr('still owed ') + money(r.owed) : r.owed < 0 ? tr('overpaid ') + money(-r.owed) : tr('paid')}</option>`).join('') : `<option value="">—</option>`}</select></div>
      <div class="grid2"><div class="field"><label>Amount received (${currency()})</label><input name="amount" type="number" step="${moneyStep()}" min="0" inputmode="decimal" value="${target && target.owed > 0 ? target.owed : ''}"></div>
        <div class="field"><label>Date received</label><input name="date" type="date" value="${today()}"></div></div>
      <div class="field"><label>How did you receive it?</label><div class="chips" id="tp-how"><div class="chip on" data-h="online">🏦 Bank transfer / online</div><div class="chip" data-h="cash">💵 Cash</div></div></div>
      <div class="field"><label>Note (optional)</label><input name="note" maxlength="200" placeholder="e.g. statement no."></div>`,
      footer: ui('<button class="btn" data-close>Cancel</button><button class="btn primary" id="tp-save">Save payment</button>') });
    let how = 'online';
    $('#tp-how', m.el).onclick = e => { const c = e.target.closest('.chip'); if (!c) return; how = c.dataset.h; $$('#tp-how .chip', m.el).forEach(x => x.classList.toggle('on', x === c)); };
    const sel = m.el.querySelector('[name=for]');
    sel.onchange = () => { const r = d.periods.find(x => periodKey(x) === sel.value); m.el.querySelector('[name=amount]').value = r && r.owed > 0 ? r.owed : ''; };
    m.el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') $('#tp-save', m.el).click(); });
    $('#tp-save', m.el).onclick = safe(async () => {
      const amount = Number(val(m.el, 'amount')); if (!(amount > 0)) throw new Error(tr('Enter the payout amount'));
      const r = await api('/api/talabat/payouts', 'POST', { client_ref: ref, platform_id: platformId, amount, method: how, date: val(m.el, 'date'), ...(sel.value ? { payout_schedule: sel.value.split(':')[0], period_start: sel.value.split(':')[1] } : {}), note: val(m.el, 'note') });
      m.close(); toast(tr('Payout saved · balance ') + money(r.balance)); this.refresh();
    });
  }
};
