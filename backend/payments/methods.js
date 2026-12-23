'use strict';

const crypto = require('node:crypto');
const { HttpError } = require('../validation');

// Payment methods the till offers. Ids stay stable when a method is removed and restored, so old receipts keep
// their names; a method that has taken money (or appears in a closing count or refund) cannot be removed.
module.exports = function paymentMethodStore({ db, messageText }) {
  const paymentMethods = () =>
    db.prepare('SELECT id, name, active FROM payment_methods ORDER BY rowid').all();
  const paymentNames = () => Object.fromEntries(paymentMethods().map((m) => [m.id, m.name]));
  const validMethods = () => [
    'cash',
    ...paymentMethods()
      .filter((m) => m.active)
      .map((m) => m.id),
  ];
  const methodKey = (name) =>
    name
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[أإآ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/[\s\u064b-\u065f\u0640\u200b-\u200f-]/gu, '');
  const reservedMethods = {
    cash: ['Cash', 'كاش', 'نقدي'],
    card: ['Card', 'بطاقة', 'فيزا', 'Visa', 'Credit card', 'بطاقه'],
    instapay: ['InstaPay', 'إنستا باي'],
    vodafone: ['Vodafone Cash', 'فودافون كاش'],
  };
  function reservedId(name) {
    const key = methodKey(name);
    return Object.keys(reservedMethods).find((id) => reservedMethods[id].some((n) => methodKey(n) === key));
  }
  function findPaymentMethod(name) {
    const key = methodKey(name);
    return reservedId(name) || paymentMethods().find((m) => methodKey(m.name) === key)?.id;
  }
  function insertMethod(name) {
    const id = 'pm_' + crypto.randomBytes(8).toString('hex');
    db.prepare('INSERT INTO payment_methods(id, name) VALUES (?, ?)').run(id, name);
    return id;
  }
  function changePaymentMethod(change) {
    if (typeof change?.add === 'string') {
      const name = change.add.trim().replace(/\s+/g, ' ');
      if (!methodKey(name) || name.length > 40 || name.includes('/'))
        throw new HttpError(400, messageText('Enter one payment method at a time'));
      const existing = findPaymentMethod(name);
      if (!existing) {
        if (
          ['banktransfer', 'تحويلبنكي'].includes(methodKey(name)) &&
          !paymentMethods().some((m) => m.id === 'other')
        )
          return db.prepare("INSERT INTO payment_methods(id, name) VALUES ('other', ?)").run(name);
        return insertMethod(name);
      }
      if (validMethods().includes(existing))
        throw new HttpError(400, messageText('This payment method already exists'));
      db.prepare(
        'INSERT INTO payment_methods(id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET active = 1'
      ).run(existing, name);
    } else if (typeof change?.id === 'string' && typeof change.active === 'boolean') {
      const m = paymentMethods().find((m) => m.id === change.id);
      if (
        !m ||
        (change.active && m.id === 'other' && (m.name.includes('/') || findPaymentMethod(m.name) !== 'other'))
      )
        throw new HttpError(400, messageText('Choose a payment method'));
      if (!change.active && hasPayments(m.id))
        throw new HttpError(
          409,
          messageText('This payment method has recorded payments and cannot be removed')
        );
      db.prepare('UPDATE payment_methods SET active = ? WHERE id = ?').run(+change.active, m.id);
    } else throw new HttpError(400, messageText('Choose a payment method'));
  }
  function hasPayments(id) {
    if (
      db.prepare('SELECT 1 FROM shift_tender_refunds WHERE method=? LIMIT 1').get(id) ||
      db.prepare('SELECT 1 FROM shift_tenders WHERE method=? AND amount>0 LIMIT 1').get(id)
    )
      return true;
    return !!db
      .prepare('SELECT 1 FROM order_payments WHERE method = ? AND (amount > 0 OR tip > 0) LIMIT 1')
      .get(id);
  }
  return {
    paymentMethods,
    paymentNames,
    validMethods,
    methodKey,
    reservedMethods,
    reservedId,
    findPaymentMethod,
    insertMethod,
    changePaymentMethod,
    hasPayments,
  };
};
