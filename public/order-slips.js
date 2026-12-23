'use strict';

// The desktop till and remote checkout use the same receipt and ticket layouts.
const CafeSlips = (() => {
  const currencyRules = typeof module === 'undefined' ? CafeCurrency : require('./currency');
  const i18n = typeof module === 'undefined' ? CafeI18n : require('./i18n');
  const arabic = typeof module === 'undefined' ? cafeArabic : require('./ar');
  const printCss = (paper) => `@page { margin: 0 } html, body { margin: 0; padding: 0 }
    body { box-sizing: border-box; width: ${paper === '58' ? '48mm' : '72mm'}; padding: 2mm 1mm 12mm; font: 700 13px/1.35 Arial, 'Segoe UI', sans-serif; color: #000 }
    * { color: #000 !important; font-weight: 700 } /* thermal paper: thin or grey text comes out faint, so everything prints solid black and bold */
    .c { text-align: center } hr { border: 0; border-top: 2px dashed #000; margin: 6px 0 } .r { display: flex; justify-content: space-between; gap: 6px } img { width: 40px }
    .plogo { width: auto; max-width: 60%; max-height: 22mm; image-rendering: auto } /* the café's logo from Settings → Business, already solid black on white for the receipt printer */
    .pqr { width: 32mm; height: 32mm; margin-top: 4px; image-rendering: pixelated } .ppic { width: auto; max-width: 80%; max-height: 34mm; margin-top: 4px; image-rendering: pixelated }`;

  const slipLogo = (s) => (s.receipt_logo ? `<img src="${s.receipt_logo}" alt="" class="plogo"><br>` : '');
  // Settings → Receipts: the owner's QR code or picture at the bottom of the customer's receipt, with its message above it.
  // Printed only when there is a picture. A QR code made from a link is an SVG; an uploaded picture is a black-and-white PNG.
  const slipPicture = (s) => {
    const src = String(s.receipt_bottom_image || '');
    if (!/^data:image\/(png|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(src)) return '';
    const text = String(s.receipt_bottom_text || '')
      .trim()
      .replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
      );
    return `<hr><div class="c">${text ? `<div dir="auto">${text.replace(/\n/g, '<br>')}</div>` : ''}<img src="${src}" alt="" class="${src.startsWith('data:image/svg') ? 'pqr' : 'ppic'}"></div>`;
  };

  const isTabOrder = (o) =>
    !!o.account_id && (o.payment_status === 'unpaid' || o.payment_method === 'payroll');

  const parseOffer = (v, def) => {
    let a;
    try {
      a = typeof v === 'string' ? (v ? JSON.parse(v) : null) : v;
    } catch {
      return null;
    }
    if (!a || typeof a !== 'object') return null;
    const pct = (x) => Math.min(100, Math.max(0, Number(x == null || x === '' ? def : x) || 0));
    const m = new Map(
      Array.isArray(a)
        ? a.map((id) => [Number(id), pct(null)])
        : Object.entries(a).map(([id, p]) => [Number(id), pct(p)])
    );
    return m.size ? m : null;
  };

  // 🍽 Kitchen & bar printers (Settings → Receipts & printer): each menu category prints at a station; '' = the main ticket printer.
  const stationList = (s) => {
    try {
      const a = JSON.parse(s.stations || '[]');
      return Array.isArray(a) ? a.filter((x) => x && x.id && x.name) : [];
    } catch {
      return [];
    }
  };
  const stationOf = (s, id) => stationList(s).find((x) => x.id === id) || null;
  // The tickets one order prints: one per station that has something to make on it, each with only its own lines. No stations set up = one ticket, as before.
  function ticketJobs(o, s) {
    const groups = new Map();
    for (const i of o.items) {
      const st = stationOf(s, i.station) ? i.station : '';
      groups.set(st, [...(groups.get(st) || []), i]);
    }
    if (!groups.size) groups.set('', []);
    return [...groups].map(([st, items]) => ({
      copy: st ? 'ticket:' + st : 'ticket',
      printer: st ? stationOf(s, st).printer || s.ticket_printer || s.printer : s.ticket_printer || s.printer,
      doc: render(
        groups.size > 1 || st ? { ...o, items, station_name: st ? stationOf(s, st).name : '' } : o,
        'ticket',
        s
      ),
    }));
  }

  function render(o, which, s) {
    const lang = s.language === 'ar' ? 'ar' : 'en';
    const tr = (text) =>
      i18n.words(lang === 'ar' && Object.hasOwn(arabic, text) ? arabic[text] : text, lang, s.business_type);
    const ui = (parts, ...values) => i18n.render(parts, values, tr);
    const esc = (s) =>
      String(s ?? '').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
      );
    const money = (value) => {
      const n = currencyRules.round(Number(value) || 0, s.currency);
      return (n < 0 ? '-' : '') + s.currency + ' ' + Math.abs(n).toFixed(currencyRules.digits(s.currency));
    };
    const methodName = (id) =>
      id === 'shift'
        ? tr('Recorded at shift close')
        : s.payment_methods?.find((m) => m.id === id)?.name || id;
    const transferLabel =
      s.payment_methods?.find((m) => m.id === 'other')?.name || s.transfer_label || tr('Bank transfer');
    const orderKind = (o) =>
      o.staff_drink
        ? 'Free drinks'
        : o.type === 'delivery'
          ? 'Own delivery'
          : o.channel === 'talabat'
            ? 'Delivery'
            : o.type === 'dine_in'
              ? 'Dine in'
              : s.business_type === 'supermarket'
                ? 'In-store'
                : 'Takeaway';
    const orderNo = (n) => '#' + String(n).padStart(3, '0');
    const fmtDT = (value) =>
      value
        ? new Date(String(value).replace(' ', 'T') + 'Z').toLocaleString(lang, {
            day: '2-digit',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '';
    function deliveryBlock(o) {
      const d = o.delivery;
      return d
        ? `<div dir="auto"><b>${esc(d.name)} · ${esc(d.phone)}</b><br>${esc([d.zone, d.address, d.instructions].filter(Boolean).join(' · '))}
        <br>${d.driver ? esc(d.driver) + ' · ' : ''}<b>${o.status === 'cancelled' ? tr('Cancelled') : o.payment_status === 'paid' ? tr('Paid') : tr('Unpaid')}</b></div>`
        : '';
    }
    function receiptInner(o) {
      // for the customer
      const offerOn =
        o.channel === 'talabat' && o.discount ? parseOffer(o.offer_items, o.discount_value) : null; // null = the offer was on every item at one % (or none)
      const lines = o.items
        .map(
          (i) =>
            `<div class="r"><span>${i.qty} × ${esc(i.name)}${i.to_go ? ' · ' + tr('Takeaway') : ''}${i.offer_name ? ' · ' + esc(i.offer_name) : ''}${offerOn && offerOn.get(Number(i.item_id)) ? ` (-${offerOn.get(Number(i.item_id))}%)` : ''}</span><span>${money(i.unit_price * i.qty)}</span></div>` +
            (i.options.length
              ? ui`<div>&nbsp;&nbsp;+ ${esc(i.options.map((x) => x.name).join(', '))}</div>`
              : '') +
            (i.note ? ui`<div>&nbsp;&nbsp;“${esc(i.note)}”</div>` : '')
        )
        .join('');
      const row = (l, v) => `<div class="r"><span>${l}</span><span>${v}</span></div>`;
      if (o.staff_drink)
        return ui`<div class="c">${slipLogo(s)}<b style="font-size:16px">${esc(s.cafe_name)}</b></div><hr>
        <div class="c" style="font-size:18px">Free drinks</div>
        ${row(orderNo(o.number), fmtDT(o.created_at))}
        ${row(tr('Employee'), esc(o.guest_name))}${row(tr('Recorded by'), esc(o.staff_name))}
        <hr>${lines}<hr><div class="r" style="font-size:16px"><b>TOTAL</b><b>${money(0)}</b></div>
        ${s.receipt_footer ? `<hr><div class="c" dir="auto">${esc(s.receipt_footer).replace(/\n/g, '<br>')}</div>` : ''}${slipPicture(s)}`;
      if (o.credit_note) return creditInner(o, lines, row);
      if (o.status === 'cancelled' || o.remake || o.partial_refund != null) {
        const refund = o.payment_status === 'refunded' || o.partial_refund != null;
        const label = o.remake
          ? tr('REMAKE')
          : refund
            ? tr('Refunded')
            : lang === 'ar'
              ? 'تم إلغاء الطلب'
              : 'ORDER CANCELLED';
        const reason = o.remake || o.refund_note;
        return `<div class="c"><b>${esc(s.cafe_name)}</b></div>
          <div class="c" style="font-size:22px;font-weight:800;border:3px solid #000;margin:4px 0;padding:3px">${label}</div>
          ${row(orderNo(o.number), fmtDT(o.cancelled_at || o.created_at))}
          <b>${esc(o.table_name || tr(orderKind(o)))}</b>
          <hr>${lines}<hr>${reason ? '<div dir="auto">' + esc(reason) + '</div><hr>' : ''}
          <b>${refund ? row(tr('Refunded'), money(o.partial_refund ?? o.paid_total)) : row(tr('Amount due'), money(0))}</b>`;
      }
      if (o.zatca) return zatcaInner(o, lines, row);
      return ui`<div class="c">${slipLogo(s)}<b style="font-size:16px">${esc(s.cafe_name)}</b></div><hr>
        ${o.edited ? '<div class="c" style="font-size:22px;font-weight:800;border:3px solid #000;padding:3px">' + tr('CHANGED ORDER') + '</div>' : ''}
        <div class="r"><span>Order ${orderNo(o.number)}</span><span>${fmtDT(o.changed_at || o.paid_at || o.created_at)}</span></div><div>${esc(o.staff_name || '')}</div><div><b>${tr(orderKind(o))}</b></div>${o.online ? ui('<div style="font-size:15px"><b>📱 ONLINE ORDER</b></div>') : ''}${o.table_name ? ui`<div style="font-size:15px">🍽 <b>${esc(o.table_name)}</b></div>` : ''}${o.guest_name ? ui`<div style="font-size:15px">Name: <b>${esc(o.guest_name)}</b></div>` : ''}${o.channel === 'talabat' ? ui`<div><b>${esc(o.platform_name)} ORDER${o.channel_ref ? ' ' + esc(o.channel_ref) : ''}</b></div>` : ''}<hr>
        ${deliveryBlock(o)}${lines}${o.note ? ui`<div style="margin-top:4px">Note: “${esc(o.note)}”</div>` : ''}<hr>${row(tr('Subtotal'), money(o.subtotal))}
        ${o.delivery_fee ? row(tr('Delivery fee'), money(o.delivery_fee)) : ''}${o.discount ? row(o.channel === 'talabat' ? ui`Platform offer${o.discount_type === 'percent' && o.discount_value && !offerOn ? ` (${Number(o.discount_value)}%)` : ''}` : tr('Discount'), '-' + money(o.discount)) : ''}${o.service ? row(ui`Service (${Number(o.service_rate)}%)`, money(o.service)) : ''}${o.tax && !o.tax_incl ? row(tr('Tax'), money(o.tax)) : ''}
        <div class="r" style="font-size:16px"><b>TOTAL</b><b>${money(o.paid_total || o.total)}</b></div>${o.tax && o.tax_incl ? row(ui`Includes tax (${Number(o.tax_rate)}%)`, money(o.tax)) : ''}
        <hr>${
          o.payment_status === 'unpaid'
            ? row(tr('Amount due'), money(o.owed))
            : o.payments?.length > 1
              ? o.payments
                  .map((p) =>
                    row(
                      tr('Paid (') +
                        esc(
                          {
                            cash: tr('cash'),
                            card: tr('card'),
                            instapay: tr('InstaPay'),
                            vodafone: tr('Vodafone Cash'),
                            other: transferLabel,
                          }[p.method] || methodName(p.method)
                        ) +
                        ')',
                      money(p.amount + (p.tip || 0))
                    )
                  )
                  .join('') // ✂ a bill paid in parts: each part
              : row(
                  tr('Paid (') +
                    esc(
                      {
                        talabat: tr('Paid through platform'),
                        talabat_cash: tr('Delivery cash'),
                        talabat_online: tr('Delivery transfer'),
                        instapay: tr('InstaPay'),
                        vodafone: tr('Vodafone Cash'),
                        other: transferLabel,
                      }[o.payment_method] || methodName(o.payment_method)
                    ) +
                    ')',
                  money(o.tendered)
                )
        }${o.change_given ? row(tr('Change'), money(o.change_given)) : ''}
        ${s.receipt_footer ? `<hr><div class="c" dir="auto">${esc(s.receipt_footer).replace(/\n/g, '<br>')}</div>` : ''}${slipPicture(s)}${trackBlock(o)}`;
    }
    // 🧾 E-invoice (ZATCA phase 1, Settings → Payments & tax): the receipt is a SIMPLIFIED TAX INVOICE. It must show, in Arabic (English may be
    // added): the title, the seller's name and VAT number, a unique invoice number, the date and time, what was sold with prices, the total without
    // VAT, the VAT and the total with VAT, and the ZATCA QR code (TLV: seller, VAT number, time, total, VAT — made by the server, zatcaInvoice).
    // These labels are fixed (both languages), not translated, so the invoice reads the same whatever language the till is in.
    function zatcaInner(o, lines, row) {
      const z = o.zatca,
        two = (ar, en) => `${ar} <bdi dir="ltr" style="font-size:smaller;white-space:nowrap">${en}</bdi>`; // the English kept whole and left-to-right: "VAT No." not ".VAT No"
      row = (l, v) => `<div class="r"><span>${l}</span><span style="white-space:nowrap">${v}</span></div>`; // the amount on one line; the label wraps
      const when = new Date(z.issued_at).toLocaleString('en-GB', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
      return `<div class="c">${slipLogo(s)}<b style="font-size:16px">${esc(z.seller_name)}</b>${z.address ? `<div>${esc(z.address)}</div>` : ''}
          <div style="font-size:15px;margin-top:4px">فاتورة ضريبية مبسطة</div><div>Simplified Tax Invoice</div></div><hr>
        ${row(two('الرقم الضريبي', 'VAT No.'), esc(z.vat_number))}${z.cr_number ? row(two('السجل التجاري', 'CR No.'), esc(z.cr_number)) : ''}
        ${row(two('رقم الفاتورة', 'Invoice No.'), esc(z.invoice_no))}${row(two('التاريخ', 'Date'), `<bdi dir="ltr">${esc(when)}</bdi>`)}
        ${row(two('رقم الطلب', 'Order'), orderNo(o.number))}${row(two('نوع الطلب', 'Order type'), two({ 'Own delivery': 'التوصيل الخاص', Delivery: 'توصيل', 'Dine in': 'داخل المكان', Takeaway: 'سفري', 'In-store': 'داخل المتجر' }[orderKind(o)], orderKind(o)))}${o.table_name ? row(two('الطاولة', 'Table'), esc(o.table_name)) : ''}${o.channel === 'talabat' ? `<div><b>${esc(o.platform_name)}${o.channel_ref ? ' ' + esc(o.channel_ref) : ''}</b></div>` : ''}<hr>
        ${lines}<hr>
        ${deliveryBlock(o)}${o.delivery_fee ? row(two('رسوم التوصيل', 'Delivery fee'), money(o.delivery_fee)) : ''}${o.discount ? row(two('الخصم', 'Discount'), '-' + money(o.discount)) : ''}${o.service ? row(two(`الخدمة <bdi dir="ltr">${Number(o.service_rate)}%</bdi>`, 'Service'), money(o.service)) : ''}
        ${row(two('الإجمالي غير شامل الضريبة', 'Total excl. VAT'), money(z.net))}
        ${row(two(`ضريبة القيمة المضافة <bdi dir="ltr">${Number(o.tax_rate) || 0}%</bdi>`, 'VAT'), money(z.vat))}
        <div class="r" style="font-size:16px"><b>الإجمالي شامل الضريبة <bdi dir="ltr" style="font-size:smaller;white-space:nowrap">Total incl. VAT</bdi></b><b style="white-space:nowrap">${money(z.total)}</b></div>
        <hr>${
          o.payments?.length > 1
            ? o.payments
                .map((p) =>
                  row(
                    two('طريقة الدفع', 'Paid by') +
                      ' ' +
                      esc(
                        {
                          cash: 'نقدي Cash',
                          card: 'بطاقة Card',
                          instapay: tr('InstaPay'),
                          vodafone: tr('Vodafone Cash'),
                          other: transferLabel,
                        }[p.method] || methodName(p.method)
                      ),
                    money(p.amount + (p.tip || 0))
                  )
                )
                .join('')
            : row(
                two('طريقة الدفع', 'Paid by'),
                esc(
                  {
                    cash: 'نقدي Cash',
                    card: 'بطاقة Card',
                    instapay: tr('InstaPay'),
                    vodafone: tr('Vodafone Cash'),
                    other: transferLabel,
                    talabat: tr('Paid through platform'),
                    talabat_cash: tr('Delivery cash'),
                    talabat_online: tr('Delivery transfer'),
                  }[o.payment_method] ||
                    methodName(o.payment_method) ||
                    ''
                )
              )
        }${o.change_given ? row(two('الباقي', 'Change'), money(o.change_given)) : ''}
        <div class="c" style="margin-top:6px"><img src="${z.qr}" alt="" style="width:38mm;height:38mm;image-rendering:pixelated"></div>
        ${s.receipt_footer ? `<hr><div class="c" dir="auto">${esc(s.receipt_footer).replace(/\n/g, '<br>')}</div>` : ''}${slipPicture(s)}${trackBlock(o)}`;
      // phase 1: the tax QR is always on the paper; the crft link QR (the invoice on the phone) comes under it
    }
    // 🧾 Credit note (e-invoice): a returned or cancelled tax invoice is reversed by this, never changed. Same fixed two-language labels as the invoice.
    function creditInner(o, lines, row) {
      const c = o.credit_note,
        two = (ar, en) => `${ar} <bdi dir="ltr" style="font-size:smaller;white-space:nowrap">${en}</bdi>`;
      row = (l, v) => `<div class="r"><span>${l}</span><span style="white-space:nowrap">${v}</span></div>`;
      const dt = (t) =>
        `<bdi dir="ltr">${esc(new Date(t).toLocaleString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }))}</bdi>`;
      return `<div class="c">${slipLogo(s)}<b style="font-size:16px">${esc(c.seller_name)}</b>
          <div style="font-size:15px;margin-top:4px">إشعار دائن مبسط</div><div>Simplified Credit Note</div></div><hr>
        ${row(two('الرقم الضريبي', 'VAT No.'), esc(c.vat_number))}${c.cr_number ? row(two('السجل التجاري', 'CR No.'), esc(c.cr_number)) : ''}
        ${row(two('رقم الإشعار', 'Credit note No.'), esc(c.no))}${row(two('التاريخ', 'Date'), dt(c.issued_at))}
        ${row(two('عن الفاتورة', 'For invoice'), esc(c.invoice_no))}${row(two('تاريخ الفاتورة', 'Invoice date'), dt(c.invoice_at))}
        ${c.reason ? `<div dir="auto">${two('السبب', 'Reason')}: ${esc(c.reason)}</div>` : ''}<hr>
        ${lines}<hr>
        ${row(two('الإجمالي غير شامل الضريبة', 'Total excl. VAT'), money(c.net))}
        ${row(two(`ضريبة القيمة المضافة <bdi dir="ltr">${Number(o.tax_rate) || 0}%</bdi>`, 'VAT'), money(c.vat))}
        <div class="r" style="font-size:16px"><b>المبلغ المرتجع شامل الضريبة <bdi dir="ltr" style="font-size:smaller;white-space:nowrap">Refund incl. VAT</bdi></b><b style="white-space:nowrap">${money(c.total)}</b></div>
        <div class="c" style="margin-top:6px"><img src="${c.qr}" alt="" style="width:38mm;height:38mm;image-rendering:pixelated"></div>`;
    }
    // 📱 QR order tracking: the code the customer scans on the café Wi-Fi to follow their order (only when it is switched on in Settings)
    function trackBlock(o) {
      if (!o.track_qr) return '';
      if (o.zatca) {
        // 🧾 the e-invoice's second QR: the same invoice on the customer's phone (crft.live/m/<café>/t/<code>), plus the order's progress when tracking is on
        const both = s.qr_tracking === '1';
        return `<hr><div class="c"><div style="font-size:15px">${both ? 'امسح لعرض فاتورتك ومتابعة طلبك' : 'امسح لعرض فاتورتك'}</div><div style="font-size:12px" dir="ltr">${both ? 'Scan to view your invoice &amp; track your order' : 'Scan to view your invoice'}</div>
        <img src="${o.track_qr}" alt="" style="width:30mm;height:30mm;margin-top:4px;image-rendering:pixelated"></div>`;
      }
      return ui`<hr><div class="c"><div style="font-size:15px">امسح الكود وتابع طلبك</div><div style="font-size:12px">Scan to track your order</div>
        <img src="${o.track_qr}" alt="" style="width:34mm;height:34mm;margin-top:4px;image-rendering:pixelated"></div>`;
    }
    function ticketInner(o) {
      // for the barista: big and clear, no prices
      const items = o.items
        .map(
          (i) =>
            `<div style="font-size:19px;font-weight:800;margin-top:7px">${i.qty} × ${esc(i.name)}${i.to_go ? ' · ' + tr('Takeaway') : ''}</div>` +
            (i.options.length
              ? `<div style="font-size:15px">+ ${esc(i.options.map((x) => x.name).join(', '))}</div>`
              : '') +
            (i.note ? `<div style="font-size:15px;font-weight:700">** ${esc(i.note)} **</div>` : '')
        )
        .join('');
      // A reprint of a cancelled order must never look like a fresh order.
      if (o.cancellation || o.status === 'cancelled') {
        const partial = o.cancellation === 'partial';
        const label =
          lang === 'ar'
            ? partial
              ? 'إلغاء الأصناف التالية فقط'
              : 'إلغاء الطلب بالكامل'
            : partial
              ? 'CANCEL LISTED ITEMS ONLY'
              : 'ORDER CANCELLED';
        const stop = lang === 'ar' ? 'أوقف التحضير والتسليم' : 'STOP PREPARATION AND SERVICE';
        return `<div class="c" style="font-size:23px;font-weight:900;border:4px solid #000;padding:5px">${label}</div>
          <div class="c" style="font-size:17px;font-weight:800">${stop}</div>
          <div class="c" style="font-size:21px;font-weight:800">${esc(o.station_name || tr('BARISTA TICKET'))} · ${esc(o.table_name || tr(orderKind(o)))}</div>
          <div class="c" style="font-size:36px;font-weight:900">${orderNo(o.number)}</div>
          ${o.parent ? '<div class="c">' + (lang === 'ar' ? 'الطلب الأصلي ' : 'Original order ') + orderNo(o.parent) + '</div>' : ''}
          <div class="c">${fmtDT(o.cancelled_at || o.created_at)}</div><hr>${items}<hr>
          <div class="c" style="font-size:20px;font-weight:900">${label}</div>`;
      }
      return ui`<div class="c" style="font-size:${o.station_name ? 20 : 12}px;letter-spacing:2px">${o.station_name ? esc(o.station_name.toUpperCase()) : tr('BARISTA TICKET')}</div>
        ${o.channel === 'talabat' ? `<div class="c" style="font-size:20px;font-weight:800;border:2px solid #000;margin:4px 0;padding:2px">${esc(o.platform_name)}${o.channel_ref ? ' · ' + esc(o.channel_ref) : ''}</div>` : ''}
        ${o.captain_name ? '<div class="c">' + tr('Captain') + ' · ' + esc(o.captain_name) + '</div>' : ''}
        ${o.remake ? ui`<div class="c" style="font-size:22px;font-weight:800;border:3px solid #000;margin:4px 0;padding:3px">REMAKE</div><div class="c" style="font-size:13px">${esc(o.remake)}</div>` : ''}
        ${o.edited ? ui('<div class="c" style="font-size:22px;font-weight:800;border:3px solid #000;margin:4px 0;padding:3px">CHANGED ORDER</div><div class="c" style="font-size:13px">make it like this — replaces the earlier ticket</div>') : ''}
        ${isTabOrder(o) ? ui`<div class="c" style="font-size:18px;font-weight:800;border:2px solid #000;margin:4px 0;padding:2px">ON TAB — ${esc(o.account_name)}</div>` : ''}
        ${o.online ? ui`<div class="c" style="font-size:18px;font-weight:800;border:2px solid #000;margin:4px 0;padding:2px">📱 ONLINE ORDER${o.payment_status === 'unpaid' ? ui` — NOT PAID` : ''}</div>` : ''}
        <div class="c" style="font-size:19px">${tr(orderKind(o))}</div>${o.table_name ? `<div class="c" style="font-size:22px;font-weight:800;border:3px solid #000;margin:4px 0;padding:3px">🍽 ${esc(o.table_name)}</div>` : ''}
        <div class="c" style="font-size:36px;font-weight:800;line-height:1.1">${orderNo(o.number)}</div>${o.guest_name ? `<div class="c" style="font-size:20px;font-weight:800">${esc(o.guest_name)}</div>` : ''}
        <div class="c">${fmtDT(o.changed_at || o.paid_at || o.created_at)} · ${esc(o.staff_name || '')}</div><hr>${items}
        ${o.note ? ui`<hr><div style="font-size:15px;font-weight:700">NOTE: ${esc(o.note)}</div>` : ''}<hr>`;
    }
    const receipt = which === 'customer';
    const inner = receipt ? receiptInner(o) : ticketInner(o);
    const html = `<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><style>${printCss(s.paper)}</style></head><body>${inner}</body></html>`;
    return {
      title:
        (receipt ? 'receipt-' : o.cancellation || o.status === 'cancelled' ? 'cancel-' : 'barista-') +
        o.number +
        (o.station_name ? '-' + o.station_name : ''),
      inner,
      html,
    };
  }
  return { render, ticketJobs, stationList, printCss, slipLogo, slipPicture, isTabOrder, parseOffer };
})();
if (typeof module !== 'undefined') module.exports = CafeSlips;
