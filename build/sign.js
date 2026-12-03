'use strict';
// Code-signing for crft Play's build: package.json → afterPack / afterAllArtifactBuild call the hooks at the bottom.
//
// Signing is what stops Windows showing "Windows protected your PC" with "Unknown publisher" on the installer.
// It needs a code-signing certificate (bought once a year, e.g. Certum, Sectigo or SSL.com). Once it is installed
// in Windows (a USB token, or Certum's SimplySign app, both put it in the certificate store), set its thumbprint:
//
//   setx CRFT_SIGN_THUMBPRINT <the certificate's thumbprint>     (PowerShell: Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert)
//
// and every build is signed by itself. Without it the build still works and is simply unsigned, as before.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function signtool() {
  const roots = [path.join(process.env.LOCALAPPDATA || os.homedir(), 'electron-builder', 'Cache', 'winCodeSign'),
    'C:\\Program Files (x86)\\Windows Kits\\10\\bin'];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) stack.push(p);
        else if (e.name.toLowerCase() === 'signtool.exe' && /x64/i.test(dir)) return p;
      }
    }
  }
  throw new Error('signtool.exe was not found. Install the Windows SDK, or build once without signing so electron-builder downloads it.');
}

// electron-builder's own signing is off (package.json → signAndEditExecutable: false): its signing tools can't be unpacked
// on Windows without Developer Mode ("Cannot create symbolic link"). So crft signs the files itself, after the build made them:
//   afterPack             → crft Play.exe, before it goes into the installer
//   afterAllArtifactBuild → the installer, crft-Play-Setup-<version>.exe
function signFile(file) {
  const thumbprint = String(process.env.CRFT_SIGN_THUMBPRINT || '').replace(/\s+/g, '');
  if (!thumbprint) { console.log(`  • not signed (no certificate set — see build/sign.js): ${path.basename(file)}`); return false; }
  execFileSync(signtool(), ['sign', '/sha1', thumbprint, '/fd', 'sha256', '/tr', process.env.CRFT_SIGN_TIMESTAMP || 'http://time.certum.pl', '/td', 'sha256',
    '/d', 'crft Play', file], { stdio: 'inherit' });
  console.log(`  • signed ${path.basename(file)}`);
  return true;
}
exports.afterPack = async (ctx) => {
  if (ctx.electronPlatformName !== 'win32') return;
  signFile(path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.exe`));
};
exports.afterAllArtifactBuild = async (result) => {
  for (const f of result.artifactPaths || []) if (/\.exe$/i.test(f) && fs.existsSync(f)) signFile(f);
  return [];
};
