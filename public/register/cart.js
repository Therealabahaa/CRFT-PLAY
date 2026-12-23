'use strict';

// Render the active basket and bind its quantity and checkout controls.
function drawCart() {
  const el = $('#pos-cart');
  if (!el) return;
  const ed = pos.edit;
  staffButton();
  el.innerHTML = `<div class="cart-head">
      ${
        ed
          ? ui`<div class="existing" style="border:2px solid var(--info);margin:0"><b>✏️ Editing order ${orderNo(ed.number)}</b> ${kindPill(pos)}<br><small class="muted">Change the items, then save. ${ed.paid ? ui`Already paid: ${money(ed.before)}.` : ''}</small>
        ${
          ed.paid && ed.was !== 'shift'
            ? ui`<div class="field" style="margin:8px 0 0"><label style="font-size:12px">Paid by</label><div class="seg" id="c-em" style="flex-wrap:wrap">${paymentChoices(
                false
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
                ? ui`<div class="existing" style="border:2px solid var(--accent, #ff5a1f);margin:0 0 8px"><b>📱 Phone order ${pos.phone.id} — ${esc(pos.phone.name)}</b>${posTable() ? ` · 🎮 ${esc(posTable().name)}` : pos.phone.tbl ? ui` · Table ${esc(pos.phone.tbl)}` : ''}<br>
        <small class="muted">${posTable() ? say('It goes on the room’s bill. The customer’s phone shows its progress.', 'هيتضاف على حساب الأوضة. تليفون العميل بيوضح حالة الطلب.') : tr('Send it to the buffet; the customer pays when they collect it. Their phone shows the order’s progress.')}</small><div style="margin-top:6px"><button class="btn small" id="c-nophone">✕ Not now — empty the cart</button></div></div>`
                : ''
            }${isWaiter() ? (posTable() ? kindPill({ type: 'dine_in' }) : '') : orderTypeButtons()}
      ${
        tablesOn() && !pos.phone
          ? ui`<div class="field" style="margin:8px 0 0"><label for="c-table" style="font-size:12px">${roomWord()}</label><select id="c-table">${noTableOption()}${tableOptions()}</select>
        ${
          posTable()
            ? ui`<small class="muted">${tr('Goes to the buffet now; the table pays when they ask for the bill (🎮 Tables).')}</small>
          `
            : ''
        }</div>`
          : ''
      }`
      }
      ${pos.staff ? ui`<div class="existing" id="c-staff" style="border:2px solid var(--accent, #ff5a1f);margin:8px 0 0"><b>👤 Staff sale</b> — items you add now are at staff prices</div>` : ''}
      ${ed ? '' : `<div class="row spread" style="margin-top:8px"><h3>${tr('Current order')}</h3>${pos.cart.length ? ui('<button class="btn small" id="c-clear">Clear</button>') : ''}</div>`}</div>
    <div class="cart-lines">${
      pos.cart.length
        ? pos.cart
            .map(
              (
                l,
                i
              ) => `<div class="line"><div class="top"><span>${esc(l.name)}${l.staff ? ` <span class="offer-tag">👤 ${tr('Staff price')}</span>` : ''}</span><span>${money(l.unit * l.qty)}</span></div>
      <small class="offer-tag" data-offer-line="${i}" hidden></small>
      ${l.options.length ? `<div class="sub">+ ${esc(l.options.join(', '))}</div>` : ''}${l.note ? `<div class="sub">“${esc(l.note)}”</div>` : ''}
      <div class="qty"><button data-a="dec" data-i="${i}">−</button><b>${l.qty}</b><button data-a="inc" data-i="${i}">+</button><button data-a="rm" data-i="${i}" style="margin-left:8px">🗑</button></div></div>`
            )
            .join('')
        : `<div class="empty">${tr('Tap an item to start an order')}</div>`
    }</div>
    <div class="cart-foot">
      ${
        isWaiter()
          ? ui`<input id="c-note" placeholder="Note" aria-label="Order note" style="margin-bottom:8px" value="${esc(pos.note)}">`
          : ui`<div class="row" style="margin-bottom:8px"><select id="c-dt" ${able('give_discounts') ? '' : 'disabled'} style="width:70px" aria-label="Discount in ${currency()} or %"><option value="amount" ${pos.dtype === 'amount' ? 'selected' : ''}>${currency()}</option><option value="percent" ${pos.dtype === 'percent' ? 'selected' : ''}>%</option></select>
        <input id="c-dv" ${able('give_discounts') ? '' : `disabled title="${tr('The owner has not allowed your role to give discounts')}"`} type="number" min="0" step="${moneyStep()}" placeholder="Discount" aria-label="Discount" value="${pos.dval || ''}"><input id="c-note" placeholder="Note" aria-label="Order note" value="${esc(pos.note)}"></div>`
      }
      <div id="c-sum"></div>
      <button class="btn primary block big" id="c-pay" style="margin-top:10px"></button></div>`;
  drawSum();
  $$('#c-ch button', el).forEach(
    (b) =>
      (b.onclick = () => {
        if (pos.type === b.dataset.kind) return;
        pos.type = b.dataset.kind;
        pos.attempt = '';
        drawCart();
        drawItems();
      })
  );
  $$('#c-em button', el).forEach(
    (b) =>
      (b.onclick = () => {
        ed.method = b.dataset.m;
        drawCart();
      })
  );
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
            to
              ? ui`Move the unsent order (${n} item${n > 1 ? 's' : ''}) from ${name(from)} to ${name(to)}?`
              : say(
                  `Take the unsent order off ${name(from)} and pay for it now?`,
                  `تشيل الطلب من ${name(from)} ويتدفع دلوقتي؟`
                ),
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
      pos.table = to;
      pos.attempt = '';
      drawCart();
      drawItems();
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
        pos.cart[i].size
      )
    )
      return;
    if (b.dataset.a === 'inc' && pos.cart[i].qty >= 99) return toast(tr('Basket limit reached'), 'err');
    if (b.dataset.a === 'inc') pos.cart[i].qty++;
    else if (b.dataset.a === 'dec') {
      if (--pos.cart[i].qty <= 0) pos.cart.splice(i, 1);
    } else pos.cart.splice(i, 1);
    drawCart();
  };
  if ($('#c-clear', el))
    $('#c-clear', el).onclick = async () => {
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
      drawItems();
      drawCart();
      toast(tr('Not changed — the order is as it was'));
    };
  $('#c-pay', el).onclick = safe(submitCart);
}
