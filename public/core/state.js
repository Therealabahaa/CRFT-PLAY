'use strict';

// Shared DOM helpers and the single session and view registry.
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const state = {
  user: null,
  token: sessionStorage.getItem('kurToken') || '',
  settings: { currency: 'EGP', cafe_name: '', tax_rate: '0' },
  menu: null,
  tables: null,
  view: null,
};
const views = {};
