'use strict';

// Separate processes keep singleton server state, fake services and test data isolated.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const core = [
  'smoke',
  'updater',
  'split-pay',
  'license-plan',
  'plans',
  'clock',
  'attendance-pay',
  'revoke',
  'customers',
  'dashboard',
  'receipt-choice',
  'expenses',
  'guest-link',
  'import-data',
  'tables',
  'lounge',
  'consoles',
  'old-play',
  'waiters',
  'permissions',
  'recipes',
  'supplier-accounts',
  'supplier-payments',
  'delivery-fixes',
  'inventory-pages',
  'count-profit',
  'service-charge',
  'table-bills',
  'vat-shifts',
  'devices',
  'device-jobs',
  'roles',
  'continuity',
  'menu-sync',
  'offers',
  'order-integrity',
  'payment-integrity',
  'frontend-assets',
  'cloud',
  'hybrid',
  'branches',
  'crft-account',
  'main-copy',
  'main-copy-clash',
  'main-copy-online',
  'main-copy-rooms',
  'main-copy-rooms-storm',
  'main-copy-consoles',
  'main-copy-storm',
  'main-copy-plan',
  'no-pc',
];
const ui = [
  'settings-home',
  'till-ui',
  'lounge-ui',
  'consoles-ui',
  'inventory-ui',
  'suppliers-ui',
  'delivery-fixes-ui',
  'count-ui',
  'cloud-ui',
  'signin-ui',
  'main-copy-ui',
  'no-pc-ui',
  'device-jobs-ui',
];
const mode = process.argv[2] || '--core';
const groups = {
  '--core': core,
  '--ui': ui,
  '--full': ['local-release', 'desktop-ipc', ...core, ...ui],
};
if (!Object.hasOwn(groups, mode)) throw new Error('Choose --core, --ui or --full');

function runSuite(name) {
  const desktop = ui.includes(name);
  const executable = desktop ? require('electron') : process.execPath;
  const args = desktop ? [] : ['-r', './tests/isolate.js'];
  const env = { ...process.env };
  if (desktop) delete env.ELECTRON_RUN_AS_NODE;
  console.log('\n--- ' + name + ' ---');
  const result = spawnSync(executable, [...args, 'tests/' + name + '.js'], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
    env,
  });
  if (result.error) console.error(result.error);
  return result.status === 0;
}

const failed = [];
for (const suite of groups[mode]) {
  if (!runSuite(suite)) failed.push(suite);
}
const count = groups[mode].length;
console.log('\n' + (count - failed.length) + ' of ' + count + ' suites passed');
if (failed.length) {
  console.error('Failed suites:', failed.join(', '));
  process.exitCode = 1;
}
