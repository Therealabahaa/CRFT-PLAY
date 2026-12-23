'use strict';

const { HttpError } = require('../validation');

// Refunds at the till: who may approve one (the owner, or a manager allowed to refund, with their own password and the
// sign-in lockout), and returning part of a paid sale of the open shift. Callers run these inside their transaction.
module.exports = function refunds({
  db,
  messageText,
  roundMoney,
  managerPerms,
  failures,
  pinMatches,
  recordPasswordFailure,
  logLogin,
  deferAudit,
  isTaxInvoice,
  requireOwnShift,
  can,
  returnLine,
  recalc,
  getPlatform,
  reporting,
}) {
  const approvers = () =>
    db
      .prepare(
        `SELECT id, name, role FROM users WHERE active = 1 AND role IN ('owner', 'admin') ORDER BY role = 'owner' DESC, name`
      )
      .all()
      .filter((u) => u.role === 'owner' || managerPerms().refunds)
      .map((u) => ({ id: u.id, name: u.name, owner: u.role === 'owner' }));
  function checkApprover(id, pin) {
    // the approver's own password, with the same "5 wrong tries = wait a minute" as signing in
    const uid = Number(id),
      f = failures.get(uid);
    // AUD-001: a refused approval is kept in the sign-in log, never with the password. The caller's transaction
    // rolls back when the approval fails, so the row is written once it has ended.
    const refused = (name, reason) => deferAudit(() => logLogin(uid, name, 'approve return', false, reason));
    if (f && f.count >= 5 && Date.now() < f.until) {
      refused(
        db.prepare('SELECT name FROM users WHERE id = ?').get(uid)?.name || `#${uid}`,
        'Too many wrong attempts'
      );
      throw new HttpError(429, messageText('Too many wrong passwords. Wait a minute.'));
    }
    const a = approvers().find((x) => x.id === uid),
      u = a && db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    if (!u)
      throw new HttpError(
        403,
        messageText('Choose the owner or a manager who is allowed to approve returns')
      );
    if (!pinMatches(u, pin)) {
      recordPasswordFailure(uid, f);
      refused(u.name, 'Wrong password');
      throw new HttpError(401, messageText`Wrong password for ${u.name}`);
    }
    failures.delete(uid);
    logLogin(uid, u.name, 'approve return', true);
    return u;
  }
  // Only some of a paid sale comes back: those lines leave the order, its total is worked out again and the difference is given back. Only in the shift it
  // was sold in, like ✏️ Edit order (its money is still in this drawer, so the shift's figures follow by themselves).
  function returnSome(o, want, shelf, { user, body, note }) {
    const id = o.id;
    if (o.payment_method === 'payroll' || o.pay_parts || isTaxInvoice(o))
      throw new HttpError(
        400,
        messageText(
          'Part of this sale can’t be returned — return the whole order, then ring up what the customer keeps'
        )
      );
    if (o.shift_id !== requireOwnShift(user, 'return items').id)
      throw new HttpError(
        400,
        messageText(
          'This sale is from a closed shift — return the whole order, then ring up what the customer keeps'
        )
      );
    let approvedBy = null;
    if (!body.preview && !can(user, 'refunds')) {
      if (!body.approver_id)
        throw new HttpError(
          403,
          messageText`${messageText('A return')} needs the owner or a manager to approve it with their password`
        );
      approvedBy = checkApprover(body.approver_id, body.approver_pin).name;
    }
    const lines = db
      .prepare('SELECT * FROM order_items WHERE order_id = ?')
      .all(id)
      .filter((i) => want.get(i.id) > 0);
    if (!lines.length) throw new HttpError(400, messageText('Choose what is being returned'));
    if (!body.preview)
      for (const oi of lines) returnLine(o, oi, want.get(oi.id), shelf.has(oi.id), user.id, o.shift_id, note);
    for (const oi of lines) {
      if (want.get(oi.id) >= oi.qty) db.prepare('DELETE FROM order_items WHERE id = ?').run(oi.id);
      else db.prepare('UPDATE order_items SET qty = qty - ? WHERE id = ?').run(want.get(oi.id), oi.id);
    }
    recalc(id);
    const n = db.prepare('SELECT * FROM orders WHERE id = ?').get(id),
      loyalty = Math.min(o.loyalty_discount, n.total);
    const due = Math.min(roundMoney(n.total - loyalty), o.paid_total),
      amount = roundMoney(o.paid_total - due); // an offer that no longer applies never costs the customer more than they paid
    const commission =
      o.channel === 'talabat'
        ? roundMoney((due * (o.commission_rate ?? getPlatform(o.platform_id).commission)) / 100)
        : 0;
    db.prepare(
      'UPDATE orders SET loyalty_discount = ?, paid_total = ?, tendered = ?, change_given = 0, commission = ? WHERE id = ?'
    ).run(loyalty, due, roundMoney(due + o.tip), commission, id);
    if (o.customer_id)
      db.prepare('UPDATE customers SET total_spent = MAX(0, total_spent - ?) WHERE id = ?').run(
        amount,
        o.customer_id
      );
    const names = lines.map((i) => `${want.get(i.id)}× ${i.name}`).join(', ');
    const entry =
      `${new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${user.name}${approvedBy ? ` (approved by ${approvedBy})` : ''}: ↩ ${names} · ${roundMoney(o.paid_total)} → ${due}${note ? ' · ' + note : ''}`.slice(
        0,
        400
      );
    db.prepare(
      `UPDATE orders SET edit_log = CASE WHEN edit_log = '' THEN ? ELSE edit_log || char(10) || ? END WHERE id = ?`
    ).run(entry, entry, id);
    if (!body.preview)
      reporting.change(id, 'partial_return', user, o.paid_total, due, names + (note ? ' · ' + note : ''));
    return { amount, names, approvedBy };
  }
  return { approvers, checkApprover, returnSome };
};
