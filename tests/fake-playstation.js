'use strict';
// A PlayStation for the tests: it answers on 127.0.0.x the way a console does on the lounge's network, and refuses what a console refuses.
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const net = require('node:net');
const { parts } = require('../backend/lounge/playstation/protocol');

module.exports = async function fakePlayStation({ address, type = 'PS5', version = '09400000', id, name, on = true }) {
  const kind = parts.TYPES[type], device = { type, version };
  const ps = {
    id, on, name, type, address, silent: false, stubborn: false, // silent = fully off; stubborn = it does not go into rest mode
    pin: null, account: null, regist: crypto.randomBytes(4).toString('hex'), key: crypto.randomBytes(16), wakes: 0, rests: 0, refused: [],
  };
  const registKey = Buffer.from(ps.regist).toString('hex'); // the key is itself text: 8 hex letters
  const sockets = new Set();

  const find = dgram.createSocket('udp4');
  find.on('message', (raw, from) => {
    if (ps.silent) return;
    const text = raw.toString();
    if (!text.includes(`device-discovery-protocol-version:${kind.version}\n`)) return;
    if (text.startsWith('SRCH * HTTP/1.1\n'))
      find.send(`HTTP/1.1 ${ps.on ? '200 Ok' : '620 Server Standby'}\nhost-id:${id}\nhost-type:${type}\nhost-name:${ps.name}\nhost-request-port:997\ndevice-discovery-protocol-version:${kind.version}\nsystem-version:${version}\n`, from.port, from.address);
    if (text.startsWith('WAKEUP * HTTP/1.1\n')) {
      if (!text.includes(`user-credential:${BigInt('0x' + ps.regist)}\n`)) return ps.refused.push('wake');
      if (!ps.on) { ps.wakes++; setTimeout(() => { ps.on = true; }, 120); }
    }
  });
  const link = dgram.createSocket('udp4');
  let asked = false;
  link.on('message', (raw, from) => { if (ps.pin && raw.toString() === kind.search) { asked = true; link.send(kind.answer + '\0', from.port, from.address); } });

  const answer = (socket, status, headers = {}, body = Buffer.alloc(0)) => socket.write(Buffer.concat([Buffer.from(`HTTP/1.1 ${status}\r\n${Object.entries({ ...headers, 'Content-Length': body.length }).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`), body]));
  const refuse = (socket, what, reason) => { ps.refused.push(what); answer(socket, '403 Forbidden', { 'RP-Application-Reason': reason }); socket.end(); };
  let nonce = null;
  function request(socket, head, body) {
    const [first, ...lines] = head.split('\r\n'), [method, path] = first.split(' ');
    const h = Object.fromEntries(lines.map(l => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
    if (h['rp-version'] !== parts.dialect(device).name) return refuse(socket, 'version', '80108b11');
    if (method === 'POST' && /\/(rgst|regist)$/.test(path)) {
      if (!ps.pin || !asked) return refuse(socket, 'not linking', '80108b10');
      // the PIN is only on this side: the request opens with it or not at all. The request number is found back from the first 480 bytes.
      const mine = readPairing(device, ps.pin, body);
      if (!mine || mine.who['Np-AccountId'] !== ps.account) return refuse(socket, 'pin', '80108b09');
      const reply = Buffer.from(`AP-Ssid: \r\n${type}-Nickname: ${ps.name}\r\n${type}-RegistKey: ${registKey}\r\nRP-KeyType: 2\r\nRP-Key: ${ps.key.toString('hex')}\r\n`);
      ps.pin = null; // good once
      return answer(socket, '200 OK', {}, mine.lock(reply)), socket.end();
    }
    if (h['rp-registkey'] === registKey && /\/(init|session)$/.test(path)) { nonce = crypto.randomBytes(16); answer(socket, '200 OK', { 'RP-Nonce': nonce.toString('base64') }); return socket.end(); }
    if (/\/ctrl$/.test(path) && nonce) {
      const codec = parts.sessionCodec(device, ps.key, nonce); // what one side locks as its nth, the other opens as its nth
      const undo = k => { const n = undo.n = (undo.n ?? -1) + 1; return crypto.createDecipheriv('aes-128-cfb', parts.sessionKey(device, ps.key, nonce), parts.initVector(device, parts.sessionNonce(device, nonce), n)).update(Buffer.from(h[k], 'base64')); };
      const auth = undo('rp-auth'), did = undo('rp-did'), system = undo('rp-ostype').toString();
      if (auth.subarray(0, 8).toString() !== ps.regist || did.length !== 32 || system !== 'Win10.0.0') return refuse(socket, 'auth', '80108bff');
      answer(socket, '200 OK', { 'RP-Server-Type': codec.encode(Buffer.alloc(16, 1)).toString('base64') });
      socket.control = true;
      const alive = Buffer.alloc(8); alive.writeUInt16BE(0xfe, 4); setTimeout(() => socket.destroyed || socket.write(alive), 60);
      return;
    }
    refuse(socket, path, '80108bff');
  }
  function control(socket, type_) {
    if (type_ === 0x1fe) return;
    if (type_ === 5) { const r = Buffer.alloc(9); r.writeUInt32BE(1); r.writeUInt16BE(5, 4); socket.write(r); }
    if (type_ === 0x50) { ps.rests++; if (ps.stubborn) return; setTimeout(() => { ps.on = false; socket.end(); }, 100); }
  }
  const server = net.createServer(socket => {
    if (ps.silent || !ps.on) return socket.destroy();
    sockets.add(socket);
    let data = Buffer.alloc(0);
    socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket));
    socket.on('data', d => {
      data = Buffer.concat([data, d]);
      if (!socket.control) {
        const at = data.indexOf('\r\n\r\n');
        if (at < 0) return;
        const head = data.subarray(0, at).toString('latin1'), size = Number(/content-length: (\d+)/i.exec(head)?.[1] || 0);
        if (data.length < at + 4 + size) return;
        const body = data.subarray(at + 4, at + 4 + size);
        data = data.subarray(at + 4 + size);
        request(socket, head, body);
      }
      while (socket.control && data.length >= 8) { const size = data.readUInt32BE(), t = data.readUInt16BE(4); data = data.subarray(8 + size); control(socket, t); }
    });
  });
  await new Promise((ok, no) => { find.once('error', no); find.bind(kind.port, address, ok); });
  await new Promise((ok, no) => { link.once('error', no); link.bind(parts.PORT, address, ok); });
  await new Promise((ok, no) => { server.once('error', no); server.listen(parts.PORT, address, ok); });
  ps.showCode = (pin, account) => { asked = false; [ps.pin, ps.account] = [pin, account]; };
  ps.close = () => { for (const s of sockets) s.destroy(); find.close(); link.close(); return new Promise(r => server.close(r)); };
  return ps;
};

// the console's half of pairing (PS5, and PS4 from system 8.0): take the hidden number out of the first 480 bytes, and open the rest with the PIN
function readPairing(device, pin, body) {
  const KEYS = require('../backend/lounge/playstation/keys');
  const hidden = Buffer.concat([body.subarray(0x191, 0x199), body.subarray(0xc7, 0xcf)]), aero = KEYS.aero[device.type], add = device.type === 'PS5' ? 0xd3 : 0x29;
  const nonce = Buffer.from(Array.from({ length: 16 }, (_, i) => ((hidden[i] - add - i) & 0xff) ^ aero[i * 0x20 + (body[0] >> 3)]));
  const key = parts.pinKey(device, Number(pin), body[0x18d] & 0x1f), iv = parts.initVector(device, nonce, 0);
  const text = crypto.createDecipheriv('aes-128-cfb', key, iv).update(body.subarray(480)).toString('latin1');
  if (!text.startsWith('Client-Type: ')) return null;
  const who = Object.fromEntries(text.trim().split('\r\n').map(l => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
  return { who, lock: data => crypto.createCipheriv('aes-128-cfb', key, iv).update(data) };
}
