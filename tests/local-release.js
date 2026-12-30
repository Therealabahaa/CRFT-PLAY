'use strict';
// Check the actual runtime sources of the installer, including untracked public files.
// The café app has its cloud part since 1.16.0; the crft server's own code (cloud-host/) and secrets never go into it.
const fs = require('node:fs');
const path = require('node:path');
const { Script } = require('node:vm');
const root = path.resolve(__dirname, '..');
const { build } = require('../package.json');
const forbidden =
  /require\([^)]*cloud-host|^cloud-host|process\.env\.HOST_(?:DATA|PORT)|BEGIN (?:[A-Z]+ )?PRIVATE KEY/;
const sources = new Set(['package.json', build.nsis.include]);
for (const pattern of build.files) {
  if (forbidden.test(pattern)) throw new Error('Server-only module in build files: ' + pattern);
  if (['public', 'desktop', 'backend'].includes(pattern.replace('/**/*', ''))) {
    const folder = pattern.slice(0, -5);
    for (const name of fs.readdirSync(path.join(root, folder), { recursive: true })) {
      const file = path.join(folder, name);
      if (/\.(?:db|pem|key|env|log)/i.test(name)) throw new Error('Private file in a packed folder: ' + file);
      if (fs.statSync(path.join(root, file)).isFile()) sources.add(file);
    }
  } else if (/^backend\/[a-z]+\/\*\.js$/.test(pattern)) {
    const folder = pattern.slice(0, -5);
    for (const name of fs.readdirSync(path.join(root, folder)))
      if (name.endsWith('.js')) sources.add(path.join(folder, name));
  } else {
    if (pattern.includes('*')) throw new Error('Review this new packaging pattern: ' + pattern);
    sources.add(path.normalize(pattern));
  }
}
for (const name of sources) {
  const file = path.join(root, name);
  if (!fs.statSync(file).isFile()) throw new Error('Missing runtime file: ' + name);
  if (name.endsWith('.js')) {
    const code = fs.readFileSync(file, 'utf8');
    new Script(code, { filename: name });
    for (const [, request] of code.matchAll(/\brequire\(['"](\.\.?\/[^'"]+)['"]\)/g)) {
      const target = path.relative(root, require.resolve(path.resolve(path.dirname(file), request)));
      if (!sources.has(target)) throw new Error(name + ' depends on an unpackaged file: ' + target);
    }
  }
  if (
    forbidden.test(name) ||
    (/\.(?:[cm]?js|html|css|json|nsh)$/i.test(name) && forbidden.test(fs.readFileSync(file, 'utf8')))
  )
    throw new Error('Server-only code or a private key found in ' + name);
}
// Catch missing entry points before packaging, including client scripts added during a split.
const entry = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const assets = new Set();
for (const [, resource] of entry.matchAll(/(?:src|href)="\/([^"?#]+)"/g)) {
  const name = path.join('public', resource);
  if (!sources.has(name)) throw new Error('Entry point uses an unpackaged file: ' + name);
  if (assets.has(name) && !name.endsWith('.png')) throw new Error('Duplicate entry point asset: ' + name);
  assets.add(name);
}

console.log('Local release check passed for ' + sources.size + ' files');
