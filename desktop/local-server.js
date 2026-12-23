'use strict';
const http = require('node:http');
const net = require('node:net');
const { app } = require('electron');
// if something else already uses the port, take the next free one instead of failing to start. Both the IPv4 and the IPv6 address are checked:
// another program (a website being built on this PC) listening on IPv6 port 3000 left 127.0.0.1:3000 free, so crft Play started — and the window showed that program.
const portFree = (p, host) =>
  new Promise((res) => {
    const s = net.createServer();
    s.once('error', (e) => res(host === '::' && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(e.code)));
    s.once('listening', () => s.close(() => res(true)));
    s.listen(p, host);
  }); // no IPv6 on this PC = nothing can be there
async function freePort(start) {
  for (let p = start; p <= start + 40; p++)
    if ((await portFree(p, '127.0.0.1')) && (await portFree(p, '::'))) return p;
  return start;
}

function waitForServer(PORT, onReady) {
  // wait until the local server answers, then open the window
  const tryOpen = (n) =>
    http
      .get({ port: PORT, path: '/api/public/info' }, (r) => {
        r.resume();
        onReady();
      })
      .on('error', () => {
        if (n > 80) app.quit();
        else setTimeout(() => tryOpen(n + 1), 150);
      });
  tryOpen(0);
}
module.exports = { freePort, waitForServer };
