'use strict';

const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { Worker } = require('node:worker_threads');
const privateFs = require('./private-fs.cjs');

const VERIFIED_DEPLOYMENTS = new WeakMap();
const HASH_BUFFER_SIZE = 512 * 1024;
const MAX_HASH_WORKERS = 6;
const MIN_BYTES_PER_WORKER = 4 * 1024 * 1024;
const PER_FILE_WEIGHT_BYTES = 4096;

function createVerifiedToken(dist, manifest) {
  const token = Object.freeze({ dist, version: manifest.version });
  VERIFIED_DEPLOYMENTS.set(token, { dist, manifest });
  return token;
}

const ROLES = Object.freeze({
  server: 'MakoKaraGenerator.Backend.Server',
  worker: 'MakoKaraGenerator.Backend.Worker',
});

function platformRid(platform = process.platform, arch = process.arch) {
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'win32' && arch === 'x64') return 'win-x64';
  throw new Error(`This backend launcher is validated for Linux x64 and Windows x64 only (got ${platform}/${arch}).`);
}

function executableName(baseName, platform = process.platform) {
  return platform === 'win32' ? `${baseName}.exe` : baseName;
}

const SCRIPT_ABI_DLL = 'MakoKaraGenerator.Scripting.Abstractions.dll';
const DEFAULT_READY_TIMEOUT_MS = 120_000;
const DEFAULT_STOP_TIMEOUT_MS = 120_000;

function loadExpectedProductVersion() {
  const candidates = [
    path.join(__dirname, '..', 'contract-manifest.json'),
    path.join(__dirname, '..', '..', 'backend', 'web', 'contract-manifest.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (typeof parsed.productVersion === 'string') return parsed.productVersion;
    }
  }
  throw new Error('Missing contract-manifest.json to determine expected productVersion.');
}

const EXPECTED_PRODUCT_VERSION = loadExpectedProductVersion();

function compatibleProductVersion(version, expected = EXPECTED_PRODUCT_VERSION) {
  const parse = (value) => /^(\d+)\.(\d+)\.(\d+)$/.exec(String(value))?.slice(1).map(Number);
  const actual = parse(version);
  const contract = parse(expected);
  return !!actual && !!contract && actual[0] === contract[0] && actual[1] === contract[1] && actual[2] >= contract[2];
}

function sha256FileSync(filePath, reusableBuffer = null) {
  const hash = crypto.createHash('sha256');
  const buffer = reusableBuffer ?? Buffer.allocUnsafe(HASH_BUFFER_SIZE);
  const fd = fs.openSync(filePath, 'r');
  try {
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function isInsideRoot(root, target) {
  return privateFs.isInsideRoot(root, target);
}

function scanInventoryEntriesSync(rootDir, currentDir = rootDir, prefix = '', out = new Map()) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = prefix + entry.name;
    if (entry.isSymbolicLink()) {
      throw new Error(`Deployment cannot contain symlinks: ${relPath}`);
    }
    if (entry.isDirectory()) {
      scanInventoryEntriesSync(rootDir, fullPath, `${relPath}/`, out);
    } else if (entry.isFile()) {
      const info = fs.lstatSync(fullPath);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error(`Deployment cannot contain symlinks: ${relPath}`);
      }
      out.set(relPath, { relPath, fullPath, size: info.size });
    }
  }
  return out;
}

async function scanInventoryEntriesAsync(rootDir, signal, currentDir = rootDir, prefix = '', out = new Map()) {
  if (signal?.aborted) {
    throw createAbortError('部署校验已取消。');
  }
  const entries = (await fsp.readdir(currentDir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (signal?.aborted) {
      throw createAbortError('部署校验已取消。');
    }
    const fullPath = path.join(currentDir, entry.name);
    const relPath = prefix + entry.name;
    if (entry.isSymbolicLink()) {
      throw new Error(`Deployment cannot contain symlinks: ${relPath}`);
    }
    if (entry.isDirectory()) {
      await scanInventoryEntriesAsync(rootDir, signal, fullPath, `${relPath}/`, out);
    } else if (entry.isFile()) {
      const info = await fsp.lstat(fullPath);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error(`Deployment cannot contain symlinks: ${relPath}`);
      }
      out.set(relPath, { relPath, fullPath, size: info.size });
    }
  }
  return out;
}

function ensureRegularNonSymlinkFile(filePath, label) {
  let info;
  try {
    info = fs.lstatSync(filePath);
  } catch {
    throw new Error(`${label} is missing: ${filePath}`);
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`${label} must be a regular non-symlink file: ${filePath}`);
  }
}

async function ensureRegularNonSymlinkFileAsync(filePath, label) {
  let info;
  try {
    info = await fsp.lstat(filePath);
  } catch {
    throw new Error(`${label} is missing: ${filePath}`);
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`${label} must be a regular non-symlink file: ${filePath}`);
  }
}

function validateScriptAbi(dist, inventory = null, reusableBuffer = null) {
  const roles = Object.keys(ROLES);
  const paths = roles.map((role) => path.join(dist, role, SCRIPT_ABI_DLL));
  for (const filePath of paths) {
    try {
      ensureRegularNonSymlinkFile(filePath, SCRIPT_ABI_DLL);
    } catch {
      throw new Error(`Server/Worker ${SCRIPT_ABI_DLL} bytes differ or are missing; publish a fresh matched deployment`);
    }
  }
  const buffer = reusableBuffer ?? Buffer.allocUnsafe(HASH_BUFFER_SIZE);
  const hashAt = (index) => {
    const rel = `${roles[index]}/${SCRIPT_ABI_DLL}`;
    if (inventory && Object.hasOwn(inventory, rel)) return inventory[rel];
    return sha256FileSync(paths[index], buffer);
  };
  if (hashAt(0) !== hashAt(1)) {
    throw new Error(`Server/Worker ${SCRIPT_ABI_DLL} bytes differ or are missing; publish a fresh matched deployment`);
  }
}

function validateManifestHeader(manifest, expectedRid, dist) {
  if (manifest.rid !== expectedRid || manifest.selfContained !== true) {
    throw new Error(`deployment.json is not a self-contained ${expectedRid} deployment`);
  }
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    throw new Error('deployment.json is missing a valid files inventory');
  }
  const expectedEntries = Object.entries(manifest.files);
  for (const [name] of expectedEntries) {
    const target = path.resolve(dist, name);
    if (!isInsideRoot(dist, target)) {
      throw new Error(`deployment integrity mismatch: ${name}`);
    }
  }
  return expectedEntries;
}

function matchInventoryStructure(actualEntries, expectedEntries) {
  actualEntries.delete('deployment.json');
  const hashTasks = [];
  for (const [name, expected] of expectedEntries) {
    const found = actualEntries.get(name);
    if (!found) {
      throw new Error(`deployment integrity mismatch: ${name}`);
    }
    hashTasks.push({ relPath: name, fullPath: found.fullPath, expected, size: found.size });
  }
  if (actualEntries.size !== expectedEntries.length) {
    throw new Error('deployment contains extra or missing files; publish a fresh directory');
  }
  return hashTasks;
}

function validateDesktopManifestStructure(dist, gpuManifest, expectedElectron) {
  if (gpuManifest.abiVersion !== 1 || gpuManifest.electron !== expectedElectron) {
    throw new Error('Desktop native manifest mismatch');
  }
  if (!gpuManifest.files || typeof gpuManifest.files !== 'object' || Array.isArray(gpuManifest.files)) {
    throw new Error('Desktop native manifest files missing');
  }
  for (const [name] of Object.entries(gpuManifest.files)) {
    const target = path.resolve(dist, name);
    if (!isInsideRoot(dist, target)) {
      throw new Error(`Desktop native payload escaped deployment: ${name}`);
    }
  }
}

function scanDistStructureSync(distDir, { expectDesktop = false, expectedElectron = '45.2.1' } = {}) {
  const expectedRid = platformRid();
  const dist = fs.realpathSync(path.resolve(distDir));
  const deploymentPath = path.join(dist, 'deployment.json');
  ensureRegularNonSymlinkFile(deploymentPath, 'deployment.json');
  const manifest = JSON.parse(fs.readFileSync(deploymentPath, 'utf8'));
  const expectedEntries = validateManifestHeader(manifest, expectedRid, dist);

  // Fast structural scan: reject symlinks/junctions and verify file set before hashing.
  const actualEntries = scanInventoryEntriesSync(dist);
  const hashTasks = matchInventoryStructure(actualEntries, expectedEntries);

  for (const [role, appName] of Object.entries(ROLES)) {
    const appPath = path.join(dist, role, executableName(appName));
    try {
      ensureRegularNonSymlinkFile(appPath, `${role} apphost`);
      if (process.platform !== 'win32') {
        fs.accessSync(appPath, fs.constants.X_OK);
      }
    } catch {
      throw new Error(`${role} apphost is not executable`);
    }
  }
  const runtimeDll = path.join(dist, 'worker', 'script-refs', 'net10.0', 'System.Runtime.dll');
  try {
    ensureRegularNonSymlinkFile(runtimeDll, 'System.Runtime.dll');
  } catch {
    throw new Error('complete Worker script-refs are required');
  }
  for (const role of Object.keys(ROLES)) {
    try {
      ensureRegularNonSymlinkFile(path.join(dist, role, SCRIPT_ABI_DLL), SCRIPT_ABI_DLL);
    } catch {
      throw new Error(`Server/Worker ${SCRIPT_ABI_DLL} bytes differ or are missing; publish a fresh matched deployment`);
    }
  }

  let gpuManifest = null;
  if (expectDesktop) {
    const gpuManifestPath = path.join(dist, 'gpu-preview-manifest.json');
    ensureRegularNonSymlinkFile(gpuManifestPath, 'gpu-preview-manifest.json');
    gpuManifest = JSON.parse(fs.readFileSync(gpuManifestPath, 'utf8'));
    validateDesktopManifestStructure(dist, gpuManifest, expectedElectron);
    for (const [name] of Object.entries(gpuManifest.files)) {
      const target = path.resolve(dist, name);
      let info;
      try {
        info = fs.lstatSync(target);
      } catch {
        throw new Error(`Desktop native payload missing: ${name}`);
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error(`Desktop native payload mismatch: ${name}`);
      }
    }
  }

  return { dist, manifest, gpuManifest, hashTasks };
}

async function scanDistStructureAsync(distDir, { expectDesktop = false, expectedElectron = '45.2.1', signal } = {}) {
  if (signal?.aborted) {
    throw createAbortError('部署校验已取消。');
  }
  const expectedRid = platformRid();
  const dist = await fsp.realpath(path.resolve(distDir));
  if (signal?.aborted) {
    throw createAbortError('部署校验已取消。');
  }
  const deploymentPath = path.join(dist, 'deployment.json');
  await ensureRegularNonSymlinkFileAsync(deploymentPath, 'deployment.json');
  const manifest = JSON.parse(await fsp.readFile(deploymentPath, 'utf8'));
  const expectedEntries = validateManifestHeader(manifest, expectedRid, dist);

  const actualEntries = await scanInventoryEntriesAsync(dist, signal);
  const hashTasks = matchInventoryStructure(actualEntries, expectedEntries);

  for (const [role, appName] of Object.entries(ROLES)) {
    const appPath = path.join(dist, role, executableName(appName));
    try {
      await ensureRegularNonSymlinkFileAsync(appPath, `${role} apphost`);
      if (process.platform !== 'win32') {
        await fsp.access(appPath, fs.constants.X_OK);
      }
    } catch {
      throw new Error(`${role} apphost is not executable`);
    }
  }
  const runtimeDll = path.join(dist, 'worker', 'script-refs', 'net10.0', 'System.Runtime.dll');
  try {
    await ensureRegularNonSymlinkFileAsync(runtimeDll, 'System.Runtime.dll');
  } catch {
    throw new Error('complete Worker script-refs are required');
  }
  for (const role of Object.keys(ROLES)) {
    try {
      await ensureRegularNonSymlinkFileAsync(path.join(dist, role, SCRIPT_ABI_DLL), SCRIPT_ABI_DLL);
    } catch {
      throw new Error(`Server/Worker ${SCRIPT_ABI_DLL} bytes differ or are missing; publish a fresh matched deployment`);
    }
  }

  let gpuManifest = null;
  if (expectDesktop) {
    if (signal?.aborted) {
      throw createAbortError('部署校验已取消。');
    }
    const gpuManifestPath = path.join(dist, 'gpu-preview-manifest.json');
    await ensureRegularNonSymlinkFileAsync(gpuManifestPath, 'gpu-preview-manifest.json');
    gpuManifest = JSON.parse(await fsp.readFile(gpuManifestPath, 'utf8'));
    validateDesktopManifestStructure(dist, gpuManifest, expectedElectron);
    for (const [name] of Object.entries(gpuManifest.files)) {
      const target = path.resolve(dist, name);
      let info;
      try {
        info = await fsp.lstat(target);
      } catch {
        throw new Error(`Desktop native payload missing: ${name}`);
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error(`Desktop native payload mismatch: ${name}`);
      }
    }
  }

  return { dist, manifest, gpuManifest, hashTasks };
}

function finalizeDesktopHashes(dist, deployment, gpuManifest, expectedElectron, inventory, reusableBuffer = null) {
  const buffer = reusableBuffer ?? Buffer.allocUnsafe(HASH_BUFFER_SIZE);
  const gpuManifestPath = path.join(dist, 'gpu-preview-manifest.json');
  const gpuManifestHash = Object.hasOwn(inventory, 'gpu-preview-manifest.json')
    ? inventory['gpu-preview-manifest.json']
    : sha256FileSync(gpuManifestPath, buffer);
  if (
    gpuManifest.abiVersion !== 1 ||
    gpuManifest.electron !== expectedElectron ||
    deployment.gpuPreview?.sha256 !== gpuManifestHash
  ) {
    throw new Error('Desktop native manifest mismatch');
  }
  for (const [name, expected] of Object.entries(gpuManifest.files)) {
    const target = path.resolve(dist, name);
    const actualHash = Object.hasOwn(inventory, name) ? inventory[name] : sha256FileSync(target, buffer);
    if (actualHash !== expected) {
      throw new Error(`Desktop native payload mismatch: ${name}`);
    }
  }
}

function validateDistInternal(distDir, options = {}) {
  const structure = scanDistStructureSync(distDir, options);
  const buffer = Buffer.allocUnsafe(HASH_BUFFER_SIZE);
  const inventory = Object.create(null);
  for (const task of structure.hashTasks) {
    const actual = sha256FileSync(task.fullPath, buffer);
    if (actual !== task.expected) {
      throw new Error(`deployment integrity mismatch: ${task.relPath}`);
    }
    inventory[task.relPath] = actual;
  }
  validateScriptAbi(structure.dist, inventory, buffer);
  if (options.expectDesktop) {
    finalizeDesktopHashes(
      structure.dist,
      structure.manifest,
      structure.gpuManifest,
      options.expectedElectron ?? '45.2.1',
      inventory,
      buffer,
    );
  }
  return {
    dist: structure.dist,
    manifest: structure.manifest,
    gpuManifest: structure.gpuManifest,
    inventory,
  };
}

function validateDist(distDir) {
  return validateDistInternal(distDir).manifest;
}

function validateDesktopDeployment(distDir, expectedElectron = '45.2.1') {
  const { dist, manifest: deployment, gpuManifest } = validateDistInternal(distDir, {
    expectDesktop: true,
    expectedElectron,
  });
  return {
    dist,
    deployment,
    gpuManifest,
    verifiedDeployment: createVerifiedToken(dist, deployment),
  };
}

function createAbortError(message) {
  return Object.assign(new Error(message), { name: 'AbortError' });
}

function selectHashWorkerCount(tasks, maxWorkers) {
  if (tasks.length <= 1) return tasks.length;
  const cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : (os.cpus()?.length || 1);
  const requestedCap = Number.isInteger(maxWorkers) && maxWorkers > 0 ? maxWorkers : MAX_HASH_WORKERS;
  const cap = Math.max(1, Math.min(MAX_HASH_WORKERS, cpuCount, requestedCap));
  if (cap <= 1) return 1;
  let totalBytes = 0;
  for (const task of tasks) totalBytes += task.size;
  const byBytes = Math.ceil(totalBytes / MIN_BYTES_PER_WORKER);
  const byCount = tasks.length >= 32 ? Math.ceil(tasks.length / 16) : 1;
  return Math.max(1, Math.min(cap, tasks.length, Math.max(byBytes, byCount)));
}

function partitionHashTasks(tasks, workerCount) {
  if (workerCount <= 1 || tasks.length <= 1) {
    return tasks.length === 0 ? [] : [tasks.map(({ relPath, fullPath, expected }) => ({ relPath, fullPath, expected }))];
  }
  const sorted = [...tasks].sort(
    (a, b) => (b.size - a.size) || (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0),
  );
  const buckets = Array.from({ length: workerCount }, () => ({ weight: 0, items: [] }));
  for (const task of sorted) {
    let target = buckets[0];
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].weight < target.weight) target = buckets[i];
    }
    target.items.push({ relPath: task.relPath, fullPath: task.fullPath, expected: task.expected });
    target.weight += task.size + PER_FILE_WEIGHT_BYTES;
  }
  return buckets.filter((bucket) => bucket.items.length > 0).map((bucket) => bucket.items);
}

function runParallelHashWorkers(batches, { signal } = {}) {
  if (signal?.aborted) {
    return Promise.reject(createAbortError('部署校验已取消。'));
  }
  if (batches.length === 0) {
    return Promise.resolve();
  }
  return new Promise((resolvePool, rejectPool) => {
    const workerPath = path.join(__dirname, 'validate-worker.cjs');
    const activeWorkers = new Set();
    let remaining = batches.length;
    let settled = false;

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const terminateAll = () => {
      const workers = [...activeWorkers];
      activeWorkers.clear();
      return Promise.allSettled(workers.map((worker) => worker.terminate().catch(() => {})));
    };

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePool();
    };

    const finishReject = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      void terminateAll().finally(() => rejectPool(error));
    };

    const onAbort = () => {
      finishReject(createAbortError('部署校验已取消。'));
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    for (const items of batches) {
      if (settled) break;
      const worker = new Worker(workerPath, { workerData: { mode: 'hash-batch', items } });
      activeWorkers.add(worker);
      let workerCompleted = false;

      worker.once('message', (msg) => {
        workerCompleted = true;
        activeWorkers.delete(worker);
        if (settled) return;
        if (msg && msg.ok) {
          remaining -= 1;
          if (remaining === 0) {
            finishResolve();
          }
        } else {
          const err = new Error(msg?.message ?? 'Deployment validation failed');
          if (msg?.code) err.code = msg.code;
          finishReject(err);
        }
      });

      worker.once('error', (error) => {
        workerCompleted = true;
        activeWorkers.delete(worker);
        finishReject(error);
      });

      worker.once('exit', (code) => {
        activeWorkers.delete(worker);
        if (!settled && !workerCompleted) {
          finishReject(new Error(`Deployment validation worker exited unexpectedly (${code})`));
        }
      });
    }
  });
}

async function validateDistAsyncInternal(distDir, { expectDesktop = false, expectedElectron = '45.2.1', signal, maxWorkers } = {}) {
  const structure = await scanDistStructureAsync(distDir, { expectDesktop, expectedElectron, signal });
  const workerCount = selectHashWorkerCount(structure.hashTasks, maxWorkers);
  const batches = partitionHashTasks(structure.hashTasks, workerCount);
  await runParallelHashWorkers(batches, { signal });
  if (signal?.aborted) {
    throw createAbortError('部署校验已取消。');
  }
  const inventory = Object.create(null);
  for (const task of structure.hashTasks) {
    inventory[task.relPath] = task.expected;
  }
  validateScriptAbi(structure.dist, inventory);
  if (expectDesktop) {
    finalizeDesktopHashes(
      structure.dist,
      structure.manifest,
      structure.gpuManifest,
      expectedElectron,
      inventory,
    );
  }
  return structure;
}

async function validateDistAsync(distDir, options = {}) {
  const structure = await validateDistAsyncInternal(distDir, options);
  return structure.manifest;
}

async function validateDesktopDeploymentAsync(distDir, expectedElectron = '45.2.1', options = {}) {
  const structure = await validateDistAsyncInternal(distDir, {
    ...options,
    expectDesktop: true,
    expectedElectron,
  });
  return {
    dist: structure.dist,
    deployment: structure.manifest,
    gpuManifest: structure.gpuManifest,
    verifiedDeployment: createVerifiedToken(structure.dist, structure.manifest),
  };
}

function sanitizedBackendEnvironment(source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && !key.toUpperCase().startsWith('MAKO_BACKEND_')) {
      env[key] = value;
    }
  }
  if (source.MAKO_BACKEND_GPU_PREVIEW_BENCHMARK === '1') {
    env.MAKO_BACKEND_GPU_PREVIEW_BENCHMARK = '1';
  }
  return env;
}

function isExecutableFile(candidate) {
  if (!candidate || !path.isAbsolute(candidate)) return false;
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function resolveExecutableTool(explicitPath, defaultName, envPath = process.env.PATH) {
  const isWin = process.platform === 'win32';
  if (explicitPath !== undefined && explicitPath !== null) {
    if (isExecutableFile(explicitPath)) return explicitPath;
    if (isWin && !explicitPath.toLowerCase().endsWith('.exe')) {
      const withExe = `${explicitPath}.exe`;
      if (isExecutableFile(withExe)) return withExe;
    }
    return null;
  }
  const toolName = isWin && !defaultName.toLowerCase().endsWith('.exe')
    ? `${defaultName}.exe`
    : defaultName;
  if (!isWin) {
    const systemCandidate = path.join('/usr/bin', toolName);
    if (isExecutableFile(systemCandidate)) return systemCandidate;
  }
  const searchDirs = String(envPath ?? '').split(path.delimiter);
  if (isWin && arguments.length < 3 && process.env.LOCALAPPDATA) {
    const wingetLinks = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links');
    if (fs.existsSync(wingetLinks)) {
      searchDirs.push(wingetLinks);
    }
    const wingetPackages = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    if (fs.existsSync(wingetPackages)) {
      for (const pkg of fs.readdirSync(wingetPackages, { withFileTypes: true })) {
        if (!pkg.isDirectory() || !/ffmpeg/i.test(pkg.name)) continue;
        const pkgDir = path.join(wingetPackages, pkg.name);
        const directBin = path.join(pkgDir, 'bin');
        if (fs.existsSync(directBin)) searchDirs.push(directBin);
        for (const sub of fs.readdirSync(pkgDir, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          const nestedBin = path.join(pkgDir, sub.name, 'bin');
          if (fs.existsSync(nestedBin)) searchDirs.push(nestedBin);
        }
      }
    }
  }
  for (const directory of searchDirs) {
    if (!directory || !path.isAbsolute(directory)) continue;
    const candidate = path.join(directory, toolName);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function isValidOrigin(value) {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname === '/' &&
      !parsed.search &&
      !parsed.hash &&
      parsed.origin === value
    );
  } catch {
    return false;
  }
}

function isLoopbackUrl(value) {
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host.startsWith('127.'))
    );
  } catch {
    return false;
  }
}

async function writePrivateJsonAtomic(filePath, info) {
  return privateFs.writePrivateJsonAtomic(filePath, info);
}

async function startBackendProcess(options = {}) {
  platformRid();
  const signal = options.signal;
  if (signal?.aborted) {
    throw createAbortError('后端启动已取消。');
  }
  const log = options.log ?? ((line) => console.log(line));
  const spawnFn = options.spawnProcess ?? childProcess.spawn;
  const dist = fs.realpathSync(path.resolve(options.dist));
  const preverified = options.verifiedDeployment ? VERIFIED_DEPLOYMENTS.get(options.verifiedDeployment) : undefined;
  const manifest = preverified && privateFs.isSamePath(preverified.dist, dist)
    ? preverified.manifest
    : (options.asyncValidation ? await validateDistAsync(dist, { signal }) : validateDist(dist));
  if (signal?.aborted) {
    throw createAbortError('后端启动已取消。');
  }
  const origins = options.origins ?? [];
  if (origins.length === 0 || origins.some((origin) => !isValidOrigin(origin))) {
    throw new Error('Origins must be explicit http(s) origins with no path or credentials.');
  }

  const requireMediaTools = options.requireMediaTools ?? false;
  const ffmpegPath = resolveExecutableTool(options.ffmpeg, 'ffmpeg');
  const ffprobePath = resolveExecutableTool(options.ffprobe, 'ffprobe');
  if (options.ffmpeg !== undefined && !ffmpegPath) {
    throw new Error(`Native tool must be an absolute executable file: ${options.ffmpeg}`);
  }
  if (options.ffprobe !== undefined && !ffprobePath) {
    throw new Error(`Native tool must be an absolute executable file: ${options.ffprobe}`);
  }
  if (requireMediaTools && (!ffmpegPath || !ffprobePath)) {
    throw new Error('Cannot locate executable ffmpeg/ffprobe in system tool paths or PATH.');
  }
  if (!ffmpegPath || !ffprobePath) {
    log('[backend] 警告：系统 PATH 中未同时找到 ffmpeg/ffprobe，音频准备、分析与导出能力将停用。');
  }

  const profile = path.resolve(options.profile);
  const runDir = path.join(profile, 'runs', 'run-' + crypto.randomBytes(9).toString('base64url'));
  const dirs = [profile, ...['state', 'projects', 'runs'].map(name => path.join(profile, name))];
  const privateTemp = process.platform === 'win32' && options.env?.TEMP == null ? path.join(profile, 'temp') : null;
  if (privateTemp) dirs.push(privateTemp);
  const directoriesStarted = performance.now();
  await privateFs.ensurePrivateDirsAsync([...dirs, runDir], { label: 'Backend directory', exclusive: runDir, signal });
  if (signal?.aborted) throw createAbortError('后端启动已取消。');
  options.onStartupStage?.('backend-paths', directoriesStarted);

  const credentialFile = path.join(runDir, 'bootstrap.json');
  if (options.bootstrapFile) {
    await fsp.rm(path.resolve(options.bootstrapFile), { force: true });
    if (signal?.aborted) throw createAbortError('后端启动已取消。');
  }

  const env = sanitizedBackendEnvironment(process.env);
  if (options.env) {
    for (const [key, value] of Object.entries(options.env)) {
      if (value !== undefined && !key.toUpperCase().startsWith('MAKO_BACKEND_')) {
        env[key] = value;
      }
    }
  }
  if (process.platform === 'win32') {
    // Worker inputs and script artifacts also use Path.GetTempPath(). Source
    // launchers have no packaged temp option. Keep those files in their profile.
    const temp = options.env?.TEMP ?? privateTemp;
    for (const key of Object.keys(env)) {
      if (/^(TEMP|TMP|ASPNETCORE_TEMP)$/i.test(key)) delete env[key];
    }
    Object.assign(env, { TEMP: temp, TMP: temp, ASPNETCORE_TEMP: temp });
  }
  Object.assign(env, {
    MAKO_BACKEND_RESOURCE_ROOT: path.join(runDir, 'resources'),
    MAKO_BACKEND_CREDENTIAL_FILE: credentialFile,
    MAKO_BACKEND_STATE_ROOT: path.join(profile, 'state'),
    MAKO_BACKEND_ALLOWED_ROOTS: JSON.stringify({ projects: path.join(profile, 'projects') }),
    MAKO_BACKEND_ALLOWED_ORIGINS: origins.join(';'),
    MAKO_BACKEND_WORKER_PATH: path.join(dist, 'worker', executableName(ROLES.worker)),
    MAKO_BACKEND_SHUTDOWN_STDIN: '1',
  });
  if (ffmpegPath) env.MAKO_BACKEND_FFMPEG_PATH = ffmpegPath;
  if (ffprobePath) env.MAKO_BACKEND_FFPROBE_PATH = ffprobePath;

  const serverExe = path.join(dist, 'server', executableName(ROLES.server));
  const serverArgs = ['--urls', 'http://127.0.0.1:0'];

  log(`[backend] 部署 ${dist}（${manifest.version}）`);
  log(`[backend] profile ${profile}`);

  const spawnServer = options.ordinaryScheduling
    ? (executable, args, spawnOptions) => require('../gpu-preview/ordinary-exec.cjs').spawnOrdinary(executable, args, spawnOptions, spawnFn)
    : spawnFn;
  const spawnStarted = performance.now();
  const child = spawnServer(serverExe, serverArgs, {
    cwd: options.cwd ?? dist,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
    env,
  });
  child.stdin?.on?.('error', () => {});

  const serverLogStream = fs.createWriteStream(path.join(runDir, 'server.log'), { flags: 'a', mode: 0o600 });
  const writeLogLine = (line) => {
    if (!serverLogStream.writable) return;
    try {
      serverLogStream.write(line + '\n');
    } catch { /* ignore log stream write failures during shutdown */ }
  };

  let exitCode = null;
  let spawnError;
  const exited = new Promise((resolveExit) => {
    child.once('error', (error) => {
      spawnError = error;
      exitCode = 1;
      serverLogStream.end();
      resolveExit(1);
    });
    child.on('exit', (code, signal) => {
      exitCode = code ?? (signal ? 128 : null);
      log(`[backend] WEB_BACKEND_STOPPED ${JSON.stringify({ exitCode, runDirectory: runDir })}`);
      serverLogStream.end();
      resolveExit(exitCode);
    });
  });

  if (child.stderr) {
    // Pipe reads can split a UTF-8 character or a PREVIEW_STAGES record.
    // Only prefix complete lines. The JSONL receiver handles its own framing.
    if (options.onPreviewStderr) child.stderr.on('data', options.onPreviewStderr);
    const stderrLines = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
    stderrLines.on('line', line => {
      if (!line) return;
      writeLogLine(line);
      log(`[backend:stderr] ${line}`);
    });
  }

  const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;

  const terminateOwnedChild = async (timeoutMs) => {
    if (exitCode !== null || !child.pid) return exitCode;
    const hasWritableStdin =
      child.stdin &&
      typeof child.stdin.write === 'function' &&
      !child.stdin.destroyed &&
      !child.stdin.writableEnded;
    if (hasWritableStdin) {
      try {
        child.stdin.write('SHUTDOWN\n');
        child.stdin.end();
      } catch { /* ignore pipe close during shutdown */ }
    } else if (process.platform === 'win32') {
      try {
        process.kill(child.pid);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    // Prefer the shared stdin shutdown contract; use SIGTERM only without a writable pipe.
    if (!hasWritableStdin && process.platform !== 'win32') {
      try {
        process.kill(child.pid, 'SIGTERM');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    let stopTimer;
    const timeout = new Promise((resolveTimeout) => {
      stopTimer = setTimeout(() => resolveTimeout('timeout'), timeoutMs);
    });
    try {
      if ((await Promise.race([exited, timeout])) === 'timeout' && exitCode === null && child.pid) {
        log(`[backend] 等待退出超时，仍在运行的后端 PID: ${child.pid}`);
        try {
          process.kill(child.pid, 'SIGKILL');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
        let killTimer;
        const killWait = new Promise((resolveKill) => {
          killTimer = setTimeout(resolveKill, 2000);
        });
        try {
          await Promise.race([exited, killWait]);
        } finally {
          clearTimeout(killTimer);
        }
      }
    } finally {
      clearTimeout(stopTimer);
    }
    return exitCode;
  };

  try {
    const readyLine = await new Promise((resolveReady, rejectReady) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const finishResolve = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveReady(value);
      };
      const finishReject = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectReady(error);
      };
      const timer = setTimeout(() => {
        lines.close();
        finishReject(new Error(`后端在 ${readyTimeoutMs / 1000} 秒内没有就绪。`));
      }, readyTimeoutMs);
      const lines = readline.createInterface({ input: child.stdout });
      const onAbort = () => {
        lines.close();
        finishReject(createAbortError('后端启动已取消。'));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      lines.on('line', (line) => {
        writeLogLine(line);
        log(`[backend] ${line}`);
        if (line.startsWith('BACKEND_READY ')) {
          lines.removeAllListeners('line');
          const rest = line.slice('BACKEND_READY '.length).trim();
          const parts = rest.split(/\s+/);
          finishResolve({ address: parts[0], hostInstanceId: parts[1] });
        }
      });
      exited.then((code) => {
        lines.close();
        finishReject(spawnError ?? new Error(`后端启动器提前退出（${code}）；日志见 ${path.join(runDir, 'server.log')}。`));
      });
    });

    privateFs.assertPrivateFile(credentialFile, { label: 'bootstrap 凭证文件', mode: 0o600 });
    const credential = JSON.parse(fs.readFileSync(credentialFile, 'utf8'));
    const addresses = Array.isArray(credential.addresses) ? credential.addresses : [];
    if (addresses.length === 0 || addresses.some((addr) => !isLoopbackUrl(addr))) {
      throw new Error('backend did not bind the requested loopback address');
    }
    if (typeof credential.bootstrapToken !== 'string' || !credential.bootstrapToken) {
      throw new Error('bootstrap 凭证文件内容无效。');
    }
    options.onStartupStage?.('backend-ready', spawnStarted);
    const hostInstanceId = credential.hostInstanceId ?? readyLine.hostInstanceId;
    const ready = {
      addresses,
      hostInstanceId,
      credentialFile,
      runDirectory: runDir,
      version: manifest.version,
      pid: child.pid,
    };
    const info = {
      baseUrl: addresses[0],
      hostInstanceId,
      bootstrapToken: credential.bootstrapToken,
      version: manifest.version,
      pid: child.pid,
      runDirectory: runDir,
      writtenAtUtc: new Date().toISOString(),
    };

    const bootstrapFile = options.bootstrapFile ? path.resolve(options.bootstrapFile) : null;
    if (bootstrapFile) {
      await writePrivateJsonAtomic(bootstrapFile, info);
      log(`[backend] 就绪：${info.baseUrl} host=${info.hostInstanceId}；启动信息已写入 ${bootstrapFile}`);
    } else {
      log(`[backend] 就绪：${info.baseUrl} host=${info.hostInstanceId}`);
    }

    let stopping = null;
    const stop = (overrideTimeoutMs) => {
      const effectiveTimeoutMs =
        Number.isFinite(overrideTimeoutMs) && overrideTimeoutMs > 0
          ? overrideTimeoutMs
          : stopTimeoutMs;
      stopping ??= (async () => {
        await terminateOwnedChild(effectiveTimeoutMs);
        await fsp.rm(credentialFile, { force: true }).catch(() => {});
        if (bootstrapFile) await fsp.rm(bootstrapFile, { force: true }).catch(() => {});
        return exitCode;
      })();
      return stopping;
    };

    exited.then(() => {
      void fsp.rm(credentialFile, { force: true }).catch(() => {});
      if (bootstrapFile) void fsp.rm(bootstrapFile, { force: true }).catch(() => {});
    });

    return { info, ready, stop, exited };
  } catch (error) {
    await terminateOwnedChild(Math.min(stopTimeoutMs, 5000));
    await fsp.rm(credentialFile, { force: true }).catch(() => {});
    if (options.bootstrapFile) {
      await fsp.rm(path.resolve(options.bootstrapFile), { force: true }).catch(() => {});
    }
    throw error;
  }
}

module.exports = {
  EXPECTED_PRODUCT_VERSION,
  HASH_BUFFER_SIZE,
  MAX_HASH_WORKERS,
  ROLES,
  compatibleProductVersion,
  executableName,
  isInsideRoot,
  isSamePath: privateFs.isSamePath,
  isLoopbackUrl,
  isValidOrigin,
  partitionHashTasks,
  platformRid,
  resolveExecutableTool,
  sanitizedBackendEnvironment,
  selectHashWorkerCount,
  sha256FileSync,
  startBackendProcess,
  validateDesktopDeployment,
  validateDesktopDeploymentAsync,
  validateDist,
  validateDistAsync,
  validateScriptAbi,
  writePrivateJsonAtomic,
};
