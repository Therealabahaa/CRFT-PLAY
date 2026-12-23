'use strict';

// Own the active POS state and the drafts kept for each room.
const pos = {
  type: '',
  cat: 'all',
  q: '',
  cart: [],
  dtype: 'amount',
  dval: 0,
  note: '',
  attempt: '',
  staff: false,
};
// a draft = what was rung up for a table but not sent yet. Opening another table puts it aside (it comes back when that table is opened again);
// moving it to another table is always an explicit choice that names both tables
const posDrafts = new Map(); // key: table id, or 'counter' for a pay-now order put aside
const DRAFT_KEYS = [
  'type',
  'cart',
  'note',
  'dtype',
  'dval',
  'attempt',
  'staff',
];
const draftOf = (key) => posDrafts.get(key);
function stashDraft() {
  if (!pos.cart.length) return;
  posDrafts.set(pos.table || 'counter', Object.fromEntries(DRAFT_KEYS.map((k) => [k, pos[k]])));
}
function loadDraft(key) {
  const d = posDrafts.get(key);
  posDrafts.delete(key);
  Object.assign(
    pos,
    {
      type: '',
      cart: [],
      note: '',
      dtype: 'amount',
      dval: 0,
      attempt: '',
      staff: false,
    },
    d || {}
  );
  return !!d;
}
const draftCount = (key) => (draftOf(key)?.cart || []).reduce((a, l) => a + l.qty, 0);
const posReset = () =>
  Object.assign(pos, {
    type: '',
    cart: [],
    dval: 0,
    note: '',
    attempt: '',
    phone: null,
    table: null,
    staff: false,
    edit: null,
  }); // edit: the order being changed (✏️ Edit order), else null
