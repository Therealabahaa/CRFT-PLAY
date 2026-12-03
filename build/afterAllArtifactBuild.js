'use strict';
// signs the installer when a certificate is set (build/sign.js)
exports.default = require('./sign').afterAllArtifactBuild;
