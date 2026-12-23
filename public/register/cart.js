'use strict';

// Render the active basket and bind its quantity, delivery and checkout controls.
function drawCart() {
  const el = $('#pos-cart');
  if (!el) return;
  const tal = pos.channel === 'talabat',
    ed = pos.edit;
  if (isSupermarket()) marketButtons();
  staffButton();
  cafeUI.reprice();
  el.classList.toggle('talabat', tal);
  el.innerHTML = `<div class="cart-head">
      ${
        ed
          ? ui`<div class="existing" style="border:2px solid var(--info);margin:0"><b>✏️ Editing order ${orderNo(ed.number)}</b> ${kindPill(pos)}${tal ? ` <span class="pill preparing">${esc(ed.platformName)}</span>` : ''}<br><small class="muted">Change the items, then save. ${ed.paid ? ui`Already paid: ${money(ed.before)}.` : ''}</small>
        ${
          ed.paid && ed.was !== 'shift'
            ? ui`<div class="field" style="margin:8px 0 0"><label style="font-size:12px">Paid by</label><div class="seg" id="c-em" style="flex-wrap:wrap">${(tal
                ? [
                    ['talabat', tr('Paid through platform')],
                    ['talabat_cash', tr('Cash received by café')],
                    ...(ed.was === 'talabat_online' ? [['talabat_online', tr('🌐 Online (old)')]] : []),
                  ]
                : paymentChoices(false)
              )
                .map(
                  ([k, l]) =>
                    `<button data-m="${k}" class="${ed.method === k ? 'on' : ''}">${esc(l)}</button>`
                )
                .join('')}</div></div>`
            : ''
        }
        <div style="margin-top:6px"><button class="btn small" id="c-stopedit">✕ Stop editing — keep the order as it was</button></div></div>`
          : ui`${
              pos.phone
                ? ui`<div class="existing" style="border:2px solid var(--accent, #ff5a1f);margin:0 0 8px"><b>📱 Phone order ${pos.phone.id} — ${esc(pos.phone.name)}</b>${pos.phone.tbl ? ui` · Table ${esc(pos.phone.tbl)}` : ''}<br>
        <small class="muted">Send it to the barista; the customer pays when they collect it. Their phone shows the order’s progress.</small><div style="margin-top:6px"><button class="btn small" id="c-nophone">✕ Not now — empty the cart</button></div></div>`
                : ''
            }${isWaiter() ? (posTable() ? kindPill({ type: 'dine_in' }) : '') : orderTypeButtons()}
      ${
        tablesOn() && !tal && !pos.phone && !cafeUI.direct()
          ? ui`<div class="field" style="margin:8px 0 0"><label for="c-table" style="font-size:12px">${roomWord()}</label><select id="c-table">${noTableOption()}${tableOptions()}</select>
        ${
          posTable()
            ? ui`<small class="muted">${pos.hold ? tr('Held: nothing goes to the barista until you press 🔥 Send on the table.') : tr('Goes to the barista now; the table pays when they ask for the bill (🍽 Tables).')}</small>
          ${
            restoOk()
              ? ui`<div class="row wrap" style="gap:10px;margin-top:6px;align-items:center">${posTable().open_orders ? '' : ui`<label style="font-size:13px" class="row" title="How many people sat down">👥 <input id="c-guests" type="number" min="0" max="99" value="${pos.guests || ''}" placeholder="Guests" style="width:80px"></label>`}
          <label class="check" style="margin:0;font-size:13px" title="For a later course: it is rung up now and sent to the barista when you press 🔥 Send"><input type="checkbox" id="c-hold" ${pos.hold ? 'checked' : ''}> ⏸ Hold — send later</label></div>`
              : ''
          }`
            : ''
        }</div>`
          : ''
      }`
      }
      ${
        tal && !ed
          ? ui`<div class="field"><label for="c-platform">Delivery platform</label>${
              activePlatforms().length === 1
                ? esc(posPlatform()?.name || activePlatforms()[0].name)
                : ui`<select id="c-platform" ${pos.cart.length ? 'disabled' : ''}><option value="">Choose platform</option>${activePlatforms()
                    .map(
                      (p) =>
                        `<option value="${p.id}" ${p.id === pos.platformId ? 'selected' : ''}>${esc(p.name)}</option>`
                    )
                    .join('')}</select>`
            }</div><input id="c-ref" placeholder="Platform order number" value="${esc(pos.ref)}" style="margin-top:8px">
        <div class="field" style="margin:8px 0 0"><label style="font-size:12px">Who collected the payment?</label><div class="seg" id="c-tp" style="flex-wrap:wrap">${[
          ['card', tr('Paid through platform')],
          ['cash', tr('Cash received by café')],
        ]
          .map(([k, l]) => `<button data-p="${k}" class="${pos.tpay === k ? 'on' : ''}">${l}</button>`)
          .join('')}</div></div>`
          : ''
      }
      ${cafeUI.cartHeader()}
      ${pos.staff ? ui`<div class="existing" id="c-staff" style="border:2px solid var(--accent, #ff5a1f);margin:8px 0 0"><b>👤 Staff sale</b> — items you add now are at staff prices</div>` : ''}
      ${ed ? '' : `<div class="row spread" style="margin-top:8px"><h3>${tal ? esc(ui`${posPlatform()?.name || tr('Delivery')} order`) : isSupermarket() ? tr('Basket') : tr('Current order')}</h3>${pos.cart.length || cafeUI.direct() ? ui('<button class="btn small" id="c-clear">Clear</button>') : ''}</div>`}</div>
    <div class="cart-lines">${
      pos.cart.length
        ? pos.cart
            .map(
              (
                l,
                i
              ) => `<div class="line"><div class="top"><span>${esc(l.name)}${l.staff ? ` <span class="offer-tag">👤 ${tr('Staff price')}</span>` : ''}${tal && cartOfferMark(l) ? ` <span class="offer-tag">🏷 −${cartOfferMark(l)}%</span>` : ''}</span><span>${money(l.unit * l.qty)}</span></div>
      ${cafeUI.line(l, i)}<small class="offer-tag" data-offer-line="${i}" hidden></small>
      ${l.options.length ? `<div class="sub">+ ${esc(l.options.join(', '))}</div>` : ''}${l.note ? `<div class="sub">“${esc(l.note)}”</div>` : ''}
      <div class="qty"><button data-a="dec" data-i="${i}">−</button><b>${l.qty}</b><button data-a="inc" data-i="${i}">+</button><button data-a="rm" data-i="${i}" style="margin-left:8px">🗑</button></div></div>`
            )
            .join('')
        : `<div class="empty">${tal ? tr('Tap the items from the delivery order — stock is taken off automatically') : tr('Tap an item to start an order')}</div>`
    }</div>
    <div class="cart-foot">
      ${
        tal
          ? ui('<input id="c-note" placeholder="Note" style="margin-bottom:8px">')
          : isWaiter()
            ? ui`<input id="c-note" placeholder="Note" aria-label="Order note" style="margin-bottom:8px" value="${esc(pos.note)}">`
            : ui`<div class="row" style="margin-bottom:8px"><select id="c-dt" ${able('give_discounts') ? '' : 'disabled'} style="width:70px" aria-label="Discount in ${currency()} or %"><option value="amount" ${pos.dtype === 'amount' ? 'selected' : ''}>${currency()}</option><option value="percent" ${pos.dtype === 'percent' ? 'selected' : ''}>%</option></select>
        <input id="c-dv" ${able('give_discounts') ? '' : ui`disabled title="The owner has not allowed your role to give discounts"`} type="number" min="0" step="${moneyStep()}" placeholder="Discount" aria-label="Discount" value="${pos.dval || ''}"><input id="c-note" placeholder="Note" aria-label="Order note" value="${esc(pos.note)}"></div>`
      }
      <div id="c-sum"></div>
      <button class="btn primary block big" id="c-pay" style="margin-top:10px"></button></div>`;
  drawSum();
  cafeUI.cartHandlers(el);
  $$('#c-ch button', el).forEach(
    (b) =>
      (b.onclick = () => {
        const key = b.dataset.kind;
        if (cafeUI.direct() || b.disabled) return;
        if (key === 'delivery') return cafeUI.deliveryForm();
        if (key === 'store' && !tal) return;
        if (key !== 'talabat' && !tal) {
          if (!posTable() && pos.type !== key) {
            pos.type = key === 'store' ? '' : key;
            pos.delivery = null;
            pos.attempt = '';
            drawCart();
            drawItems();
          }
          return;
        }
        if (pos.cart.length || posTable() || (key === 'talabat' && tal)) return;
        pos.channel = key === 'talabat' ? 'talabat' : 'store';
        pos.type = key === 'talabat' || key === 'store' ? '' : key;
        const active = activePlatforms();
        pos.platformId = active.length === 1 ? active[0].id : null;
        pos.ref = '';
        pos.tpay = 'card';
        pos.attempt = '';
        pos.table = null;
        drawItems();
        drawCart();
      })
  );
  const selector = $('#c-platform', el);
  if (selector)
    selector.onchange = () => {
      pos.platformId = Number(selector.value) || null;
      pos.ref = '';
      pos.attempt = '';
      drawItems();
      drawCart();
    };
  $$('#c-tp button', el).forEach(
    (b) =>
      (b.onclick = () => {
        pos.tpay = b.dataset.p === 'cash' ? 'cash' : 'card';
        drawCart();
      })
  );
  $$('#c-em button', el).forEach(
    (b) =>
      (b.onclick = () => {
        ed.method = b.dataset.m;
        pos.tpay = { talabat_cash: 'cash', talabat_online: 'online' }[ed.method] || 'card';
        drawCart();
      })
  );
  if ($('#c-ref', el))
    $('#c-ref', el).oninput = (e) => {
      pos.ref = e.target.value;
    };
  if ($('#c-table', el))
    $('#c-table', el).onchange = async (e) => {
      const to = Number(e.target.value) || null,
        from = pos.table,
        name = (id) => (id ? (state.tables || []).find((t) => t.id === id)?.name || '' : noTableName());
      if (to === from) return;
      if (pos.cart.length && from) {
        // the order on the screen was rung up for another table: moving it is an explicit choice
        const n = pos.cart.reduce((a, l) => a + l.qty, 0);
        if (
          !(await confirmBox(
            ui`Move the unsent order (${n} item${n > 1 ? 's' : ''}) from ${name(from)} to ${name(to)}?`,
            tr('Move')
          ))
        ) {
          e.target.value = from || '';
          return;
        }
        if (to && draftOf(to)) {
          posDrafts.set(from, posDrafts.get(to));
          posDrafts.delete(to);
          toast(ui`${name(to)}’s unsent order is now kept for ${name(from)}`);
        } // nothing is lost: the two drafts swap
        if (!to) {
          pos.hold = false;
          pos.guests = 0;
        }
        pos.captain = null;
        pos.table = to;
        pos.attempt = '';
        drawCart();
        drawItems();
        return;
      }
      if (!pos.cart.length && to && draftOf(to)) {
        pos.table = to;
        loadDraft(to);
        toast(ui`${name(to)}: its unsent order is back`);
        drawCart();
        return;
      }
      pos.captain = null;
      pos.table = to;
      pos.attempt = '';
      drawCart();
      drawItems();
    };
  if ($('#c-guests', el))
    $('#c-guests', el).oninput = (e) => {
      pos.guests = Math.min(99, Math.max(0, parseInt(e.target.value) || 0));
    };
  if ($('#c-hold', el))
    $('#c-hold', el).onchange = (e) => {
      pos.hold = e.target.checked;
      drawCart();
    };
  if ($('#c-dt', el)) {
    $('#c-dt', el).onchange = (e) => {
      pos.dtype = e.target.value;
      drawSum();
    };
    $('#c-dv', el).oninput = (e) => {
      pos.dval = Math.max(0, Number(e.target.value) || 0);
      drawSum();
    };
  }
  $('#c-note', el).oninput = (e) => {
    pos.note = e.target.value;
  };
  $('.cart-lines', el).onclick = (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const i = +b.dataset.i;
    if (
      b.dataset.a === 'inc' &&
      !canAddStock(
        state.menu?.items.find((it) => it.id === pos.cart[i].item_id),
        pos.cart[i].grams,
        pos.cart[i].size
      )
    )
      return;
    if (b.dataset.a === 'inc' && pos.cart[i].qty >= 99) return toast(tr('Basket limit reached'), 'err');
    if (isSupermarket() && b.dataset.a !== 'inc')
      marketLog('remove', pos.cart[i].name + ' × ' + (b.dataset.a === 'dec' ? 1 : pos.cart[i].qty));
    if (b.dataset.a === 'inc') pos.cart[i].qty++;
    else if (b.dataset.a === 'dec') {
      if (--pos.cart[i].qty <= 0) pos.cart.splice(i, 1);
    } else pos.cart.splice(i, 1);
    drawCart();
  };
  if ($('#c-clear', el))
    $('#c-clear', el).onclick = async () => {
      if (
        cafeUI.direct() &&
        !(await confirmBox(
          cafeUI.t(
            'Clear this delivery? The items and customer details will be removed.',
            'مسح طلب التوصيل؟ سيتم حذف الأصناف وبيانات العميل.'
          ),
          tr('Clear')
        ))
      )
        return;
      if (isSupermarket()) marketLog('clear', marketSummary());
      posReset();
      drawCart();
      drawItems();
    };
  if ($('#c-nophone', el))
    $('#c-nophone', el).onclick = () => {
      posReset();
      drawCart();
      phoneCheck();
    }; // the phone order stays waiting in 📱
  if ($('#c-stopedit', el))
    $('#c-stopedit', el).onclick = () => {
      posReset();
      pos.channel = 'store';
      drawItems();
      drawCart();
      toast(tr('Not changed — the order is as it was'));
    };
  $('#c-pay', el).onclick = safe(submitCart);
}
