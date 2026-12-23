'use strict';

// An account identity comes from the signed licence for this PC. Only a fresh credential
// check for that same account can authorize a change to its previously bound database.
async function recoverOwner(input, identityNow, verify, store) {
  const identity = identityNow();
  if (!identity || !store.boundToAccount(identity.accountId)) return 'unavailable';
  if (!input || !Number.isSafeInteger(input.ownerId) || typeof input.username !== 'string' ||
      !input.username.trim() || input.username.length > 60 || typeof input.password !== 'string' ||
      !input.password || input.password.length > 1024 || typeof input.newPassword !== 'string' ||
      input.newPassword.length < 4 || input.newPassword.length > 40 || input.newPassword.trim() !== input.newPassword) return 'invalid';
  try {
    const proof = await verify(identity.machine, identity.token, input.username.trim(), input.password);
    if (proof.status === 429) return 'limited';
    if (!proof.status || proof.status >= 500) return 'offline';
    if (proof.status !== 200 || proof.ok !== true || proof.account_id !== identity.accountId ||
        identityNow()?.accountId !== identity.accountId) return 'denied';
    return store.resetVerifiedOwner(identity.accountId, input.ownerId, input.newPassword) ? 'ok' : 'denied';
  } catch { return 'unavailable'; }
}

module.exports = { recoverOwner };
