'use strict';

const { createHash } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');

// Only group consecutive classic scripts from the shipped manifest. Keep different
// strictness modes in separate script contexts. Never resolve a request as a file here.
module.exports = function frontendAssets(root) {
  const assets = new Map();
  const html = fs
    .readFileSync(path.join(root, 'index.html'), 'utf8')
    .replace(/(?:<script src="\/[\w/-]+\.js"><\/script>\s*)+/g, (tags) => {
      const groups = [];
      for (const [, file] of tags.matchAll(/src="\/([\w/-]+\.js)"/g)) {
        const text = fs.readFileSync(path.join(root, file), 'utf8');
        const strict = /^['"]use strict['"];/.test(text);
        if (groups.at(-1)?.strict !== strict) groups.push({ strict, scripts: [] });
        groups.at(-1).scripts.push(text);
      }
      return groups
        .map(({ scripts }) => {
          const body = Buffer.from(scripts.join('\n;\n'));
          const url = '/assets/' + createHash('sha256').update(body).digest('hex') + '.js';
          assets.set(url, { body, gzip: gzipSync(body, { level: 1 }) });
          return '<script src="' + url + '"></script>\n';
        })
        .join('');
    });
  return { html, assets };
};
