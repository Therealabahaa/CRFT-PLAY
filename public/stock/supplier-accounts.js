'use strict';

// The suppliers' accounts (Inventory → Purchases → Suppliers): what came from each one, what was paid and what is still owed. Where a delivery
// asks who it is from, one of these accounts is picked; a name can't be typed there (backend/finance/suppliers.js).
const SupplierAccounts = (() => {
  const t = (en, ar) => loungeUI.t(en, ar);
  const plain = (s) => String(s).trim().toLowerCase();

  /* ---- a new account, or changing one ---- */
  // name: what was searched for before the account was there. done(account) is told when it is saved, done(null) when it is deleted
  function edit(s, { name = '', done = afterChange } = {}) {
    const box = (id, label, input) =>
      `<div class="field"><label for="sa-${id}">${label}</label>${input}</div>`;
    const m = modal({
      title: s ? tr('Edit — ') + s.name : t('New supplier account', 'حساب مورد جديد'),
      body: `${box('name', t('Supplier’s name', 'اسم المورد'), `<input id="sa-name" name="name" maxlength="80" autocomplete="off" value="${esc(s?.name ?? name)}">`)}
      ${box('phone', t('Phone (optional)', 'رقم التليفون (اختياري)'), `<input id="sa-phone" name="phone" type="tel" inputmode="tel" dir="ltr" maxlength="40" autocomplete="off" value="${esc(s?.phone || '')}">`)}
      ${box('note', tr('Note (optional)'), `<textarea id="sa-note" name="note" rows="2" maxlength="300">${esc(s?.note || '')}</textarea>`)}
      ${s?.deliveries ? `<p class="muted" style="margin:0">${t('If you change the name, their old deliveries follow it.', 'لو غيّرت الاسم، توريداته القديمة هتتغير معاه.')}</p>` : ''}`,
      footer: `${
        !s
          ? ''
          : !s.deliveries
            ? `<button type="button" class="btn danger" id="sa-delete">${tr('Delete')}</button>`
            : `<button type="button" class="btn" id="sa-hide">${s.active ? t('Hide account', 'إخفاء الحساب') : t('Show it again', 'رجّعه تاني')}</button>`
      }<span class="grow"></span><button type="button" class="btn" data-close>${tr('Cancel')}</button><button type="button" class="btn primary" id="sa-save">${tr('Save')}</button>`,
    });
    const finish = (saved, text) => {
      m.close();
      toast(text);
      return done(saved);
    };
    const send = (more = {}) =>
      api('/api/suppliers' + (s ? '/' + s.id : ''), s ? 'PUT' : 'POST', {
        name: val(m.el, 'name'),
        phone: val(m.el, 'phone'),
        note: val(m.el, 'note'),
        ...more,
      });
    $('#sa-save', m.el).onclick = safe(async () => {
      if (!val(m.el, 'name').trim()) throw new Error(tr('Write the supplier’s name'));
      const saved = await send();
      return finish(saved, s ? tr('Saved') : t(`${saved.name} added ✔`, `${saved.name} اتضاف ✔`));
    });
    $('#sa-name', m.el).onkeydown = (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      $('#sa-save', m.el).click();
    };
    if ($('#sa-hide', m.el))
      $('#sa-hide', m.el).onclick = safe(async () => {
        const saved = await send({ active: !s.active });
        return finish(
          saved,
          saved.active
            ? t(`${saved.name} is back on the list ✔`, `${saved.name} رجع للقايمة ✔`)
            : t(`${saved.name} is hidden ✔`, `${saved.name} اتخفى ✔`)
        );
      });
    if ($('#sa-delete', m.el))
      $('#sa-delete', m.el).onclick = safe(async () => {
        if (!(await confirmDelete(s.name))) return;
        await api('/api/suppliers/' + s.id, 'DELETE');
        return finish(null, t(`${s.name} deleted`, `${s.name} اتمسح`));
      });
  }

  /* ---- choosing one, by scrolling or by searching ---- */
  const picker = (id) => Picker.html(id, 'supplier');
  // accounts: /api/suppliers. value: the name chosen already. → { get, start }: get() = the name of the account, '' = nobody
  function bind(root, id, accounts, value = '') {
    const box = Picker.bind(root, id, {
      list: accounts,
      value: accounts.find((s) => s.name === value),
      words: (s) => `${s.name} ${s.phone}`,
      side: (s) => (s.owed > 0 ? `${t('You owe', 'عليك')} ${StockPages.cash(s.owed, moneyDigits())}` : ''),
      none: t('No supplier accounts yet', 'لسه مفيش حسابات موردين'),
      missing: t('No account with this name', 'مفيش حساب بالاسم ده'),
      add: {
        label: (typed) =>
          typed
            ? t(`Make an account for “${esc(typed)}”`, `اعمل حساب لـ «${esc(typed)}»`)
            : t('New supplier account', 'حساب مورد جديد'),
        make: (name, done) => edit(null, { name, done: (s) => done({ ...s, deliveries: 0, owed: 0 }) }),
      },
    });
    return { get: () => box.get()?.name || '', start: box.start };
  }

  /* ---- everyone ---- */
  async function listPage(el) {
    const { label, head, empty, tiles, count, day, open } = StockPages,
      { tile } = StockPages;
    const all = await api('/api/suppliers'),
      shown = all.filter((s) => s.active).sort((a, b) => b.owed - a.owed), // who is owed the most first, then by name
      hidden = all.filter((s) => !s.active),
      owed = roundMoney(all.reduce((n, s) => n + s.owed, 0)),
      waiting = all.filter((s) => s.owed > 0).length;
    const row = (s) =>
      `<tr data-account="${s.id}" tabindex="0"><td><b dir="auto">${esc(s.name)}</b>${s.phone ? `<br><small class="muted"><bdi dir="ltr">${esc(s.phone)}</bdi></small>` : ''}</td>
      <td class="right">${moneyN(s.bought)}<br><small class="muted">${count(s.deliveries, 'delivery', 'deliveries', 'توريد')}</small></td><td class="right">${moneyN(s.paid)}</td>
      <td class="right">${s.owed ? `<b style="color:var(--bad)">${moneyN(s.owed)}</b>` : '<span class="muted">—</span>'}</td><td>${s.last ? day(s.last) : `<span class="muted">${t('Nothing yet', 'لسه مفيش')}</span>`}</td></tr>`;
    const table = (list, id) =>
      `<div class="tbl-wrap"><table class="tbl-cards stk-press"><thead><tr><th>${tr('Supplier')}</th><th class="right">${t('You got', 'جالك منه')}</th><th class="right">${t('You paid', 'دفعتله')}</th><th class="right">${t('You owe', 'عليك له')}</th><th>${t('Last delivery', 'آخر توريد')}</th></tr></thead><tbody ${id ? `id="${id}"` : ''}>${list.map(row).join('')}</tbody></table></div>`;
    el.innerHTML = `${
      owed
        ? tiles(
            tile(
              t('You owe suppliers', 'عليك للموردين'),
              moneyN(owed, 0),
              '',
              `${count(waiting, 'supplier', 'suppliers', 'مورد')} · ${t('See the bills', 'شوف الفواتير')}`,
              'dash-warning',
              'bills'
            )
          )
        : ''
    }<div class="card">${head(
      t('Suppliers', 'الموردين'),
      t(
        'An account for each supplier: what you got from them, what you paid and what you still owe. Press one to open it.',
        'حساب لكل مورد: جالك منه إيه، دفعتله كام، وفاضل عليك كام. اضغط على المورد تفتح حسابه.'
      ),
      `<button type="button" class="btn primary" id="sa-new">＋ ${t('New supplier', 'مورد جديد')}</button>${all.length ? csvBtn('sa-csv') : ''}`
    )}${
      shown.length
        ? `${shown.length > 5 ? `<div class="row wrap stk-tools"><input type="search" id="sa-q" placeholder="${t('Search suppliers', 'ابحث عن مورد')}" aria-label="${t('Search suppliers', 'ابحث عن مورد')}"></div>` : ''}${table(shown, 'sa-rows')}`
        : empty(
            `<b>${t('No supplier accounts yet', 'لسه مفيش حسابات موردين')}</b><br>${t('Make one for each supplier, then choose it when you receive a delivery.', 'اعمل حساب لكل مورد، واختاره وانت بتستلم التوريد.')}`
          )
    }</div>${hidden.length ? `<details class="card" id="sa-hidden"><summary><b>${t('Hidden accounts', 'حسابات مخفية')} (${hidden.length})</b></summary>${table(hidden)}</details>` : ''}`;
    label(el);
    $('#sa-new', el).onclick = () => edit(null);
    if ($('#sa-q', el))
      $('#sa-q', el).oninput = (e) => {
        const q = plain(e.target.value),
          hits = shown.filter((s) => plain(s.name).includes(q) || s.phone.includes(q));
        $('#sa-rows', el).innerHTML = hits.length
          ? hits.map(row).join('')
          : `<tr><td colspan="5">${empty(tr('Nothing matches'))}</td></tr>`;
        label(el);
      };
    if (all.length)
      $('#sa-csv', el).onclick = () =>
        downloadCSV(
          'suppliers',
          [
            tr('Supplier'),
            tr('Phone'),
            tr('Deliveries'),
            t('You got', 'جالك منه'),
            t('You paid', 'دفعتله'),
            t('You owe', 'عليك له'),
            t('Last delivery', 'آخر توريد'),
          ],
          all.map((s) => [s.name, s.phone, s.deliveries, s.bought, s.paid, s.owed, s.last || ''])
        );
    el.onclick = (e) => {
      const to = e.target.closest('[data-go]')?.dataset.go,
        id = e.target.closest('[data-account]')?.dataset.account;
      if (to) open(to);
      else if (id) open('suppliers', Number(id));
    };
    el.onkeydown = (e) => {
      if (e.key === 'Enter' && e.target.matches('[data-account]')) e.target.click();
    };
  }

  /* ---- one account ---- */
  async function accountPage(el, id) {
    const { label, head, more, empty, tiles, count, day, open, priceOf, cash } = StockPages,
      { tile } = StockPages;
    let show = 30;
    const load = () => api(`/api/suppliers/${id}?limit=${show}`);
    let d = await load();
    const s = { ...d.supplier, deliveries: d.deliveries },
      arrow = t('← ', '→ ');
    const kind = (e) =>
      e.kind === 'delivery'
        ? `<b>${t('Delivery', 'توريد')} #${e.id}</b><br><small>${DeliveryWindow.items(e.lines)}</small>`
        : `<b>${t('Payment', 'دفعة')}</b> <bdi>${esc(ExpenseUI.source(e.method, e.paid_with))}</bdi>${e.shift_id ? ` · ${t('shift', 'وردية')} #${e.shift_id}` : ''}<br><small class="muted">${e.bills.length > 1 ? t('For deliveries', 'عن توريدات') : t('For delivery', 'عن توريد')} ${e.bills.map((b) => '#' + b).join(t(', ', '، '))}${e.by_name ? ' · ' + esc(e.by_name) : ''}</small>`;
    const rows = () =>
      d.entries
        .map(
          (e) =>
            `<tr ${e.kind === 'delivery' ? `data-delivery="${e.id}" tabindex="0"` : ''}><td class="nowrap">${day(e.date)}</td><td class="wide">${kind(e)}</td><td class="right">${e.kind === 'delivery' ? moneyN(e.amount) : ''}</td><td class="right">${e.kind === 'payment' ? `<span class="good">${moneyN(e.amount)}</span>` : ''}</td><td class="right"><b>${cash(e.balance, moneyDigits())}</b></td></tr>`
        )
        .join('');
    el.innerHTML = `<div><button type="button" class="btn small" id="sa-back">${arrow}${t('All suppliers', 'كل الموردين')}</button></div>
    <div class="card">${head(
      `<span dir="auto" id="sa-title">${esc(s.name)}</span>${s.active ? '' : ` ${pill('', t('Hidden', 'مخفي'))}`}`,
      [
        s.phone &&
          `<a href="tel:${esc(s.phone.replace(/[^\d+]/g, ''))}"><bdi dir="ltr">${esc(s.phone)}</bdi></a>`,
        s.note && `<span dir="auto">${esc(s.note)}</span>`,
      ]
        .filter(Boolean)
        .join('<br>'),
      `${d.bills.length ? `<button type="button" class="btn primary" id="sa-pay">${t('Pay them', 'ادفعله')}</button>` : ''}${s.active ? `<button type="button" class="btn ${d.bills.length ? '' : 'primary'}" id="sa-receive">${tr('Receive delivery')}</button>` : ''}<button type="button" class="btn" id="sa-edit">${tr('Edit')}</button>${d.count ? csvBtn('sa-csv') : ''}`
    )}${tiles(
      tile(
        t('You got from them', 'جالك منه بـ'),
        moneyN(d.bought),
        '',
        count(d.deliveries, 'delivery', 'deliveries', 'توريد')
      ),
      tile(t('You paid them', 'دفعتله'), moneyN(d.paid), '', ''),
      tile(
        t('You owe them', 'فاضل عليك له'),
        moneyN(d.owed),
        '',
        d.bills.length
          ? count(d.bills.length, 'bill not paid', 'bills not paid', 'فاتورة لسه')
          : t('Nothing left to pay', 'مفيش حاجة عليك'),
        d.owed ? 'dash-warning' : ''
      ),
      tile(
        t('Last delivery', 'آخر توريد'),
        d.last ? `<span class="sup-last">${day(d.last)}</span>` : '—',
        '',
        ''
      )
    )}</div>
    <div class="card">${head(t('What you got from them', 'جالك منه إيه'), t('Every item, with how much came in and the last price.', 'كل صنف، جالك منه قد إيه وآخر سعر.'))}${
      d.items.length
        ? `<div class="tbl-wrap"><table class="tbl-cards" id="sa-items"><thead><tr><th>${tr('Item')}</th><th class="right">${tr('Quantity')}</th><th class="right">${t('Times', 'كام مرة')}</th><th class="right">${t('Last price', 'آخر سعر')}</th><th class="right">${tr('Total')}</th><th>${t('Last time', 'آخر مرة')}</th></tr></thead><tbody>${d.items
            .map(
              (g) =>
                `<tr><td><b dir="auto">${esc(g.name)}</b></td><td class="right">${fmtQty(g.qty, g.unit)}</td><td class="right">${g.times}</td><td class="right">${g.price > 0 ? priceOf(g.price, g.unit) : '—'}</td><td class="right"><b>${moneyN(g.cost)}</b></td><td>${day(g.last)}</td></tr>`
            )
            .join('')}</tbody></table></div>`
        : empty(t('Nothing received from them yet.', 'لسه ما استلمتش منه حاجة.'))
    }</div>
    <div class="card">${head(
      t('Deliveries and payments', 'التوريدات والدفعات'),
      t(
        'Everything that happened with them, the last first. Press a delivery to open it. A payment typed wrong is undone in Bills to pay.',
        'كل اللي حصل معاه، الأحدث الأول. اضغط على التوريد تفتحه. الدفعة اللي اتكتبت غلط بتتمسح من «فواتير للدفع».'
      )
    )}<div id="sa-list"></div></div>`;
    const draw = () => {
      $('#sa-list', el).innerHTML = d.entries.length
        ? `<div class="tbl-wrap"><table class="tbl-cards stk-press" id="sa-entries"><thead><tr><th>${t('Date', 'التاريخ')}</th><th>${t('What happened', 'حصل إيه')}</th><th class="right">${t('You got', 'جالك بـ')}</th><th class="right">${t('You paid', 'دفعت')}</th><th class="right">${t('You owed after it', 'بقى عليك')}</th></tr></thead><tbody>${rows()}</tbody></table></div>${more(d.entries.length, d.count)}`
        : empty(t('Nothing yet', 'لسه مفيش'));
      label(el);
    };
    draw();
    $('#sa-back', el).onclick = () => open('suppliers');
    $('#sa-edit', el).onclick = () =>
      edit(s, { done: (saved) => (saved ? afterChange() : open('suppliers')) });
    if ($('#sa-receive', el))
      $('#sa-receive', el).onclick = () => receiveModal({ lines: [], supplier: s.name });
    if ($('#sa-pay', el)) $('#sa-pay', el).onclick = () => paySupplier(s.name, d.bills, afterChange);
    if ($('#sa-csv', el))
      $('#sa-csv', el).onclick = safe(async () => {
        const all = await api(`/api/suppliers/${id}?limit=1000`);
        downloadCSV(
          'supplier-' + s.name,
          [
            tr('Date'),
            t('What happened', 'حصل إيه'),
            t('No.', 'رقم'),
            t('Items', 'الأصناف'),
            t('You got', 'جالك بـ'),
            t('You paid', 'دفعت'),
            t('You owed after it', 'بقى عليك'),
          ],
          all.entries.map((e) =>
            e.kind === 'delivery'
              ? [
                  e.date,
                  t('Delivery', 'توريد'),
                  e.id,
                  e.lines.map((l) => `${l.name} ${fmtQty(l.qty, l.unit)}`).join(t(', ', '، ')),
                  e.amount,
                  '',
                  e.balance,
                ]
              : [e.date, t('Payment', 'دفعة'), e.bills.join(' '), '', '', e.amount, e.balance]
          )
        );
      });
    el.onclick = safe(async (e) => {
      if (e.target.closest('[data-more]')) {
        show += 30;
        d = await load();
        return draw();
      }
      const row = e.target.closest('[data-delivery]');
      if (row) DeliveryWindow.open(row.dataset.delivery);
    });
    el.onkeydown = (e) => {
      if (e.key === 'Enter' && e.target.matches('[data-delivery]')) e.target.click();
    };
  }

  async function page(el) {
    if (!inv.account) return listPage(el);
    try {
      await accountPage(el, inv.account);
    } catch (e) {
      if (e.status !== 404) throw e;
      inv.account = null; // removed meanwhile
      return listPage(el);
    }
  }
  return { page, edit, picker, bind };
})();
TAB_RENDER.suppliers = SupplierAccounts.page;
