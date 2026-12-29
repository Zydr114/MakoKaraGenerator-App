'use strict';

const path = require('node:path');
const os = require('node:os');

function windowsRuntimeOverride(env, platform) {
  if (platform !== 'win32' || !env.MAKO_RUNTIME_HOME) return undefined;
  if (!path.win32.isAbsolute(env.MAKO_RUNTIME_HOME) || path.win32.parse(env.MAKO_RUNTIME_HOME).root.length === 1) {
    throw new Error(`MAKO_RUNTIME_HOME must be an absolute path: ${env.MAKO_RUNTIME_HOME}`);
  }
  return path.win32.join(env.MAKO_RUNTIME_HOME, 'makokara-generator');
}

function appRuntimePaths(root, env = process.env) {
  const runtimeRoot = windowsRuntimeOverride(env, process.platform) ?? path.join(root, '.local');
  return {
    runtimeRoot,
    run: path.join(runtimeRoot, 'run'),
    profile: path.join(runtimeRoot, 'profile'),
  };
}

// An AppImage runs Electron from a temporary read-only mount. Only APPIMAGE
// points to the launcher's actual location. Never infer it from the working directory.
function standaloneDataDir({ execPath = process.execPath, env = process.env, platform = process.platform } = {}) {
  const override = windowsRuntimeOverride(env, platform);
  if (override) return override;
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const executable = platform === 'linux' && env.APPIMAGE ? env.APPIMAGE : execPath;
  if (!paths.isAbsolute(executable)) throw new Error(`无法确定便携程序的绝对路径：${executable}`);
  return paths.join(paths.dirname(executable), 'MakoKaraGenerator.Data');
}

// Only resolve the v0.126.0 standalone location when the upgrade guide asks.
// Never create it or use it as a fallback for the portable profile.
function dataDirectories(current, { env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const win = platform === 'win32';
  const paths = win ? path.win32 : path.posix;
  const xdg = env.XDG_DATA_HOME && paths.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : undefined;
  const local = win && env.LOCALAPPDATA && paths.isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : undefined;
  const fallback = win ? paths.join(home, 'AppData', 'Local') : paths.join(home, '.local', 'share');
  const previous = windowsRuntimeOverride(env, platform) ?? paths.join(local ?? xdg ?? fallback, 'makokara-generator');
  const contains = (parent, child) => {
    const relative = paths.relative(parent, child);
    return !paths.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + paths.sep);
  };
  return { current, previous, overlap: contains(previous, current) || contains(current, previous) };
}

module.exports = { appRuntimePaths, standaloneDataDir, dataDirectories };
