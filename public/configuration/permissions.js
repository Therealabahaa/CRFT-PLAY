'use strict';

// Roles, abilities and staff tab pricing.
/* 👑 Who can do what: one table, every ability × every role — Manager, Cashier, Waiter and the roles the owner made (a name of their own, working
   like a manager, a cashier or a waiter). The owner can always do everything, and ticks everything for everyone else. Each lounge starts with how
   crft always worked. Only a waiter's drawer abilities can't be ticked: a waiter's tablet has no cash drawer. Also the managers' tab discount. */
const PERM_ROLES = [
  ['admin', 'Manager'],
  ['cashier', 'Cashier'],
  ['waiter', 'Attendant'],
];
const ROLE_BASE_NAME = { admin: 'Manager', cashier: 'Cashier', waiter: 'Attendant' };
function tabPriceCard(card, rules) {
  const groups = [
    ['owner', tr('Owner')],
    ['manager', tr('Managers')],
    ['employee', tr('Employees, cashiers and attendants')],
  ];
  const choices = [
    ['cost', tr('Cost only')],
    ['full', tr('Full price')],
    ['discount', tr('Percentage discount')],
  ];
  card.innerHTML = `<h3>${tr('Staff tab prices')}</h3>
    <p class="muted">${tr('Choose what each group pays for items on their own tab.')}</p>
    ${groups
      .map(
        ([key, name]) => `<div class="row wrap" style="padding:12px 0;border-top:1px solid var(--line)">
      <label style="flex:1 1 160px" for="price-${key}"><b>${name}</b></label>
      <select style="width:185px" id="price-${key}">${choices.map(([mode, text]) => `<option value="${mode}" ${mode === rules[key].mode ? 'selected' : ''}>${text}</option>`).join('')}</select>
      <div style="flex:0 0 170px"><label id="pct-${key}">${tr('Discount (%)')} <input type="number" inputmode="decimal" min="0" max="100" step="0.01" required style="width:85px" value="${rules[key].pct}"></label></div>
      <span style="min-width:110px" class="muted" id="example-${key}"></span>
    </div>`
      )
      .join('')}
    <p class="muted">${tr('Example item')} · ${tr('Full price')} ${money(100)} · ${tr('Cost')} ${money(40)}</p>
    <p class="muted">${tr('Cost uses recorded stock costs. Items without a recorded cost count as zero.')}</p>
    <p class="muted">${tr('Changes update open tabs and automatic deductions in unpaid months. Partly paid tabs and paid salaries stay unchanged.')}</p>
    <button class="btn primary" id="save-tab-prices">${tr('Save tab prices')}</button>`;
  function read() {
    const prices = {};
    for (const [key] of groups) {
      const mode = $('#price-' + key, card).value,
        label = $('#pct-' + key, card),
        input = $('input', label);
      input.disabled = mode !== 'discount';
      label.classList.toggle('hidden', input.disabled);
      const pct = input.disabled ? 0 : Number(input.value);
      prices[key] = { mode, pct };
      $('#example-' + key, card).textContent = input.validity.valid
        ? tr('Pays') + ' ' + money(mode === 'cost' ? 40 : 100 - pct)
        : '—';
    }
    return prices;
  }
  card.oninput = card.onchange = read;
  read();
  $('#save-tab-prices', card).onclick = safe(async () => {
    const prices = read();
    if (!$$('input', card).every((i) => i.reportValidity())) return;
    await api('/api/permissions/tab-prices', 'PUT', prices);
    toast(tr('Saved ✔'));
  });
}
async function ownerCard(card, p) {
  p = p || (await api('/api/permissions'));
  const prices = $('#tab-prices');
  if (prices && !prices.children.length) tabPriceCard(prices, p.tab_prices);
  const cols = [...PERM_ROLES.map(([k, l]) => [k, tr(l)]), ...p.custom.map((c) => [c.key, c.name])];
  const cell = (role, key) =>
    key in (p.roles[role] || {})
      ? `<td class="c"><input type="checkbox" data-role="${role}" data-k="${key}" aria-label="${esc(cols.find((r) => r[0] === role)[1])}" ${p.roles[role][key] ? 'checked' : ''}></td>`
      : `<td class="c muted" style="font-size:11px" title="${esc(tr('An attendant’s tablet has no cash drawer — make a role that works like a cashier for this'))}">${esc(tr('no drawer'))}</td>`;
  const row = (key, label) =>
    `<tr><td>${esc(tr(label))}</td>${cols.map(([r]) => cell(r, key)).join('')}</tr>`;
  const head = (title) =>
    `<tr><th style="text-align:start">${esc(tr(title))}</th>${cols.map(([, l]) => `<th class="c">${esc(l)}</th>`).join('')}</tr>`;
  card.innerHTML = ui`<h3 style="margin-bottom:6px">👑 Owner — roles and who can do what</h3>
    <p class="muted" style="font-size:13px;margin:0 0 10px">You (the owner) can always do everything. Tick what each role may do — what is not ticked disappears from their screens and crft Play refuses it.</p>
    <div class="existing" style="margin-bottom:12px"><b>Your roles</b>
      ${
        p.custom.length
          ? p.custom
              .map(
                (
                  c
                ) => ui`<div class="row" style="justify-content:space-between;align-items:center;gap:8px;padding:5px 0;border-bottom:1px solid var(--line)"><div><b>${esc(c.name)}</b> <small class="muted">· works like ${esc(tr(ROLE_BASE_NAME[c.base]))} · ${c.people} ${c.people === 1 ? tr('person') : tr('people')}</small></div>
          <div class="row" style="gap:6px"><button class="btn small" data-rn="${c.id}">✏️ Rename</button><button class="btn small danger" data-rd="${c.id}">Delete</button></div></div>`
              )
              .join('')
          : ui(
              '<div class="muted" style="font-size:13px;margin:4px 0">None yet — Manager, Cashier and Attendant are ready to use. Add your own, e.g. “Supervisor” or “Head attendant”.</div>'
            )
      }
      <div class="row wrap" style="gap:8px;margin-top:8px;align-items:center"><input id="rl-name" maxlength="30" placeholder="New role name" style="flex:1;min-width:140px;width:auto">
        <select id="rl-base" style="width:auto"><option value="cashier">${esc(tr('works like a Cashier'))}</option><option value="admin">${esc(tr('works like a Manager'))}</option><option value="waiter">${esc(tr('works like an Attendant'))}</option></select>
        <button class="btn primary small" id="rl-add">➕ Add role</button></div>
      <small class="muted" style="display:block;margin-top:6px">“Works like” decides the screens: a manager manages, a cashier works the till, an attendant sends orders from a tablet. Then tick exactly what it may do below, and give it to people in Staff.</small></div>
    <div class="tbl-wrap"><table class="perm-tbl"><thead>${head(tr('Everyday'))}</thead><tbody>${p.abilities.map((a) => row(a.key, a.label)).join('')}</tbody>
      <thead>${head(tr('Manager areas'))}</thead><tbody>${p.list.map((a) => row(a.key, a.label)).join('')}</tbody></table></div>
    <p class="muted" style="font-size:12px;margin:6px 0 0">⚠ Payroll, Staff and Settings are powerful: someone who can change them can change their own pay or what they may do. Give them only to people you trust.</p>
    <button class="btn primary" id="own-save">Save</button>`;
  const ticks = () => {
    const roles = {};
    for (const c of $$('[data-role]', card)) (roles[c.dataset.role] ||= {})[c.dataset.k] = c.checked;
    return roles;
  };
  $('#own-save', card).onclick = safe(async () => {
    await api('/api/permissions', 'PUT', { roles: ticks() });
    toast(tr('Saved ✔ — staff see the change the next time they sign in or reload'));
    ownerCard(card);
  });
  $('#rl-add', card).onclick = safe(async () => {
    const name = $('#rl-name', card).value.trim();
    if (!name) {
      $('#rl-name', card).focus();
      throw new Error(tr('Give the role a name'));
    }
    await api('/api/permissions', 'PUT', { roles: ticks() }); // ticks changed but not saved yet are kept
    const r = await api('/api/roles', 'POST', { name, base: $('#rl-base', card).value });
    toast(
      ui`Role “${name}” added — tick what it may do, press Save, then give it to people in Staff`,
      '',
      7000
    );
    ownerCard(card, r);
  });
  $('#rl-name', card).onkeydown = (e) => {
    if (e.key === 'Enter') $('#rl-add', card).click();
  };
  card.onclick = safe(async (e) => {
    const rn = e.target.closest('[data-rn]'),
      rd = e.target.closest('[data-rd]');
    if (rn) {
      const c = p.custom.find((x) => x.id === Number(rn.dataset.rn));
      const m = modal({
        title: tr('Rename role'),
        body: ui`<div class="field"><label>Role name</label><input id="rr-name" maxlength="30" value="${esc(c.name)}"></div>`,
        footer: ui(
          '<button class="btn" data-close>Cancel</button><button class="btn primary" id="rr-ok">Save</button>'
        ),
      });
      $('#rr-ok', m.el).onclick = safe(async () => {
        const r = await api('/api/roles/' + c.id, 'PUT', { name: $('#rr-name', m.el).value });
        m.close();
        toast(tr('Saved'));
        ownerCard(card, r);
      });
    }
    if (rd) {
      const c = p.custom.find((x) => x.id === Number(rd.dataset.rd));
      if (
        !(await confirmBox(
          c.people
            ? ui`Delete the role “${c.name}”? Its ${c.people} people go back to the role ${tr(ROLE_BASE_NAME[c.base])}.`
            : ui`Delete the role “${c.name}”?`,
          tr('Delete')
        ))
      )
        return;
      ownerCard(card, await api('/api/roles/' + c.id, 'DELETE'));
      toast(tr('Role deleted'));
    }
  });
}
