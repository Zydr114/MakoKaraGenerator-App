'use strict';

const path = require('node:path');
const privateFs = require('./private-fs.cjs');
const { standaloneDataDir } = require('./app-paths.cjs');

function prepareStandaloneSession(options) {
  const base = standaloneDataDir(options);
  privateFs.ensurePrivateDir(base, { label: 'Portable data directory' });
  return {
    base,
    profile: privateFs.ensurePrivateDir(path.join(base, 'profile'), { label: 'Portable profile directory' }),
    userData: path.join(base, 'electron-profile'),
    crashDumps: path.join(base, 'electron-crashes'),
  };
}

// Run before ready, Chromium session creation and the single-instance lock.
// The launcher and Electron must agree on the same default project root.
function configureDesktopPaths(app, paths) {
  const ensure = (dir) => privateFs.ensurePrivateDir(dir, { label: 'Desktop data directory' });
  app.setPath('userData', ensure(paths.userData));
  app.setPath('sessionData', paths.userData);
  app.setPath('crashDumps', ensure(paths.crashDumps));
  app.setPath('temp', ensure(path.join(paths.base, 'temp')));
  app.setPath('downloads', ensure(path.join(paths.base, 'downloads')));
  app.setAppLogsPath(ensure(path.join(paths.base, 'logs')));
  ensure(path.join(paths.profile, 'projects'));
}

module.exports = { prepareStandaloneSession, configureDesktopPaths };
