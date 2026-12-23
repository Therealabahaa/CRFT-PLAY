'use strict';

// Preload only in disposable parity-test servers. Both servers of one scenario get the same JavaScript time, so values
// worked out from "now" (the clock screen's early and late minutes, minutes worked so far) cannot differ because the two
// servers happened to read the clock on either side of a minute. SQLite's own 'now' is not changed.
const path = require('node:path');
if (!path.basename(path.dirname(process.env.KUR_DATA || '')).startsWith('crft-parity-'))
  throw Error('Expected a disposable parity shop');
const frozen = Number(process.env.CRFT_FROZEN_NOW);
if (!(frozen > 0)) throw Error('Expected CRFT_FROZEN_NOW');
const Real = Date;
globalThis.Date = class extends Real {
  constructor(...args) {
    if (args.length) super(...args);
    else super(frozen);
  }
  static now() {
    return frozen;
  }
};
