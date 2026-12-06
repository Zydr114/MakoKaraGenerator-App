'use strict';

const { execFileSync: execFile } = require('node:child_process');
const fs = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');

const SCHEME = 'makokara';
const DESKTOP_FILE = 'makokara-generator.desktop';
const MIME_TYPE = 'x-scheme-handler/makokara';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function parseMarketDeepLink(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const url = URL.parse(rawUrl);
  if (!url || url.protocol !== `${SCHEME}:` || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (!(host === 'market' && url.pathname === '/install') &&
      !((host === '' || host === 'market') && url.pathname === '/market/install')) return null;

  const catalog = URL.parse(url.searchParams.get('catalog') ?? '');
  const packageId = url.searchParams.get('packageId');
  const slug = url.searchParams.get('slug');
  if (!catalog || (catalog.protocol !== 'https:' &&
      !(catalog.protocol === 'http:' && LOOPBACK_HOSTS.has(catalog.hostname))) ||
      !packageId?.trim() || !slug?.trim()) return null;

  return { kind: 'market-install', catalogUrl: catalog.href, packageId, slug };
}

function findMarketDeepLinkInArgv(argv) {
  for (const arg of argv) {
    const link = parseMarketDeepLink(arg);
    if (link) return link;
  }
  return null;
}

function isExecutableFile(file) {
  if (!file) return false;
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function desktopExec(targetPath) {
  // Exec quoting is applied before desktop entry value escaping.
  const quoted = targetPath.replace(/%/g, '%%').replace(/["`$\\]/g, '\\$&');
  return `"${quoted.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}" %U`;
}

function createDesktopMarketController({
  app, shell, getWindow, platform = process.platform, env = process.env, execFileSync = execFile,
}) {
  let pendingDeepLink = null;
  let rendererReady = false;
  const applicationsDir = platform === 'linux' ? path.join(env.HOME || homedir(), '.local/share/applications') : null;
  const desktopPath = applicationsDir && path.join(applicationsDir, DESKTOP_FILE);
  const linuxTarget = env.APPIMAGE || (app.isPackaged ? process.execPath : null);
  const windowsArgs = () => app.isPackaged ? [SCHEME] : [SCHEME, process.execPath, [path.resolve(process.argv[1])]];

  function dispatch(link) {
    if (!link) return;
    const win = getWindow();
    if (rendererReady && win && !win.isDestroyed()) {
      win.webContents.send('mako-market:deep-link', link);
    } else {
      pendingDeepLink = link;
    }
  }

  function registerStartupProtocol() {
    if (platform === 'win32') app.setAsDefaultProtocolClient(...windowsArgs());
  }

  function getProtocolStatus() {
    if (platform === 'win32') {
      const registered = app.isDefaultProtocolClient(...windowsArgs());
      return {
        scheme: SCHEME, platform, registered, canRegister: true, targetPath: process.execPath,
        detail: registered ? '系统协议已注册。' : '系统协议尚未注册。',
      };
    }
    if (platform === 'linux') {
      const targetPath = linuxTarget ? path.resolve(linuxTarget) : null;
      const canRegister = isExecutableFile(targetPath);
      let registered = false;
      if (fs.existsSync(desktopPath)) {
        try {
          registered = execFileSync('xdg-mime', ['query', 'default', MIME_TYPE], {
            encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
          }).trim() === DESKTOP_FILE;
        } catch {
          // xdg-mime is optional on systems without desktop integration.
        }
      }
      return {
        scheme: SCHEME, platform, registered, canRegister, targetPath,
        detail: registered ? '系统协议已注册。' : canRegister ? '系统协议尚未注册。' : '未找到可用于注册的应用程序。',
      };
    }
    return { scheme: SCHEME, platform, registered: false, canRegister: false, targetPath: null, detail: '当前平台不支持注册。' };
  }

  function registerProtocol() {
    if (platform === 'win32') registerStartupProtocol();
    if (platform === 'linux') {
      const { canRegister, targetPath } = getProtocolStatus();
      if (canRegister) {
        fs.mkdirSync(applicationsDir, { recursive: true });
        fs.writeFileSync(desktopPath, [
          '[Desktop Entry]',
          'Type=Application',
          'Name=MakoKara Generator',
          `Exec=${desktopExec(targetPath)}`,
          `MimeType=${MIME_TYPE};`,
          'Terminal=false',
          'NoDisplay=false',
          '',
        ].join('\n'), 'utf8');
        execFileSync('xdg-mime', ['default', DESKTOP_FILE, MIME_TYPE], { stdio: 'ignore' });
        try {
          execFileSync('update-desktop-database', [applicationsDir], { stdio: 'ignore' });
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
    }
    return getProtocolStatus();
  }

  function openExternal(rawUrl) {
    const url = typeof rawUrl === 'string' && URL.parse(rawUrl);
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
      throw new Error('只允许打开 HTTP 或 HTTPS 链接。');
    }
    return shell.openExternal(url.href);
  }

  return {
    handleUrl: rawUrl => dispatch(parseMarketDeepLink(rawUrl)),
    handleArgv: argv => dispatch(findMarketDeepLinkInArgv(argv)),
    consumePendingDeepLink() {
      rendererReady = true;
      const link = pendingDeepLink;
      pendingDeepLink = null;
      return link;
    },
    resetRendererReady() { rendererReady = false; },
    registerStartupProtocol,
    getProtocolStatus,
    registerProtocol,
    openExternal,
  };
}

module.exports = { parseMarketDeepLink, findMarketDeepLinkInArgv, createDesktopMarketController };
