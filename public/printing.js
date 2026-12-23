'use strict';

/* ------------------------------ printing: customer receipt + barista ticket ------------------------------ */
// The customer receipt and the barista ticket can be printed independently.
const { printCss, parseOffer, isTabOrder } = CafeSlips;
const slipLogo = () => CafeSlips.slipLogo(state.settings);
// A4 documents (reports, payslips): the desktop app saves them as a PDF (Documents\crft Play Reports) and opens it — never the receipt printer
const A4_CSS = `@page { size: A4; margin: 14mm } html, body { margin: 0 } body { font: 12px/1.45 'Segoe UI', Arial, sans-serif; color: #000 } h1 { font-size: 20px; margin: 0 0 4px } h2 { font-size: 14px; margin: 16px 0 4px } table { width: 100%; border-collapse: collapse } td, th { padding: 3px 6px; border-bottom: 1px solid #ccc; text-align: start } .right { text-align: end } tr.b td { font-weight: 700 } .muted { color: #666 } small { color: #555 } .nowrap { white-space: nowrap } tr { break-inside: avoid } h2 { break-after: avoid } table.small { font-size: 10.5px } table.small td, table.small th { padding: 3px 4px } .sale-table td,.sale-table th { overflow-wrap:anywhere; max-width:165px } .sale-table .right { font-variant-numeric:tabular-nums } h3 { break-after:avoid }`;
// in a browser (the owner's web address) the café computer makes the PDF and it is downloaded — the print window there went to the receipt printer.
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
function showCafePrinter(modalEl, id) {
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
        queued: 'Queued for the café printer',
        sending: 'Sending to the café printer',
        sent: 'Sent to the café printer',
        failed: 'Printing failed',
        uncertain: 'Check the printer before reprinting',
      };
      const stName = (c) => CafeSlips.stationList(state.settings).find((x) => 'ticket:' + x.id === c)?.name;
      el.textContent = jobs
        .map(
          (j) =>
            (j.copy === 'customer'
              ? tr('Customer receipt')
              : stName(j.copy)
                ? ui`Ticket — ${stName(j.copy)}`
                : tr('Barista ticket')) +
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
  if (isSupermarket() && !o.table_id) which = 'customer'; // a table's order still needs its barista ticket
  const s = state.settings,
    paper = s.paper === '58' ? '58' : '80';
  if (state.settings.remote_printer) {
    await api(`/api/orders/${o.id}/print`, 'POST', { which, edited: !!o.edited });
    for (const el of $$('[data-print-order]')) if (el.dataset.printOrder === String(o.id)) el.refresh();
    toast(tr('Queued for the café printer'));
    return;
  }
  const copies = which === 'both' ? ['customer', 'ticket'] : [which];
  // the barista ticket goes to its own printer when one is chosen (Settings → Receipts & printer), else with the receipt; with 🍽 kitchen & bar
  // stations each station gets a ticket with only its own lines, on its own printer
  const jobs = copies.flatMap((copy) =>
    copy === 'ticket'
      ? CafeSlips.ticketJobs(o, s)
      : [{ copy, printer: s.printer, doc: CafeSlips.render(o, copy, s) }]
  );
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
  if (asksForReceipt(order)) {
    if (copy === 'customer' || (isSupermarket() && !order.table_id)) return;
    copy = 'ticket';
  }
  printSale(order, copy).catch((error) => toast(error.message, 'err'));
}

function autoPrint(o) {
  // runs by itself right after a sale
  if (state.settings.auto_print !== '1' || !window.kurDesktop || !o.items.length) return; // an "amount only" Talabat order has nothing to print
  if (asksForReceipt(o)) return autoPrintCopy(o, 'ticket');
  const tab = isTabOrder(o); // tab orders need only the barista ticket; Talabat orders get the customer receipt too (it goes in the bag)
  if (!isSupermarket())
    toast(tab ? tr('🖨 Printing barista ticket…') : tr('🖨 Printing receipt + barista ticket…'));
  printSale(o, tab ? 'ticket' : 'both').catch((e) =>
    toast(e.message + tr(' — you can print again from the window that opened.'), 'err')
  );
}

// Opens the cash drawer after cash was taken (a cash sale, Delivery cash, a tab paid in cash). Desktop app only, only when the setting is on, and it never holds up the sale:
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
