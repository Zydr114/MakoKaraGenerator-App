import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const privateFs = require('../desktop/runtime/private-fs.cjs');
const backendHost = require('../desktop/runtime/backend-host.cjs');
const { startStaticWebServer } = require('../desktop/runtime/web-server.cjs');
const { prepareStandaloneSession, configureDesktopPaths } = require('../desktop/runtime/standalone-paths.cjs');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const isWindows = process.platform === 'win32';
const rid = backendHost.platformRid();
const serverExe = `server/${backendHost.executableName(backendHost.ROLES.server)}`;
const workerExe = `worker/${backendHost.executableName(backendHost.ROLES.worker)}`;
const skiaLib = isWindows ? 'worker/SkiaSharp.dll' : 'worker/libSkiaSharp.so';
const gpuLib = isWindows ? 'worker/mako_gpu_preview.dll' : 'worker/libmako_gpu_preview.so';

function makeFixtureDeployment(rootDir, { withGpu = true } = {}) {
  mkdirSync(join(rootDir, 'server'), { recursive: true });
  mkdirSync(join(rootDir, 'worker', 'script-refs', 'net10.0'), { recursive: true });
  const files = {
    [serverExe]: Buffer.from(isWindows ? 'MZ-fixture-server' : '#!/bin/sh\nexit 0\n'),
    'server/MakoKaraGenerator.Scripting.Abstractions.dll': Buffer.from('abi-match'),
    [workerExe]: Buffer.from(isWindows ? 'MZ-fixture-worker' : '#!/bin/sh\nexit 0\n'),
    'worker/MakoKaraGenerator.Scripting.Abstractions.dll': Buffer.from('abi-match'),
    'worker/script-refs/net10.0/System.Runtime.dll': Buffer.from('sys'),
  };
  if (withGpu) {
    mkdirSync(join(rootDir, 'desktop'), { recursive: true });
    files['desktop/gpu_preview_broker.node'] = Buffer.from('broker');
    files[skiaLib] = Buffer.from('skia');
    files[gpuLib] = Buffer.from('gpu');
  }
  const inventory = {};
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(rootDir, rel);
    writeFileSync(abs, body, { mode: rel.endsWith('.dll') ? 0o644 : 0o755 });
    inventory[rel] = sha256(body);
  }
  let gpuPreview;
  if (withGpu) {
    const gpuManifest = {
      schemaVersion: 1,
      abiVersion: 1,
      platform: rid,
      electron: '45.2.1',
      files: {
        'desktop/gpu_preview_broker.node': inventory['desktop/gpu_preview_broker.node'],
        [skiaLib]: inventory[skiaLib],
        [gpuLib]: inventory[gpuLib],
      },
    };
    const gpuText = JSON.stringify(gpuManifest, null, 2) + '\n';
    writeFileSync(join(rootDir, 'gpu-preview-manifest.json'), gpuText);
    inventory['gpu-preview-manifest.json'] = sha256(Buffer.from(gpuText));
    gpuPreview = { manifest: 'gpu-preview-manifest.json', sha256: inventory['gpu-preview-manifest.json'], abiVersion: 1 };
  }
  writeFileSync(
    join(rootDir, 'deployment.json'),
    JSON.stringify({ version: backendHost.EXPECTED_PRODUCT_VERSION, rid, selfContained: true, gpuPreview, files: inventory }),
  );
}

test('sanitizedBackendEnvironment strips MAKO_BACKEND_* except exact synthetic benchmark opt-in', () => {
  const results = ['1', 'true', '0', ''].map((v) =>
    backendHost.sanitizedBackendEnvironment({
      PATH: 'fixture',
      MAKO_BACKEND_GPU_PREVIEW_BENCHMARK: v,
      MAKO_BACKEND_WORKER_PATH: 'foreign',
      Mako_Backend_State_Root: 'foreign profile',
      MAKO_BACKEND_GPU_PREVIEW_BENCHMARK_OTHER: '1',
    }),
  );
  assert.deepEqual(results, [
    { PATH: 'fixture', MAKO_BACKEND_GPU_PREVIEW_BENCHMARK: '1' },
    { PATH: 'fixture' },
    { PATH: 'fixture' },
    { PATH: 'fixture' },
  ]);
});

test('validateDist and validateDesktopDeployment reject tampering, symlinks, extra files and ABI drift', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mako-dist-test-'));
  try {
    makeFixtureDeployment(tmp, { withGpu: true });
    assert.equal(backendHost.validateDesktopDeployment(tmp, '45.2.1').gpuManifest.abiVersion, 1);

    // Extra file detection
    writeFileSync(join(tmp, 'extra.txt'), 'nope');
    assert.throws(() => backendHost.validateDist(tmp), /extra or missing/);
    rmSync(join(tmp, 'extra.txt'));

    // Non-executable apphost
    if (!isWindows) {
      chmodSync(join(tmp, serverExe), 0o644);
      assert.throws(() => backendHost.validateDist(tmp), /not executable/);
      chmodSync(join(tmp, serverExe), 0o755);
    }

    // Tampered payload
    writeFileSync(join(tmp, gpuLib), 'tampered');
    assert.throws(() => backendHost.validateDesktopDeployment(tmp, '45.2.1'), /integrity mismatch/);

    // Symlink inside deployment
    makeFixtureDeployment(tmp, { withGpu: true });
    if (isWindows) {
      const junctionTarget = mkdtempSync(join(tmpdir(), 'mako-junction-target-'));
      try {
        symlinkSync(junctionTarget, join(tmp, 'worker/sym-dir'), 'junction');
        assert.throws(() => backendHost.validateDist(tmp), /symlinks/);
      } finally {
        rmSync(join(tmp, 'worker/sym-dir'), { recursive: true, force: true });
        rmSync(junctionTarget, { recursive: true, force: true });
      }
    } else {
      rmSync(join(tmp, skiaLib));
      symlinkSync('/etc/hosts', join(tmp, skiaLib));
      assert.throws(() => backendHost.validateDist(tmp), /integrity mismatch|symlinks/);
      rmSync(join(tmp, skiaLib));
    }

    // ABI mismatch
    makeFixtureDeployment(tmp, { withGpu: true });
    writeFileSync(join(tmp, 'worker/MakoKaraGenerator.Scripting.Abstractions.dll'), 'abi-v2');
    const manifest = JSON.parse(require('node:fs').readFileSync(join(tmp, 'deployment.json'), 'utf8'));
    manifest.files['worker/MakoKaraGenerator.Scripting.Abstractions.dll'] = sha256(Buffer.from('abi-v2'));
    writeFileSync(join(tmp, 'deployment.json'), JSON.stringify(manifest));
    assert.throws(() => backendHost.validateDist(tmp), /bytes differ/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('validateDistAsync and validateDesktopDeploymentAsync validate off-thread, reject tampering, support abort and non-forgeable verified tokens', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mako-dist-async-test-'));
  try {
    makeFixtureDeployment(tmp, { withGpu: true });
    const manifest = await backendHost.validateDistAsync(tmp);
    assert.equal(manifest.version, backendHost.EXPECTED_PRODUCT_VERSION);

    const validated = await backendHost.validateDesktopDeploymentAsync(tmp, '45.2.1');
    assert.equal(validated.gpuManifest.abiVersion, 1);
    assert.ok(validated.verifiedDeployment);

    // Pre-aborted signal rejects with AbortError
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      backendHost.validateDesktopDeploymentAsync(tmp, '45.2.1', { signal: aborted.signal }),
      (error) => error.name === 'AbortError',
    );

    // Forged verifiedDeployment token cannot bypass validation on a tampered dist
    writeFileSync(join(tmp, gpuLib), 'tampered-async');
    await assert.rejects(backendHost.validateDesktopDeploymentAsync(tmp, '45.2.1'), /integrity mismatch/);
    await assert.rejects(
      backendHost.startBackendProcess({
        dist: tmp,
        verifiedDeployment: { dist: tmp, version: backendHost.EXPECTED_PRODUCT_VERSION },
        profile: join(tmp, 'profile'),
        origins: ['http://127.0.0.1:5180'],
        log: () => {},
      }),
      /integrity mismatch/,
    );

    // Genuine verifiedDeployment token is accepted by startBackendProcess without re-hashing
    makeFixtureDeployment(tmp, { withGpu: true });
    const genuine = await backendHost.validateDesktopDeploymentAsync(tmp, '45.2.1');
    const intercepted = new Error('spawn intercepted');
    await assert.rejects(
      backendHost.startBackendProcess({
        dist: tmp,
        verifiedDeployment: genuine.verifiedDeployment,
        profile: join(tmp, 'profile'),
        origins: ['http://127.0.0.1:5180'],
        log: () => {},
        spawnProcess: () => {
          throw intercepted;
        },
      }),
      (error) => error === intercepted,
    );

    // Extra file detection in async worker
    writeFileSync(join(tmp, 'extra.txt'), 'nope');
    await assert.rejects(backendHost.validateDistAsync(tmp), /extra or missing/);
    rmSync(join(tmp, 'extra.txt'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('bounded parallel hashing validates mixed large and small files, fast-fails on tamper and cleans up workers on abort', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mako-dist-parallel-test-'));
  try {
    makeFixtureDeployment(tmp, { withGpu: true });
    const manifestPath = join(tmp, 'deployment.json');
    const manifest = JSON.parse(require('node:fs').readFileSync(manifestPath, 'utf8'));

    // Add large native-like files plus dozens of small DLLs to exercise multi-worker LPT partitioning.
    const largeA = Buffer.alloc(6 * 1024 * 1024, 0x41);
    const largeB = Buffer.alloc(5 * 1024 * 1024, 0x42);
    const largeC = Buffer.alloc(4 * 1024 * 1024, 0x43);
    const extraFiles = [
      ['worker/large-a.bin', largeA],
      ['worker/large-b.bin', largeB],
      ['server/large-c.bin', largeC],
    ];
    for (let i = 0; i < 40; i++) {
      extraFiles.push([`worker/small-${String(i).padStart(2, '0')}.dll`, Buffer.alloc(32 * 1024, i & 0xff)]);
    }
    for (const [rel, body] of extraFiles) {
      writeFileSync(join(tmp, rel), body);
      manifest.files[rel] = sha256(body);
    }
    writeFileSync(manifestPath, JSON.stringify(manifest));

    // Verify bounded worker count selection and byte-balanced partitioning
    const tinyTasks = [{ relPath: 'a', fullPath: '/a', expected: 'x', size: 128 }];
    assert.equal(backendHost.selectHashWorkerCount(tinyTasks), 1);
    const bigTasks = extraFiles.map(([rel, body]) => ({
      relPath: rel,
      fullPath: join(tmp, rel),
      expected: manifest.files[rel],
      size: body.length,
    }));
    const selectedWorkers = backendHost.selectHashWorkerCount(bigTasks, 4);
    assert.ok(selectedWorkers >= 1 && selectedWorkers <= backendHost.MAX_HASH_WORKERS);
    const partitions = backendHost.partitionHashTasks(bigTasks, 4);
    assert.equal(partitions.length, 4);
    assert.equal(partitions.reduce((sum, batch) => sum + batch.length, 0), bigTasks.length);

    // Parallel validation succeeds and issues a genuine verifiedDeployment token
    const validated = await backendHost.validateDesktopDeploymentAsync(tmp, '45.2.1', { maxWorkers: 4 });
    assert.equal(validated.deployment.version, backendHost.EXPECTED_PRODUCT_VERSION);
    assert.ok(validated.verifiedDeployment);

    // Single-file tamper fast-fails with exact integrity mismatch message and leaves no lingering workers
    writeFileSync(join(tmp, 'worker/small-17.dll'), Buffer.alloc(32 * 1024, 0xee));
    await assert.rejects(
      backendHost.validateDesktopDeploymentAsync(tmp, '45.2.1', { maxWorkers: 4 }),
      /deployment integrity mismatch: worker\/small-17\.dll/,
    );
    if (typeof process.getActiveResourcesInfo === 'function') {
      assert.equal(process.getActiveResourcesInfo().includes('Worker'), false);
    }

    // Restore tampered file, then abort mid-validation and ensure AbortError + zero lingering workers
    writeFileSync(join(tmp, 'worker/small-17.dll'), Buffer.alloc(32 * 1024, 17));
    const controller = new AbortController();
    const pending = backendHost.validateDesktopDeploymentAsync(tmp, '45.2.1', {
      signal: controller.signal,
      maxWorkers: 4,
    });
    setTimeout(() => controller.abort(), 5);
    await assert.rejects(pending, (error) => error.name === 'AbortError');
    if (typeof process.getActiveResourcesInfo === 'function') {
      assert.equal(process.getActiveResourcesInfo().includes('Worker'), false);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('startStaticWebServer enforces loopback, Host, bootstrap same-origin and serves static assets', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mako-web-test-'));
  writeFileSync(join(tmp, 'index.html'), '<!doctype html><html>ok</html>');
  writeFileSync(join(tmp, 'icon.webp'), 'webp-bytes');
  let bootstrap = null;
  const server = await startStaticWebServer({
    distRoot: tmp,
    port: 0,
    getBootstrap: () => bootstrap,
  });
  try {
    const base = server.origins[0];
    const indexRes = await fetch(`${base}/`);
    assert.equal(indexRes.status, 200);
    assert.equal(indexRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await indexRes.text(), '<!doctype html><html>ok</html>');

    const webpRes = await fetch(`${base}/icon.webp`);
    assert.equal(webpRes.status, 200);
    assert.equal(webpRes.headers.get('content-type'), 'image/webp');

    // Direct /__mako/bootstrap without sec-fetch-site: same-origin is rejected
    const forbidden = await fetch(`${base}/__mako/bootstrap`);
    assert.equal(forbidden.status, 403);

    // Same-origin header before backend ready returns 503
    const notReady = await fetch(`${base}/__mako/bootstrap`, { headers: { 'sec-fetch-site': 'same-origin' } });
    assert.equal(notReady.status, 503);

    bootstrap = { baseUrl: 'http://127.0.0.1:45555', hostInstanceId: 'h1', bootstrapToken: 'secret-token' };
    const readyRes = await fetch(`${base}/__mako/bootstrap`, {
      headers: { 'sec-fetch-site': 'same-origin', Origin: base },
    });
    assert.equal(readyRes.status, 200);
    assert.equal(readyRes.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await readyRes.json(), bootstrap);
  } finally {
    await server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('standalone Electron and backend share the private portable root without using HOME', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'mako-runtime-dir-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const home = join(tmp, 'old home');
  const base = join(tmp, 'MakoKaraGenerator.Data');
  const env = { LOCALAPPDATA: home, XDG_DATA_HOME: home, HOME: home };
  const paths = prepareStandaloneSession({ execPath: join(tmp, 'Mako'), env });
  const electron = {};
  configureDesktopPaths({
    setPath: (key, value) => { electron[key] = value; },
    setAppLogsPath: (value) => { electron.logs = value; },
  }, paths);
  assert.equal(paths.base, base);
  assert.equal(paths.profile, join(base, 'profile'));
  assert.deepEqual(electron, {
    userData: join(base, 'electron-profile'), sessionData: join(base, 'electron-profile'),
    crashDumps: join(base, 'electron-crashes'), temp: join(base, 'temp'),
    downloads: join(base, 'downloads'), logs: join(base, 'logs'),
  });
  for (const dir of Object.values(electron)) assert.ok(existsSync(dir));

  makeFixtureDeployment(tmp);
  const batches = t.mock.method(privateFs, 'ensurePrivateDirsAsync');
  const intercepted = new Error('intercepted before spawn');
  await assert.rejects(backendHost.startBackendProcess({
    dist: tmp, origins: ['http://127.0.0.1:5180'], profile: paths.profile, log: () => {},
    env: { MAKO_PREVIEW_TRANSPORT_PREFERENCE: 'shm' },
    spawnProcess(_command, _args, { env }) {
      assert.equal(env.MAKO_PREVIEW_TRANSPORT_PREFERENCE, 'shm');
      assert.equal(env.MAKO_PREVIEW_TRANSPORT, process.env.MAKO_PREVIEW_TRANSPORT);
      assert.equal(env.MAKO_BACKEND_STATE_ROOT, join(base, 'profile', 'state'));
      if (isWindows) {
        assert.equal(env.TEMP, join(paths.profile, 'temp'));
        assert.equal(env.TMP, env.TEMP);
        assert.equal(env.ASPNETCORE_TEMP, env.TEMP);
        assert.ok(existsSync(env.TEMP));
      }
      assert.deepEqual(JSON.parse(env.MAKO_BACKEND_ALLOWED_ROOTS), { projects: join(base, 'profile', 'projects') });
      for (const key of ['MAKO_BACKEND_RESOURCE_ROOT', 'MAKO_BACKEND_CREDENTIAL_FILE']) {
        assert.ok(env[key].startsWith(join(base, 'profile', 'runs', 'run-')));
      }
      throw intercepted;
    },
  }), (error) => error === intercepted);
  assert.equal(batches.mock.callCount(), 1);
  const [directories, options] = batches.mock.calls[0].arguments;
  assert.equal(directories.at(-1), options.exclusive);
  assert.equal(directories[0], paths.profile);
  assert.ok(directories.includes(join(paths.profile, 'runs')));
  assert.equal(existsSync(home), false);
});

test('aborting during asynchronous ACL admission prevents any backend launch', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'mako-runtime-abort-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  makeFixtureDeployment(tmp);
  const controller = new AbortController();
  t.mock.method(privateFs, 'ensurePrivateDirsAsync', async (_, options) => {
    assert.equal(options.signal, controller.signal);
    controller.abort();
  });
  let spawned = false;
  await assert.rejects(backendHost.startBackendProcess({
    dist: tmp, origins: ['http://127.0.0.1:5180'], profile: join(tmp, 'profile'), log() {},
    signal: controller.signal,
    spawnProcess() { spawned = true; },
  }), { name: 'AbortError' });
  assert.equal(spawned, false);
});

test('portable data fails closed on linked or unavailable directories', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'mako-runtime-dir-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const home = join(tmp, 'home');
  const env = { LOCALAPPDATA: home, XDG_DATA_HOME: home };
  symlinkSync(tmp, join(tmp, 'MakoKaraGenerator.Data'), isWindows ? 'junction' : 'dir');
  assert.throws(() => prepareStandaloneSession({ execPath: join(tmp, 'Mako'), env }), /symlink/);
  const blocked = join(tmp, 'blocked');
  mkdirSync(blocked);
  writeFileSync(join(blocked, 'MakoKaraGenerator.Data'), 'unavailable');
  assert.throws(() => prepareStandaloneSession({ execPath: join(blocked, 'Mako'), env }));
  assert.equal(existsSync(home), false);
});

test('backend stderr preserves stage records split across pipe reads and forwards the original chunks', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mako-stderr-test-'));
  const messages = [], raw = [];
  const lines = ['PREVIEW_STAGES {"ms":{"prepareScripts":12}}', '换源', 'trailing'];
  const wire = Buffer.from(lines.join('\r\n'));
  const split = wire.indexOf('换') + 1;
  try {
    makeFixtureDeployment(tmp);
    await assert.rejects(backendHost.startBackendProcess({
      dist: tmp, profile: join(tmp, 'profile'), origins: ['http://127.0.0.1:5180'],
      log: line => messages.push(line),
      onPreviewStderr: chunk => raw.push(chunk),
      spawnProcess: () => {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
        queueMicrotask(() => {
          child.stderr.write(wire.subarray(0, 25));
          child.stderr.write(wire.subarray(25, split));
          child.stderr.end(wire.subarray(split));
          child.stderr.once('end', () => child.emit('exit', 1, null));
        });
        return child;
      },
    }), /提前退出/);
    assert.deepEqual(Buffer.concat(raw), wire);
    assert.deepEqual(messages.filter(s => s.startsWith('[backend:stderr]')), lines.map(s => '[backend:stderr] ' + s));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('startBackendProcess stop(overrideTimeoutMs) enforces shorter drain deadline and reaps hung child', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'mako-stop-override-test-'));
  try {
    makeFixtureDeployment(tmp, { withGpu: true });
    const fakeScript = [
      'const fs = require("node:fs");',
      'const cred = process.env.MAKO_BACKEND_CREDENTIAL_FILE;',
      'fs.writeFileSync(cred, JSON.stringify({ protocolVersion: "1", hostInstanceId: "h-hang", addresses: ["http://127.0.0.1:45556"], bootstrapToken: "tok-hang" }), { mode: 0o600 });',
      'process.stdout.write("BACKEND_READY http://127.0.0.1:45556 h-hang\\n");',
      'process.stdin.resume();',
      'setInterval(() => {}, 1000);',
    ].join(' ');
    const stages = [];
    const proc = await backendHost.startBackendProcess({
      dist: tmp,
      profile: join(tmp, 'profile'),
      origins: ['http://127.0.0.1:5180'],
      stopTimeoutMs: 60_000,
      onStartupStage: (stage, start) => stages.push([stage, start]),
      log: () => {},
      spawnProcess: (_exe, _args, spawnOpts) => spawn(process.execPath, ['-e', fakeScript], spawnOpts),
    });
    assert.ok(existsSync(proc.ready.credentialFile));
    const started = Date.now();
    const exitCode = await proc.stop(300);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 4000, `expected stop(300) to finish promptly, took ${elapsed}ms`);
    assert.notEqual(exitCode, 0);
    assert.equal(existsSync(proc.ready.credentialFile), false);
    assert.throws(() => process.kill(proc.ready.pid, 0), /ESRCH/);
    assert.deepEqual(stages.map(([stage]) => stage), ['backend-paths', 'backend-ready']);
    assert.ok(stages[0][1] <= stages[1][1]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
