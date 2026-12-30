'use strict';
// A lounge whose internet is cut, for one process (loaded before it with --require): only this computer's own addresses answer, which is where
// the pretend PlayStations are. Anything else fails at once, as it does with no line, and is named in the log.
const dgram = require('node:dgram');
const net = require('node:net');
const near = (host) => !host || host === 'localhost' || host === '::1' || /^127\./.test(host);
const cut = (host) => {
  console.error(`no internet: ${host}`);
  return Object.assign(new Error(`connect ENETUNREACH ${host}`), { code: 'ENETUNREACH' });
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const to = Array.isArray(args[0]) ? args[0][0] : args[0],
    host = to && typeof to === 'object' ? (to.path ? '' : to.host) : args[1];
  if (typeof host !== 'string' || near(host)) return connect.apply(this, args);
  process.nextTick(() => this.destroy(cut(host)));
  return this;
};
const send = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function (...args) {
  const host = args.find((x, i) => i > 0 && typeof x === 'string'),
    done = args.at(-1);
  if (near(host)) return send.apply(this, args);
  const error = cut(host);
  process.nextTick(() => (typeof done === 'function' ? done(error) : this.emit('error', error)));
};
