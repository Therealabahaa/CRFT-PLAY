'use strict';
// 🌐 crft Play's online menu on crft.live/m/<name>: the rooms and their price per hour, the
// packages, and the snacks & drinks (sold out when the stock runs out). online-menu.js sends it
// to crft.live when it changes (checked every 2 minutes) and takes it down when switched off.
// Settings → Online menu.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { db, settings } = require('./db');
const { qrDataUri } = require('./qr');

const words = {
  ar: { rooms: 'الغرف · السعر للساعة', perHour: 'للساعة', packages: 'الباقات', minutes: (m) => (m % 60 ? `${m} دقيقة` : `${m / 60} ساعة`), snacks: 'سناكس ومشروبات' },
  en: { rooms: 'Rooms · price per hour', perHour: 'per hour', packages: 'Packages', minutes: (m) => (m % 60 ? `${m} min` : `${m / 60} h`), snacks: 'Snacks & drinks' },
};

function menu() {
  const s = settings(), lang = s.language === 'en' ? 'en' : 'ar', w = words[lang];
  const rooms = db.prepare(`SELECT name, rate_single, notes FROM consoles WHERE deleted = 0 AND status = 'active' ORDER BY sort, id`).all();
  const packages = db.prepare('SELECT name, minutes, price FROM packages WHERE active = 1 ORDER BY price, id').all();
  const products = require('./stock').products(); // stock from the ledger: a ready product's shelf, how many a recipe can make, or never out
  const byCat = new Map();
  for (const p of products) { const k = (p.category || '').trim() || w.snacks; if (!byCat.has(k)) byCat.set(k, []); byCat.get(k).push(p); }
  return {
    name: s.shop_name, lang,
    sections: [
      { title: w.rooms, items: rooms.map((r) => ({ name: r.name, description: w.perHour, price: r.rate_single })) },
      { title: w.packages, items: packages.map((p) => ({ name: p.name, description: w.minutes(p.minutes), price: p.price })) },
      ...[...byCat].map(([title, list]) => ({ title, items: list.map((p) => ({ name: p.name, price: p.sell_price, soldOut: p.stock != null && p.stock <= 0 })) })),
    ],
  };
}

const key = () => fs.readFileSync(path.join(process.env.LOCALAPPDATA || os.homedir(), 'PlayStation Cyber', 'license.key'), 'utf8');
const online = require('./online-menu')({
  app: 'play',
  machineId: () => require('../electron/license').machineId(),
  key,
  config: () => { const s = settings(); return { on: s.online_menu === '1' && require('./plan').allows('max'), slug: s.online_slug }; }, // the online menu is in Max
  menu,
  log: (m) => console.log(m),
});

// One line from this PC to remote.crft.live (src/remote-link.js) carries both: customers' booking pages from crft.live/m/<name>,
// and — while Settings → Devices → "Open crft Play from home" is on — the owner's own browser. Both are in Max.
let link, linkPort = 0;
const ownerOn = () => settings().remote_link === '1' && require('./plan').allows('max');
const withQr = (s) => ({ ...s, guestLink: link?.status(), qr: s.url ? qrDataUri(s.url) : '' });
function startGuestLink(port) {
  linkPort = port;
  link = require('./remote-link')({ port: () => port, token: key, enabled: () => require('./bookings').enabled() || ownerOn(), owner: ownerOn });
  return link;
}
const remoteStatus = () => ({ ...(link ? link.status() : { on: false, connected: false, error: '' }), wanted: settings().remote_link === '1', allowed: require('./plan').allows('max') });
const remoteNow = () => link?.now();
// the addresses a tablet or a second computer on the shop Wi-Fi types to open crft Play (Tailscale's 100.x ones work from home too)
function lanAddresses() {
  const out = [];
  for (const ifs of Object.values(os.networkInterfaces())) {
    for (const i of ifs || []) {
      if (i.family !== 'IPv4' || i.internal || i.address.startsWith('169.254.')) continue;
      const tailscale = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(i.address);
      out.push({ url: `http://${i.address}:${linkPort}`, kind: tailscale ? 'tailscale' : 'wifi' });
    }
  }
  return out;
}
module.exports = { online, menu, withQr, startGuestLink, remoteStatus, remoteNow, lanAddresses };
