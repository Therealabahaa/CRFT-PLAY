'use strict';
// A PC whose clock is TEST_CLOCK_MINUTES ahead (loaded before it with --require)
const by = Number(process.env.TEST_CLOCK_MINUTES || 0) * 60000;
if (by) {
  const Real = Date;
  globalThis.Date = class extends Real {
    constructor(...a) {
      super(...(a.length ? a : [Real.now() + by]));
    }
    static now() {
      return Real.now() + by;
    }
  };
}
