'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, shell, ipcMain } = require('electron');
const { receiptPrinter, drawerSend } = require('./printer-transport');
// ---------- printing ----------
// The page sends finished HTML "jobs" (customer receipt, buffet ticketâ€¦). Each one is rendered in a hidden window and sent to the printer â€”
// silently to the chosen printer (or the Windows default), or with the print window if the user picked "Ask each time".
// If KUR_PRINT_PDF_DIR is set (testing), jobs are saved there as PDFs instead of being printed.
function registerPrinting() {
  ipcMain.handle('kur:printers', async (e) =>
    (await e.sender.getPrintersAsync()).map((p) => ({
      name: p.name,
      label: p.displayName || p.name,
      isDefault: !!p.isDefault,
    }))
  );
  ipcMain.handle('kur:print', (e, jobs, opts) => printJobs(e.sender, jobs, opts));
}
async function printJobs(sender, jobs, opts = {}) {
  opts = opts || {};
  const results = [];
  // "Straight to the receipt printer": crft Play draws the slip as a picture and sends it in the receipt printers' own language (ESC/POS), so the
  // Windows driver cannot garble it (a wrong or Chinese driver prints Chinese letters). A4 pages and "Ask each time" still use the Windows print window.
  const direct = opts.direct && !opts.a4 && opts.printer !== '__ask';
  let printer = '';
  if (direct) {
    try {
      printer = await receiptPrinter(sender, opts.printer);
    } catch {
      /* reported below */
    }
  }
  for (const job of Array.isArray(jobs) ? jobs : []) {
    let r;
    if (!direct && opts.a4)
      r = await printOne(job, opts); // the Windows print window waits for the person: no time limit
    else if (!direct) r = await printTimed(printOne(job, opts));
    else if (!printer)
      r = { ok: false, error: 'No printer chosen — pick the receipt printer in Settings → Printing' };
    else r = await printTimed(printDirect(job, opts, printer));
    if (!r.ok) printLog(`print failed (${job.title || 'slip'}${printer ? ' → ' + printer : ''}): ${r.error}`);
    results.push(r);
  }
  return results;
}
// a slip must never hang silently: after 45 s it is reported as failed (shown on the till and written to crft Play's log)
const printTimed = (p) =>
  Promise.race([
    p,
    new Promise((r) =>
      setTimeout(
        () =>
          r({
            ok: false,
            error: 'The slip took too long to print — try again; if it keeps happening, restart the printer',
          }),
        45000
      )
    ),
  ]);
function printLog(msg) {
  try {
    const dir = path.join(process.env.KUR_DATA, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'play.log'), `[${new Date().toISOString()}] ${msg}\n`);
  } catch {
    /* logging must never stop printing */
  }
}
async function printOne(job, opts) {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(String(job.html || '')));
    await w.webContents.executeJavaScript(
      'Promise.all([...document.images].map(i => i.complete ? 1 : new Promise(r => { i.onload = i.onerror = r; })))'
    ); // wait for the logo
    if (process.env.KUR_PRINT_PDF_DIR) {
      const pdf = await w.webContents.printToPDF(
        opts.a4
          ? { pageSize: 'A4', printBackground: true }
          : {
              pageSize: { width: opts.paper === '58' ? 2.28 : 3.15, height: 8 },
              margins: { marginType: 'none' },
            }
      );
      fs.mkdirSync(process.env.KUR_PRINT_PDF_DIR, { recursive: true });
      const file = path.join(
        process.env.KUR_PRINT_PDF_DIR,
        `${Date.now()}-${String(job.title || 'print').replace(/[^\w-]+/g, '_')}.pdf`
      );
      fs.writeFileSync(file, pdf);
      return { ok: true, file };
    }
    if (opts.a4) {
      // reports and payslips: saved as an A4 PDF in Documents\crft Play Reports and opened. The lounge's only printer is the receipt printer
      // (usually the Windows default), and an A4 page sent through its driver came out as a slip of nonsense. From the PDF it can be kept, sent, or printed on a real printer.
      const pdf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
      const dir = path.join(app.getPath('documents'), 'crft Play Reports');
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date().toLocaleString('sv').replace(/:/g, '-').slice(0, 16);
      const file = path.join(dir, `${String(job.title || 'report').replace(/[^\w-]+/g, '_')} ${stamp}.pdf`);
      fs.writeFileSync(file, pdf);
      shell.openPath(file);
      return { ok: true, file };
    }
    const ask = opts.printer === '__ask';
    await new Promise((resolve, reject) =>
      w.webContents.print(
        {
          silent: !ask,
          printBackground: false,
          margins: { marginType: 'none' },
          ...(opts.printer && !ask ? { deviceName: opts.printer } : {}),
        },
        (ok, reason) => (ok ? resolve() : reject(new Error(reason || 'The printer did not accept the job')))
      )
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  } finally {
    if (!w.isDestroyed()) w.destroy();
  }
}

// "Straight to the receipt printer": the slip is drawn in a hidden window at the printer's own resolution (203 dpi = 8 dots per mm), turned into
// black-and-white dots and sent as an ESC/POS raster picture, which practically every 58/80 mm receipt printer understands. Any language prints right
// (it is a picture) and the Windows driver cannot change it. If KUR_PRINT_RAW_DIR is set (testing), the bytes and a preview are saved there instead.
const DOTS_PER_PX = 203 / 96;
async function printDirect(job, opts, printer) {
  const dots = opts.paper === '58' ? 384 : 576,
    viewH = 800;
  const w = new BrowserWindow({
    show: false,
    useContentSize: true,
    width: dots,
    height: viewH,
    enableLargerThanScreen: true,
    webPreferences: { sandbox: true, backgroundThrottling: false },
  });
  try {
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(String(job.html || '')));
    w.webContents.setZoomFactor(DOTS_PER_PX);
    await w.webContents.executeJavaScript(
      'Promise.all([...document.images].map(i => i.complete ? 1 : new Promise(r => { i.onload = i.onerror = r; })))'
    );
    await w.webContents.insertCSS('html, body { overflow: hidden !important; background: #fff !important }');
    const fullH = Math.ceil(
      await w.webContents.executeJavaScript(
        'Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)'
      )
    );
    // the page is taken in screen-sized pieces (a long slip can be taller than any screen) and joined into one picture, 1 bit per dot.
    // The visible height is MEASURED (Windows can make the hidden window a little taller than asked), and the pieces stop as soon as the page
    // cannot scroll any further — before, a slip taller than one piece could wait forever for a scroll position it could never reach, and that
    // receipt (and the same order made again) never printed.
    const rows = [];
    const rowBytes = dots / 8;
    const viewCss = Math.max(50, await w.webContents.executeJavaScript('window.innerHeight')); // what one capture holds (clientHeight can be the whole page)
    let lastTop = -1;
    for (let top = 0, pieces = 0; top < fullH && pieces < 500; pieces++) {
      await w.webContents.executeJavaScript(
        `window.scrollTo(0, ${top}); new Promise(r => { requestAnimationFrame(() => requestAnimationFrame(r)); setTimeout(r, 400); })`
      );
      const actualTop = await w.webContents.executeJavaScript('window.scrollY');
      if (actualTop <= lastTop + 0.5) break; // could not scroll any further: everything below was already in the last piece
      const skipCss = Math.max(0, top - actualTop); // the last piece cannot scroll fully: skip what was already taken
      let img = await w.webContents.capturePage();
      const sz = img.getSize();
      if (!sz.width) throw new Error('Could not draw the slip');
      img = img.resize({ width: dots, quality: 'best' });
      const { width: iw, height: ih } = img.getSize(),
        px = img.toBitmap();
      const from = Math.round(skipCss * DOTS_PER_PX),
        to = Math.min(ih, Math.round(Math.min(viewCss, fullH - actualTop) * DOTS_PER_PX));
      for (let y = from; y < to; y++) {
        const row = Buffer.alloc(rowBytes);
        for (let x = 0; x < Math.min(iw, dots); x++) {
          const i = (y * iw + x) * 4;
          if (px[i] * 0.114 + px[i + 1] * 0.587 + px[i + 2] * 0.299 < 200) row[x >> 3] |= 0x80 >> (x & 7);
        } // BGRA → black dot unless near-white (a lower cut-off drops the soft edges of letters and the slip prints faint)
        rows.push(row);
      }
      lastTop = actualTop;
      top = actualTop + viewCss;
    }
    while (rows.length > 1 && rows[rows.length - 1].every((b) => b === 0)) rows.pop(); // no long blank tail (the feed before the cut adds the margin)
    // ESC @ (reset) · the picture in bands (GS v 0) · feed 4 lines and cut (printers without a cutter simply ignore the cut)
    const parts = [Buffer.from([0x1b, 0x40])];
    for (let y = 0; y < rows.length; y += 128) {
      const band = rows.slice(y, y + 128);
      parts.push(
        Buffer.from([
          0x1d,
          0x76,
          0x30,
          0x00,
          rowBytes & 0xff,
          rowBytes >> 8,
          band.length & 0xff,
          band.length >> 8,
        ]),
        ...band
      );
    }
    parts.push(Buffer.from([0x1b, 0x64, 0x04, 0x1d, 0x56, 0x42, 0x00]));
    const bytes = Buffer.concat(parts);
    if (process.env.KUR_PRINT_RAW_DIR) {
      fs.mkdirSync(process.env.KUR_PRINT_RAW_DIR, { recursive: true });
      const base = path.join(
        process.env.KUR_PRINT_RAW_DIR,
        `${Date.now()}-${String(job.title || 'print').replace(/[^\w-]+/g, '_')}`
      );
      fs.writeFileSync(base + '.bin', bytes);
      const bmp = Buffer.alloc(dots * rows.length * 4, 255); // preview of exactly what the printer gets
      rows.forEach((r, y) => {
        for (let x = 0; x < dots; x++)
          if (r[x >> 3] & (0x80 >> (x & 7))) {
            const i = (y * dots + x) * 4;
            bmp[i] = bmp[i + 1] = bmp[i + 2] = 0;
          }
      });
      fs.writeFileSync(
        base + '.png',
        require('electron')
          .nativeImage.createFromBitmap(bmp, { width: dots, height: Math.max(1, rows.length) })
          .toPNG()
      );
      return { ok: true, file: base + '.bin', printer };
    }
    const text = String(await drawerSend(printer, bytes)).trim();
    return text === 'OK'
      ? { ok: true, printer }
      : { ok: false, error: text.split('\n').pop().slice(0, 200) || 'The printer did not accept the slip' };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  } finally {
    if (!w.isDestroyed()) w.destroy();
  }
}

// PDF files for the Telegram bot (the full stock, a shift, a report): the Arabic page is drawn by Chromium in a hidden window — so the letters join
// properly — and saved as an A4 PDF. Scripts are off in that window; the page is only the table the server built.
const reportPdf = async (html) => {
  await app.whenReady();
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  const f = path.join(app.getPath('temp'), `kur-pdf-${process.pid}-${Date.now()}.html`);
  try {
    fs.writeFileSync(f, html, 'utf8');
    await w.loadFile(f);
    return await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
  } finally {
    w.destroy();
    fs.rm(f, () => {});
  }
};

module.exports = { registerPrinting, printJobs, reportPdf };
