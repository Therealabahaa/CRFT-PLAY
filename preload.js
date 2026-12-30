'use strict';
// Exposes a tiny, fixed set of desktop functions to the crft Play page (printing, opening the backup folder). The page gets no other access to the computer.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('kurDesktop', {
  printers: () => ipcRenderer.invoke('kur:printers'),
  print: (jobs, opts) => ipcRenderer.invoke('kur:print', jobs, opts),
  openFolder: dir => ipcRenderer.invoke('kur:openFolder', dir),
  pickFolder: () => ipcRenderer.invoke('kur:pickFolder'),
  pickDatabase: () => ipcRenderer.invoke('kur:pickDatabase'),
  autostart: on => ipcRenderer.invoke('kur:autostart', on),
  openDrawer: printer => ipcRenderer.invoke('kur:openDrawer', printer),
  protection: () => ipcRenderer.invoke('kur:protection'),
  encrypt: on => ipcRenderer.invoke('kur:encrypt', on),
  ownerRecoveryAvailable: () => ipcRenderer.invoke('kur:ownerRecoveryAvailable'),
  recoverOwner: input => ipcRenderer.invoke('kur:recoverOwner', input),
  licenseId: () => ipcRenderer.invoke('kur:licenseId'),
  licenseActivate: key => ipcRenderer.invoke('kur:licenseActivate', key),
  licenseState: () => ipcRenderer.invoke('kur:licenseState'),
  checkUpdates: () => ipcRenderer.invoke('kur:checkUpdates'),
  licenseLogin: (username, password) => ipcRenderer.invoke('kur:licenseLogin', username, password),
  licenseChoose: pick => ipcRenderer.invoke('kur:licenseChoose', pick),
  licenseBack: () => ipcRenderer.invoke('kur:licenseBack'),
  account: token => ipcRenderer.invoke('kur:account', token),
  accountSwitch: token => ipcRenderer.invoke('kur:accountSwitch', token),
  accountLogout: (token, username, password) => ipcRenderer.invoke('kur:accountLogout', token, username, password)
});
