'use strict';
/* Reads the first sheet of an Excel workbook (.xlsx) or a .csv into rows of cell texts — for Menu → Import from Excel. No packages: an .xlsx is a
   zip of XML files, so the zip directory is read here and each part is inflated with node:zlib. Only values are read (no formulas or formats):
   a formula's last calculated value is what Excel saved with it. */
const zlib = require('node:zlib');

function unzip(buf) { // → Map(name → Buffer)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42), name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (!/^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(name)) continue; // only what is needed
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), data = buf.subarray(start, start + csize);
    if (data.length > 20e6) throw new Error('sheet too large');
    files.set(name, method === 0 ? data : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: 50e6 }) : Buffer.alloc(0));
  }
  return files;
}
const unxml = s => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
  : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()]);
const texts = xml => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map(m => unxml(m[1] || '')).join('');
const colIndex = ref => { let n = 0; for (const ch of ref.replace(/\d+$/, '').toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

function readXlsx(buf) {
  const files = unzip(buf);
  const shared = files.has('xl/sharedStrings.xml') ? [...files.get('xl/sharedStrings.xml').toString('utf8').matchAll(/<si>([\s\S]*?)<\/si>|<si\s*\/>/g)].map(m => texts(m[1] || '')) : [];
  // the first sheet in the workbook's own order (its file is usually sheet1.xml, but not always)
  let sheet = null;
  try {
    const wb = files.get('xl/workbook.xml').toString('utf8'), rels = files.get('xl/_rels/workbook.xml.rels').toString('utf8');
    const rid = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(wb)?.[1];
    const target = rid && new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*\\bTarget="([^"]+)"`).exec(rels)?.[1] || rid && new RegExp(`<Relationship\\b[^>]*\\bTarget="([^"]+)"[^>]*\\bId="${rid}"`).exec(rels)?.[1];
    if (target) sheet = files.get('xl/' + target.replace(/^\/?xl\//, '').replace(/^\//, ''));
  } catch { /* fall back below */ }
  if (!sheet) sheet = files.get('xl/worksheets/sheet1.xml') || [...files].find(([n]) => n.startsWith('xl/worksheets/'))?.[1];
  if (!sheet) throw new Error('no sheet');
  const rows = [];
  // an empty row Excel keeps for its height or format is written <row r="7" … /> — matched first, or it would swallow the row after it
  for (const rm of sheet.toString('utf8').matchAll(/<row\b([^>]*?)\/>|<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const at = Number(/\br="(\d+)"/.exec(rm[1] || rm[2] || '')?.[1]) || rows.length + 1, row = [];
    for (const cm of (rm[3] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], inner = cm[2] || '', ref = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1], type = /\bt="([^"]+)"/.exec(attrs)?.[1] || 'n';
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let val = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? texts(inner) : v === undefined ? '' : unxml(v);
      if (type === 'b') val = val === '1' ? 'TRUE' : 'FALSE';
      row[ref ? colIndex(ref) : row.length] = String(val);
    }
    rows[at - 1] = Array.from(row, x => x ?? '');
  }
  return Array.from(rows, r => r || []);
}

function readCsv(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].map(c => [c, first.split(c).length]).sort((a, b) => b[1] - a[1])[0][0]; // Excel on an Arabic Windows saves with ";"
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// → rows (arrays of trimmed strings); throws Error('…') with a short reason when the file can't be read
function readSheet(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('empty file');
  const rows = buf[0] === 0x50 && buf[1] === 0x4b ? readXlsx(buf) : readCsv(buf.toString('utf8'));
  return rows.map(r => r.map(c => String(c ?? '').trim()));
}
module.exports = { readSheet, readXlsx, readCsv };
