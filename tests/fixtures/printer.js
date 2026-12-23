'use strict';
const store = require('../../server');
const jobs = [];
let failTicket = true;
global.kurPrintOrderSlip = async (job, opts) => {
  jobs.push({ ...job, opts });
  if (job.title.startsWith('barista-') && failTicket) {
    failTicket = false;
    throw new Error('Printer out of paper');
  }
};
process.on('message', msg => {
  if (msg.startPrinting) store.startRemotePrinting();
  process.send(msg.jobs ? jobs : { ok: true });
});
