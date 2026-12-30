'use strict';

/* 🎮 Talking to a PS4 or PS5 over the lounge's own network, the way Sony's Remote Play app does: find it, pair with it once, turn it on, and
   put it into rest mode. Node's own modules only.

   The messages follow playactor (https://github.com/dhleong/playactor), used under the ISC licence:
   Copyright (c) Daniel Leong. Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby
   granted, provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE
   AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE. */
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const KEYS = require('./keys');

const TYPES = {
  PS4: { port: 987, version: '00020020', search: 'SRC2', answer: 'RES2' },
  PS5: { port: 9302, version: '00030010', search: 'SRC3', answer: 'RES3' },
};
const PORT = 9295; // pairing and control, on both
const USER_AGENT = 'remoteplay Windows';
const CLIENT_TYPE = 'dabfa2ec873de5839bee8d3f4c0239c4282c07c25c6077a2931afcf0adc0d34f';

// what went wrong, for the screens to say in their own words: network | pin | account | busy | crashed | version | refused | sony
class ConsoleError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

// ---------- which Remote Play the console speaks ----------
function dialect({ type, version }) {
  if (type === 'PS5') return { name: '1.0', hmac: '464687b349ca8ce859c5270f5d7a69d6', modern: true };
  const system = parseInt(version, 10) || 0;
  if (system >= 8000000) return { name: '10.0', hmac: '20d66f5904ea7c14e557ffc52e488ac8', modern: true };
  return { name: system >= 7000000 ? '9.0' : '8.0', hmac: 'ac078883c83a1fe811463af39ee3e377', modern: false };
}
const pathFor = (device, modern, legacy) =>
  dialect(device).modern ? `/sie/${device.type.toLowerCase()}/rp/sess/${modern}` : `/sce/rp/${legacy}`;

// ---------- the keys ----------
const LEGACY_PIN = Buffer.from('3f1cc4b6dcbb3ecc50baedef9734c7c9', 'hex');
const ECHO_A = Buffer.from('0149879b65398b394b3a8d48c30aef51', 'hex');
const ECHO_B = Buffer.from('e1ec9c3addbd0885fc0e1d789032c004', 'hex');
const bytes16 = (make) => Buffer.from(Array.from({ length: 16 }, (_, i) => make(i) & 0xff));

function initVector(device, nonce, counter) {
  const count = Buffer.alloc(8);
  count.writeBigUInt64BE(BigInt(counter));
  return crypto
    .createHmac('sha256', Buffer.from(dialect(device).hmac, 'hex'))
    .update(nonce)
    .update(count)
    .digest()
    .subarray(0, 16);
}
function pinKey(device, pin, offset) {
  const key = dialect(device).modern
      ? bytes16((i) => KEYS.init[device.type][(i * 0x20 + offset) % KEYS.init[device.type].length])
      : Buffer.from(LEGACY_PIN),
    at = dialect(device).modern ? 12 : 0;
  for (let i = 0; i < 4; i++) key[at + i] ^= (pin >> (24 - i * 8)) & 0xff;
  return key;
}
function sessionKey(device, rpKey, nonce) {
  if (!dialect(device).modern) return bytes16((i) => (rpKey[i] - i + 0x34) ^ ECHO_B[i] ^ nonce[i]);
  const mix = KEYS.seed[device.type].subarray((nonce[7] >> 3) * 0x70);
  return device.type === 'PS5'
    ? bytes16((i) => ((rpKey[i] + 0x18 + i) ^ nonce[i]) ^ mix[i])
    : bytes16((i) => ((mix[i] ^ rpKey[i]) + 0x21 + i) ^ nonce[i]);
}
function sessionNonce(device, nonce) {
  if (!dialect(device).modern) return bytes16((i) => (nonce[i] - i - 0x27) ^ ECHO_A[i]);
  const mix = KEYS.nonce[device.type].subarray((nonce[0] >> 3) * 0x70);
  return device.type === 'PS5'
    ? bytes16((i) => (nonce[i] - 0x2d - i) ^ mix[i])
    : bytes16((i) => (nonce[i] + 0x36 + i) ^ mix[i]);
}
const cipher = (key, iv, data) => crypto.createCipheriv('aes-128-cfb', key, iv).update(data);
const decipher = (key, iv, data) => crypto.createDecipheriv('aes-128-cfb', key, iv).update(data);

// one conversation: everything said has its own number, counted apart in each direction
function sessionCodec(device, rpKey, serverNonce) {
  const key = sessionKey(device, rpKey, serverNonce),
    nonce = sessionNonce(device, serverNonce);
  let said = 0,
    heard = 0;
  return {
    encode: (data) => cipher(key, initVector(device, nonce, said++), data),
    decode: (data) => decipher(key, initVector(device, nonce, heard++), data),
  };
}

// the pairing request: 480 bytes with this request's own number hidden in them, then who is asking, locked with the PIN on the TV
function pairingRequest(device, pin, accountId, nonce = crypto.randomBytes(16)) {
  const { modern } = dialect(device),
    front = Buffer.alloc(480, 'A');
  const key = pinKey(device, parseInt(pin, 10), front[0x18d] & 0x1f),
    iv = initVector(device, nonce, 0);
  if (modern) {
    const aero = KEYS.aero[device.type],
      add = device.type === 'PS5' ? 0xd3 : 0x29,
      hidden = bytes16((i) => (nonce[i] ^ aero[i * 0x20 + (front[0] >> 3)]) + add + i);
    hidden.copy(front, 0xc7, 8, 16);
    hidden.copy(front, 0x191, 0, 8);
  } else bytes16((i) => (nonce[i] - i - 0x29) ^ ECHO_B[i]).copy(front, 0x11c);
  const who = `Client-Type: ${modern ? CLIENT_TYPE : 'Windows'}\r\nNp-AccountId: ${accountId}\r\n`;
  return {
    body: Buffer.concat([front, cipher(key, iv, Buffer.from(who))]),
    open: (answer) => decipher(key, iv, answer),
  };
}

// ---------- finding consoles ----------
const message = (type, version, data = {}) =>
  Buffer.from(
    `${type} * HTTP/1.1\n${Object.entries(data)
      .map(([k, v]) => `${k}:${v}\n`)
      .join('')}device-discovery-protocol-version:${version}\n`
  );
function readAnswer(raw, address) {
  const [first, ...lines] = raw.toString().split('\n');
  if (!first.startsWith('HTTP')) return null;
  const d = {};
  for (const line of lines) {
    const at = line.indexOf(':');
    if (at > 0) d[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  if (!d['host-id'] || !TYPES[d['host-type']]) return null;
  return {
    id: d['host-id'],
    name: d['host-name'] || d['host-type'],
    type: d['host-type'],
    version: d['system-version'] || '',
    address,
    on: first.split(' ')[1] !== '620', // 620 = rest mode
  };
}
// this PC's networks: a PC with Wi-Fi and a cable asks on both (255.255.255.255 leaves through one of them only)
function everyone() {
  const list = new Set(['255.255.255.255']);
  for (const nets of Object.values(os.networkInterfaces()))
    for (const n of nets || []) {
      if (n.family !== 'IPv4' || n.internal) continue;
      const mask = n.netmask.split('.').map(Number);
      list.add(
        n.address
          .split('.')
          .map((x, i) => (Number(x) | (~mask[i] & 255)) & 255)
          .join('.')
      );
    }
  return [...list];
}
// asks and listens for `ms`: the consoles that answered. One fully off, or with another network, does not answer.
// enough(found) → true ends the wait early
function look({ addresses = [], ask = true, ms = 1500, enough = null } = {}) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4'),
      found = new Map(),
      to = [...new Set([...addresses, ...(ask ? everyone() : [])])];
    let timers = [];
    const done = () => {
      for (const x of timers) clearTimeout(x);
      timers = null;
      try {
        socket.close();
      } catch {
        /* never opened */
      }
      resolve([...found.values()]);
    };
    const send = () => {
      for (const address of to)
        for (const { port, version } of Object.values(TYPES))
          socket.send(message('SRCH', version), port, address, () => {}); // no such network now: no answer
    };
    socket.on('error', () => timers && done());
    socket.on('message', (raw, from) => {
      const c = readAnswer(raw, from.address);
      if (!c || !timers) return;
      found.set(c.id, c);
      if (enough?.(found)) done();
    });
    socket.bind(0, () => {
      if (!timers) return;
      try {
        socket.setBroadcast(true);
      } catch {
        /* the known addresses are still asked */
      }
      send();
      timers.push(setTimeout(send, ms / 3)); // a lost packet is not a console that is off
    });
    timers.push(setTimeout(done, ms));
  });
}

// ---------- pairing ----------
function httpRequest(device, { path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: device.address,
        port: PORT,
        path,
        method,
        agent: false,
        timeout: 15000,
        headers: { 'User-Agent': USER_AGENT, 'Content-Length': body ? body.length : 0, ...headers },
      },
      (res) => {
        const parts = [];
        res.on('data', (x) => parts.push(x));
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode < 300) return resolve({ headers: res.headers, body: Buffer.concat(parts) });
          const why = String(res.headers['rp-application-reason'] || '').toLowerCase();
          reject(new ConsoleError(REASONS[why] || 'refused', `HTTP ${res.statusCode} ${why}`));
        });
      }
    );
    req.on('timeout', () => req.destroy(new ConsoleError('network', 'timed out')));
    req.on('error', (e) =>
      reject(e instanceof ConsoleError ? e : new ConsoleError('network', e.message))
    );
    req.end(body || undefined);
  });
}
const REASONS = {
  '80108b09': 'pin',
  '80108b02': 'account',
  '80108b10': 'busy',
  '80108b15': 'crashed',
  '80108b11': 'version',
};
// the console only takes a pairing request after being asked this way, and only while its "Link device" screen is open
function announce(device) {
  const { search, answer } = TYPES[device.type];
  // from the same port when it is free (the Remote Play app may be open on this PC), or any other
  const attempt = (port) => new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const end = (error) => {
      clearTimeout(limit);
      clearInterval(again);
      try {
        socket.close();
      } catch {
        /* never opened */
      }
      error ? reject(error) : resolve();
    };
    const send = () => socket.send(search, PORT, device.address, () => {});
    const limit = setTimeout(() => end(new ConsoleError('screen', 'no answer to the pairing search')), 8000);
    const again = setInterval(send, 1500);
    socket.on('error', (e) => end(Object.assign(new ConsoleError('network', e.message), { taken: e.code === 'EADDRINUSE' || e.code === 'EACCES' })));
    socket.on('message', (raw) => raw.toString().startsWith(answer) && end());
    socket.bind(port, send);
  });
  return attempt(PORT).catch((e) => {
    if (e.taken) return attempt(0);
    throw e;
  });
}
// → { regist_key, rp_key }: kept, and used from then on. The PIN is only good once.
async function pair(device, { pin, account }) {
  await announce(device);
  await delay(100); // some do not take the request the same moment
  const ask = pairingRequest(device, pin, account);
  const answer = await httpRequest(device, {
    path: pathFor(device, 'rgst', 'regist'),
    method: 'POST',
    headers: { 'RP-Version': dialect(device).name },
    body: ask.body,
  });
  const got = {};
  for (const line of ask.open(answer.body).toString().split('\r\n')) {
    const at = line.indexOf(':');
    if (at > 0) got[line.slice(0, at)] = line.slice(at + 1).trim();
  }
  const regist_key = got['PS5-RegistKey'] || got['PS4-RegistKey'],
    rp_key = got['RP-Key'];
  if (!/^[0-9a-f]{32}$/i.test(rp_key || '') || !/^([0-9a-f]{2}){1,16}$/i.test(regist_key || ''))
    throw new ConsoleError('refused', 'no keys in the pairing answer');
  return { regist_key, rp_key };
}

// ---------- on ----------
// the key, read as text, is a number written in hex; the wake message carries that number
const wakeCredential = (registKey) =>
  BigInt('0x' + Buffer.from(registKey, 'hex').toString('latin1').replace(/\0+$/, '')).toString();
function wake(device) {
  const { port, version } = TYPES[device.type];
  const packet = message('WAKEUP', version, {
    'app-type': 'r',
    'auth-type': 'R',
    'client-type': 'vr',
    model: 'w',
    'user-credential': wakeCredential(device.regist_key),
  });
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const end = (e) => {
      try {
        socket.close();
      } catch {
        /* closed already */
      }
      e ? reject(new ConsoleError('network', e.message)) : resolve();
    };
    socket.on('error', end);
    socket.send(packet, port, device.address, end);
  });
}

// ---------- off (rest mode) ----------
const packet = (type) => {
  const p = Buffer.alloc(8); // length of what follows (nothing), type, 0
  p.writeUInt16BE(type, 4);
  return p;
};
const STANDBY = packet(0x50),
  LOGIN = packet(0x05),
  ALIVE = packet(0x1fe);
// signIn: say who we are first. A console normally takes "rest mode" without it, and one that shows the "not turned off properly" message after a
// power cut never answers it; it is there for a console that did not go off the short way.
// settle: how long it may take to hang up once asked; whoever called then looks whether it went off.
async function standby(device, { signIn = false, ms = 15000, settle = 4000 } = {}) {
  const speaks = dialect(device).name;
  const init = await httpRequest(device, {
    path: pathFor(device, 'init', 'session'),
    headers: { 'RP-RegistKey': device.regist_key, 'RP-Version': speaks },
  });
  const nonce = Buffer.from(String(init.headers['rp-nonce'] || ''), 'base64');
  if (nonce.length !== 16) throw new ConsoleError('refused', 'no session number');
  const codec = sessionCodec(device, Buffer.from(device.rp_key, 'hex'), nonce);
  const lock = (data) => codec.encode(data).toString('base64');
  const auth = Buffer.alloc(16);
  Buffer.from(device.regist_key, 'hex').copy(auth);
  // the order matters: each value is locked with the next number
  const headers = {
    'RP-Auth': lock(auth),
    'RP-Version': speaks,
    'RP-Did': lock(Buffer.concat([Buffer.from('00180000000700400080', 'hex'), Buffer.alloc(22)])),
    'RP-ControllerType': '3',
    'RP-ClientType': '11',
    'RP-OSType': lock(Buffer.from('Win10.0.0')),
    'RP-ConPath': '1',
  };
  if (dialect(device).modern) {
    headers['RP-StartBitrate'] = lock(Buffer.alloc(4));
    headers['RP-StreamingType'] = lock(Buffer.from([1, 0, 0, 0]));
  }
  await new Promise((resolve, reject) => {
    const socket = net.connect({ host: device.address, port: PORT });
    let waiting = Buffer.alloc(0),
      ready = false,
      asked = false;
    const end = (e) => {
      clearTimeout(limit);
      socket.destroy();
      e ? reject(e instanceof ConsoleError ? e : new ConsoleError('network', e.message)) : resolve();
    };
    let limit = setTimeout(() => end(new ConsoleError('network', 'the console did not answer')), ms);
    const rest = () => {
      asked = true;
      clearTimeout(limit);
      limit = setTimeout(end, settle);
      socket.write(STANDBY);
    };
    socket.on('error', (e) => (asked ? end() : end(e)));
    socket.on('close', () => (asked ? end() : end(new ConsoleError('refused', 'the console hung up'))));
    socket.on('connect', () => {
      const lines = [
        `GET ${pathFor(device, 'ctrl', 'session/ctrl')} HTTP/1.1`,
        `Host: ${device.address}:${PORT}`,
        `User-Agent: ${USER_AGENT}`,
        'Connection: keep-alive',
        'Content-Length: 0',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      ];
      socket.write(lines.join('\r\n') + '\r\n\r\n');
    });
    socket.on('data', (data) => {
      waiting = Buffer.concat([waiting, data]);
      if (!ready) {
        const at = waiting.indexOf('\r\n\r\n');
        if (at < 0) return waiting.length > 65536 ? end(new ConsoleError('refused', 'answer too long')) : null;
        const head = waiting.subarray(0, at).toString('latin1');
        waiting = waiting.subarray(at + 4);
        const status = head.split(' ')[1];
        if (status !== '200') {
          const why = /rp-application-reason:\s*(\w+)/i.exec(head)?.[1].toLowerCase();
          return end(new ConsoleError(REASONS[why] || 'refused', `control HTTP ${status} ${why || ''}`));
        }
        ready = true;
        const server = /rp-server-type:\s*(\S+)/i.exec(head)?.[1];
        if (server) codec.decode(Buffer.from(server, 'base64')); // counted, so what comes after opens
        signIn ? socket.write(LOGIN) : rest();
      }
      while (waiting.length >= 8) {
        const size = waiting.readUInt32BE(0),
          type = waiting.readUInt16BE(4);
        if (size > 65536) return end(new ConsoleError('refused', 'unknown message'));
        if (waiting.length < 8 + size) return;
        waiting = waiting.subarray(8 + size);
        if (type === 0xfe) socket.write(ALIVE);
        else if ((type === 5 || type === 4) && signIn && !asked) rest(); // signed in, or it wants the user's own passcode: ask anyway
      }
    });
  });
}

// ---------- whose console it is ----------
// Pairing asks for the number of the PlayStation account that is on the console. Sony gives it after a normal sign-in on its own page; only that
// number is kept, never a password or a key to the account. (These are the Remote Play app's own public ids.)
const PSN = {
  id: 'ba495a24-818c-472b-b12d-ff231c1b5745',
  secret: 'mvaiZkRsAsI1IBkY',
  back: 'https://remoteplay.dl.playstation.net/remoteplay/redirect',
  token: 'https://auth.api.sonyentertainmentnetwork.com/2.0/oauth/token',
};
const signInUrl = (language = 'en') =>
  'https://auth.api.sonyentertainmentnetwork.com/2.0/oauth/authorize?' +
  `service_entity=urn:service-entity:psn&response_type=code&client_id=${PSN.id}&redirect_uri=${PSN.back}&scope=psn:clientapp` +
  `&request_locale=${language === 'ar' ? 'ar_AE' : 'en_US'}&ui=pr&service_logo=ps&layout_type=popup&smcid=remoteplay&prompt=always&PlatformPrivacyWs1=minimal&`;
// the page's address after signing in carries a short code → the code, or '' when it is another address
function codeIn(address) {
  try {
    const u = new URL(String(address).trim());
    return u.protocol === 'https:' && u.hostname === 'remoteplay.dl.playstation.net'
      ? u.searchParams.get('code') || ''
      : '';
  } catch {
    return '';
  }
}
function accountNumber(userId) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(userId));
  return b.toString('base64');
}
async function accountFrom(address, get = fetch) {
  const code = codeIn(address);
  if (!code) throw new ConsoleError('address');
  const headers = { Authorization: 'Basic ' + Buffer.from(`${PSN.id}:${PSN.secret}`).toString('base64') };
  const json = async (url, options) => {
    let r;
    try {
      r = await get(url, { ...options, signal: AbortSignal.timeout(20000) });
    } catch (e) {
      throw new ConsoleError('internet', e.message);
    }
    if (!r.ok) throw new ConsoleError('sony', `Sony answered ${r.status}`); // the code is good once, for a few minutes
    return r.json();
  };
  const { access_token } = await json(PSN.token, {
    method: 'POST',
    headers,
    body: new URLSearchParams({ code, grant_type: 'authorization_code', redirect_uri: PSN.back }),
  });
  if (!access_token) throw new ConsoleError('sony', 'no token');
  const info = await json(`${PSN.token}/${encodeURIComponent(access_token)}`, { headers });
  if (!/^\d{1,20}$/.test(String(info.user_id || ''))) throw new ConsoleError('sony', 'no account number');
  return { id: accountNumber(info.user_id), name: String(info.online_id || '').slice(0, 40) };
}

module.exports = {
  ConsoleError,
  look,
  pair,
  wake,
  standby,
  signInUrl,
  accountFrom,
  // for the tests, which also play the console's side
  parts: { TYPES, PORT, dialect, initVector, pinKey, sessionKey, sessionNonce, sessionCodec, pairingRequest, accountNumber, codeIn, wakeCredential },
};
