'use strict';

// The database owns the print queue. Only the desktop process connects it to a physical printer.
const orderSlips = require('./public/order-slips');

module.exports = function createOrderPrinting({
  db,
  addCol,
  route,
  tx,
  orderFull,
  getSettings,
  viaCafePrinter,
  broadcast,
  HttpError,
  messageText,
  logError,
  printSlip,
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS order_print_jobs (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, copy TEXT NOT NULL, title TEXT NOT NULL,
  html TEXT, paper TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_print_job_status ON order_print_jobs(status,id);
CREATE INDEX IF NOT EXISTS idx_print_job_order ON order_print_jobs(order_id,copy,id);`);
  addCol('order_print_jobs', 'change_slip', 'INTEGER NOT NULL DEFAULT 0');
  let printReady = false,
    printing = false;
  function startRemotePrinting() {
    // A crash after spool submission leaves delivery uncertain. Staff can reprint that slip.
    db.prepare("UPDATE order_print_jobs SET status='uncertain', html=NULL WHERE status='sending'").run();
    printReady = true;
    scheduleRemotePrint();
  }

  const nextJob = db.prepare("SELECT * FROM order_print_jobs WHERE status='queued' ORDER BY id LIMIT 1");
  const markSending = db.prepare("UPDATE order_print_jobs SET status='sending' WHERE id=?");
  const finishJob = db.prepare('UPDATE order_print_jobs SET status=?, error=?, html=NULL WHERE id=?');
  const insertJob = db.prepare(
    'INSERT INTO order_print_jobs(order_id,copy,title,html,paper,change_slip) VALUES(?,?,?,?,?,?)'
  );

  function resolvePrinter(settings, job) {
    let printer = settings.printer;
    if (job.copy.startsWith('ticket')) printer = settings.ticket_printer || printer;
    if (job.copy.startsWith('ticket:')) {
      const stationId = job.copy.slice('ticket:'.length);
      const station = orderSlips.stationList(settings).find((station) => station.id === stationId);
      printer = station?.printer || printer;
    }
    // Required slips use the Windows default when interactive printer selection is enabled.
    return job.change_slip && printer === '__ask' ? '' : printer;
  }

  async function sendJob(job) {
    markSending.run(job.id);
    let error = '';
    try {
      const settings = getSettings();
      await printSlip(
        { title: job.title, html: job.html },
        {
          printer: resolvePrinter(settings, job),
          paper: job.paper,
          direct: settings.print_mode !== 'driver',
        }
      );
    } catch (err) {
      error = String(err.message || err);
      logError('remote printer', job.title, error);
    }
    finishJob.run(error ? 'failed' : 'sent', error, job.id);
  }

  // Run after the current transaction commits. A rollback leaves nothing for the worker.
  function scheduleRemotePrint() {
    if (!printReady || printing) return;
    printing = true;
    setImmediate(async () => {
      try {
        let job;
        while ((job = nextJob.get())) await sendJob(job);
      } finally {
        printing = false;
      }
    });
  }

  function queueOrderSlips(req, order, which, manual = false) {
    if (!viaCafePrinter(req) || !order.items.length) return order;
    const settings = getSettings();
    // The cashier can queue just the customer copy later through the manual print action.
    if (!manual && settings.ask_receipt === '1' && !order.staff_drink) {
      if (which === 'customer' || !usesKitchen(order, settings)) return order;
      which = 'ticket';
    }
    if (manual || settings.auto_print === '1') enqueueSlips(order, which, settings);
    return order;
  }

  function queueNewOrder(req, order, { payment, fromPhone }) {
    if (payment || order.account_id || order.delivery) {
      queueOrderSlips(req, order, orderSlips.isTabOrder(order) ? 'ticket' : 'both');
    } else if ((fromPhone || order.table_id) && order.prep !== 'held') {
      queueOrderSlips(req, order, 'ticket');
    }
  }

  function usesKitchen(order, settings) {
    return settings.business_type !== 'supermarket' || !!order.table_id;
  }

  // Store the rendered documents, so later edits cannot change a queued ticket.
  function enqueueSlips(order, which, settings, { required = false, ids } = {}) {
    const kitchen = usesKitchen(order, settings);
    const jobs = [];
    if (!kitchen || which !== 'ticket') {
      jobs.push({ copy: 'customer', doc: orderSlips.render(order, 'customer', settings) });
    }
    if (kitchen && which !== 'customer') jobs.push(...orderSlips.ticketJobs(order, settings));
    for (const { copy, doc } of jobs) {
      const result = insertJob.run(order.id, copy, doc.title, doc.html, settings.paper, Number(required));
      ids?.push(Number(result.lastInsertRowid));
    }
    scheduleRemotePrint();
  }

  // Changes print once from the café PC regardless of the requesting device or sale preferences.
  function queueChangeSlips(order, which, settings, ids) {
    enqueueSlips(order, which, settings, { required: true, ids });
  }

  // A station that lost all its items needs a stop ticket instead of an empty replacement.
  function printEditedOrder(order, previousItems = []) {
    const settings = getSettings(),
      ids = [];
    const kitchen = order.prep !== 'held' && usesKitchen(order, settings);
    const changed = { ...order, edited: true, changed_at: new Date().toISOString().slice(0, 19) };
    if (kitchen && previousItems.length) {
      const stations = new Set(orderSlips.stationList(settings).map((s) => s.id));
      const station = (i) => (stations.has(i.station) ? i.station : '');
      const active = new Set(order.items.map(station));
      const removed = previousItems.filter((i) => !active.has(station(i)));
      if (removed.length)
        queueChangeSlips(
          { ...changed, items: removed, cancellation: 'partial', cancelled_at: changed.changed_at },
          'ticket',
          settings,
          ids
        );
    }
    queueChangeSlips(changed, kitchen ? 'both' : 'customer', settings, ids);
    order.print_jobs = ids;
    return order;
  }
  route('GET', '/api/orders/:id/print', ['cashier'], ({ params, query }) => {
    if (query.jobs) {
      const ids = String(query.jobs).split(',').map(Number).filter(Number.isSafeInteger);
      return db
        .prepare(
          'SELECT copy,status,error FROM order_print_jobs WHERE order_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY id'
        )
        .all(Number(params.id), JSON.stringify(ids));
    }
    return db
      .prepare(
        `
  SELECT copy, status, error FROM order_print_jobs WHERE id IN (
    SELECT MAX(id) FROM order_print_jobs WHERE order_id=? GROUP BY copy
  ) ORDER BY copy`
      )
      .all(Number(params.id));
  });
  route('POST', '/api/orders/:id/print', ['cashier'], ({ req, params, body }) => {
    if (!viaCafePrinter(req))
      throw new HttpError(
        400,
        messageText('This computer prints by itself — the café printer queue is for other devices')
      );
    const o = orderFull(Number(params.id));
    if (!o) throw new HttpError(404, messageText('Order not found'));
    if (!o.items.length || !['customer', 'ticket', 'both'].includes(body.which))
      throw new HttpError(400, messageText('Choose a receipt or ticket'));
    o.edited = !!o.edit_log && body.edited === true;
    tx(() => queueOrderSlips(req, o, body.which, true));
    return { ok: true };
  });

  // Cancellation tickets use the same durable queue on the till and on tablets.
  // Keep the affected quantities before a partial return deletes or shrinks a line.
  db.exec(`CREATE TABLE IF NOT EXISTS kitchen_notices (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now')), payload TEXT NOT NULL, seen_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_kitchen_open ON kitchen_notices(created_at) WHERE seen_by IS NULL;`);
  function kitchenNotice(o, want, jobIds) {
    const s = getSettings();
    if (!usesKitchen(o, s) || !['waiting', 'preparing', 'ready'].includes(o.prep)) return;
    const order = orderFull(o.id);
    if (order.delivery && ['delivered', 'failed'].includes(order.delivery.stage)) return;
    // Older refunds should never stop a new order with a reused daily number.
    if (
      o.payment_status === 'paid' &&
      !db.prepare("SELECT ? >= datetime('now','-12 hours') ok").get(o.created_at).ok
    )
      return;
    const items = order.items
      .filter((i) => !want || want.get(i.id) > 0)
      .map((i) => ({
        name: i.name,
        qty: want ? want.get(i.id) : i.qty,
        station: i.station,
        to_go: i.to_go,
        note: i.note,
        options: i.options.map((x) => ({ name: x.name })),
      }));
    if (!items.length) return;
    // Kitchen staff saw the original ticket before a bill was split for payment.
    let source = o;
    while (source.split_from && source.split_from < source.id) {
      const previous = db
        .prepare('SELECT id,number,split_from FROM orders WHERE id=?')
        .get(source.split_from);
      if (!previous) break;
      source = previous;
    }
    const parent = source.id !== o.id ? source.number : null;
    const split =
      parent ||
      db.prepare("SELECT 1 FROM orders WHERE split_from=? AND status!='cancelled' LIMIT 1").get(o.id);
    const notice = {
      number: o.number,
      table_name: order.table_name,
      parent,
      cancellation: want || split ? 'partial' : 'full',
      items,
    };
    const result = db
      .prepare('INSERT INTO kitchen_notices(order_id,payload) VALUES(?,?)')
      .run(o.id, JSON.stringify(notice));
    queueChangeSlips(
      { ...order, ...notice, cancelled_at: new Date().toISOString().slice(0, 19) },
      'ticket',
      s,
      jobIds
    );
    return { id: Number(result.lastInsertRowid), printing: true };
  }
  route('GET', '/api/prep/cancellations', ['cashier'], () =>
    db
      .prepare(
        `SELECT id,created_at,payload FROM kitchen_notices
    WHERE seen_by IS NULL AND created_at>=datetime('now','-12 hours') ORDER BY id DESC`
      )
      .all()
      .map(({ id, created_at, payload }) => ({ id, created_at, ...JSON.parse(payload) }))
  );
  route('POST', '/api/prep/cancellations/:id/ack', ['cashier'], ({ params, user }) => {
    const seen = db
      .prepare('UPDATE kitchen_notices SET seen_by=? WHERE id=? AND seen_by IS NULL')
      .run(user.id, Number(params.id));
    if (seen.changes) broadcast('prep');
    return { ok: true };
  });

  return {
    startRemotePrinting,
    queueOrderSlips,
    queueNewOrder,
    queueChangeSlips,
    printEditedOrder,
    kitchenNotice,
  };
};
