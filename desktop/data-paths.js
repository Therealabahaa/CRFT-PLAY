'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { app, ipcMain } = require('electron');

// Called before the single-instance lock. Deferred recovery prompts stay in startApp.
function initializeDataPaths() {
  // Pinned to the app's first name (PlayStation Cyber): every shop's data, licence and window settings stay exactly where they are.
  const root = path.join(app.getPath('appData'), 'PlayStation Cyber');
  app.setPath('userData', root);
  if (app.isPackaged) {
    const secure = path.join(root, 'data');
    fs.mkdirSync(secure, { recursive: true });
    process.env.KUR_DATA = secure;
    const mark = path.join(secure, 'acl-locked');
    if (!fs.existsSync(mark)) {
      const sp = cp.spawnSync,
        q = (args) => sp('icacls', args, { windowsHide: true });
      try {
        const me =
          (process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' : '') +
          require('node:os').userInfo().username;
        // 1) the folder itself: only this Windows account and the system. 2) everything already inside simply inherits that (no per-file permissions to get wrong).
        const r1 = q([
          secure,
          '/inheritance:r',
          '/grant:r',
          me + ':(OI)(CI)F',
          '/grant:r',
          'SYSTEM:(OI)(CI)F',
        ]);
        const r2 = r1.status === 0 ? q([secure + '\\*', '/reset', '/T', '/C', '/Q']) : r1;
        // 3) make sure crft Play itself can still open its own files; if not, undo everything so the data is never left unreachable
        const db = path.join(secure, 'play.db');
        let ok = r2.status === 0;
        try {
          fs.mkdirSync(secure, { recursive: true });
          if (fs.existsSync(db)) fs.accessSync(db, fs.constants.R_OK | fs.constants.W_OK);
          const t = path.join(secure, '.write-test');
          fs.writeFileSync(t, 'x');
          fs.unlinkSync(t);
        } catch {
          ok = false;
        }
        if (ok) fs.writeFileSync(mark, new Date().toISOString());
        else {
          q([secure, '/reset', '/T', '/C', '/Q']);
          fs.appendFileSync(
            path.join(root, 'move-problem.txt'),
            `${new Date().toISOString()} could not lock the folder, left it as it was\n`
          );
        }
      } catch {
        try {
          cp.spawnSync('icacls', [secure, '/reset', '/T', '/C', '/Q'], {
            windowsHide: true,
          });
        } catch {
          /* nothing more to do */
        }
      }
    }
    // Windows file encryption (EFS), switched on/off in Settings: it is carried out here, at start-up, because Windows cannot encrypt a file that is open.
    // Once the folder is encrypted, every new file in it (daily backups, logs) is encrypted automatically.
    for (const [flag, sw] of [
      ['want-encrypt', '/e'],
      ['want-decrypt', '/d'],
    ]) {
      const fp = path.join(secure, flag);
      if (fs.existsSync(fp)) {
        try {
          cp.spawnSync('cipher', [sw, '/s:' + secure], { windowsHide: true });
        } catch {
          /* best effort */
        }
        try {
          fs.unlinkSync(fp);
        } catch {
          /* ignore */
        }
      }
    }
  } else {
    // development: its own folder, so a copy run from source never writes in the data of the installed app. KUR_DATA set before starting = that folder instead.
    process.env.KUR_DATA = process.env.KUR_DATA || path.join(root, 'dev-data');
  }
}

const dataDir = () => path.resolve(process.env.KUR_DATA); // the data folder itself: database, backups, logs and crft Play's own marker files
const run = (cmd, args) =>
  new Promise((resolve) =>
    cp.execFile(cmd, args, { windowsHide: true }, (err, out, errOut) =>
      resolve({ ok: !err, out: String(out || '') + String(errOut || '') })
    )
  );
async function protectionState() {
  if (!app.isPackaged) return { available: false };
  const r = await run('cipher', [dataDir()]); // the data folder only (database, backups, logs)
  const line = r.out.split(/\r?\n/).find((l) => /\S/.test(l) && /^\s*[EU]\s/.test(l));
  const pending = fs.existsSync(path.join(dataDir(), 'want-encrypt'))
    ? 'encrypt'
    : fs.existsSync(path.join(dataDir(), 'want-decrypt'))
      ? 'decrypt'
      : '';
  return {
    available: true,
    locked: fs.existsSync(path.join(dataDir(), 'acl-locked')),
    encrypted: !!line && /^\s*E\s/.test(line),
    pending,
    folder: dataDir(),
  };
}

function registerProtection() {
  ipcMain.handle('kur:protection', () => protectionState());
  ipcMain.handle('kur:encrypt', async (_e, on) => {
    // asks for it; it happens the next time crft Play starts, before the database is opened
    if (!app.isPackaged) return { ok: false, error: 'Only in the installed app' };
    try {
      for (const f of ['want-encrypt', 'want-decrypt']) fs.rmSync(path.join(dataDir(), f), { force: true });
      fs.writeFileSync(path.join(dataDir(), on ? 'want-encrypt' : 'want-decrypt'), new Date().toISOString());
      return { ok: true, state: await protectionState() };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  });
}
module.exports = { initializeDataPaths, registerProtection, dataDir };
