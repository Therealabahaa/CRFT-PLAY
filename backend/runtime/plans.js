'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Which bundle this PC has, and what each bundle opens.
module.exports = function bundles(machineId = () => require('../../license.js').machineId()) {
  /* ---------- 📦 bundles: Starter / Pro / Max ----------
   The crft account's bundle travels inside its signed token (license.js), so editing a file can't change it. An activation
   key sold before bundles, a token from before them, or a copy run from source gets everything (max). Nothing is ever
   deleted: what a bundle doesn't include is only locked — shown with 🔒 in the app — and opens again after an upgrade.
   Pro adds: stock & recipes, reports, expenses, attendance & payroll, customers. Max adds: the online menu,
   opening crft Play from home, QR order tracking & phone orders, the Telegram bot, and the lounge on its
   crft account (cloud copy, always on, more branches). (crft.live checks its own parts too.) */
  const PLAN_RANK = { starter: 1, pro: 2, max: 3 };
  let planSeen = { at: 0, plan: 'max' };
  function readPlan() {
    if (Date.now() - planSeen.at < 30000) return planSeen; // read again every 30 s: an upgrade shows within a minute of renewing
    let plan = 'max',
      activatedMax = false;
    try {
      const lic = require('../../license.js');
      const saved = fs.readFileSync(
        path.join(process.env.LOCALAPPDATA || os.homedir(), 'PlayStation Cyber', 'license.key'),
        'utf8'
      );
      const st = lic.status(machineId(), saved);
      activatedMax = st.ok && st.plan === 'max' && saved.includes('.');
      if (st.ok && PLAN_RANK[st.plan]) plan = st.plan;
    } catch {
      /* no licence file (a copy run from source): everything */
    }
    // tests (KUR_PLAN) can only LOWER the bundle — setting them on a PC never unlocks anything
    if (PLAN_RANK[process.env.KUR_PLAN] && PLAN_RANK[process.env.KUR_PLAN] < PLAN_RANK[plan])
      plan = process.env.KUR_PLAN;
    planSeen = { at: Date.now(), plan, activatedMax };
    return planSeen;
  }
  function currentPlan() {
    return readPlan().plan;
  }
  function planAllows(need) {
    return PLAN_RANK[currentPlan()] >= PLAN_RANK[need];
  }
  const PLAN_NAME = { pro: 'Pro', max: 'Max' };
  // the API routes each bundle adds (the screens that use only these are locked the same way in public/app.js)
  const PLAN_ROUTES = [
    [
      'pro',
      /^\/api\/(reservations|booking-requests|inventory|ingredients|ing-categories|purchases|suppliers|waste-items|payables|recipe-book|reports|expenses|money|attendance|clock|payroll|customers)(\/|$)|^\/api\/items\/\d+\/(recipe|ready)$/,
    ],
    ['max', /^\/api\/(online-menu|telegram|whatsapp|track-info|phone-orders|branches|tablets)(\/|$)/],
  ];
  const planLocked = (pathname) =>
    PLAN_ROUTES.find(([need, re]) => re.test(pathname) && !planAllows(need))?.[0] || null;
  // what Max adds that is switched on in Settings: read as off below Max (kept as set, so an upgrade brings it straight back)
  const MAX_SETTINGS = ['qr_tracking', 'phone_orders', 'online_menu', 'cloud_on']; // cloud_on: the lounge's data on crft

  return { readPlan, currentPlan, planAllows, PLAN_NAME, planLocked, MAX_SETTINGS, readPlanAgain: () => (planSeen.at = 0) };
};
