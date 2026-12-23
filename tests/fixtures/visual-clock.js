'use strict';
// Loaded only by the disposable screenshot server. Payroll computes open minutes server-side.
const path = require('node:path');
if (!path.basename(process.env.KUR_DATA || '').startsWith('cafe-delivery-'))
  throw Error('Expected a disposable shop');
const clock = new Date();
clock.setHours(12, 30, 0, 0);
Date.now = () => clock.getTime();
