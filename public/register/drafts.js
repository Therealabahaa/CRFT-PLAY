'use strict';

// Own the active POS state and the drafts kept for each order type.
const pos = {
  type: '',
  cat: 'all',
  q: '',
  cart: [],
  dtype: 'amount',
  dval: 0,
  note: '',
  channel: 'store',
  platformId: null,
  ref: '',
  attempt: '',
  tpay: 'card',
  staff: false,
}; // tpay: how a Talabat order was paid — 'card' (Talabat pays us later) or 'cash' (in the drawer now)
// a draft = what was rung up for a table but not sent yet. Opening another table puts it aside (it comes back when that table is opened again);
// moving it to another table is always an explicit choice that names both tables
const posDrafts = new Map(); // key: table id, or 'counter' for a pay-now order put aside
const DRAFT_KEYS = [
  'captain',
  'delivery',
  'type',
  'cart',
  'note',
  'hold',
  'guests',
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
      captain: null,
      delivery: null,
      type: '',
      cart: [],
      note: '',
      hold: false,
      guests: 0,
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
    captain: null,
    delivery: null,
    type: '',
    cart: [],
    dval: 0,
    note: '',
    ref: '',
    attempt: '',
    phone: null,
    table: null,
    guests: 0,
    hold: false,
    staff: false,
    ...(pos.edit ? { tpay: 'card' } : {}),
    edit: null,
  }); // edit: the order being changed (✏️ Edit order), else null
