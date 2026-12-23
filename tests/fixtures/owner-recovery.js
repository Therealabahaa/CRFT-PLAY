'use strict';
const store = require('../../server');
const { recoverOwner } = require('../../owner-recovery');

// Run the real desktop recovery and database code against a disposable lounge.
// Only the parent test can call this stand-in for the desktop IPC and crft.live.
store.bindRecoveryAccount(17);
const identity = () => ({ accountId: 17, machine: 'test-pc', token: 'test-licence' });
process.on('message', async ({ input, proof, bind }) => {
  if (bind) store.bindRecoveryAccount(bind);
  process.send(await recoverOwner(input, identity, async () => proof, store));
});
