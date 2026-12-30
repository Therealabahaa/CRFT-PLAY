'use strict';

// 📱 A lounge that lives on a tablet, with no PC: its first minute on the crft server, and a forgotten owner password. Only the crft host asks for
// these (cloud-host/start.js), after crft.live checked the crft account's username and password.
module.exports = function noPc({
  db,
  validPin,
  setOwnerPassword,
  checkOwner,
  linked,
  replaced,
  saved,
  upload,
}) {
  const owner = () =>
    db.prepare("SELECT id, name FROM users WHERE role = 'owner' AND active = 1 ORDER BY id LIMIT 1").get();
  const put = (key, value) =>
    db
      .prepare(
        'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .run(key, value);
  return {
    // before anyone can reach it: the owner's own password instead of the one every new lounge starts with
    async first(b) {
      const name = String(b.lounge || '')
        .trim()
        .slice(0, 60);
      if (!name || !validPin(b.pin)) return { ok: false };
      setOwnerPassword(owner(), b.pin, 'The lounge was started with no PC');
      put('cafe_name', name);
      put('branch_name', name);
      put('language', b.language === 'ar' ? 'ar' : 'en');
      put('cloud_on', '1'); // its copy on the crft account is the copy outside the crft server
      put('cloud_asked', '1');
      saved();
      upload().catch(() => {}); // it is tried again by itself
      return { ok: true };
    },
    async owner(b) {
      const who = owner();
      if (!who || !validPin(b.pin)) return { ok: false };
      setOwnerPassword(who, b.pin, 'Owner password reset through the linked crft account');
      return { ok: true, name: who.name };
    },
    // a device wants in with the crft account: is this the owner's password?
    door: (b) => checkOwner(String(b.pin ?? '')),
    linked(b) {
      if (b.replaced) replaced(Number(b.replaced)); // the old one asks, and is locked out
      linked(String(b.name || '').slice(0, 40), String(b.device || '').slice(0, 60), !!b.replaced);
      return { ok: true };
    },
  };
};
