'use strict';

// Keep the contact in this checkout only. The server links it when the order is committed.
const customerInfo = (() => {
  // The counter and delivery forms both search the lounge's saved profiles.
  // room: starting or booking a room, where the customer is always looked up (their visits come with them).
  function suggest({ phone, name, list, declined = { checked: false }, onPick, autoFill = false, room = false }) {
    if (!room && (isWaiter() || state.settings.ask_customer_info !== '1')) return;
    let timer,
      sequence = 0,
      active = -1,
      matches = [];
    function close() {
      clearTimeout(timer);
      sequence++;
      matches = [];
      active = -1;
      list.hidden = true;
      list.replaceChildren();
      for (const input of [phone, name]) {
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
      }
    }
    function pick(customer) {
      close();
      if (declined.checked) return;
      phone.value = customer.phone;
      name.value = customer.name;
      onPick(customer);
    }
    function search(input) {
      close();
      const query = input.value.trim();
      if (!query || declined.checked || input.readOnly) return;
      const turn = sequence;
      timer = setTimeout(async () => {
        if (!list.isConnected || turn !== sequence) return;
        try {
          const body = room ? { query, room } : { query };
          if (autoFill && input === phone) body.phone = query;
          const found = await api('/api/pos/customer-match', 'POST', body);
          if (turn !== sequence || !list.isConnected || declined.checked || query !== input.value.trim())
            return;
          if (found.name) return pick({ ...found, phone: query });
          if (!found.matches?.length || document.activeElement !== input) return;
          matches = found.matches;
          list.innerHTML = matches
            .map(
              (c, i) => `<div id="${list.id}-${i}" role="option" aria-selected="false">
            <bdi dir="ltr">${esc(c.phone)}</bdi><bdi>${esc(c.name)}</bdi>
            ${room ? `<small>${loungeUI.visits(c)}</small>` : c.purchases > 1 ? `<small>${tr('Paid orders')} · ${c.purchases}</small>` : ''}
          </div>`
            )
            .join('');
          list.hidden = false;
          input.setAttribute('aria-expanded', 'true');
        } catch {
          // Manual entry and server-side order matching still work without a preview.
        }
      }, 180);
    }
    list.onmousedown = (e) => e.preventDefault();
    list.onclick = (e) => {
      const row = e.target.closest('[role=option]');
      if (row) pick(matches[Array.from(list.children).indexOf(row)]);
    };
    for (const input of [phone, name]) {
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-controls', list.id);
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-expanded', 'false');
      input.addEventListener('input', () => search(input));
      input.addEventListener('blur', () => {
        // Let a click on the decline checkbox or Continue land before resizing the modal.
        if (!list.hidden)
          setTimeout(() => {
            if (![phone, name].includes(document.activeElement)) close();
          }, 150);
      });
      input.addEventListener('focus', () => {
        if (!list.hidden) close();
      });
      input.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        if (list.hidden) {
          if (e.key === 'ArrowDown' && input.value.trim()) {
            e.preventDefault();
            search(input);
          }
          return;
        }
        if (e.key === 'Escape') close();
        else if (e.key === 'Enter' && active >= 0) pick(matches[active]);
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          active = e.key === 'ArrowDown' ? Math.min(matches.length - 1, active + 1) : Math.max(0, active - 1);
          const option = list.children[active];
          for (const row of list.children) row.setAttribute('aria-selected', String(row === option));
          input.setAttribute('aria-activedescendant', option.id);
          option.scrollIntoView({ block: 'nearest' });
        } else return;
        e.preventDefault();
        e.stopPropagation();
      });
    }
    declined.addEventListener?.('change', close);
    if (autoFill && phone.value) search(phone);
    return close;
  }

  function request(pickup) {
    return new Promise((resolve) => {
      let result = null;
      const phoneOrder = pickup && state.phone?.find((p) => p.id === pickup.id);
      const m = modal({
        title: tr('Customer details'),
        body: ui`<form id="customer-contact" autocomplete="off">
          <p class="muted">Ask the customer if they want their name and phone saved with their orders.</p>
          <div class="field"><label for="contact-phone">Phone</label>
            <input id="contact-phone" type="tel" dir="ltr" maxlength="30" required value="${esc(phoneOrder?.phone || '')}">
          </div>
          <div class="field"><label for="contact-name">Name</label>
            <input id="contact-name" dir="auto" maxlength="80" placeholder="${isWaiter() ? '' : esc(tr('Search by name or phone'))}" required value="${esc(pickup?.name || '')}">
            <small id="contact-match" role="status"></small>
          </div>
          <div id="contact-options" class="customer-options" role="listbox" aria-label="Customers" hidden></div>
          <label class="check"><input id="contact-declined" type="checkbox"><span>Customer prefers not to share their details</span></label>
        </form>`,
        footer: ui`<button class="btn" data-close>Cancel</button>
          <button type="submit" form="customer-contact" id="contact-next" class="btn primary">Continue</button>`,
        onClose: () => {
          stop?.();
          resolve(result);
        },
      });
      const phone = $('#contact-phone', m.el),
        name = $('#contact-name', m.el),
        declined = $('#contact-declined', m.el),
        hint = $('#contact-match', m.el);
      const digits = () => phone.value.replace(/[\s()+.-]/g, '');
      const valid = () => /^\d{5,20}$/.test(digits());
      phone.oninput = () => {
        phone.value = phone.value.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15));
        if (name.readOnly) name.value = '';
        name.readOnly = false;
        hint.textContent = '';
      };
      if (phone.value) phone.oninput();
      const stop = suggest({
        phone,
        name,
        declined,
        list: $('#contact-options', m.el),
        autoFill: true,
        onPick() {
          name.readOnly = true;
          hint.textContent = tr('Returning customer. Check the number if the name is different.');
        },
      });
      declined.onchange = () => {
        name.disabled = phone.disabled = declined.checked;
        if (declined.checked) {
          phone.value = name.value = '';
          phone.oninput();
        } else phone.focus();
      };
      $('#customer-contact', m.el).onsubmit = (e) => {
        e.preventDefault();
        if (declined.checked) result = { customer_declined: true };
        else {
          if (!valid()) {
            phone.focus();
            return toast(tr('Enter a valid phone number.'), 'err');
          }
          if (!name.value.trim()) {
            name.focus();
            return toast(tr('Name required'), 'err');
          }
          result = { customer_contact: { phone: digits(), name: name.value.trim() } };
        }
        m.close();
      };
    });
  }

  function profile(id) {
    const t = say;
    const m = modal({
      title: t('Customer profile', 'ملف العميل'),
      wide: true,
      body: `<div id="customer-profile">${tr('Loading…')}</div>`,
    });
    const root = $('#customer-profile', m.el);
    const date = (d) =>
      utc(d).toLocaleDateString(document.documentElement.lang, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    const stat = (label, value) => `<div><span>${label}</span><bdi>${esc(value)}</bdi></div>`;
    async function load(offset) {
      const {
        customer: c,
        orders,
        favorites,
        more,
      } = await api(`/api/reports/customers/${id}?offset=${offset}`);
      if (!root.isConnected) return;
      const fav = favorites
        .map(
          (f) => `<div class="profile-line"><bdi>${esc(f.name)}</bdi>
        <span>${tr('Paid orders')} · ${f.purchases}</span></div>`
        )
        .join('');
      root.innerHTML = `<div class="row wrap spread profile-person"><div><h2><bdi>${esc(c.name)}</bdi></h2><bdi dir="ltr">${esc(c.phone || '—')}</bdi></div>
        <span>${t('Loyalty points', 'نقاط الولاء')} · <b>${c.points}</b></span></div>
        <div class="profile-stats">
          ${isLounge() ? stat(t('Visits', 'الزيارات'), String(c.visits)) + stat(t('Hours played', 'ساعات اللعب'), loungeUI.short(c.minutes)) : stat(tr('Paid orders'), String(c.purchases))}
          ${stat(tr('Total spent'), money(c.spent))}
          ${isLounge() ? '' : stat(t('Average order', 'متوسط الطلب'), c.purchases ? money(c.spent / c.purchases) : '—')}
          ${isLounge() ? stat(t('Last visit', 'آخر زيارة'), c.last_visit ? date(c.last_visit) : '—') : stat(tr('Last purchase'), c.last_purchase ? date(c.last_purchase) : '—')}
        </div>
        ${fav ? `<section><h3>${t('Favorite items', 'الأصناف المفضلة')}</h3>${fav}</section>` : ''}
        <section><h3 tabindex="-1" id="profile-history">${t('Purchase history', 'سجل المشتريات')}</h3>
        ${
          orders
            .map(
              (o) => `<details class="profile-sale"><summary>
          <b>${orderNo(o.number)}</b> <span>${date(o.paid_at)} · ${fmtTime(o.paid_at)}</span>
          <strong><bdi dir="ltr">${money(o.paid_total)}</bdi></strong></summary>
          ${o.items
            .map(
              (line) => `<div class="profile-item"><b>${numFmt(line.qty)} ×</b> <bdi>${esc(line.name)}</bdi>
          ${line.options.length ? `<small>${esc(line.options.join(' · '))}</small>` : ''}</div>`
            )
            .join('')}
        </details>`
            )
            .join('') || `<p class="muted">${t('No paid orders yet.', 'لا توجد طلبات مدفوعة بعد.')}</p>`
        }
        ${
          offset || more
            ? `<div class="row spread wrap profile-pages"><button class="btn" data-offset="${offset - 10}" ${offset ? '' : 'disabled'}>${tr('Previous page')}</button>
          <span>${offset + 1}–${offset + orders.length} / ${c.purchases}</span>
          <button class="btn" data-offset="${offset + 10}" ${more ? '' : 'disabled'}>${tr('Next page')}</button></div>`
            : ''
        }
        </section>`;
      for (const b of $$('[data-offset]', root))
        b.onclick = safe(async () => {
          await load(Number(b.dataset.offset));
          $('#profile-history', root)?.focus();
        });
    }
    load(0).catch((err) => {
      root.textContent = err.message;
    });
  }

  views.customers = {
    title: tr('Customers'),
    icon: '👥',
    perm: 'reports',
    hidden: () => !isLounge() && state.settings.ask_customer_info !== '1',
    async render(el) {
      el.innerHTML = ui`<div class="page-head"><h2>Customers</h2></div>
        <div class="card" id="customer-report">
          <div class="row wrap spread">
            <input type="search" id="customer-search" aria-label="Search by name or phone" placeholder="Search by name or phone" autocomplete="off">
            <select id="customer-sort" aria-label="Sort customers">
              ${isLounge() ? `<option value="visits">${say('Most visits', 'الأكثر زيارة')}</option><option value="hours">${say('Most hours played', 'الأكثر لعبًا')}</option>` : '<option value="orders">Most paid orders</option>'}
              <option value="spent">Highest total spent</option>
            </select>
          </div>
          <p class="muted">${isLounge() ? say('Everyone saved when a room was started or booked. Press a name to see their history.', 'كل اللي اتحفظوا وقت ما بدأت أو حجزت أوضة. اضغط الاسم عشان تشوف تاريخه.') : tr('Only paid orders count. Totals reflect returns and exclude cancelled orders.')}</p>
          <div class="tbl-wrap"><table>
            <thead><tr><th>Name</th><th>Phone</th>${isLounge() ? `<th>${say('Visits', 'الزيارات')}</th><th>${say('Hours played', 'ساعات اللعب')}</th><th>${tr('Total spent')}</th><th>${say('Last visit', 'آخر زيارة')}</th>` : '<th>Paid orders</th><th>Total spent</th><th>Last purchase</th>'}</tr></thead>
            <tbody id="customer-rows"></tbody>
          </table></div>
          <div id="customer-pages" class="row spread">
            <button class="btn" id="customer-prev">Previous page</button><span role="status"></span><button class="btn" id="customer-next">Next page</button>
          </div>
        </div>`;
      const search = $('#customer-search', el),
        sort = $('#customer-sort', el),
        prev = $('#customer-prev', el),
        next = $('#customer-next', el);
      let offset = 0,
        requestId = 0,
        timer;
      const load = async () => {
        const id = ++requestId;
        const params = new URLSearchParams({ q: search.value.trim(), sort: sort.value, offset });
        const { customers, more } = await api('/api/reports/customers?' + params);
        if (requestId !== id || !el.isConnected) return;
        if (!customers.length && offset) {
          offset = Math.max(0, offset - 50);
          return load();
        }
        $('#customer-rows', el).innerHTML = customers.length
          ? customers
              .map(
                (c) =>
                  `<tr><td><button class="profile-open" data-customer="${c.id}" aria-haspopup="dialog"><bdi>${esc(c.name)}</bdi></button></td><td><bdi dir="ltr">${esc(c.phone || '—')}</bdi></td>
            ${isLounge() ? `<td><span>${say('Visits', 'الزيارات')}</span><b>${c.visits}</b></td><td><span>${say('Hours played', 'ساعات اللعب')}</span>${loungeUI.short(c.minutes)}</td>` : `<td><span>${tr('Paid orders')}</span><b>${c.purchases}</b></td>`}
            <td><span>${tr('Total spent')}</span>${money(c.spent)}</td>
            <td><span>${isLounge() ? say('Last visit', 'آخر زيارة') : tr('Last purchase')}</span>${(isLounge() ? c.last_visit : c.last_purchase) ? fmtDT(isLounge() ? c.last_visit : c.last_purchase) : '—'}</td></tr>`
              )
              .join('')
          : `<tr><td colspan="6" class="empty">${search.value.trim() ? tr('Nothing matches') : tr('No customers saved yet.')}</td></tr>`;
        prev.disabled = offset === 0;
        next.disabled = !more;
        $('#customer-pages', el).hidden = !offset && !more;
        $('#customer-pages span', el).textContent = `${offset + 1}–${offset + customers.length}`;
      };
      const reload = safe(load);
      $('#customer-rows', el).onclick = (e) => {
        const b = e.target.closest('[data-customer]');
        if (b) profile(Number(b.dataset.customer));
      };
      prev.onclick = () => {
        offset = Math.max(0, offset - 50);
        reload();
      };
      next.onclick = () => {
        next.disabled = true;
        offset += 50;
        reload();
      };
      search.oninput = sort.onchange = () => {
        requestId++;
        clearTimeout(timer);
        offset = 0;
        prev.disabled = next.disabled = true;
        timer = setTimeout(reload, 180);
      };
      this.stop = () => {
        clearTimeout(timer);
        requestId++;
      };
      this.refresh = (event) => {
        if (event === 'orders') return load();
      };
      await load();
    },
  };
  return { request, suggest, profile };
})();
