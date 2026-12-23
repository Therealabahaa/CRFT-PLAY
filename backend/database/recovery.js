'use strict';

module.exports = function recovery({
  db,
  fs,
  path,
  DatabaseSync,
  logError,
  DATA_DIR,
  DB_FILE,
  BACKUP_DIR,
  IMPORT_PENDING,
  IMPORT_STAGED,
  IMPORT_CHECK,
  snapshot,
  pruneBackups,
  byBackupDay,
  isDailyBackup,
  dbIntegrity,
  HttpError,
  messageText,
  str,
  waNotify,
}) {
  // ---------- backups ----------
  // crft-play-YYYY-MM-DD.db is refreshed every hour and when the app closes, so it always holds today's data up to the last hour (30 days kept).
  // startup-*.db are safety copies taken before each launch. A backup is a complete, consistent copy of the database.
  function makeBackup() {
    try {
      const file = snapshot(`crft-play-${new Date().toLocaleDateString('sv')}.db`);
      pruneBackups();
      copyBackup(file);
      return file;
    } catch (e) {
      logError('Backup failed:', e);
      waNotify(
        'important',
        '⚠️ crft Play مقدرش يعمل نسخة احتياطية من البيانات: ' + e.message,
        6 * 3600 * 1000,
        'backup-failed'
      );
      throw e;
    }
  }

  // ---------- a second copy of the backups somewhere else ----------
  // The backups above sit on the same disk as the database: a dead disk or a stolen laptop takes them too. The owner can pick a second place — a USB
  // stick, an external disk, or a OneDrive / Google Drive folder (which then uploads it) — and each backup is also copied into "<that folder>\crft Play backups" (before the rename: "Kur backups", which is left as it was).
  // The copy runs in the background (the till never waits for a slow USB stick), goes to a temporary name first (a half-copied file never looks like a
  // good backup), keeps the same 30 days, and a failure (stick unplugged, disk full) is shown in Settings and sent to the owners at most every 6 hours.
  const COPY_SUB = 'crft Play backups';
  const copyDir = () =>
    db.prepare(`SELECT value FROM settings WHERE key = 'backup_copy_dir'`).get()?.value || '';
  const copyLast = () => {
    try {
      return JSON.parse(
        db.prepare(`SELECT value FROM settings WHERE key = 'backup_copy_last'`).get()?.value || 'null'
      );
    } catch {
      return null;
    }
  };
  const setCopyLast = (v) => {
    try {
      db.prepare(
        `INSERT INTO settings(key, value) VALUES ('backup_copy_last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run(JSON.stringify(v));
    } catch {
      /* the app is closing: the next start copies again */
    }
  };
  let copying = null;
  function copyBackup(file) {
    const dir = copyDir();
    if (!dir || copying) return copying; // one copy at a time; the next hourly backup catches up
    const target = path.join(dir, COPY_SUB),
      name = path.basename(file),
      tmp = path.join(target, name + '.part');
    copying = (async () => {
      try {
        await fs.promises.stat(dir); // the chosen place itself must be there (a missing USB stick or deleted folder is never quietly re-created on this disk)
        await fs.promises.mkdir(target, { recursive: true });
        await fs.promises.copyFile(file, tmp);
        await fs.promises.rm(path.join(target, name), { force: true });
        await fs.promises.rename(tmp, path.join(target, name));
        const old = (await fs.promises.readdir(target)).filter(isDailyBackup).sort(byBackupDay);
        for (const f of old.slice(0, Math.max(0, old.length - 30)))
          await fs.promises.rm(path.join(target, f), { force: true });
        setCopyLast({ at: new Date().toISOString(), ok: true, file: name });
      } catch (e) {
        fs.promises.rm(tmp, { force: true }).catch(() => {});
        logError('Backup copy failed:', e);
        setCopyLast({
          at: new Date().toISOString(),
          ok: false,
          error: String(
            e.code === 'ENOENT'
              ? `The folder ${dir} is not there (USB stick unplugged?)`
              : e.code === 'ENOSPC'
                ? 'The disk is full'
                : e.message
          ).slice(0, 200),
        });
        waNotify(
          'important',
          `⚠️ crft Play مقدرش ينسخ النسخة الاحتياطية إلى ${dir} (فلاشة مش متوصلة أو المكان مليان؟)\n${copyLast()?.error || e.message}`,
          6 * 3600 * 1000,
          'backup-copy-failed'
        );
      } finally {
        copying = null;
      }
    })();
    return copying;
  }

  function backupInfo() {
    let files = [];
    try {
      files = fs
        .readdirSync(BACKUP_DIR)
        .filter((f) => f.endsWith('.db'))
        .map((f) => {
          const s = fs.statSync(path.join(BACKUP_DIR, f));
          return { name: f, size: s.size, mtime: s.mtime.toISOString() };
        })
        .sort((a, b) => b.mtime.localeCompare(a.mtime));
    } catch {
      /* none yet */
    }
    const cd = copyDir();
    let copies = 0;
    try {
      if (cd) copies = fs.readdirSync(path.join(cd, COPY_SUB)).filter(isDailyBackup).length;
    } catch {
      /* not there (yet) */
    }
    return {
      dir: BACKUP_DIR,
      dataDir: DATA_DIR,
      integrity: dbIntegrity,
      files,
      copy: cd
        ? {
            dir: cd,
            folder: path.join(cd, COPY_SUB),
            last: copyLast(),
            copies,
            same_disk:
              path.parse(path.resolve(cd)).root.toLowerCase() ===
              path.parse(path.resolve(DATA_DIR)).root.toLowerCase(),
          }
        : null,
    };
  }
  // choose (or stop) the second place the backups are copied to. The folder must exist, be writable and not be inside crft Play's own data folder.

  const setBackupFolder = async ({ body }) => {
    const dir = str(body.dir, 400);
    if (!dir) {
      db.prepare(`DELETE FROM settings WHERE key IN ('backup_copy_dir', 'backup_copy_last')`).run();
      return backupInfo();
    }
    if (!path.isAbsolute(dir))
      throw new HttpError(
        400,
        messageText('Choose a folder (a full path such as E:\\ or C:\\Users\\you\\OneDrive)')
      );
    let st = null;
    try {
      st = fs.statSync(dir);
    } catch {
      /* checked below */
    }
    if (!st || !st.isDirectory())
      throw new HttpError(
        400,
        messageText('That folder is not there — plug the USB stick in, or choose another folder')
      );
    const inside = (a, b) => {
      const r = path.relative(path.resolve(b), path.resolve(a));
      return !r || (!r.startsWith('..') && !path.isAbsolute(r));
    };
    if (inside(dir, DATA_DIR) || inside(DATA_DIR, dir))
      throw new HttpError(
        400,
        messageText(
          'Choose a place outside crft Play’s own data folder — ideally a USB stick, another disk or your OneDrive / Google Drive folder'
        )
      );
    try {
      const t = path.join(dir, '.kur-write-test');
      fs.writeFileSync(t, 'ok');
      fs.unlinkSync(t);
    } catch {
      throw new HttpError(
        400,
        messageText('crft Play cannot save files in that folder — choose another one')
      );
    }
    db.prepare(
      `INSERT INTO settings(key, value) VALUES ('backup_copy_dir', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(path.resolve(dir));
    db.prepare(`DELETE FROM settings WHERE key = 'backup_copy_last'`).run();
    try {
      makeBackup();
    } catch {
      /* reported in the status */
    }
    await copying; // so the answer already says whether the first copy worked
    return backupInfo();
  };

  // "Copy now": a fresh backup, copied straight away; a failure (stick unplugged…) is recorded and shown like the hourly ones

  const copyNow = async () => {
    if (!copyDir()) throw new HttpError(400, messageText('Choose where to copy the backups first'));
    try {
      makeBackup();
    } catch {
      /* reported in the status */
    }
    await copying;
    return backupInfo();
  };

  const getBackupInfo = () => backupInfo();

  const backupNow = () => {
    makeBackup();
    return backupInfo();
  };

  // ---------- "Open a data file…": use a play.db (or a backup) brought from another PC, a download, or the backups folder ----------
  // 1) POST checks the chosen file on a copy inside the data folder (the file itself is never touched), and answers what is in it next to what is here now.
  // 2) POST /apply (after the manager confirms): today's data is saved as backups\before-import-*.db, and crft Play restarts on the chosen data.
  const dataSummary = (d) => {
    const one = (sql, fallback = null) => {
      try {
        return Object.values(d.prepare(sql).get() || {})[0] ?? fallback;
      } catch {
        return fallback;
      }
    };
    return {
      cafe_name: one(`SELECT value FROM settings WHERE key = 'cafe_name'`, ''),
      orders: one('SELECT COUNT(*) FROM orders', 0),
      last_order: one('SELECT MAX(created_at) FROM orders'),
      items: one('SELECT COUNT(*) FROM items', 0),
      users: one('SELECT COUNT(*) FROM users WHERE active = 1', 0),
    };
  };

  const stageImport = ({ body }) => {
    if (!global.kurRestart)
      throw new HttpError(
        400,
        messageText('Opening a data file works in the crft Play desktop app')
      );
    const file = str(body.file, 600);
    if (!file || !path.isAbsolute(file)) throw new HttpError(400, messageText('Choose the data file'));
    const src = path.resolve(file);
    if (
      [DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm', IMPORT_PENDING, IMPORT_STAGED, IMPORT_CHECK].some(
        (f) => path.resolve(f).toLowerCase() === src.toLowerCase()
      )
    )
      throw new HttpError(
        400,
        messageText(
          'That is the data crft Play is using now — choose the file you brought (for example in Downloads)'
        )
      );
    let st = null;
    try {
      st = fs.statSync(src);
    } catch {
      /* below */
    }
    if (!st || !st.isFile()) throw new HttpError(400, messageText('That file is not there'));
    for (const f of [IMPORT_STAGED, IMPORT_CHECK, IMPORT_CHECK + '-wal', IMPORT_CHECK + '-shm'])
      fs.rmSync(f, { force: true });
    try {
      fs.copyFileSync(src, IMPORT_CHECK);
      if (fs.existsSync(src + '-wal')) fs.copyFileSync(src + '-wal', IMPORT_CHECK + '-wal'); // copied while crft Play was open on the other PC: its latest sales are in there
    } catch (e) {
      throw new HttpError(
        400,
        e.code === 'EACCES' || e.code === 'EPERM'
          ? messageText(
              'Windows will not let crft Play read that file. If the data was encrypted on the old PC, turn encryption off there, close crft Play and copy play.db again.'
            )
          : messageText`Could not read that file: ${e.message}`
      );
    }
    let d = null,
      theirs;
    try {
      try {
        d = new DatabaseSync(IMPORT_CHECK);
      } catch {
        throw new HttpError(
          400,
          messageText('That file is not crft Play data (it is not a database)')
        );
      }
      let check = 'ok';
      try {
        check = String(Object.values(d.prepare('PRAGMA quick_check').get())[0]);
      } catch (e) {
        check = String(e.message);
      }
      if (/file is not a database|not a database/i.test(check))
        throw new HttpError(
          400,
          messageText('That file is not crft Play data (it is not a database)')
        );
      if (check !== 'ok')
        throw new HttpError(
          400,
          messageText`That file is damaged (${check.slice(0, 120)}) — copy it again from the old PC, or choose one of its backups`
        );
      const has = (t) => !!d.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t);
      if (!['settings', 'users', 'orders', 'items'].every(has))
        throw new HttpError(400, messageText('That file is not crft Play data'));
      theirs = dataSummary(d);
      if (!theirs.users)
        throw new HttpError(
          400,
          messageText('That file has no staff accounts, so nobody could sign in with it')
        );
      // the second copy of the backups points at a folder on the old PC: forgotten here when that folder does not exist on this one (choose it again)
      const cd = d.prepare(`SELECT value FROM settings WHERE key = 'backup_copy_dir'`).get()?.value;
      if (cd && !fs.existsSync(cd))
        d.prepare(`DELETE FROM settings WHERE key IN ('backup_copy_dir', 'backup_copy_last')`).run();
      d.exec(`VACUUM INTO '${IMPORT_STAGED.replace(/'/g, "''")}'`); // one clean, complete file
    } finally {
      try {
        d?.close();
      } catch {
        /* already closed */
      }
      for (const f of [IMPORT_CHECK, IMPORT_CHECK + '-wal', IMPORT_CHECK + '-shm']) {
        try {
          fs.rmSync(f, { force: true });
        } catch {
          /* removed at the next start */
        }
      }
    }
    return { ok: true, file: src, theirs, ours: dataSummary(db) };
  };

  const cancelImport = () => {
    fs.rmSync(IMPORT_STAGED, { force: true });
    return { ok: true };
  };

  const applyImport = () => {
    if (!global.kurRestart)
      throw new HttpError(
        400,
        messageText('Opening a data file works in the crft Play desktop app')
      );
    if (!fs.existsSync(IMPORT_STAGED)) throw new HttpError(400, messageText('Choose the data file again'));
    const d = new Date(),
      p = (n) => String(n).padStart(2, '0'),
      name = `before-import-${d.toLocaleDateString('sv')}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.db`;
    snapshot(name); // everything here now, kept in case the wrong file was chosen
    fs.renameSync(IMPORT_STAGED, IMPORT_PENDING);
    setTimeout(() => global.kurRestart(), 700); // the answer reaches the page first
    return { ok: true, backup: name };
  };

  return {
    copyDir,
    copyLast,
    makeBackup,
    setBackupFolder,
    copyNow,
    getBackupInfo,
    backupNow,
    stageImport,
    cancelImport,
    applyImport,
  };
};
