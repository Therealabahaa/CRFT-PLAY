'use strict';

const { HttpError, num, str } = require('../validation');

// Who can do what: the owner, managers, cashiers, attendants and the roles the owner makes.
module.exports = function roles({
  db,
  addCol,
  getSettings,
  messageText,
  tabRules,
  route,
  broadcast,
  tx,
  saveTabRules,
}) {
  /* ---------- roles: owner, manager, cashier ----------
   Owner: everything, always. Manager ('admin' in the database and the code): only what the owner allows (Settings → 👑 Owner). Cashier: the till.
   To the rest of the code an owner IS a manager — role 'admin' with owner = true — so every "managers only" check lets them through, and the
   owner's switches below then narrow down what a plain manager may do. (The old Buffet role was folded into Cashier.) */
  const PERMS = [
    ['menu', 'Menu — add and edit items, prices, recipes and add-ons'],
    ['inventory', 'Inventory — stock items, deliveries, counts, corrections, suppliers’ bills'],
    ['reports', 'Reports — sales, profit and money, and the sales of other days'],
    ['expenses', 'Expenses — see, add and delete'],
    ['payroll', 'Payroll — salaries, bonuses, deductions, paying staff, the staff discount'],
    ['staff', 'Staff — add and edit cashiers and managers, reset passwords'],
    ['shifts', 'Past shifts and the sign-in log'],
    ['attendance', 'Attendance — who came and left, hours worked, fixing forgotten times'],
    ['tabs', 'Tabs — create and edit tabs'],
    ['refunds', 'Refund paid orders'],
    ['discounts', 'Give discounts above the cashier limit'],
    ['settings', 'Settings — printer, receipt, Telegram, backups, rooms'],
  ];
  const PERM_LABEL = Object.fromEntries(PERMS);
  // 👑 "Who can do what" (Settings → Owner): the everyday abilities of the till, each switchable per role. The defaults are how crft always
  // worked, so a lounge that never opens the table sees no change. undefined = the ability does not apply to that role (the route decides).
  const ABILITIES = [
    [
      'sales',
      'See the Sales list (today’s orders and their totals)',
      { admin: true, cashier: true, waiter: false },
    ],
    ['edit_orders', 'Change an order after it is made', { admin: true, cashier: true, waiter: true }],
    ['cancel_orders', 'Cancel or return orders', { admin: true, cashier: true }],
    ['give_discounts', 'Give discounts (up to the cashier limit)', { admin: true, cashier: true }],
    [
      'staff_sale',
      'Staff sale — sell at staff prices and record free drinks',
      { admin: true, cashier: true },
    ],
    ['move_tables', 'Move an order to another room', { admin: true, cashier: true, waiter: false }],
    ['remakes', 'Remakes and recording waste', { admin: true, cashier: true }],
    [
      'expected_cash',
      'See the shift’s money — sales and the cash expected (off = they count the drawer blind)',
      { admin: true, cashier: false },
    ], // cashiers: off unless the owner ticks it
    ['drawer_moves', 'Cash in / out of the drawer', { admin: true, cashier: true }],
    ['open_drawer', 'Open the cash drawer without a sale', { admin: true, cashier: true }],
    ...(process.env.KUR_PLAIN
      ? []
      : [
          // 🎮 the lounge's own
          [
            'rooms_clock',
            'Start, pause and change a room’s time',
            { admin: true, cashier: true, waiter: true },
          ],
          [
            'board',
            'Orders board — see the drinks to make and mark them ready',
            { admin: true, cashier: true, waiter: true },
          ],
        ]),
  ];
  const ABILITY_LABEL = Object.fromEntries(ABILITIES.map(([k, l]) => [k, l]));
  // every manager area can be given to a cashier or a waiter too (off unless the owner ticks it) — the owner decides everything
  const permRow = (key) => {
    try {
      return JSON.parse(db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || '{}') || {};
    } catch {
      return {};
    }
  };
  function managerPerms() {
    // what managers may do: everything the owner has not switched off
    const p = permRow('manager_perms');
    return {
      ...Object.fromEntries(PERMS.map(([k]) => [k, p[k] !== false])),
      ...Object.fromEntries(ABILITIES.map(([k]) => [k, p[k] !== false])),
    };
  }
  function rolePerms(role) {
    // the ticks of one role; a key that is missing does not apply to that role (a waiter's tablet has no drawer)
    if (role === 'admin') return managerPerms();
    if (role !== 'cashier' && role !== 'waiter') return {};
    const p = permRow('manager_perms_' + role),
      out = {};
    for (const [k] of PERMS) out[k] = p[k] === true;
    for (const [k, , d] of ABILITIES)
      if (d[role] !== undefined) out[k] = typeof p[k] === 'boolean' ? p[k] : d[role];
    return out;
  }
  /* 👑 Roles the owner makes (Settings → Owner → Roles): a name of the owner's choosing, what it works like (manager, cashier or waiter — which
   screens it has: managing, the till, or a waiter's tablet), and its own ticks. Someone given one has users.role = that base and
   users.custom_role_id = the role; their ticks come from the role instead of the base's. Deleting a role puts its people back on the base. */
  db.exec(
    `CREATE TABLE IF NOT EXISTS custom_roles (id INTEGER PRIMARY KEY, name TEXT NOT NULL, base TEXT NOT NULL, perms TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now')))`
  );
  addCol('users', 'custom_role_id', 'INTEGER');
  const ROLE_BASES = ['admin', 'cashier', 'waiter'];
  // 🎮 a lounge starts with a role of its own (and gets Buffet with the buffet screen), which the owner can rename, change or delete like any other. Kept in English, shown in the till's language.
  const LOUNGE_ROLES = { 'Shift supervisor': 'مشرف الوردية', Buffet: 'البوفيه' };
  function readyRole(name, base, perms) {
    // once: a role the owner deleted does not come back
    const key = 'role_' + name.toLowerCase().replace(/\W/g, '_');
    if (process.env.KUR_PLAIN || db.prepare('SELECT 1 FROM settings WHERE key = ?').get(key)) return;
    db.prepare(
      'INSERT INTO custom_roles(name, base, perms) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM custom_roles WHERE lower(name) = lower(?))'
    ).run(name, base, JSON.stringify(perms), name);
    db.prepare("INSERT INTO settings(key, value) VALUES (?, '1')").run(key);
  }
  const buffetRole = () => readyRole('Buffet', 'waiter', { rooms_clock: false, board: true }); // with the separate buffet screen
  const boardOn = () => getSettings().board_on === '1';
  const roleTitle = (name) =>
    Object.hasOwn(LOUNGE_ROLES, name) && getSettings().language === 'ar' ? LOUNGE_ROLES[name] : name;
  if (getSettings().business_type === 'lounge')
    readyRole('Shift supervisor', 'cashier', {
      refunds: true,
      discounts: true,
      shifts: true,
      attendance: true,
      expected_cash: true,
    });
  const customRole = (id) =>
    id ? db.prepare('SELECT * FROM custom_roles WHERE id = ?').get(id) || null : null;
  function customPerms(cr) {
    // the base's ticks as they are now, changed where the owner ticked this role differently
    const base = rolePerms(cr.base);
    let p = {};
    try {
      p = JSON.parse(cr.perms || '{}') || {};
    } catch {
      /* none */
    }
    return Object.fromEntries(Object.keys(base).map((k) => [k, typeof p[k] === 'boolean' ? p[k] : base[k]]));
  }
  const permsOf = (user) => {
    const cr = customRole(user?.custom_role_id);
    return cr ? customPerms(cr) : rolePerms(user?.role);
  };
  const can = (user, area) =>
    !!user && (!!user.owner || (['admin', 'cashier', 'waiter'].includes(user.role) && !!permsOf(user)[area]));
  const able = (user, k) => !!user && (!!user.owner || permsOf(user)[k] !== false); // an everyday ability: on unless the owner took it away
  function needAbility(user, k) {
    if (!able(user, k))
      throw new HttpError(
        403,
        messageText`The owner has not allowed this for your role (${messageText(ABILITY_LABEL[k].split(' (')[0])})`
      );
  }
  // the Orders board: cashiers, and in a lounge the attendant or whoever makes the drinks, while the owner lets them
  function needBoard(user) {
    if (user.role === 'waiter' && !can(user, 'board'))
      throw new HttpError(403, messageText('Not allowed for your role'));
  }
  // which request needs which ability (checked for everyone but the owner, after the role check)
  const ABILITY_OF = [
    ['GET', /^\/api\/orders(\/summary)?$/, 'sales'],
    ['PATCH', /^\/api\/orders\/\d+$/, 'edit_orders'],
    ['*', /^\/api\/orders\/\d+\/items$/, 'edit_orders'],
    ['POST', /^\/api\/orders\/\d+\/cancel$/, 'cancel_orders'],
    ['POST', /^\/api\/tables\/\d+\/move$/, 'move_tables'],
    ['POST', /^\/api\/orders\/\d+\/remake$/, 'remakes'],
    ['POST', /^\/api\/inventory\/waste$/, 'remakes'],
    ['*', /^\/api\/shifts\/\d+\/movement(\/\d+)?$/, 'drawer_moves'],
    ['POST', /^\/api\/drawer\/open$/, 'open_drawer'],
  ];
  function checkAbility(user, method, pathname) {
    if (user.owner) return;
    const hit = ABILITY_OF.find(([m, re]) => (m === '*' || m === method) && re.test(pathname));
    if (hit) needAbility(user, hit[2]);
  }
  // a discount typed on an order needs 🏷 give_discounts
  function checkDiscount(user, body, was) {
    // was: the order as it is (editing keeps a discount someone allowed gave earlier)
    if (!body || body.discount_value === undefined || !(num(body.discount_value) > 0)) return;
    if (
      was &&
      num(was.discount_value) === num(body.discount_value) &&
      (was.discount_type === 'percent') === (body.discount_type === 'percent')
    )
      return;
    needAbility(user, 'give_discounts');
  }
  // off = a blind count: the cashier counts the drawer without being told what it should hold, and sees no money totals of the shift
  const BLIND_KEYS = [
    'payment_difference',
    'tenders',
    'transfer_counts',
    'expected_now',
    'expected_online_now',
    'expected_card_now',
    'expected_other_now',
    'expected_cash',
    'difference',
    'expected_online',
    'online_difference',
    'expected_card',
    'card_difference',
    'expected_other',
    'other_difference',
  ];
  function blindShift(s, user) {
    if (!s || able(user, 'expected_cash')) return s;
    const out = { ...s, blind: true };
    for (const k of BLIND_KEYS) delete out[k];
    out.totals = { orders: s.totals.orders, refunds: s.totals.refunds, moves: s.totals.moves };
    out.taken_by = (s.taken_by || []).map(({ sales, ...r }) => r);
    return out;
  }
  const ownerOnly = (user) => {
    if (!user?.owner) throw new HttpError(403, messageText('Only the owner can do this'));
  };
  // Legacy percent settings supply the initial tab prices.
  const managerDiscount = () =>
    Math.min(
      100,
      Math.max(
        0,
        num(db.prepare(`SELECT value FROM settings WHERE key = 'manager_discount'`).get()?.value, 0)
      )
    );
  // the manager-only requests of each area (the rest of the API is for everyone signed in). Lists other screens read (stock items for the recipe
  // editor, staff for payroll…) stay readable; only changing them needs the switch. Reports, money, expenses, payroll and shifts are private.
  const AREA_OF = [
    [/^\/api\/(items|categories)(\/|$)/, 'menu'],
    [/^\/api\/(ingredients|ing-categories|inventory|purchases|suppliers|payables)(\/|$)/, 'inventory'],
    [/^\/api\/(reports|money)(\/|$)/, 'reports'],
    [/^\/api\/expenses(\/|$)/, 'expenses'],
    [/^\/api\/payroll(\/|$)/, 'payroll'],
    [/^\/api\/(users|roles)(\/|$)/, 'staff'],
    [/^\/api\/(shifts|login-log)(\/|$)/, 'shifts'],
    [/^\/api\/attendance(\/|$)/, 'attendance'],
    [/^\/api\/accounts(\/|$)/, 'tabs'],
    [
      /^\/api\/(backup|whatsapp|telegram|remote-info|devices|track-info|tables|rooms|play-packages|customers)(\/|$)/,
      'settings',
    ],
  ];
  const READ_OK = new Set(['menu', 'inventory', 'staff', 'tabs', 'settings']);
  const areaOf = (pathname) => AREA_OF.find(([re]) => re.test(pathname))?.[1];
  function checkArea(user, method, pathname) {
    if (user.role !== 'admin' || user.owner) return;
    const area = areaOf(pathname);
    if (area && !(method === 'GET' && READ_OK.has(area)) && !permsOf(user)[area])
      throw new HttpError(
        403,
        messageText`The owner has not allowed your role to do this (${PERM_LABEL[area].split(' — ')[0]})`
      );
  }
  // a manager-only request a cashier or waiter may still make: the owner gave their role that area (Inventory, Expenses, Reports…)
  const cashierMay = (user, pathname) =>
    (user.role === 'cashier' || user.role === 'waiter') &&
    (pathname === '/api/settings'
      ? ['settings', 'payroll'].some((k) => permsOf(user)[k]) // saving settings checks each one against its own area (the staff discount = payroll…)
      : !!areaOf(pathname) && !!permsOf(user)[areaOf(pathname)]);
  const permList = () => {
    const custom = db.prepare('SELECT * FROM custom_roles ORDER BY id').all().filter(shownRole);
    return {
      perms: managerPerms(), // the managers' ticks, as before
      roles: {
        admin: managerPerms(),
        cashier: rolePerms('cashier'),
        waiter: rolePerms('waiter'),
        ...Object.fromEntries(custom.map((c) => ['c' + c.id, customPerms(c)])),
      },
      custom: custom.map((c) => ({
        id: c.id,
        key: 'c' + c.id,
        name: roleTitle(c.name),
        base: c.base,
        people: db.prepare('SELECT COUNT(*) n FROM users WHERE custom_role_id = ? AND active = 1').get(c.id)
          .n,
      })),
      list: PERMS.map(([key, label]) => ({ key, label })),
      abilities: ABILITIES.filter(([key]) => key !== 'board' || boardOn()).map(([key, label, d]) => ({
        key,
        label,
        roles: Object.keys(d),
      })),
      manager_discount: managerDiscount(),
      tab_prices: tabRules(),
    };
  };
  // 👑 the owner's own roles: add (a name and what it works like), rename, delete (its people go back to what it worked like)
  function roleName(body, exceptId = 0) {
    const name = str(body.name, 30);
    if (!name) throw new HttpError(400, messageText('Give the role a name'));
    if (db.prepare('SELECT 1 FROM custom_roles WHERE lower(name) = lower(?) AND id != ?').get(name, exceptId))
      throw new HttpError(400, messageText`There is already a role called ${name}`);
    return name;
  }
  // the Buffet role goes away with the buffet screen, unless someone still has it
  const shownRole = (c) =>
    c.name !== 'Buffet' ||
    boardOn() ||
    !!db.prepare('SELECT 1 FROM users WHERE custom_role_id = ? AND active = 1').get(c.id);
  route('GET', '/api/roles', [], () =>
    db
      .prepare('SELECT id, name, base FROM custom_roles ORDER BY id')
      .all()
      .filter(shownRole)
      .map((c) => ({
        ...c,
        name: roleTitle(c.name),
        ready: Object.hasOwn(LOUNGE_ROLES, c.name) ? c.name : undefined,
        key: 'c' + c.id,
      }))
  ); // for the Staff screen
  route('POST', '/api/roles', [], ({ user, body }) => {
    ownerOnly(user);
    if (!ROLE_BASES.includes(body.base))
      throw new HttpError(400, messageText('Choose what the role works like'));
    const id = Number(
      db.prepare('INSERT INTO custom_roles(name, base) VALUES (?,?)').run(roleName(body), body.base)
        .lastInsertRowid
    );
    broadcast('settings');
    return { id, ...permList() };
  });
  route('PUT', '/api/roles/:id', [], ({ user, params, body }) => {
    ownerOnly(user);
    const cr = customRole(Number(params.id));
    if (!cr) throw new HttpError(404, messageText('Not found'));
    db.prepare('UPDATE custom_roles SET name = ? WHERE id = ?').run(roleName(body, cr.id), cr.id);
    broadcast('settings');
    return permList();
  });
  route('DELETE', '/api/roles/:id', [], ({ user, params }) => {
    ownerOnly(user);
    const cr = customRole(Number(params.id));
    if (!cr) throw new HttpError(404, messageText('Not found'));
    tx(() => {
      db.prepare('UPDATE users SET custom_role_id = NULL WHERE custom_role_id = ?').run(cr.id);
      db.prepare('DELETE FROM custom_roles WHERE id = ?').run(cr.id);
    });
    broadcast('settings');
    return permList();
  });
  route('GET', '/api/permissions', [], ({ user }) => {
    ownerOnly(user);
    return permList();
  });
  route('PUT', '/api/permissions', [], ({ user, body }) => {
    ownerOnly(user);
    const up = db.prepare(
      'INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    const bool = (v, d) => (typeof v === 'boolean' ? v : d);
    const roles = body.roles && typeof body.roles === 'object' ? { ...body.roles } : {};
    if (body.perms && typeof body.perms === 'object') roles.admin = { ...(roles.admin || {}), ...body.perms };
    if (roles.admin && typeof roles.admin === 'object') {
      const cur = managerPerms();
      up.run(
        'manager_perms',
        JSON.stringify(
          Object.fromEntries(
            [...PERMS.map(([k]) => k), ...ABILITIES.map(([k]) => k)].map((k) => [
              k,
              bool(roles.admin[k], cur[k]),
            ])
          )
        )
      );
    }
    for (const role of ['cashier', 'waiter'])
      if (roles[role] && typeof roles[role] === 'object') {
        const cur = rolePerms(role);
        up.run(
          'manager_perms_' + role,
          JSON.stringify(Object.fromEntries(Object.keys(cur).map((k) => [k, bool(roles[role][k], cur[k])])))
        );
      }
    for (const cr of db.prepare('SELECT * FROM custom_roles').all()) {
      // the owner's own roles: every tick kept as chosen
      const want = roles['c' + cr.id];
      if (!want || typeof want !== 'object') continue;
      const cur = customPerms(cr);
      db.prepare('UPDATE custom_roles SET perms = ? WHERE id = ?').run(
        JSON.stringify(Object.fromEntries(Object.keys(cur).map((k) => [k, bool(want[k], cur[k])]))),
        cr.id
      );
    }
    if (body.manager_discount !== undefined) {
      const d = num(body.manager_discount, NaN);
      if (!(d >= 0 && d <= 100))
        throw new HttpError(400, messageText('The manager discount is a % from 0 to 100'));
      saveTabRules({ ...tabRules(), manager: { mode: d ? 'discount' : 'full', pct: d } });
    }
    broadcast('settings');
    return permList();
  });
  // the old Buffet role is now Cashier; and a lounge without an owner (data from before owners existed) gets one: its first manager account
  db.exec(`UPDATE users SET role = 'cashier' WHERE role = 'barista'`);
  if (!db.prepare(`SELECT 1 FROM users WHERE role = 'owner' AND active = 1`).get()) {
    const first = db
      .prepare(`SELECT id, name FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1`)
      .get();
    if (first) {
      db.prepare(`UPDATE users SET role = 'owner' WHERE id = ?`).run(first.id);
      console.log(`  ${first.name} is now the owner (roles: owner, manager, cashier)`);
    }
  }

  return {
    PERM_LABEL,
    managerPerms,
    buffetRole,
    boardOn,
    roleTitle,
    customRole,
    permsOf,
    can,
    able,
    needAbility,
    needBoard,
    checkAbility,
    checkDiscount,
    blindShift,
    ownerOnly,
    managerDiscount,
    checkArea,
    cashierMay,
  };
};
