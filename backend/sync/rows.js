'use strict';

// Rows, as they travel between a lounge's PC and its main copy on the crft server (main.js, till.js, merge.js).
//
// One changed row: { t: table, o: 'i' | 'u' | 'd', k: { its key }, a: { before }, b: { after } }
//   i (added): b = every column.  d (removed): a = every column.  u (changed): a and b = the changed columns only.
// They come from SQLite's own record of what a request changed (a "changeset", sqlite.org/sessionintro.html), or from comparing two database
// files (diff). Columns go by name, so two versions of the app that differ in a column still understand each other.
const fs = require('node:fs');

// What belongs to one computer and never travels.
const LOCAL_TABLES = new Set(['sessions', 'devices', 'owner_recovery', 'order_print_jobs', 'till_state']);
const LOCAL_SETTINGS = new Set(['backup_copy_dir', 'backup_copy_last']);

const q = (name) => '"' + String(name).replace(/"/g, '""') + '"';
const out = (v) => (v instanceof Uint8Array ? { $b: Buffer.from(v).toString('base64') } : v);
const into = (v) => (v && typeof v === 'object' && '$b' in v ? Buffer.from(v.$b, 'base64') : (v ?? null));
const same = (x, y) =>
  x === y ||
  (x && y && typeof x === 'object' && typeof y === 'object' && x.$b === y.$b) ||
  (x ?? null) === (y ?? null);

// { table: { cols: [names], pk: [names], one: 'id' when the key is a single whole number } }
function schemaOf(db, file = 'main') {
  const tables = {};
  for (const { name } of db
    .prepare(
      `SELECT name FROM ${q(file)}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    )
    .all()) {
    const info = db.prepare(`PRAGMA ${q(file)}.table_info(${q(name)})`).all();
    const pk = info
      .filter((c) => c.pk)
      .sort((x, y) => x.pk - y.pk)
      .map((c) => c.name);
    tables[name] = {
      cols: info.map((c) => c.name),
      pk,
      one: pk.length === 1 && /INT/i.test(info.find((c) => c.pk).type) ? pk[0] : null,
    };
  }
  return tables;
}
const travels = (t) => !LOCAL_TABLES.has(t);
const localRow = (op) => !travels(op.t) || (op.t === 'settings' && LOCAL_SETTINGS.has(op.k.key));

// SQLite's changeset → rows
function readChangeset(bytes, schema) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ops = [];
  let i = 0,
    table = null;
  const varint = () => {
    let n = 0;
    for (let k = 0; k < 8; k++) {
      const b = buf[i++];
      n = n * 128 + (b & 127);
      if (b < 128) return n;
    }
    return n * 256 + buf[i++];
  };
  const value = () => {
    const type = buf[i++];
    if (type === 0) return undefined; // not part of the change
    if (type === 5) return null;
    if (type === 1) {
      const v = Number(buf.readBigInt64BE(i));
      i += 8;
      return v;
    }
    if (type === 2) {
      const v = buf.readDoubleBE(i);
      i += 8;
      return v;
    }
    if (type !== 3 && type !== 4) throw new Error('unreadable change');
    const n = varint(),
      part = buf.subarray(i, i + n);
    i += n;
    return type === 3 ? part.toString('utf8') : { $b: Buffer.from(part).toString('base64') };
  };
  const record = () => Array.from({ length: table.n }, value);
  const named = (rec) => {
    const row = {};
    rec.forEach((v, n) => {
      if (v !== undefined) row[table.cols[n]] = v;
    });
    return row;
  };
  while (i < buf.length) {
    const op = buf[i++];
    if (op === 0x54) {
      const n = varint(),
        keys = [...buf.subarray(i, i + n)];
      i += n;
      const end = buf.indexOf(0, i),
        name = buf.toString('utf8', i, end),
        cols = schema[name]?.cols;
      i = end + 1;
      if (!cols || cols.length < n) throw new Error('unknown table in a change: ' + name);
      table = { name, n, cols, pk: cols.filter((c, x) => keys[x]) };
      continue;
    }
    i++; // made by a trigger or not: the same to us
    const first = named(record()),
      kind = { 18: 'i', 23: 'u', 9: 'd' }[op];
    if (!kind) throw new Error('unreadable change');
    const row = { t: table.name, o: kind, k: Object.fromEntries(table.pk.map((c) => [c, first[c]])) };
    if (kind === 'i') row.b = first;
    else if (kind === 'd') row.a = first;
    else {
      row.b = named(record());
      row.a = Object.fromEntries(Object.keys(row.b).map((c) => [c, first[c]]));
    }
    if (!localRow(row) || row.t === 'order_print_jobs') ops.push(row);
  }
  return ops;
}

// the same change, undone
const invert = (ops) =>
  [...ops]
    .reverse()
    .map((o) =>
      o.o === 'i'
        ? { t: o.t, o: 'd', k: o.k, a: o.b }
        : o.o === 'd'
          ? { t: o.t, o: 'i', k: o.k, b: o.a }
          : { ...o, a: o.b, b: o.a }
    );

const statements = new WeakMap();
function prepared(db, sql) {
  let known = statements.get(db);
  if (!known) statements.set(db, (known = new Map()));
  if (!known.has(sql)) known.set(sql, db.prepare(sql));
  return known.get(sql);
}

// Write rows with nothing else happening around them: the triggers that answer a sale already did their part where the rows were made, and so
// did the foreign keys. All of it, or (when anything throws) none of it.
function plainly(db, work) {
  const keys = db.prepare('PRAGMA foreign_keys').get().foreign_keys;
  if (keys) db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const triggers = db
        .prepare("SELECT name, sql FROM main.sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL")
        .all();
      for (const t of triggers) db.exec(`DROP TRIGGER ${q(t.name)}`);
      const result = work();
      for (const t of triggers) db.exec(t.sql);
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  } finally {
    if (keys) db.exec('PRAGMA foreign_keys = ON');
  }
}

const where = (key) =>
  Object.keys(key)
    .map((c) => `${q(c)} IS ?`)
    .join(' AND ');
const rowOf = (db, t, key) =>
  prepared(db, `SELECT * FROM ${q(t)} WHERE ${where(key)}`).get(...Object.values(key).map(into));

function writeRow(db, o, schema) {
  const known = schema[o.t];
  if (!known) return true; // a table this version does not have
  const keep = (row) => Object.fromEntries(Object.entries(row).filter(([c]) => known.cols.includes(c)));
  const key = Object.values(o.k).map(into);
  if (o.o === 'd') return prepared(db, `DELETE FROM ${q(o.t)} WHERE ${where(o.k)}`).run(...key).changes === 1;
  const b = keep(o.b),
    cols = Object.keys(b);
  if (!cols.length) return true;
  if (o.o === 'i') {
    prepared(
      db,
      `INSERT INTO ${q(o.t)} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
    ).run(...Object.values(b).map(into));
    return true;
  }
  return (
    prepared(db, `UPDATE ${q(o.t)} SET ${cols.map((c) => `${q(c)} = ?`).join(', ')} WHERE ${where(o.k)}`).run(
      ...Object.values(b).map(into),
      ...key
    ).changes === 1
  );
}

// The main copy's rows, written here exactly. Throws when they do not fit (this copy is not what it should be: the caller takes a fresh one).
function follow(db, ops, schema) {
  let left = ops.filter((o) => !localRow(o));
  while (left.length) {
    const waiting = []; // e.g. two names swapped: the second makes room for the first
    let problem = null;
    for (const o of left) {
      try {
        if (!writeRow(db, o, schema)) throw new Error(`a row of ${o.t} is not here`);
      } catch (e) {
        problem ??= e;
        waiting.push(o);
      }
    }
    if (waiting.length === left.length) throw problem;
    left = waiting;
  }
}

function withFile(db, file, name, work) {
  if (!fs.existsSync(file)) throw new Error('missing: ' + file);
  db.exec(`ATTACH '${file.replace(/'/g, "''")}' AS ${name}`);
  try {
    return work();
  } finally {
    db.exec(`DETACH ${name}`);
  }
}
const own = (t, alias) =>
  t === 'settings' ? ` AND ${alias}.key NOT IN (${[...LOCAL_SETTINGS].map((k) => `'${k}'`).join(', ')})` : '';

// Make every travelling table here the same as in another file. after(): more work in the same transaction.
function makeEqual(db, file, after = () => {}) {
  return withFile(db, file, 'src', () => {
    const here = schemaOf(db),
      there = schemaOf(db, 'src');
    return plainly(db, () => {
      for (const [t, s] of Object.entries(here)) {
        if (!travels(t) || !there[t] || !s.pk.length) continue;
        const cols = s.cols.filter((c) => there[t].cols.includes(c)),
          key = s.pk.map((c) => `s.${q(c)} IS m.${q(c)}`).join(' AND ');
        db.exec(`DELETE FROM main.${q(t)} AS m WHERE NOT EXISTS (SELECT 1 FROM src.${q(t)} s WHERE ${key}
          AND ${cols.map((c) => `s.${q(c)} IS m.${q(c)}`).join(' AND ')})${own(t, 'm')}`);
        db.exec(`INSERT INTO main.${q(t)} (${cols.map(q).join(', ')}) SELECT ${cols.map((c) => 's.' + q(c)).join(', ')} FROM src.${q(t)} s
          WHERE NOT EXISTS (SELECT 1 FROM main.${q(t)} m WHERE ${key})${own(t, 's')}`);
      }
      return after();
    });
  });
}

// What changed here since a file was saved, as rows
function diff(db, file) {
  return withFile(db, file, 'src', () => {
    const here = schemaOf(db),
      there = schemaOf(db, 'src'),
      ops = [];
    for (const [t, s] of Object.entries(here)) {
      if (!travels(t) || !there[t] || !s.pk.length) continue;
      const cols = s.cols.filter((c) => there[t].cols.includes(c)),
        key = s.pk.map((c) => `s.${q(c)} IS m.${q(c)}`).join(' AND '),
        clean = (row) => Object.fromEntries(Object.entries(row).map(([c, v]) => [c, out(v)])),
        keyOf = (row) => Object.fromEntries(s.pk.map((c) => [c, out(row[c])]));
      for (const row of db
        .prepare(
          `SELECT * FROM main.${q(t)} m WHERE NOT EXISTS (SELECT 1 FROM src.${q(t)} s WHERE ${key})${own(t, 'm')} ORDER BY rowid`
        )
        .all())
        ops.push({ t, o: 'i', k: keyOf(row), b: clean(row) });
      for (const row of db
        .prepare(
          `SELECT * FROM src.${q(t)} s WHERE NOT EXISTS (SELECT 1 FROM main.${q(t)} m WHERE ${key})${own(t, 's')}`
        )
        .all())
        ops.push({ t, o: 'd', k: keyOf(row), a: clean(row) });
      const rest = cols.filter((c) => !s.pk.includes(c));
      if (!rest.length) continue;
      const pick = (alias, as) => rest.map((c, n) => `${alias}.${q(c)} AS ${as}${n}`).join(', ');
      for (const row of db
        .prepare(
          `SELECT ${s.pk.map((c, n) => `m.${q(c)} AS k${n}`).join(', ')}, ${pick('s', 'a')}, ${pick('m', 'b')}
           FROM main.${q(t)} m JOIN src.${q(t)} s ON ${key}
           WHERE (${rest.map((c) => `m.${q(c)} IS NOT s.${q(c)}`).join(' OR ')})${own(t, 'm')}`
        )
        .all()) {
        const o = {
          t,
          o: 'u',
          k: Object.fromEntries(s.pk.map((c, n) => [c, out(row['k' + n])])),
          a: {},
          b: {},
        };
        rest.forEach((c, n) => {
          const before = out(row['a' + n]),
            after = out(row['b' + n]);
          if (!same(before, after)) {
            o.a[c] = before;
            o.b[c] = after;
          }
        });
        if (Object.keys(o.b).length) ops.push(o);
      }
    }
    return ops;
  });
}

function saveCopy(db, file) {
  const part = file + '.part';
  fs.rmSync(part, { force: true });
  db.exec(`VACUUM INTO '${part.replace(/'/g, "''")}'`);
  fs.renameSync(part, file);
}

// A quick look at whether two copies hold the same: how many rows each table has, and the sum of their numbers
const COUNTED = {
  ingredients: 'stock',
  customers: 'points',
  orders: 'total',
  order_payments: 'amount',
  items: 'price',
  play_sessions: 'amount',
  play_segments: 'end_at',
};
function outline(db) {
  const made = {};
  for (const [t, s] of Object.entries(schemaOf(db))) {
    if (!travels(t)) continue;
    const sum = s.one || COUNTED[t] ? `, TOTAL(${q(s.one || COUNTED[t])}) x` : '',
      extra = COUNTED[t] ? `, ROUND(TOTAL(${q(COUNTED[t])}), 2) y` : '';
    const r = db.prepare(`SELECT COUNT(*) n${sum}${extra} FROM ${q(t)} m WHERE 1 = 1${own(t, 'm')}`).get();
    made[t] = [r.n, r.x || 0, r.y || 0].join('|');
  }
  return made;
}

module.exports = {
  LOCAL_TABLES,
  LOCAL_SETTINGS,
  schemaOf,
  travels,
  readChangeset,
  invert,
  same,
  into,
  out,
  q,
  prepared,
  plainly,
  rowOf,
  writeRow,
  follow,
  makeEqual,
  diff,
  saveCopy,
  outline,
};
