'use strict';

// Use the signed-in role and effective grants to filter the available views.
const isAdmin = () => state.user?.role === 'admin'; // the owner or a manager
const isOwner = () => !!state.user?.owner;
// what this person may do: the owner everything; a manager what the owner allows (Settings → 👑 Owner); a cashier none of the manager areas
const hasPerm = (p) => isOwner() || !!state.user?.perms?.[p]; // a manager area the owner allows this person's role (a cashier can be given some too)
const able = (k) => isOwner() || state.user?.perms?.[k] !== false; // an everyday ability (👑 Who can do what): on unless the owner took it away from the role
const can = (roles) => isAdmin() || roles.includes(state.user?.role);
const isWaiter = () => state.user?.role === 'waiter'; // a waiter's tablet (Settings → Sales → Service): sees the tables and sends orders to them, nothing else
const canView = (v) =>
  v.anyOf
    ? v.anyOf.some((k) => views[k] && canView(views[k])) // a tab made of other screens (Staff): shown if any of them is allowed
    : v.ability && !able(v.ability)
      ? false
      : (v.roles || []).includes(state.user?.role) ||
        (isAdmin() && (!v.perm || hasPerm(v.perm))) ||
        (!!v.perm && ['cashier', 'waiter'].includes(state.user?.role) && hasPerm(v.perm)); // a cashier or waiter: the manager areas the owner gave their role
const pill = (cls, text) => `<span class="pill ${cls}">${esc(text ?? tr(cls))}</span>`;
