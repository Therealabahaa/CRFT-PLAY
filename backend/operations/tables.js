'use strict';

const { str, HttpError } = require('../validation');

// Table definitions only. Open bills and transfers stay with order handling.
module.exports = function tableManagement({ db, tx, broadcast, messageText, OPEN_TABLE }) {
  const tableName = (b) => {
    const n = str(b.name, 40);
    if (!n) throw new HttpError(400, messageText('Name required'));
    return n;
  };
  const tableSeats = (b) => Math.min(99, Math.max(1, parseInt(b.seats) || 2));
  function sameTableName(name, exceptId = 0) {
    if (
      db
        .prepare('SELECT 1 FROM cafe_tables WHERE active = 1 AND lower(name) = lower(?) AND id != ?')
        .get(name, exceptId)
    )
      throw new HttpError(400, messageText`There is already a table called ${name}`);
  }

  function createTable({ body }) {
    const name = tableName(body);
    sameTableName(name);
    const id = Number(
      db.prepare('INSERT INTO cafe_tables(name, seats) VALUES (?,?)').run(name, tableSeats(body))
        .lastInsertRowid
    );
    broadcast('tables');
    return { id };
  }

  // set up several at once: "Table 1" … "Table N" (names already in use are skipped)
  function createTables({ body }) {
    const count = Math.min(60, Math.max(1, parseInt(body.count) || 0)),
      prefix = str(body.prefix, 30) || messageText('Table');
    let added = 0;
    tx(() => {
      for (let i = 1; i <= count; i++) {
        const name = `${prefix} ${i}`;
        if (db.prepare('SELECT 1 FROM cafe_tables WHERE active = 1 AND lower(name) = lower(?)').get(name))
          continue;
        db.prepare('INSERT INTO cafe_tables(name, seats) VALUES (?,?)').run(name, tableSeats(body));
        added++;
      }
    });
    broadcast('tables');
    return { added };
  }

  function updateTable({ params, body }) {
    const id = Number(params.id),
      name = tableName(body);
    sameTableName(name, id);
    if (
      !db
        .prepare('UPDATE cafe_tables SET name = ?, seats = ? WHERE id = ? AND active = 1')
        .run(name, tableSeats(body), id).changes
    )
      throw new HttpError(404, messageText('Not found'));
    broadcast('tables');
    return { ok: true };
  }

  function removeTable({ params }) {
    const id = Number(params.id);
    if (db.prepare(`SELECT 1 FROM orders o WHERE o.table_id = ? AND ${OPEN_TABLE}`).get(id))
      throw new HttpError(
        400,
        messageText('This table has an open bill — pay it or move it to another table first')
      );
    if (db.prepare('SELECT 1 FROM orders WHERE table_id = ?').get(id))
      db.prepare('UPDATE cafe_tables SET active = 0 WHERE id = ?').run(id); // keeps its name on old sales
    else db.prepare('DELETE FROM cafe_tables WHERE id = ?').run(id);
    broadcast('tables');
    return { ok: true };
  }

  return { createTable, createTables, updateTable, removeTable, sameTableName };
};
