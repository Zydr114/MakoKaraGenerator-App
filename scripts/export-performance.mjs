import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { cpus, platform, release } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const backend = join(root, 'backend');
const project = 'tests/MakoKaraGenerator.Backend.Worker.Tests';
const usage = `node scripts/export-performance.mjs --project <file.mkgproj> [options]

  --start-frame <n>   First frame, zero based (default 0)
  --frames <n>        At least 4 frames or "full" for the entire project (default 240)
  --audio             Include project audio (requires start frame 0)
  --encoder <name>    auto, nvenc, vaapi, qsv, amf or software (default auto)
  --modes <list>      auto,pipe,sync,swdecode or Vulkan lane caps 1 to 6 (default auto,pipe,sync)
  --rounds <n>        Reverse order on even rounds (default 1)
  --no-build          Reuse existing Release test binaries

Runs a trusted project through Vulkan and real H.264 encoding. Audio is opt-in.
Deletes each temporary video after verification. Saves JSON under .local/export-performance.`;

function integer(value, min, name) {
  if (!/^\d+$/u.test(value) || Number(value) < min || Number(value) > 2147483647) {
    throw new Error(`Expected --${name} to be an integer from ${min} to 2147483647`);
  }
  return Number(value);
}

export function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      project: { type: 'string' },
      audio: { type: 'boolean', default: false },
      'start-frame': { type: 'string', default: '0' },
      frames: { type: 'string', default: '240' },
      encoder: { type: 'string', default: 'auto' },
      modes: { type: 'string', default: 'auto,pipe,sync' },
      rounds: { type: 'string', default: '1' },
      'no-build': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return null;
  if (!values.project) throw new Error(usage);
  const modes = values.modes.split(',').map((mode) => mode.trim());
  if (modes.some((mode) => !/^(auto|pipe|sync|swdecode|[1-6])$/u.test(mode)) || modes.length !== new Set(modes).size) {
    throw new Error('Expected distinct --modes from auto,pipe,sync,swdecode,1,2,3,4,5,6');
  }
  if (!['auto', 'nvenc', 'vaapi', 'qsv', 'amf', 'software'].includes(values.encoder)) {
    throw new Error('Invalid --encoder');
  }
  const first = integer(values['start-frame'], 0, 'start-frame');
  const full = values.frames === 'full';
  if (first !== 0 && (full || values.audio)) throw new Error('--audio and --frames full require --start-frame 0');
  return {
    path: resolve(values.project), modes, encoder: values.encoder, build: !values['no-build'],
    first, audio: values.audio, full, count: full ? null : integer(values.frames, 4, 'frames'),
    rounds: integer(values.rounds, 1, 'rounds'),
  };
}

export function* runs({ modes, rounds }) {
  for (let round = 1; round <= rounds; round++) {
    for (const mode of round % 2 ? modes : modes.toReversed()) yield { round, mode };
  }
}

export function runEnvironment(parent, options, mode) {
  const overrides = {
    MAKO_EXPORT_BENCH: '1',
    MAKO_REAL_PROJ_PATH: options.path,
    MAKO_REAL_PROJ_BACKEND: 'vulkan',
    MAKO_EXPORT_START_FRAME: String(options.first),
    MAKO_EXPORT_FRAMES: options.full ? undefined : String(options.count),
    MAKO_EXPORT_BENCH_FULL: options.full ? '1' : '0',
    MAKO_EXPORT_BENCH_AUDIO: options.audio ? '1' : '0',
    MAKO_VIDEO_HWDECODE: mode === 'swdecode' ? '0' : undefined,
    MAKO_EXPORT_ENCODER: options.encoder,
    MAKO_EXPORT_PARALLELISM: '0',
    MAKO_EXPORT_BENCH_RAW_HASH: '0',
    MAKO_EXPORT_BENCH_PREVIEW: '1',
    MAKO_EXPORT_DISABLE_NV12: '0',
    MAKO_EXPORT_DISABLE_GPU_ZEROCOPY: mode === 'pipe' || mode === 'sync' ? '1' : '0',
    MAKO_EXPORT_DISABLE_ASYNC_READBACK: mode === 'sync' ? '1' : '0',
    MAKO_EXPORT_VULKAN_LANES: /^[1-6]$/u.test(mode) ? mode : undefined,
  };
  // Windows treats variable names case-insensitively. Also clear inherited lane caps on auto runs.
  const env = Object.fromEntries(Object.entries(parent).filter(([key]) => !Object.hasOwn(overrides, key.toUpperCase())));
  for (const [key, value] of Object.entries(overrides)) if (value !== undefined) env[key] = value;
  return env;
}

export function parseMeasurement(stdout, options) {
  const results = [...stdout.matchAll(/^\s*EXPORT_BENCH (\{.*\})\s*$/gmu)];
  if (results.length !== 1) throw new Error(`Expected one EXPORT_BENCH record, got ${results.length}`);
  const { Name, ...data } = JSON.parse(results[0][1]);
  if (data.first !== options.first || !Number.isSafeInteger(data.count) || data.count < 4
    || (!options.full && data.count !== options.count) || (data.full ?? false) !== options.full
    || (data.audio ?? false) !== options.audio || (options.audio && !data.audioCodec)
    || !Number.isFinite(data.steadyFps) || data.steadyFps <= 0 || !Number.isFinite(data.totalFps) || data.totalFps <= 0
    || typeof data.ZeroCopyOpened !== 'boolean' || !Number.isInteger(data.asyncNv12Copies)
    || data.asyncNv12Copies < 0 || data.asyncNv12Copies > data.count
    || (data.ZeroCopyOpened && data.asyncNv12Copies !== 0)) {
    throw new Error('Inconsistent export benchmark result. Rebuild the Release tests and check the frame range.');
  }
  return data;
}

function run() {
  const options = parseOptions(process.argv.slice(2));
  if (!options) return console.log(usage);
  if (!statSync(options.path).isFile()) throw new Error('Expected --project to point to a file');
  if (options.build) {
    const build = spawnSync('dotnet', ['build', project, '-c', 'Release', '-p:MakoMediaPresentationEnabled=false'], {
      cwd: backend, stdio: 'inherit',
    });
    if (build.error) throw build.error;
    if (build.status !== 0) throw new Error('Release build failed');
  }
  const folder = join(root, '.local', 'export-performance');
  mkdirSync(folder, { recursive: true });
  const output = join(folder, `${Date.now()}-${process.pid}.json`);
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout?.trim();
  const results = [];
  const host = { platform: platform(), release: release(), cpu: cpus()[0]?.model, revision, encoder: options.encoder, audio: options.audio, full: options.full };
  console.log(`Results: ${output}`);
  console.log('round mode device | encoder | lanes | path | async frames | steady fps | total fps | CPU % | GPU % | pipe ms/frame');
  const format = (value) => Number.isFinite(value) ? value.toFixed(2) : '-';
  for (const { round, mode } of runs(options)) {
    const test = spawnSync('dotnet', ['test', project, '-c', 'Release', '--no-build', '--no-restore',
      '--filter', 'FullyQualifiedName~RealProjectExportBenchmarkTests', '--logger', 'console;verbosity=detailed'], {
      cwd: backend, env: runEnvironment(process.env, options, mode), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    });
    if (test.error) throw test.error;
    if (test.status !== 0) throw new Error(`Round ${round} mode ${mode} failed\n${test.stdout}\n${test.stderr}`);
    const data = parseMeasurement(test.stdout, options);
    results.push({ round, mode, ...data });
    writeFileSync(output, JSON.stringify({ host, results }, null, 2) + '\n');
    console.log(`${round} ${mode} ` + [
      data.RenderDeviceName, data.ActualVideoEncoder, data.RenderLanes, data.ZeroCopyOpened ? 'zero-copy' : data.pipeFormat,
      data.asyncNv12Copies, format(data.steadyFps), format(data.totalFps), format(data.cpuPercent), format(data.gpuPercent),
      data.pipeWriteMs == null ? '-' : format(data.pipeWriteMs / data.count),
    ].join(' | '));
  }
}

if (import.meta.main) {
  try { run(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
