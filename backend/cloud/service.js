'use strict';

// ☁️ Settings → Cloud & branches, and Reports → All branches. Off until the owner switches it on: the lounge's data then goes to its crft account
// (cloud-vault.js). Everything here is the owner's only: another branch's numbers are no manager's business.
module.exports = function cloudService({
  max, // keeping the lounge's data on crft is in the Max plan
  db,
  route,
  ownerOnly,
  HttpError,
  messageText,
  str,
  isDate,
  getSettings,
  cloud,
  twin,
  broadcast,
  qrDataUri,
}) {
  const save = (key, value) =>
    db
      .prepare(
        'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run(key, value);
  const name = () => getSettings().branch_name || getSettings().cafe_name;
  const say = (e) => (getSettings().language === 'ar' && e.ar) || e.message;
  const status = () => ({ ...cloud.status(), branch_name: name(), vault: cloud.vault() });
  // asked once, the first time the owner signs in after this version arrives (only where there is a crft account to keep the lounge on)
  const ask = (user) =>
    !twin &&
    !!user.owner &&
    max() &&
    getSettings().cloud_on !== '1' &&
    getSettings().cloud_asked !== '1' &&
    cloud.status().signed_in;
  // An “on” nobody was asked about comes from a build where the key stayed with the lounge. Now the key goes to the crft account, so nothing is
  // sent until the owner says yes to the question. The copy already on crft.live is left as it is, and saying yes carries it on.
  if (!twin && getSettings().cloud_on === '1' && getSettings().cloud_asked !== '1') save('cloud_on', '0');
  const online = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      throw new HttpError(502, say(e));
    }
  };

  route('GET', '/api/cloud', [], ({ user }) => {
    ownerOnly(user);
    return { ...status(), phone_qr: qrDataUri('https://crft.live/owner') };
  });
  route('PUT', '/api/cloud', [], async ({ body, user }) => {
    ownerOnly(user);
    if (body.name !== undefined) {
      const wanted = str(body.name, 60);
      if (!wanted) throw new HttpError(400, messageText('Type a name for this branch'));
      save('branch_name', wanted);
    }
    if (body.on !== undefined || body.asked) save('cloud_asked', '1');
    if (body.on !== undefined) {
      const on = body.on === true;
      if (on && !max())
        throw new HttpError(403, messageText('This is in the Max plan. Ask crft to upgrade.'));
      if (!on && getSettings().main_copy === '1')
        throw new HttpError(400, messageText('Switch “Always on” off first'));
      if (on && !cloud.status().signed_in)
        throw new HttpError(
          400,
          messageText(
            'This PC opened with an activation key, not a crft account. Ask crft for an account to use this.'
          )
        );
      if (!on) await online(() => cloud.remove()); // first: if crft.live cannot be reached the copy is still there, and the switch says so
      save('cloud_on', on ? '1' : '0');
      broadcast('settings');
    }
    if (body.on === true || (body.name !== undefined && getSettings().cloud_on === '1'))
      await cloud.uploadNow().catch(() => {}); // a failure shows on the page
    return status();
  });
  route('POST', '/api/cloud/upload', [], async ({ user }) => {
    ownerOnly(user);
    if (!cloud.status().on) throw new HttpError(400, messageText('Switch the cloud on first'));
    const changes = await cloud.checkQueue().catch(() => 0); // the owner's changes waiting on crft.live come first, so the copy has them
    await online(() => cloud.uploadNow());
    return { ...status(), changes };
  });

  route('GET', '/api/branches', [], async ({ user }) => {
    ownerOnly(user);
    return online(() => cloud.ask('/api/cloud/branches'));
  });
  route('GET', '/api/branches/report', [], async ({ user, query }) => {
    ownerOnly(user);
    if (!isDate(query.from) || !isDate(query.to)) throw new HttpError(400, messageText('Choose the dates'));
    const one = /^[0-9a-f]{64}$/.test(query.vault || '') ? '&vault=' + query.vault : '';
    return online(() => cloud.ask(`/api/cloud/report?from=${query.from}&to=${query.to}${one}`));
  });
  route('DELETE', '/api/branches/:id', [], async ({ user, params }) => {
    ownerOnly(user);
    if (!/^[0-9a-f]{64}$/.test(params.id) || params.id === cloud.vault())
      throw new HttpError(400, messageText('This branch is running on this PC'));
    await online(() => cloud.forget(params.id));
    return { ok: true };
  });

  // what the crft account in Settings needs to know (desktop/crft-account.js)
  const here = {
    get name() {
      return name() || '';
    },
    get on() {
      return cloud.status().on;
    },
    get always() {
      return getSettings().main_copy === '1';
    },
    // everything up to now is on the crft account, or it fails
    async save() {
      await cloud.checkQueue().catch(() => 0);
      if (cloud.status().busy) await cloud.uploadNow().catch(() => {}); // that one may have begun before the last sale
      await cloud.uploadNow();
    },
  };
  return { ask, here };
};
