import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const backendHost = require('../desktop/runtime/backend-host.cjs');

const isWindows = process.platform === 'win32';
const rid = backendHost.platformRid();
const serverExe = `server/${backendHost.executableName(backendHost.ROLES.server)}`;
const workerExe = `worker/${backendHost.executableName(backendHost.ROLES.worker)}`;
const skiaLib = isWindows ? 'worker/SkiaSharp.dll' : 'worker/libSkiaSharp.so';
const gpuLib = isWindows ? 'worker/mako_gpu_preview.dll' : 'worker/libmako_gpu_preview.so';

function fillDeterministicBuffer(size, seedByte) {
  const buf = Buffer.allocUnsafe(size);
  const block = randomBytes(Math.min(size, 64 * 1024));
  block[0] = seedByte & 0xff;
  for (let offset = 0; offset < size; offset += block.length) {
    block.copy(buf, offset, 0, Math.min(block.length, size - offset));
  }
  return buf;
}

function createRealisticDeploymentFixture(rootDir) {
  mkdirSync(join(rootDir, 'server'), { recursive: true });
  mkdirSync(join(rootDir, 'worker', 'script-refs', 'net10.0'), { recursive: true });
  mkdirSync(join(rootDir, 'desktop'), { recursive: true });

  const inventory = {};
  let totalBytes = 0;
  let fileCount = 0;

  const putFile = (rel, body, mode = 0o644) => {
    const abs = join(rootDir, rel);
    writeFileSync(abs, body, { mode });
    inventory[rel] = createHash('sha256').update(body).digest('hex');
    totalBytes += body.length;
    fileCount += 1;
  };

  // Core apphosts, ABI DLLs, script-refs, and native addons
  putFile(serverExe, fillDeterministicBuffer(256 * 1024, 1), 0o755);
  putFile(workerExe, fillDeterministicBuffer(256 * 1024, 2), 0o755);
  const abiDll = fillDeterministicBuffer(512 * 1024, 3);
  putFile('server/MakoKaraGenerator.Scripting.Abstractions.dll', abiDll);
  putFile('worker/MakoKaraGenerator.Scripting.Abstractions.dll', abiDll);
  putFile('worker/script-refs/net10.0/System.Runtime.dll', fillDeterministicBuffer(192 * 1024, 4));
  putFile('desktop/gpu_preview_broker.node', fillDeterministicBuffer(2 * 1024 * 1024, 5), 0o755);

  // Large native libraries (realistic SkiaSharp / FFmpeg / CoreCLR sizes)
  putFile(skiaLib, fillDeterministicBuffer(16 * 1024 * 1024, 10), 0o755);
  putFile(gpuLib, fillDeterministicBuffer(12 * 1024 * 1024, 11), 0o755);
  putFile('server/libcoreclr.so', fillDeterministicBuffer(20 * 1024 * 1024, 12), 0o755);
  putFile('worker/libcoreclr.so', fillDeterministicBuffer(20 * 1024 * 1024, 13), 0o755);
  putFile('server/libavcodec.so', fillDeterministicBuffer(24 * 1024 * 1024, 14), 0o755);

  // Hundreds of managed DLLs across server/, worker/, and script-refs/
  for (let i = 0; i < 160; i++) {
    const size = (64 + (i % 8) * 48) * 1024;
    putFile(`server/System.Managed.${String(i).padStart(3, '0')}.dll`, fillDeterministicBuffer(size, 20 + i));
  }
  for (let i = 0; i < 160; i++) {
    const size = (64 + (i % 8) * 48) * 1024;
    putFile(`worker/System.Worker.${String(i).padStart(3, '0')}.dll`, fillDeterministicBuffer(size, 80 + i));
  }
  for (let i = 0; i < 40; i++) {
    const size = (32 + (i % 4) * 32) * 1024;
    putFile(`worker/script-refs/net10.0/Ref.${String(i).padStart(2, '0')}.dll`, fillDeterministicBuffer(size, 140 + i));
  }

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
  const gpuText = Buffer.from(JSON.stringify(gpuManifest, null, 2) + '\n');
  putFile('gpu-preview-manifest.json', gpuText);

  writeFileSync(
    join(rootDir, 'deployment.json'),
    JSON.stringify({
      version: backendHost.EXPECTED_PRODUCT_VERSION,
      rid,
      selfContained: true,
      gpuPreview: {
        manifest: 'gpu-preview-manifest.json',
        sha256: inventory['gpu-preview-manifest.json'],
        abiVersion: 1,
      },
      files: inventory,
    }),
  );

  return { fileCount, totalBytes };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

async function runBenchmark() {
  const iterations = Number.parseInt(process.argv[2] ?? '5', 10) || 5;
  const tmp = mkdtempSync(join(tmpdir(), 'mako-bench-dist-'));
  try {
    const fixture = createRealisticDeploymentFixture(tmp);
    const syncTimes = [];
    const asyncTimes = [];
    const syncAllocDeltas = [];
    const asyncAllocDeltas = [];

    // Warmup 1 pass to stabilize filesystem page cache across runs
    await backendHost.validateDesktopDeploymentAsync(tmp, '45.2.1');

    for (let i = 0; i < iterations; i++) {
      const memBefore = process.memoryUsage();
      const t0 = performance.now();
      backendHost.validateDesktopDeployment(tmp, '45.2.1');
      const t1 = performance.now();
      const memAfter = process.memoryUsage();
      syncTimes.push(t1 - t0);
      syncAllocDeltas.push({
        rssDeltaKiB: Math.round((memAfter.rss - memBefore.rss) / 1024),
        arrayBuffersDeltaKiB: Math.round((memAfter.arrayBuffers - memBefore.arrayBuffers) / 1024),
      });
    }

    for (let i = 0; i < iterations; i++) {
      const memBefore = process.memoryUsage();
      const t0 = performance.now();
      await backendHost.validateDesktopDeploymentAsync(tmp, '45.2.1');
      const t1 = performance.now();
      const memAfter = process.memoryUsage();
      asyncTimes.push(t1 - t0);
      asyncAllocDeltas.push({
        rssDeltaKiB: Math.round((memAfter.rss - memBefore.rss) / 1024),
        arrayBuffersDeltaKiB: Math.round((memAfter.arrayBuffers - memBefore.arrayBuffers) / 1024),
      });
    }

    const summary = {
      platform: `${process.platform}/${process.arch}`,
      node: process.version,
      availableParallelism: typeof availableParallelism === 'function' ? availableParallelism() : cpus().length,
      fixture: {
        fileCount: fixture.fileCount,
        totalMiB: Number((fixture.totalBytes / (1024 * 1024)).toFixed(2)),
      },
      iterations,
      sync: {
        medianMs: Number(median(syncTimes).toFixed(2)),
        minMs: Number(Math.min(...syncTimes).toFixed(2)),
        maxMs: Number(Math.max(...syncTimes).toFixed(2)),
        runsMs: syncTimes.map((v) => Number(v.toFixed(2))),
        memDeltas: syncAllocDeltas,
      },
      async: {
        medianMs: Number(median(asyncTimes).toFixed(2)),
        minMs: Number(Math.min(...asyncTimes).toFixed(2)),
        maxMs: Number(Math.max(...asyncTimes).toFixed(2)),
        runsMs: asyncTimes.map((v) => Number(v.toFixed(2))),
        memDeltas: asyncAllocDeltas,
      },
    };
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

runBenchmark().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
