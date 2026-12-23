'use strict';
const { BrowserWindow, Menu, shell } = require('electron');
const path = require('node:path');
function windowOptions(root) {
  return {
    width: 1400,
    height: 880,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#111111',
    title: 'crft Play',
    show: false,
    icon: path.join(root, 'build', 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(root, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  };
}
function configureWindow(win, PORT) {
  Menu.setApplicationMenu(null);
  const origin = `http://127.0.0.1:${PORT}`; // the exact address crft Play's server listens on ("localhost" can lead to another program on the IPv6 address)
  win.loadURL(origin);
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
    BrowserWindow.getAllWindows().forEach((w) => {
      if (w !== win) w.destroy();
    });
  }); // also closes the activation window
  const wc = win.webContents;
  // the window may only ever show this app: no navigating away, and links to other sites open in the normal browser
  wc.on('will-navigate', (e, url) => {
    if (!url.startsWith(origin)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url) && !url.startsWith(origin)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // the app is designed for 100% zoom â€” ignore Ctrl+wheel / pinch so the interface can never shrink or grow by accident
  wc.setVisualZoomLevelLimits(1, 1);
  wc.on('zoom-changed', () => wc.setZoomLevel(0));
  wc.on('did-finish-load', () => wc.setZoomLevel(0));
  // recover by itself if the page ever crashes or the server wasn't ready yet
  wc.on('render-process-gone', () =>
    setTimeout(() => {
      if (!win.isDestroyed()) win.loadURL(origin);
    }, 500)
  );
  wc.on('did-fail-load', (_e, code, _d, _u, isMain) => {
    if (isMain && code !== -3)
      setTimeout(() => {
        if (!win.isDestroyed()) win.loadURL(origin);
      }, 1000);
  });
  wc.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    if (i.key === 'F11') win.setFullScreen(!win.isFullScreen());
    if (i.key === 'F5' && process.env.KUR_DEBUG) win.reload(); // staff can't reload by accident (it would wipe the order being rung up)
    if (process.env.KUR_DEBUG && i.control && i.shift && i.key.toLowerCase() === 'i') wc.toggleDevTools(); // developer tools are hidden from staff
  });
  // right-click in a text box: cut / copy / paste
  wc.on('context-menu', (_e, p) => {
    if (!p.isEditable && !p.selectionText) return;
    Menu.buildFromTemplate([
      ...(p.isEditable ? [{ role: 'cut' }] : []),
      { role: 'copy' },
      ...(p.isEditable ? [{ role: 'paste' }] : []),
      { type: 'separator' },
      { role: 'selectAll' },
    ]).popup({ window: win });
  });
}

module.exports = { windowOptions, configureWindow };
