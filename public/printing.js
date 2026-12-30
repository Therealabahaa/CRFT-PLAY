'use strict';

/* ------------------------------ printing: customer receipt + buffet ticket ------------------------------ */
// The customer receipt and the buffet ticket can be printed independently.
const { printCss, isTabOrder } = OrderSlips;
const slipLogo = () => OrderSlips.slipLogo(state.settings);
// A4 documents (reports, payslips): the desktop app saves them as a PDF (Documents\crft Play Reports) and opens it — never the receipt printer
const A4_CSS = `@page { size: A4; margin: 14mm } html, body { margin: 0 } body { font: 12px/1.45 'Segoe UI', Arial, sans-serif; color: #000 } h1 { font-size: 20px; margin: 0 0 4px } h2 { font-size: 14px; margin: 16px 0 4px } table { width: 100%; border-collapse: collapse } td, th { padding: 3px 6px; border-bottom: 1px solid #ccc; text-align: start } .right { text-align: end } tr.b td { font-weight: 700 } .muted { color: #666 } small { color: #555 } .nowrap { white-space: nowrap } tr { break-inside: avoid } h2 { break-after: avoid } table.small { font-size: 10.5px } table.small td, table.small th { padding: 3px 4px } .sale-table td,.sale-table th { overflow-wrap:anywhere; max-width:165px } .sale-table .right { font-variant-numeric:tabular-nums } h3 { break-after:avoid }`;
// in a browser (the owner's web address) the lounge computer makes the PDF and it is downloaded — the print window there went to the receipt printer.
// Returns the page, so the sales report can also be sent to Telegram.
const a4Html = (inner) =>
  ui`<!doctype html><html lang="${document.documentElement.lang}" dir="${document.documentElement.dir}"><head><meta charset="utf-8"><style>${A4_CSS}</style></head><body>${inner}</body></html>`;
async function printA4(inner, title = 'document') {
  const html = a4Html(inner);
  if (window.kurDesktop) {
    const res = await window.kurDesktop.print([{ title, html }], { a4: true });
    const bad = res.find((r) => !r.ok);
    if (bad) throw new Error(tr('Could not make the PDF: ') + bad.error);
    toast(tr('Saved as a PDF in Documents › crft Play Reports — opening it'));
    return html;
  }
  if (state.till?.main && !state.till.pc_on) {
    printHere(html); // no café PC to make the file: this device's own print window, which can save it as a PDF too
    return html;
  }
  const r = await fetch('/api/pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ html, name: `${title}-${today()}` }),
  });
  if (!r.ok) {
    let m = '';
    try {
      m = (await r.json()).error;
    } catch {
      /* not JSON */
    }
    throw new Error(m || tr('Could not make the PDF'));
  }
  downloadBlob(await r.blob(), `${title}-${today()}.pdf`);
  toast(tr('PDF downloaded'));
  return html;
}
function printHere(html) {
  $('#print-page')?.remove();
  const page = document.createElement('iframe');
  page.id = 'print-page';
  page.setAttribute('aria-hidden', 'true');
  page.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  page.onload = () => {
    page.contentWindow.focus();
    page.contentWindow.print();
  };
  page.srcdoc = html;
  document.body.appendChild(page);
}
function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

const downloadExcel = (name, headers, rows) =>
  downloadBlob(xlsxBlob(headers, rows), `crft-play-${name}-${today()}.xlsx`);
const printDoc = (inner, paper) =>
  ui`<!doctype html><html lang="${document.documentElement.lang}" dir="${document.documentElement.dir}"><head><meta charset="utf-8"><style>${printCss(paper)}</style></head><body>${inner}</body></html>`;

// Each remote order window shows the last submission for each slip, including failures.
// one slip on the till's printer (or the browser's print window)
async function printSlip(title, inner) {
  const s = state.settings,
    paper = s.paper === '58' ? '58' : '80';
  if (window.kurDesktop) {
    const res = await window.kurDesktop.print([{ title, html: printDoc(inner, paper) }], {
      printer: s.printer,
      paper,
      direct: s.print_mode !== 'driver',
    });
    if (res.some((r) => !r.ok)) throw new Error(tr('Could not print: ') + res.find((r) => !r.ok).error);
  } else {
    $('#print-area').innerHTML = inner;
    setTimeout(() => window.print(), 100);
  }
}
function showTillPrinter(modalEl, id) {
  if (!state.settings.remote_printer) return;
  const el = document.createElement('p');
  el.className = 'muted';
  el.dataset.printOrder = id;
  el.setAttribute('role', 'status');
  $('.modal-b', modalEl).appendChild(el);
  let generation = 0;
  el.refresh = async () => {
    const current = ++generation;
    try {
      const jobs = await api(`/api/orders/${id}/print`);
      if (!el.isConnected || current !== generation) return;
      const labels = {
        queued: 'Queued for the lounge printer',
        sending: 'Sending to the lounge printer',
        sent: 'Sent to the lounge printer',
        failed: 'Printing failed',
        uncertain: 'Check the printer before reprinting',
      };
      el.textContent = jobs
        .map(
          (j) =>
            (j.copy === 'customer' ? tr('Customer receipt') : tr('Buffet ticket')) +
            ' · ' +
            tr(labels[j.status]) +
            (j.error ? ' · ' + tr(j.error) : '')
        )
        .join(' / ');
      if (jobs.some((j) => j.status === 'queued' || j.status === 'sending')) {
        setTimeout(() => {
          if (el.isConnected && current === generation) el.refresh();
        }, 1500);
      }
    } catch (e) {
      if (current === generation) el.textContent = e.message;
    }
  };
  el.refresh();
}
async function printSale(o, which = 'both') {
  const s = state.settings,
    paper = s.paper === '58' ? '58' : '80';
  if (state.settings.remote_printer) {
    await api(`/api/orders/${o.id}/print`, 'POST', { which, edited: !!o.edited });
    for (const el of $$('[data-print-order]')) if (el.dataset.printOrder === String(o.id)) el.refresh();
    toast(tr('Queued for the lounge printer'));
    return;
  }
  const copies = which === 'both' ? ['customer', ...(OrderSlips.usesTickets(s) ? ['ticket'] : [])] : [which];
  // the ticket goes to its own printer when one is chosen (Settings → Receipts & printer), else with the receipt
  const jobs = copies.map((copy) => ({
    printer: (copy === 'ticket' && s.ticket_printer) || s.printer,
    doc: OrderSlips.render(o, copy, s),
  }));
  const docs = jobs.map((j) => j.doc);
  if (window.kurDesktop) {
    const groups = new Map();
    for (const j of jobs) groups.set(j.printer, [...(groups.get(j.printer) || []), j.doc]);
    const res = [];
    for (const [printer, list] of groups)
      res.push(
        ...(await window.kurDesktop.print(list, { printer, paper, direct: s.print_mode !== 'driver' }))
      ); // one printer after the other
    const bad = res.find((r) => !r.ok);
    if (bad) throw new Error(tr('Could not print: ') + bad.error);
    return;
  }
  $('#print-area').innerHTML = docs.map((d) => d.inner).join('<div style="page-break-after:always"></div>');
  setTimeout(() => window.print(), 100);
}
const printReceipt = (o) => printSale(o, 'customer').catch((e) => toast(e.message, 'err')); // reprint the customer's copy
function asksForReceipt(order) {
  return (
    state.settings.ask_receipt === '1' && !order.staff_drink && !isTabOrder(order) && order.items.length > 0
  );
}
// New sales use the local auto-print preference. The server handles mandatory changes.
function autoPrintCopy(order, copy) {
  if (state.settings.auto_print !== '1' || !window.kurDesktop || !order.items.length) return;
  if (copy === 'ticket' && !OrderSlips.usesTickets(state.settings)) return;
  if (asksForReceipt(order)) {
    if (copy === 'customer') return;
    copy = 'ticket';
    if (!OrderSlips.usesTickets(state.settings)) return;
  }
  printSale(order, copy).catch((error) => toast(error.message, 'err'));
}

function autoPrint(o) {
  // runs by itself right after a sale
  if (state.settings.auto_print !== '1' || !window.kurDesktop || !o.items.length) return;
  if (asksForReceipt(o)) return autoPrintCopy(o, 'ticket');
  const tab = isTabOrder(o), // a tab order needs only the ticket
    tickets = OrderSlips.usesTickets(state.settings);
  if (tab && !tickets) return;
  toast(
    tab
      ? tr('🖨 Printing buffet ticket…')
      : tickets
        ? tr('🖨 Printing receipt + buffet ticket…')
        : tr('🖨 Printing receipt…')
  );
  printSale(o, tab ? 'ticket' : 'both').catch((e) =>
    toast(e.message + tr(' — you can print again from the window that opened.'), 'err')
  );
}

// Opens the cash drawer after cash was taken (a cash sale, a tab paid in cash). Desktop app only, only when the setting is on, and it never holds up the sale:
// if the drawer can't open the cashier just gets a short message and carries on.
function kickDrawer() {
  if (!window.kurDesktop?.openDrawer || state.settings.open_drawer_on_cash === '0') return;
  window.kurDesktop
    .openDrawer(state.settings.printer)
    .then((r) => {
      if (!r || !r.ok)
        toast(tr('The drawer did not open: ') + (r?.error || tr('check the receipt printer')), 'err');
    })
    .catch(() => {});
}

// An edited order prints a change slip: say so if it did not come out.
function checkChangePrinting(o) {
  if (!o.print_jobs?.length) return;
  const warn = () =>
    toast(
      say(
        'Check the printers and confirm staff received the change for order',
        'راجع الطابعات وتأكد أن العاملين استلموا التعديل على الطلب'
      ) +
        ' ' +
        orderNo(o.number),
      'err',
      10000
    );
  const check = async (remaining) => {
    try {
      const jobs = await api('/api/orders/' + o.id + '/print?jobs=' + o.print_jobs.join(','));
      if (jobs.length !== o.print_jobs.length || jobs.some((j) => ['uncertain', 'failed'].includes(j.status)))
        return warn();
      if (jobs.some((j) => ['queued', 'sending'].includes(j.status))) {
        if (!remaining) return warn();
        setTimeout(() => check(remaining - 1), 1500);
      }
    } catch {
      warn();
    }
  };
  setTimeout(() => check(12), 1000);
}
