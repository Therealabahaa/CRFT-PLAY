'use strict';
// The crft account of this PC, from the owner's Settings: which account and branch it is, going to another branch, and logging out.
// The lounge's data is never deleted by any of this. Before another branch is opened, everything here has reached the account; logging out leaves it
// all on this PC. Both close the app and open it again on the crft sign-in screen, so the lounge is closed while anything changes
// (desktop/branch-setup.js). No Electron in this file: tests/crft-account.js runs it as it is.
const fs = require('node:fs');

const NO_NET = {
  error: 'No internet connection, or crft.live could not be reached. Nothing was changed.',
  error_ar: 'مفيش إنترنت، أو crft.live مش متاح. مفيش حاجة اتغيرت.',
};
module.exports = function crftAccount({
  file, // the saved licence
  machine,
  readToken,
  account,
  lounge, // () => { name, on, always, save() }: the open lounge (backend/cloud/service.js)
  reopen, // ('switch' | 'out'): the app closes and opens on the crft sign-in screen
  log = () => {},
}) {
  const out = file + '.signed-out';
  const read = (f) => {
    try {
      return fs.readFileSync(f, 'utf8').trim();
    } catch {
      return '';
    }
  };
  const claims = () => (account.isToken(read(file)) ? readToken(read(file)) : null);
  let busy = false;
  const alone = async (work) => {
    if (busy) return { ok: false };
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  };

  function info() {
    const t = claims(),
      c = lounge();
    if (!t) return { kind: read(file) ? 'key' : 'none', name: c.name };
    return {
      kind: 'account',
      name: c.name,
      plan: t.plan,
      // why another branch cannot be opened from here
      no_switch: t.plan !== 'max' ? 'plan' : c.always ? 'always' : !c.on ? 'cloud' : '',
    };
  }
  const switchBranch = () =>
    alone(async () => {
      const i = info();
      if (i.kind === 'key' || i.no_switch) return { ok: false };
      if (i.kind === 'account')
        try {
          await lounge().save(); // or what was sold since the last copy would stay behind on this PC
        } catch (e) {
          log('switching branch: ' + e.message);
          return {
            ok: false,
            error: `The latest sales could not be saved to your crft account, so nothing was changed. ${e.message}`,
            error_ar: `مقدرناش نحفظ آخر المبيعات على حساب crft، فمفيش حاجة اتغيرت. ${e.ar || e.message}`,
          };
        }
      reopen('switch');
      return { ok: true };
    });
  // The account's own password: whoever logs out can log in again, and a cashier cannot close the lounge by mistake.
  const logOut = (username, password) =>
    alone(async () => {
      const t = claims();
      if (!t) return { ok: false };
      const r = await account.verifyLoungeOwner(
        machine(),
        read(file),
        String(username || ''),
        String(password || '')
      );
      if (!r.ok) return { ok: false, ...(r.status ? { error: r.error, error_ar: r.error_ar } : NO_NET) };
      const c = lounge();
      if (c.on && !c.always)
        await Promise.race([c.save(), new Promise((done) => setTimeout(done, 15000).unref?.())]).catch((e) =>
          log('logging out: ' + e.message)
        ); // it stays on this PC anyway
      forget();
      reopen('out');
      return { ok: true };
    });
  // the sign-in is put aside, and with it whose lounge is on this PC
  function forget() {
    if (!fs.existsSync(file)) return;
    fs.rmSync(out, { force: true });
    fs.renameSync(file, out);
  }
  return {
    info,
    switchBranch,
    logOut,
    forget,
    // the account the lounge on this PC belongs to: 0 = not known
    owner: () => readToken(read(out))?.account || claims()?.account || 0,
    signedIn: () => fs.rmSync(out, { force: true }),
  };
};
