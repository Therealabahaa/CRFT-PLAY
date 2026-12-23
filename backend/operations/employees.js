'use strict';

const crypto = require('node:crypto');
const { HttpError, str } = require('../validation');

// Keep pay and account synchronization with their existing services. The staff form
// calls them at the same points in the create transaction and update sequence.
module.exports = function employees({
  db,
  tx,
  broadcast,
  getSettings,
  messageText,
  hashPin,
  savePay,
  syncStaffTabs,
  customRole,
  validPin,
}) {
  const listStaff = () => db.prepare('SELECT id, name, role FROM users WHERE active = 1 ORDER BY name').all();

  const listEmployees = () =>
    db
      .prepare(
        `SELECT u.id, u.name, u.role, u.active, COALESCE(p.pay_type, 'monthly') AS pay_type, COALESCE(p.rate, 0) AS rate, u.custom_role_id, r.name AS role_name
  FROM users u LEFT JOIN payroll_profiles p ON p.user_id = u.id LEFT JOIN custom_roles r ON r.id = u.custom_role_id ORDER BY u.name`
      )
      .all();

  // a role as the Staff screen sends it: a built-in one ('cashier'…) or one the owner made ('c<id>' → its base and its id). Only the owner gives out
  // the roles they made (a manager keeps whatever such role someone already has).
  function pickRole(value, user, was = null) {
    const m = /^c(\d+)$/.exec(String(value ?? ''));
    if (!m) return { role: value, custom: null };
    const cr = customRole(Number(m[1]));
    if (!cr) throw new HttpError(400, messageText('That role no longer exists'));
    if (!user.owner && was?.custom_role_id !== cr.id)
      throw new HttpError(403, messageText('Only the owner can give someone a role the owner made'));
    return { role: cr.base, custom: cr.id };
  }

  const validRole = (r) => ['owner', 'admin', 'cashier', 'waiter', 'staff'].includes(r); // staff = an employee who only clocks in and out (no till); waiter = sends table orders from a tablet, nothing else
  // staff changes that touch an owner (making one, editing one) are the owner's alone; there is always at least one active owner
  function guardOwnerChange(user, target, role, active) {
    if (!user.owner && (role === 'owner' || target?.role === 'owner'))
      throw new HttpError(403, messageText('Only the owner can add or change an owner account'));
    if (
      target?.role === 'owner' &&
      (role !== 'owner' || !active) &&
      db
        .prepare(`SELECT COUNT(*) n FROM users WHERE role = 'owner' AND active = 1 AND id != ?`)
        .get(target.id).n === 0
    )
      throw new HttpError(
        400,
        messageText('There has to be at least one owner — make someone else owner first')
      );
  }

  // two active staff with the same name can't be told apart on the sign-in list, and would share one tab
  function nameTaken(name, exceptId = 0) {
    return !!db
      .prepare('SELECT 1 FROM users WHERE active = 1 AND id != ? AND lower(trim(name)) = lower(trim(?))')
      .get(exceptId, name);
  }

  function createEmployee({ body, user }) {
    const picked = pickRole(body.role, user);
    body = { ...body, role: picked.role };
    if (!str(body.name) || !validRole(body.role))
      throw new HttpError(400, messageText('Name and role required'));
    guardOwnerChange(user, null, body.role, true);
    if (nameTaken(str(body.name, 60)))
      throw new HttpError(
        400,
        messageText`Someone on the staff is already called ${str(body.name, 60)} — add a surname or initial`
      );
    if (!validPin(body.pin))
      throw new HttpError(
        400,
        messageText('Password must be 4–40 characters, with no space at the start or end')
      );
    const salt = crypto.randomBytes(8).toString('hex');
    const id = tx(() => {
      const id = Number(
        db
          .prepare(
            'INSERT INTO users(name, role, pin_hash, salt, must_change_pin, custom_role_id) VALUES (?,?,?,?,0,?)'
          )
          .run(str(body.name, 60), body.role, hashPin(body.pin, salt), salt, picked.custom).lastInsertRowid
      );
      savePay(id, body);
      return id;
    });
    syncStaffTabs();
    if (getSettings().captains_on === '1') broadcast('settings');
    return { id };
  }

  function updateEmployee({ params, body, user }) {
    const id = Number(params.id);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!u) throw new HttpError(404, messageText('Not found'));
    const picked =
      body.role === undefined
        ? { role: u.role, custom: u.custom_role_id ?? null }
        : pickRole(body.role, user, u);
    const role = picked.role,
      active = body.active === undefined ? u.active : body.active ? 1 : 0;
    if (!validRole(role)) throw new HttpError(400, messageText('Bad role'));
    guardOwnerChange(user, u, role, active);
    if (
      id === user.id &&
      (role !== u.role || (picked.custom ?? null) !== (u.custom_role_id ?? null) || !active)
    )
      throw new HttpError(400, messageText('You cannot change your own role or disable yourself'));
    if (body.pin && !validPin(body.pin))
      throw new HttpError(
        400,
        messageText('Password must be 4–40 characters, with no space at the start or end')
      ); // checked first, so nothing is half-saved
    if (active && nameTaken(str(body.name ?? u.name, 60), id))
      throw new HttpError(
        400,
        messageText`Someone on the staff is already called ${str(body.name ?? u.name, 60)} — add a surname or initial`
      );
    savePay(id, body);
    const newName = str(body.name ?? u.name, 60);
    if (newName.toLowerCase() !== u.name.toLowerCase()) {
      // the person's tab (and what they owe) follows the new name instead of a second tab being created
      const tab = db.prepare('SELECT id FROM accounts WHERE lower(name) = lower(?)').get(u.name);
      if (tab && !db.prepare('SELECT 1 FROM accounts WHERE lower(name) = lower(?)').get(newName))
        db.prepare('UPDATE accounts SET name = ? WHERE id = ?').run(newName, tab.id);
    }
    db.prepare('UPDATE users SET name = ?, role = ?, active = ?, custom_role_id = ? WHERE id = ?').run(
      newName,
      role,
      active,
      role === 'owner' || role === 'staff' ? null : picked.custom,
      id
    );
    syncStaffTabs();
    if (body.pin) {
      if (!validPin(body.pin))
        throw new HttpError(
          400,
          messageText('Password must be 4–40 characters, with no space at the start or end')
        );
      const salt = crypto.randomBytes(8).toString('hex');
      db.prepare('UPDATE users SET pin_hash = ?, salt = ?, must_change_pin = 0 WHERE id = ?').run(
        hashPin(body.pin, salt),
        salt,
        id
      );
    }
    if (!active || body.pin) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    if (getSettings().captains_on === '1') broadcast('settings');
    return { ok: true };
  }

  return { listStaff, listEmployees, createEmployee, updateEmployee };
};
