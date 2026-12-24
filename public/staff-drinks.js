'use strict';

const staffDrinks = (() => {
  const endpoint = '/api/staff-drinks';
  const allowance = rule => rule.days === 1 ? ui`${rule.qty} per day` : ui`${rule.qty} every ${rule.days} days`;
  const options = rows => rows.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
  const roleLabel = role => role.name ? ui`Everyone in ${role.name}` : tr({
    owner: 'All owners', admin: 'All managers', cashier: 'All cashiers', waiter: 'All attendants',
    staff: 'All employees with the Employee role',
  }[role.key]);
  const targetLabel = (data, rule) => rule.role ? roleLabel(data.roles.find(r => r.key === rule.role))
    : rule.employee ?? tr('All staff');
  const selectPerson = people => ui`<div class="field"><label for="drink-person">Employee</label>
    <select id="drink-person" required><option value="">Choose an employee</option>${options(people)}</select></div>`;

  async function manage() {
    const data = await api(endpoint + '/rules');
    const m = modal({ title: tr('Free drinks'), wide: true, body: ui`
      <div class="row wrap spread"><b>Drink allowances</b><button class="btn primary" id="drink-add">Add allowance</button></div>
      <p class="muted">Each person gets their own allowance. For the same drink, a personal rule takes priority over a role rule, then All staff. Each drink renews after the number of days you set.</p>
      <div class="tbl-wrap"><table><thead><tr><th>Applies to</th><th>Drink</th><th>Drinks per person</th><th></th></tr></thead>
      <tbody>${data.rules.map(r => `<tr><td>${esc(targetLabel(data, r))}</td>
        <td>${esc(r.drink)}${r.available ? '' : ' ' + pill('unpaid', tr('Unavailable'))}</td>
        <td>${allowance(r)}</td><td><div class="row wrap">
          <button class="btn small" data-edit="${r.id}">${tr('Edit')}</button>
          <button class="btn small danger" data-remove="${r.id}">${tr('Remove')}</button>
        </div></td></tr>`).join('')}</tbody></table></div>
      ${data.rules.length ? '' : ui('<p class="muted">Add an allowance to show Free drinks on Quick sale.</p>')}
      ${data.recent.length ? ui`<h3 style="margin-top:20px">Recent free drinks</h3>
        <div class="tbl-wrap"><table><thead><tr><th>Time</th><th>Employee</th><th>Drink</th><th>Quantity</th><th>Recorded by</th></tr></thead>
        <tbody>${data.recent.map(r => `<tr><td>${esc(fmtDT(r.created_at))}</td><td>${esc(r.employee)}</td><td>${esc(r.drink)}</td>
          <td>${r.qty}</td><td>${esc(r.cashier)}</td></tr>`).join('')}</tbody></table></div>` : ''}`,
      footer: ui('<button class="btn" data-close>Close</button>') });
    const refresh = async () => { state.menu = null; m.close(); await manage(); };
    $('#drink-add', m.el).onclick = () => edit(data, refresh);
    for (const button of $$('[data-edit]', m.el)) button.onclick = () => edit(data, refresh, data.rules.find(r => r.id === +button.dataset.edit));
    for (const button of $$('[data-remove]', m.el)) button.onclick = safe(async () => {
      if (!await confirmBox(tr('Remove this drink allowance?'), tr('Remove'))) return;
      await api(endpoint + '/rules/' + button.dataset.remove, 'DELETE');
      await refresh();
    });
  }

  function edit(data, refresh, rule) {
    const m = modal({ title: tr(rule ? 'Edit allowance' : 'Add allowance'), body: ui`
      <form id="drink-rule">
        <div class="field"><label for="rule-user">Applies to</label><select required id="rule-user">
          <option value="">Choose who gets this allowance</option><option value="all">All staff</option>
          <optgroup label="${esc(tr('Roles'))}">${data.roles.map(r => `<option value="role:${r.key}">${esc(roleLabel(r))}</option>`).join('')}</optgroup>
          <optgroup label="${esc(tr('People'))}">${options(data.people)}</optgroup>
        </select></div>
        ${rule ? `<p><b>${esc(rule.drink)}</b></p>` : ui`
          <div class="field"><label for="rule-item">Drink</label><select required id="rule-item">
            <option value="">Choose an item</option>${options(data.items)}</select></div>`}
        <div id="drink-choices"></div>
        <div class="grid2">
          <div class="field"><label for="rule-qty">Drinks per person</label><input type="number" required min="1" id="rule-qty" value="${rule?.qty ?? 1}"></div>
          <div class="field"><label for="rule-days">Period in days</label><input type="number" required min="1" max="3650" id="rule-days" value="${rule?.days ?? 3}"></div>
        </div>
      </form>`, footer: ui('<button class="btn" data-close>Cancel</button><button class="btn primary" form="drink-rule">Save</button>') });
    const form = $('#drink-rule', m.el);
    const recipient = $('#rule-user', form);
    if (rule) recipient.value = rule.role ? 'role:' + rule.role : rule.user_id ?? 'all';
    const itemId = () => rule?.item_id ?? Number($('#rule-item', form).value);
    function select(name, label, values) {
      if (!values.length) return '';
      return `<div class="field"><label for="drink-${name}">${label}</label><select required name="${name}" id="drink-${name}">
        ${values.map(v => `<option ${v === rule?.[name] ? 'selected' : ''} value="${esc(v)}">${esc(v)}</option>`).join('')}</select></div>`;
    }
    function update() {
      const it = data.items.find(i => i.id === itemId());
      $('#drink-choices', form).innerHTML = it ? select('size', tr('Size'), it.sizes) + select('choice', tr('Choice'), it.picks) : '';
      if (rule && !it) {
        $('#drink-choices', form).textContent = tr('Unavailable');
        $('[form=drink-rule]', m.el).disabled = true;
      }
    }
    if (!rule) $('#rule-item', form).onchange = update;
    update();
    form.onsubmit = safe(async event => {
      event.preventDefault();
      const target = recipient.value;
      const role = target.startsWith('role:') ? target.slice(5) : null;
      const user_id = target === 'all' || role ? null : Number(target);
      if (data.rules.some(r => r.id !== rule?.id && r.user_id === user_id && r.role === role && r.item_id === itemId()))
        return toast(tr('Edit the existing allowance for this drink.'), 'err');
      const submit = $('[form=drink-rule]', m.el);
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        await api(endpoint + '/rules', 'POST', { id: rule?.id, user_id, role, item_id: itemId(), size: val(form,'size'),
          choice: val(form,'choice'), qty: Number($('#rule-qty', form).value), days: Number($('#rule-days', form).value) });
        m.close();
        await refresh();
      } finally { submit.disabled = false; }
    });
  }

  async function record() {
    const { people } = await api(endpoint);
    const m = modal({ title: tr('Free drinks'), body: ui`
      ${selectPerson(people)}
      <div id="drink-list" aria-live="polite"></div>
      <div id="drink-count" hidden class="field" style="margin-top:12px">
        <label for="drink-qty">Quantity</label><input type="number" min="1" required id="drink-qty" value="1">
      </div>`, footer: ui('<button class="btn" data-close>Cancel</button><button class="btn primary" id="drink-save" disabled>Record free drinks</button>') });
    const person = $('#drink-person', m.el), list = $('#drink-list', m.el), qty = $('#drink-qty', m.el);
    const submit = $('#drink-save', m.el);
    let selected, attempt;
    person.onchange = safe(async () => {
      const uid = person.value;
      selected = attempt = null;
      submit.disabled = $('#drink-count', m.el).hidden = true;
      list.innerHTML = uid ? tr('Loading…') : '';
      if (!uid) return;
      const { drinks } = await api(endpoint + '?user_id=' + uid);
      if (uid !== person.value) return;
      list.innerHTML = drinks.length ? drinks.map(r => `<label class="check card">
        <input type="radio" name="drink" value="${r.id}" ${r.left ? '' : 'disabled'}>
        <span><b>${esc(r.drink)}</b> · ${allowance(r)}<br>
          ${ui`${esc(person.selectedOptions[0].text)} · ${r.left} of ${r.qty} left`}${r.next ? ' · ' + tr('Next refill') + ' ' + esc(r.next) : ''}
        </span></label>`).join('') : tr('No free drinks set for this employee.');
      list.onchange = e => {
        selected = drinks.find(r => r.id === +e.target.value);
        attempt = null;
        qty.value = 1;
        qty.max = Math.min(99, selected.left);
        submit.disabled = $('#drink-count', m.el).hidden = false;
      };
    });
    qty.oninput = () => { attempt = null; };
    submit.onclick = safe(async () => {
      if (!selected || !qty.reportValidity()) return;
      attempt ||= crypto.randomUUID?.() || Date.now() + '-' + Math.random();
      person.disabled = qty.disabled = true;
      list.inert = true;
      try {
        const r = await api(endpoint, 'POST', { client_ref: attempt, user_id: Number(person.value), rule_id: selected.id, qty: Number(qty.value) });
        m.close();
        receiptModal(r.receipt);
        if (!r.repeated && !state.settings.remote_printer) autoPrint(r.receipt);
      } catch (e) {
        if (e.status === 409) m.close();
        throw e;
      } finally {
        person.disabled = qty.disabled = list.inert = false;
      }
    });
  }
  return { manage, record };
})();
