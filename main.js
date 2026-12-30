'use strict';
// crft Play — desktop app shell (Electron). Runs the local server inside the app and shows it in a native window.
const { app, BrowserWindow, Menu, shell, ipcMain, dialog } = require('electron');
if (process.platform === 'win32') app.setAppUserModelId('com.pscyber.manager');
const fs = require('node:fs');
const path = require('node:path');
const { freePort, waitForServer } = require('./desktop/local-server');
const { windowOptions, configureWindow } = require('./desktop/till-window');

const { initializeDataPaths, registerProtection, dataDir } = require('./desktop/data-paths');
initializeDataPaths();
const onlyCopy = app.requestSingleInstanceLock(); // a second copy closes at once, without touching the data the first one has open
if (!onlyCopy) app.quit();

let PORT = Number(process.env.KUR_PORT) || 3000;
let win;
const { registerPrinting, printJobs, reportPdf } = require('./desktop/printing');
registerPrinting();
registerProtection();
require('./desktop/printer-transport').registerDrawer();
// the Windows "choose a folder" window, for the second copy of the backups (USB stick, external disk, OneDrive / Google Drive folder)
ipcMain.handle('kur:pickFolder', async e => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: 'Where should crft Play keep a second copy of the backups?', buttonLabel: 'Use this folder', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? '' : (r.filePaths[0] || '');
});
// "Open a data file…" (Settings → Data & backup): the Windows "open a file" window, for a play.db or a backup brought to this PC.
// Only the path goes back; the server checks the file (manager only) and switches to it after crft Play restarts.
ipcMain.handle('kur:pickDatabase', async e => {
  if (!fromAppWindow(e)) return '';
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title: 'Choose the crft Play data file (play.db or a backup)', buttonLabel: 'Open this data',
    defaultPath: app.getPath('downloads'), properties: ['openFile'], filters: [{ name: 'crft Play data (*.db)', extensions: ['db'] }, { name: 'All files', extensions: ['*'] }] });
  return r.canceled ? '' : (r.filePaths[0] || '');
});
global.kurRestart = () => { app.relaunch(); app.quit(); };
global.kurPdf = reportPdf;
// Start crft Play with Windows — so after a restart or a power cut the till (and the owner's web address) come back by themselves.
// Switched on once, the first time the installed crft Play runs; Settings can switch it off. Only in the installed app (the dev copy is electron.exe).
const AUTOSTART_MARK = () => path.join(app.getPath('userData'), 'autostart-set');
const autostart = () => app.isPackaged ? app.getLoginItemSettings().openAtLogin : null;
if (app.isPackaged) app.whenReady().then(() => {
  try { if (!fs.existsSync(AUTOSTART_MARK())) { app.setLoginItemSettings({ openAtLogin: true }); fs.writeFileSync(AUTOSTART_MARK(), new Date().toISOString()); } } catch { /* not important enough to stop crft Play */ }
});
ipcMain.handle('kur:autostart', (_e, on) => {
  if (!app.isPackaged) return null;
  if (typeof on === 'boolean') app.setLoginItemSettings({ openAtLogin: on });
  return autostart();
});
ipcMain.handle('kur:openFolder', async (_e, dir) => {
  const root = path.resolve(process.env.KUR_DATA), target = path.resolve(String(dir || root));
  if (target !== root && !target.startsWith(root + path.sep)) return 'not allowed';
  fs.mkdirSync(target, { recursive: true });
  return shell.openPath(target);
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

// ---- licence: the installed app only starts on a PC that has a key made for its machine ID (see license.js). `npm start` (development) is not checked.
// A crft account works too (account.js): the subscription token crft.live gives is saved in the same file.
const lic = require('./license.js');
const account = require('./account.js');
const { recoverOwner } = require('./owner-recovery.js');
const licFile = path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'PlayStation Cyber', 'license.key');
const savedLicence = () => { try { return fs.readFileSync(licFile, 'utf8').trim(); } catch { return ''; } };
const saveLicence = text => { fs.mkdirSync(path.dirname(licFile), { recursive: true }); fs.writeFileSync(licFile, String(text).trim()); };
// the clock check (licence-guard.js): the newest date seen is kept beside the licence and in the app's own folder
const guard = require('./licence-guard.js')({
  files: [path.join(path.dirname(licFile), 'last-seen.txt'), path.join(app.getPath('userData'), 'seen.dat')],
  status: () => lic.status(lic.machineId(), savedLicence()),
});
const licState = () => guard.state();
const licensed = () => licState().ok;
let activationScreen, recoveryStore, recoveryBusy = false;
function recoveryIdentity() {
  const token = savedLicence(), machine = lic.machineId();
  if (!account.isToken(token) || !licState().ok) return null;
  const claims = lic.readToken(token);
  return claims?.app === 'play' && claims.machine === machine && Number.isSafeInteger(claims.account) && claims.account > 0
    ? { accountId: claims.account, token, machine } : null;
}
function fromAppWindow(e) {
  return !!win && !win.isDestroyed() && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame
    && new URL(e.senderFrame.url).origin === `http://127.0.0.1:${PORT}`;
}
ipcMain.handle('kur:ownerRecoveryAvailable', e => {
  if (!fromAppWindow(e)) return false;
  const identity = recoveryIdentity();
  return !!identity && !!recoveryStore?.boundToAccount(identity.accountId);
});
ipcMain.handle('kur:recoverOwner', async (e, input) => {
  if (!fromAppWindow(e) || !recoveryStore) return 'unavailable';
  if (recoveryBusy) return 'busy';
  recoveryBusy = true;
  try {
    return await recoverOwner(input, () => fromAppWindow(e) ? recoveryIdentity() : null,
      account.verifyCafeOwner, recoveryStore);
  } finally { recoveryBusy = false; }
});
ipcMain.handle('kur:licenseId', () => lic.machineId());
ipcMain.handle('kur:licenseState', () => ({ ...licState(), packaged: app.isPackaged, version: app.getVersion(), asked }));
ipcMain.handle('kur:checkUpdates', async e => {
  if (!fromAppWindow(e) || !app.isPackaged || !licensed()) return;
  await startUpdater()?.check();
});
function fromActivationWindow(e) {
  return !!activationScreen && !activationScreen.isDestroyed() && e.sender === activationScreen.webContents &&
    e.senderFrame === activationScreen.webContents.mainFrame && e.senderFrame.url === require('node:url').pathToFileURL(path.join(__dirname, 'public', 'license.html')).href;
}
// the crft account from Settings, the owner only: another branch, or logging out. The app opens again on the crft sign-in screen; what for is
// written down until then ('switch' = the lounge is still signed in, so there is a way back; 'out' = logged out).
const askFile = () => path.join(app.getPath('userData'), 'crft-account');
const myAccount = require('./desktop/crft-account.js')({
  file: licFile, machine: () => lic.machineId(), readToken: lic.readToken, account, lounge: () => global.kurLounge, log: m => console.log(m),
  reopen: why => { fs.writeFileSync(askFile(), why); setTimeout(() => global.kurRestart(), 300); }, // the answer reaches the page first
});
let asked = '';
function takeAsked() {
  try { const why = fs.readFileSync(askFile(), 'utf8'); fs.rmSync(askFile(), { force: true }); if (why === 'switch' || why === 'out') asked = why; } catch { /* an ordinary start */ }
  if (asked === 'out') myAccount.forget(); // a renewal that was on its way can have put the sign-in back
  return asked;
}
// asked of the lounge itself, so it holds wherever its main copy runs
const ownerHere = async (e, token) => {
  if (!fromAppWindow(e) || typeof token !== 'string' || !token) return false;
  try { const r = await fetch(`http://127.0.0.1:${PORT}/api/me`, { headers: { authorization: 'Bearer ' + token } }); return r.ok && !!(await r.json()).user?.owner; } catch { return false; }
};
ipcMain.handle('kur:account', async (e, token) => await ownerHere(e, token) ? myAccount.info() : null);
ipcMain.handle('kur:accountSwitch', async (e, token) => await ownerHere(e, token) ? myAccount.switchBranch() : { ok: false });
ipcMain.handle('kur:accountLogout', async (e, token, username, password) => await ownerHere(e, token) ? myAccount.logOut(username, password) : { ok: false });
ipcMain.handle('kur:licenseBack', e => {
  if (!fromActivationWindow(e) || asked !== 'switch' || signingIn || (app.isPackaged && !licensed())) return false;
  setImmediate(() => startApp());
  return true;
});
ipcMain.handle('kur:licenseActivate', (e, key) => {
  if (!fromActivationWindow(e)) return false;
  if (!lic.verify(lic.machineId(), key) || account.isToken(key)) return false;
  saveLicence(key);
  setImmediate(() => startApp());
  return true;
});
ipcMain.handle('kur:licenseLogin', async (e, username, password) => {
  if (!fromActivationWindow(e)) return { ok: false };
  return signedIn(() => branches().signIn(username, password, require('node:os').hostname(), { switching: asked === 'switch' }));
});
// the account has branches already and this PC runs none of them: what the owner picked (public/license.html)
ipcMain.handle('kur:licenseChoose', async (e, pick) => {
  if (!fromActivationWindow(e)) return { ok: false };
  return signedIn(() => branches().choose(pick));
});
let branchSetup, signingIn = false;
const branches = () => branchSetup ||= require('./desktop/branch-setup')({
  dataDir: process.env.KUR_DATA, machine: () => lic.machineId(), account, log: m => console.log(m),
  licence: { valid: token => lic.status(lic.machineId(), token).ok, save: (token, today) => { saveLicence(token); myAccount.signedIn(); guard.markReal(today); },
    account: token => lic.readToken(token)?.account || 0, before: () => myAccount.owner() },
});
async function signedIn(step) {
  if (signingIn || started) return { ok: false };
  signingIn = true;
  try {
    const r = await step();
    if (r.ok && !r.choose) setImmediate(() => startApp());
    return r;
  } finally { signingIn = false; }
}
function activationWindow() {
  const w = new BrowserWindow({ width: 520, height: 600, resizable: false, title: 'Activate crft Play', autoHideMenuBar: true, icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false } });
  Menu.setApplicationMenu(null);
  activationScreen = w;
  w.loadFile(path.join(__dirname, 'public', 'license.html'));
  w.on('closed', () => { if (!licensed()) app.quit(); });
  return w;
}
// automatic updates from crft.live, signed by crft (see updater.js). The installed app only. Started as soon as the
// app opens — also on the activation screen — so a copy locked for being too old can still update itself.
let updater = null;
function startUpdater() {
  if (updater || !app.isPackaged) return updater;
  const parent = () => (win && !win.isDestroyed() ? win : undefined);
  updater = require('./updater.js').start({
    app: 'play', name: 'crft Play', version: app.getVersion(), exe: process.execPath, pid: process.pid,
    ask: m => dialog.showMessageBox(parent(), {
      type: 'info', buttons: ['حدّث الآن · Update now', 'لاحقًا · Later'], defaultId: 0, cancelId: 1, title: 'crft Play',
      message: `نسخة جديدة من crft Play جاهزة (${m.version})\ncrft Play ${m.version} is ready to install.`,
      detail: [m.notes?.ar, m.notes?.en].filter(Boolean).join('\n') + (m.notes?.ar || m.notes?.en ? '\n\n' : '') +
        'هيقفل البرنامج دقيقة ويفتح لوحده، وبياناتك زي ما هي.\ncrft Play closes for about a minute and opens again by itself. Your data stays exactly as it is.',
    }).then(r => r.response === 0),
    // a required update: one button, no "Later" — this version no longer works
    mustUpdate: m => dialog.showMessageBox(parent(), {
      type: 'warning', buttons: ['حدّث الآن · Update now'], defaultId: 0, cancelId: 0, noLink: true, title: 'crft Play',
      message: `لازم تحدّث crft Play لنسخة ${m.version}\nAn update to crft Play ${m.version} is required.`,
      detail: [m.notes?.ar, m.notes?.en].filter(Boolean).join('\n') + (m.notes?.ar || m.notes?.en ? '\n\n' : '') +
        'النسخة اللي على الجهاز ده مبقتش شغالة. هيقفل البرنامج دقيقة ويفتح لوحده، وبياناتك زي ما هي.\nThe version on this PC no longer works. crft Play closes for about a minute and opens again by itself. Your data stays exactly as it is.',
    }),
    // updates are bought: only versions this PC's updates cover are offered
    canUpdate: m => account.canUpdate('play', lic.machineId(), savedLicence(), m.version),
    outOfPlan: (m, c) => dialog.showMessageBox(parent(), {
      type: 'info', buttons: ['حسنًا · OK'], defaultId: 0, title: 'crft Play',
      message: `نسخة جديدة من crft Play نزلت (${m.version})\ncrft Play ${m.version} is out.`,
      detail: `تحديثاتك خلصت يوم ${c.updates_until}. نسختك الحالية هتفضل شغالة عادي — كلّم crft لو عايز تجدد التحديثات وتاخد الجديد.\nYour updates ended on ${c.updates_until}. Your current version keeps working — contact crft to renew updates and get the new one.`,
    }),
    quit: () => app.quit(), log: m => console.log(m),
  });
  return updater;
}
let started = false;
async function startApp() {
  if (started) return; started = true;
  PORT = await freePort(PORT);
  process.env.PORT = String(PORT);
  try { recoveryStore = require('./server.js'); }
  catch (e) {
    dialog.showErrorBox('crft Play', 'تعذر فتح البيانات. لا تحذف البرنامج أو مجلد البيانات.\nCould not open the shop data. Keep the app and data folder in place.\n\n' + dataDir() + '\n' + e.message);
    app.quit();
    return;
  }
  global.kurPrintOrderSlip = async (job, opts) => {
    if (opts.printer === '__ask') throw new Error('Choose a receipt printer on the shop PC');
    const [result] = await printJobs(win.webContents, [job], opts);
    if (!result.ok) throw new Error(result.error);
  };
  const identity = recoveryIdentity();
  if (identity) recoveryStore.bindRecoveryAccount(identity.accountId);
  // a crft account: keep its token renewed, and say so a week before the subscription ends
  if (app.isPackaged) {
    const fresh = account.keepFresh({ app: 'play', machineId: lic.machineId, file: licFile, log: m => console.log(m), onUpdateRequired: () => startUpdater()?.check(),
      valid: token => lic.status(lic.machineId(), token).ok, onRenewed: r => guard.markReal(r.today),
      // refused twice by crft.live (account deleted / switched off, PC removed, ended): say why, reopen on the sign-in screen
      onRevoked: r => dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'warning', title: 'crft Play', buttons: ['حسنًا · OK'],
        message: [r.error_ar, r.error].filter(Boolean).join('\n') || 'crft.live refused this sign-in.', detail: 'كلّم crft. · Contact crft.' })
        .finally(() => { app.relaunch(); app.quit(); }), });
    global.kurAccountCheck = () => fresh.once(); // crft.live said this branch was opened on another PC: asked again now, not in an hour
    // the subscription (or free trial) is checked again every 10 minutes while the app runs, not only when it opens:
    // once it has ended (or the PC's date was turned back) the app says so and reopens on the activation screen
    guard.markSeen();
    let told = false;
    setInterval(() => {
      guard.markSeen();
      const st = licState();
      if (st.ok || told) return;
      told = true;
      const why = st.reason === 'clock'
        ? 'تاريخ الجهاز غلط. اظبط التاريخ والساعة في الويندوز.\nThis PC\'s date is wrong. Set the correct date and time in Windows.'
        : 'اشتراك crft Play (أو التجربة المجانية) خلص. كلّم crft عشان تشترك — بياناتك محفوظة.\nYour crft Play subscription (or free trial) has ended. Contact crft to subscribe - your data is kept.';
      dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'warning', title: 'crft Play', buttons: ['حسنًا · OK'], message: why })
        .finally(() => { app.relaunch(); app.quit(); });
    }, 10 * 60 * 1000).unref?.();
    const st = licState();
    if (st.kind === 'account' && st.daysLeft <= 7) setTimeout(() => dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: 'warning', title: 'crft Play', buttons: ['حسنًا · OK'],
      message: st.daysLeft === 0 ? 'اشتراك crft Play بينتهي النهارده.\nYour crft Play subscription ends today.'
        : `اشتراك crft Play بينتهي يوم ${st.endsOn} (فاضل ${st.daysLeft} يوم).\nYour crft Play subscription ends on ${st.endsOn} (${st.daysLeft} days left).`,
      detail: 'كلّم crft للتجديد. · Contact crft to renew it.',
    }), 5000);
  }
  waitForServer(PORT, () => {
    win = new BrowserWindow(windowOptions(__dirname));
    configureWindow(win, PORT);
    win.once('ready-to-show', () => recoveryStore.startRemotePrinting());
  });
}
app.whenReady().then(async () => {
  if (!onlyCopy) return;
  startUpdater(); // first, so even a copy that can't open (too old to renew) still gets its update
  // a crft account's token that lapsed while the PC was off: renewed now if there is internet, before asking anyone
  if (app.isPackaged && !licensed() && account.isToken(savedLicence())) {
    const r = await account.refresh('play', lic.machineId(), savedLicence());
    if (r.ok && r.token && lic.status(lic.machineId(), r.token).ok) { saveLicence(r.token); guard.markReal(r.today); }
    else if (r.update_required) updater?.check();
  }
  if (!takeAsked() && (!app.isPackaged || licensed())) startApp(); else activationWindow();
});
// a last, complete backup of today's data whenever the app closes
let backedUp = false;
app.on('before-quit', () => { if (!backedUp) { backedUp = true; try { global.kurBackupNow?.(); } catch { /* the server already logged it */ } } });
// ☁️ the cloud copy: what changed since the last one is sent before the app closes (8 seconds at most; no internet = it goes next time)
let cloudFlushed = false;
app.on('before-quit', e => {
  if (cloudFlushed || !global.kurCloudFlush) return;
  cloudFlushed = true; e.preventDefault();
  Promise.race([Promise.resolve().then(() => global.kurCloudFlush()), new Promise(r => setTimeout(r, 8000))]).catch(() => {}).finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { global.kurCloseDb?.(); }); // quitting for sure now (unlike before-quit): close the database cleanly
