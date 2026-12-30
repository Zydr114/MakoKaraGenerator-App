'use strict';

const path = require('node:path');
const privateFs = require('./private-fs.cjs');
const { standaloneDataDir } = require('./app-paths.cjs');

function prepareStandaloneSession(options) {
  const base = standaloneDataDir(options);
  const paths = {
    base,
    profile: path.join(base, 'profile'),
    userData: path.join(base, 'electron-profile'),
    crashDumps: path.join(base, 'electron-crashes'),
  };
  // Admit Electron's paths with their parents in one Windows PowerShell process.
  const dirs = [base, paths.profile];
  if (process.platform === 'win32') dirs.push(...Object.values(desktopDirs(paths)));
  privateFs.ensurePrivateDirs(dirs, { label: 'Portable data directory' });
  return paths;
}

function desktopDirs(paths) {
  return {
    userData: paths.userData,
    crashDumps: paths.crashDumps,
    temp: path.join(paths.base, 'temp'),
    downloads: path.join(paths.base, 'downloads'),
    logs: path.join(paths.base, 'logs'),
    projects: path.join(paths.profile, 'projects'),
  };
}

// Run before ready, Chromium session creation and the single-instance lock.
// The launcher and Electron must agree on the same default project root.
function configureDesktopPaths(app, paths) {
  const dirs = desktopDirs(paths);
  privateFs.ensurePrivateDirs([paths.profile, ...Object.values(dirs)], { label: 'Desktop data directory' });
  app.setPath('userData', dirs.userData);
  app.setPath('sessionData', dirs.userData);
  app.setPath('crashDumps', dirs.crashDumps);
  app.setPath('temp', dirs.temp);
  app.setPath('downloads', dirs.downloads);
  app.setAppLogsPath(dirs.logs);
}

module.exports = { prepareStandaloneSession, configureDesktopPaths };
