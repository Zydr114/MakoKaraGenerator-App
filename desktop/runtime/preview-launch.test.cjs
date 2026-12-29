'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { compileFunction } = require('node:vm');

const main = require.resolve('../main.cjs');
const requireMain = createRequire(main);
const runMain = compileFunction(fs.readFileSync(main, 'utf8'), ['require', '__dirname', 'process'], { filename: main });

// Exercise main.cjs through window startup without Electron, native addons or a live Server.
async function launch({ platform = 'linux', devices, override, development = false }) {
  const pageUrl = 'http://127.0.0.1:5180';
  const backendEnvs = [];
  const handlers = new Map();
  const loaded = Promise.withResolvers();
  const electron = {
    app: {
      isPackaged: !development, commandLine: { appendSwitch() {} }, on() {},
      requestSingleInstanceLock: () => true, whenReady: async () => {},
      getGPUInfo: async () => ({ gpuDevice: devices }),
    },
    ipcMain: { on() {}, handle: (name, handler) => handlers.set(name, handler) },
    Menu: { setApplicationMenu() {} },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1280, height: 800 } }) },
    BrowserWindow: class {
      webContents = { mainFrame: { url: pageUrl }, setWindowOpenHandler() {}, on() {} };
      once() {}
      on() {}
      isDestroyed() { return false; }
      isVisible() { return true; }
      loadURL() { loaded.resolve(this.webContents); }
    },
  };
  const session = () => ({ base: path.join(__dirname, development ? '.local' : 'MakoKaraGenerator.Data'), profile: __dirname });
  const stubs = {
    electron,
    'node:fs': { ...fs, existsSync: () => true },
    './gpu-preview/launch-contract.cjs': { readLaunchConfig: () => ({ pageUrl, ready: true }) },
    './gpu-preview/session-paths.cjs': { prepareDesktopSession: session },
    './runtime/standalone-paths.cjs': { prepareStandaloneSession: session, configureDesktopPaths() {} },
    './runtime/market-protocol.cjs': {
      createDesktopMarketController: () => ({ handleArgv() {}, registerStartupProtocol() {} }),
    },
    './splash/controller.cjs': { createSplashController: () => ({ show() {}, update() {}, isAborted: () => false }) },
    './runtime/web-server.cjs': { startStaticWebServer: async () => ({ origins: [pageUrl] }) },
    './runtime/windows-portable.cjs': {
      resolveWindowsPortableResourcesAsync: async () => ({ shmAddon: 'fixture.node' }),
      windowsPortableBackendOptions: () => ({ env: { TEMP: __dirname } }),
    },
    'fixture.node': {},
    './runtime/backend-host.cjs': {
      compatibleProductVersion: () => true,
      validateDesktopDeploymentAsync: async () => ({ deployment: {}, gpuManifest: { files: {} } }),
      startBackendProcess: async ({ env }) => {
        backendEnvs.push(env);
        return { info: {}, exited: new Promise(() => {}) };
      },
    },
  };
  runMain(name => stubs[name] ?? requireMain(name), path.dirname(main), {
    platform, pid: 123, resourcesPath: __dirname, on() {},
    versions: { electron: require('../package.json').devDependencies.electron },
    argv: development ? ['--launch-config', 'fixture.json'] : [],
    env: override ? { MAKO_PREVIEW_TRANSPORT: override } : {},
  });
  const sender = await loaded.promise;
  const config = handlers.get('mako-gpu:config')({ sender, senderFrame: sender.mainFrame });
  return { hint: config.transport, backendEnvs, sender, readDirectories: handlers.get('mako-files:data-directories') };
}

const single = [{ vendorId: 0x1002 }];
const multiple = [...single, { vendorId: 0x8086 }];
for (const [name, options, hint, forced, preference] of [
  ['Linux single GPU', { devices: single }, 'dma-buf', undefined],
  ['Linux software only', { devices: [{ vendorId: 0x1414 }] }, 'dma-buf', undefined],
  ['Linux no devices', { devices: [] }, 'dma-buf', undefined],
  ['Linux multiple GPUs', { devices: multiple }, 'shm', undefined, 'shm'],
  ['Linux explicit SHM', { devices: single, override: ' SHM ' }, 'shm', 'shm'],
  ['Linux explicit DMA-BUF', { devices: multiple, override: ' DMA-BUF ' }, 'dma-buf', 'dma-buf'],
  ['Windows portable', { platform: 'win32', devices: multiple }, 'shm', undefined],
  ['Windows explicit DMA-BUF', { platform: 'win32', override: 'dma-buf' }, 'dma-buf', 'dma-buf'],
  ['development', { development: true, devices: multiple }, 'dma-buf', undefined],
  ['development explicit SHM', { development: true, override: 'shm' }, 'shm', undefined],
]) {
  test(`desktop preview launch separates renderer hint and backend override: ${name}`, async () => {
    const result = await launch(options);
    assert.equal(result.hint, hint);
    assert.equal(result.backendEnvs.length, options.development ? 0 : 1);
    if (options.development) return;
    const [env] = result.backendEnvs;
    assert.equal(env.MAKO_PREVIEW_TRANSPORT, forced);
    assert.equal(env.MAKO_PREVIEW_TRANSPORT_PREFERENCE, preference);
    if (options.platform === 'win32') assert.equal(env.TEMP, __dirname);
  });
}

test('upgrade guide only exposes the actual session root to the authorized main frame', async () => {
  for (const development of [false, true]) {
    const { sender, readDirectories } = await launch({ development, devices: single });
    assert.throws(() => readDirectories({ sender, senderFrame: { ...sender.mainFrame } }), /Unexpected desktop caller/);
    const directories = readDirectories({ sender, senderFrame: sender.mainFrame }, { current: 'ignored' });
    assert.equal(directories.current, path.join(__dirname, development ? '.local' : 'MakoKaraGenerator.Data'));
    assert.equal(path.basename(directories.previous), 'makokara-generator');
  }
});
