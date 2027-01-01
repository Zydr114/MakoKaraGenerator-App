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
async function launch({ platform = 'linux', devices, override, development = false, probes, expectExit = false }) {
  const pageUrl = 'http://127.0.0.1:5180';
  const backendEnvs = [];
  const handlers = new Map();
  const loaded = Promise.withResolvers();
  const exited = Promise.withResolvers();
  let splashOnUserClose = null;
  const electron = {
    app: {
      isPackaged: !development, commandLine: { appendSwitch() {} }, on() {},
      getVersion: () => 'test',
      isReady: () => true,
      exit: (code) => { exited.resolve(code); },
      requestSingleInstanceLock: () => true, whenReady: async () => {},
      getGPUInfo: async () => {
        if (probes) {
          probes.events.push('gpu');
          await probes.gpu.promise;
        }
        return { gpuDevice: devices };
      },
    },
    dialog: { showErrorBox() {} },
    ipcMain: { on() {}, handle: (name, handler) => handlers.set(name, handler) },
    Menu: { setApplicationMenu() {} },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1280, height: 800 } }) },
    BrowserWindow: class {
      webContents = { mainFrame: { url: pageUrl }, setWindowOpenHandler() {}, on() {} };
      once() {}
      on() {}
      isDestroyed() { return false; }
      isVisible() { return true; }
      destroy() {}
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
    './splash/controller.cjs': {
      createSplashController: ({ onUserClose } = {}) => {
        splashOnUserClose = onUserClose;
        return { show() {}, update() {}, close() {}, isAborted: () => false };
      },
    },
    './runtime/web-server.cjs': {
      startStaticWebServer: async () => {
        if (probes) {
          probes.events.push('web-server');
          if (probes.webServer) await probes.webServer.promise;
        }
        return {
          origins: [pageUrl],
          close: async () => {
            probes?.events.push('web-server-closed');
          },
        };
      },
    },
    './runtime/windows-portable.cjs': {
      locateWindowsPortableResources: () => ({
        resources: __dirname,
        frontendDist: __dirname,
        backendDist: __dirname,
        ffmpeg: 'ffmpeg.exe',
        ffprobe: 'ffprobe.exe',
      }),
      finalizeWindowsPortableResources: () => ({
        frontendDist: __dirname,
        backendDist: __dirname,
        shmAddon: 'fixture.node',
        ffmpeg: 'ffmpeg.exe',
        ffprobe: 'ffprobe.exe',
      }),
      windowsPortableBackendOptions: () => ({ env: { TEMP: __dirname } }),
    },
    'fixture.node': {},
    './runtime/backend-host.cjs': {
      compatibleProductVersion: () => true,
      validateDesktopDeploymentAsync: async (_dist, _electron, options = {}) => {
        if (probes) {
          probes.events.push('validation');
          if (options.signal) {
            probes.validationSignal = options.signal;
            options.signal.addEventListener('abort', () => {
              probes.events.push('validation-aborted');
            }, { once: true });
          }
          await probes.validation.promise;
        }
        return { dist: __dirname, deployment: {}, gpuManifest: { files: {} } };
      },
      startBackendProcess: async ({ env }) => {
        probes?.events.push('backend');
        backendEnvs.push(env);
        return { info: {}, exited: new Promise(() => {}), stop: async () => 0 };
      },
    },
  };
  if (probes) {
    probes.triggerUserClose = () => splashOnUserClose?.();
    stubs['./gpu-preview/startup-log.cjs'] = {
      ...require('../gpu-preview/startup-log.cjs'),
      createStartupLog: () => ({
        write: (name, fields) => {
          if (name === 'startup-stage') probes.stages.push(fields);
        },
        close: async () => {},
      }),
    };
  }
  runMain(name => {
    if (name === 'fixture.node') probes?.events.push('addon');
    return stubs[name] ?? requireMain(name);
  }, path.dirname(main), {
    platform, pid: 123, resourcesPath: __dirname, on() {},
    versions: { electron: require('../package.json').devDependencies.electron },
    argv: development ? ['--launch-config', 'fixture.json'] : [],
    env: { MAKO_PREVIEW_TRANSPORT: override, MAKO_PREVIEW_DIAGNOSTICS: probes ? '1' : '0' },
  });
  if (expectExit) {
    const exitCode = await exited.promise;
    return { exitCode, backendEnvs };
  }
  const sender = await loaded.promise;
  const config = handlers.get('mako-gpu:config')({ sender, senderFrame: sender.mainFrame });
  return { hint: config.transport, backendEnvs, sender, readDirectories: handlers.get('mako-files:data-directories') };
}

const single = [{ vendorId: 0x1002 }];
const multiple = [...single, { vendorId: 0x8086 }];
for (const first of ['gpu', 'validation']) {
  test(`portable overlaps gpu, static web server and validation and waits for all before loading native code (${first} first)`, async () => {
    const probes = {
      events: [],
      stages: [],
      gpu: Promise.withResolvers(),
      webServer: Promise.withResolvers(),
      validation: Promise.withResolvers(),
    };
    const launched = launch({ platform: 'win32', devices: multiple, probes });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(probes.events, ['web-server', 'gpu', 'validation']);
    probes.webServer.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(probes.events, ['web-server', 'gpu', 'validation']);
    probes[first].resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(probes.events, ['web-server', 'gpu', 'validation']);
    probes[first === 'gpu' ? 'validation' : 'gpu'].resolve();
    await launched;
    assert.deepEqual(probes.events, ['web-server', 'gpu', 'validation', 'addon', 'backend']);
    const stages = probes.stages.map(s => s.stage);
    assert.deepEqual(stages, [
      'desktop-paths', 'electron-ready', 'web-server',
      ...(first === 'gpu' ? ['gpu-info', 'deployment'] : ['deployment', 'gpu-info']),
      'editor-created', 'editor-loaded',
    ]);
    for (const { stage, ms, totalMs, ...rest } of probes.stages) {
      assert.deepEqual(rest, {});
      assert.ok(totalMs >= 0);
      if (!['electron-ready', 'editor-created'].includes(stage)) assert.ok(ms >= 0 && ms <= totalMs);
    }
  });
}

test('overlapped startup closes static web server and never loads addons or starts backend when validation fails', async () => {
  const probes = {
    events: [],
    stages: [],
    gpu: Promise.withResolvers(),
    webServer: Promise.withResolvers(),
    validation: Promise.withResolvers(),
  };
  const launched = launch({ platform: 'win32', devices: multiple, probes, expectExit: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(probes.events, ['web-server', 'gpu', 'validation']);
  probes.webServer.resolve();
  probes.gpu.resolve();
  await new Promise(resolve => setImmediate(resolve));
  probes.validation.reject(new Error('deployment integrity mismatch: worker/lib.dll'));
  const result = await launched;
  assert.equal(result.exitCode, 1);
  assert.equal(result.backendEnvs.length, 0);
  assert.ok(probes.events.includes('web-server-closed'));
  assert.equal(probes.events.includes('addon'), false);
  assert.equal(probes.events.includes('backend'), false);
});

test('overlapped startup aborts validation, closes static web server and skips addon/backend when user closes splash', async () => {
  const probes = {
    events: [],
    stages: [],
    gpu: Promise.withResolvers(),
    webServer: Promise.withResolvers(),
    validation: Promise.withResolvers(),
  };
  const launched = launch({ platform: 'win32', devices: multiple, probes, expectExit: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(probes.events, ['web-server', 'gpu', 'validation']);
  probes.webServer.resolve();
  await new Promise(resolve => setImmediate(resolve));
  probes.triggerUserClose();
  probes.validation.reject(Object.assign(new Error('部署校验已取消。'), { name: 'AbortError' }));
  probes.gpu.resolve();
  const result = await launched;
  assert.equal(result.exitCode, 0);
  assert.equal(result.backendEnvs.length, 0);
  assert.equal(probes.validationSignal?.aborted, true);
  assert.ok(probes.events.includes('validation-aborted'));
  assert.ok(probes.events.includes('web-server-closed'));
  assert.equal(probes.events.includes('addon'), false);
  assert.equal(probes.events.includes('backend'), false);
});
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
