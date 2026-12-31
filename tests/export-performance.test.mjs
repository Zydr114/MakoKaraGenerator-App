import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMeasurement, parseOptions, runEnvironment, runs } from '../scripts/export-performance.mjs';

const project = ['--project', 'テスト project.mkgproj'];
const defaults = parseOptions(project);

test('export benchmark rejects invalid windows, modes and encoders before starting a build', () => {
  assert.equal(parseOptions(['--help']), null);
  assert.throws(() => parseOptions([]), /--project/);
  for (const args of [['--modes', '7'], ['--modes', '2,2'], ['--modes', 'auto,'],
    ['--frames', '3'], ['--rounds', '0'], ['--start-frame', '2147483648'],
    ['--frames', '10x'], ['--encoder', 'unknown']]) {
    assert.throws(() => parseOptions([...project, ...args]));
  }
});

test('alternate test order keeps the same window for each independent run', () => {
  const options = parseOptions([...project, '--rounds', '2', '--modes', 'auto, 2, 6',
    '--start-frame', '4110', '--frames', '300', '--encoder', 'nvenc', '--no-build']);
  assert.deepEqual([...runs(options)].map(({ round, mode }) => [round, mode]), [
    [1, 'auto'], [1, '2'], [1, '6'], [2, '6'], [2, '2'], [2, 'auto'],
  ]);
  const env = runEnvironment({}, options, '6');
  assert.equal(env.MAKO_EXPORT_START_FRAME, '4110');
  assert.equal(env.MAKO_EXPORT_FRAMES, '300');
  assert.equal(env.MAKO_EXPORT_ENCODER, 'nvenc');
  assert.equal(env.MAKO_EXPORT_VULKAN_LANES, '6');
  assert.equal(env.MAKO_REAL_PROJ_PATH, options.path);
  assert.equal(options.build, false);
});

test('diagnostic overrides are isolated even with mixed-case Windows environment keys', () => {
  const base = Object.freeze({
    MAKO_EXPORT_VULKAN_LANES: '3', mako_export_disable_async_readback: '1',
    MAKO_EXPORT_DISABLE_GPU_ZEROCOPY: '1', MAKO_EXPORT_DISABLE_NV12: '1', PATH: 'a',
  });
  for (const [mode, zero, async] of [['auto', '0', '0'], ['pipe', '1', '0'], ['sync', '1', '1']]) {
    const env = runEnvironment(base, defaults, mode);
    assert.equal(env.PATH, 'a');
    assert.equal(env.mako_export_disable_async_readback, undefined);
    assert.equal(env.MAKO_EXPORT_DISABLE_ASYNC_READBACK, async);
    assert.equal(env.MAKO_EXPORT_DISABLE_GPU_ZEROCOPY, zero);
    assert.equal(env.MAKO_EXPORT_DISABLE_NV12, '0');
    assert.equal(env.MAKO_EXPORT_VULKAN_LANES, undefined);
  }
});

test('accept one measured run, keep unavailable sampling and omit the project name', () => {
  const raw = { Name: 'private', first: 0, count: 240, steadyFps: 66, totalFps: 35,
    ZeroCopyOpened: false, asyncNv12Copies: 0, cpuPercent: 20, gpuPercent: null };
  const line = (changes) => '  EXPORT_BENCH ' + JSON.stringify({ ...raw, ...changes }) + '\r\n';
  const data = parseMeasurement('output\r\n' + line() + 'done', defaults);
  assert.equal(data.gpuPercent, null);
  assert.equal(data.Name, undefined);
  assert.equal(data.asyncNv12Copies, 0);
  for (const text of ['', line() + line(), 'EXPORT_BENCH {bad}', line({ asyncNv12Copies: -1 }),
    line({ ZeroCopyOpened: true, asyncNv12Copies: 1 }), line({ asyncNv12Copies: 241 }),
    line({ steadyFps: 0 }), line({ count: 231 }), line({ first: 1 }), line({ totalFps: null })]) {
    assert.throws(() => parseMeasurement(text, defaults));
  }
});

test('full-length, audio and software-decode probes are explicit and independently reset', () => {
  const full = parseOptions([...project, '--audio', '--frames', 'full', '--modes', 'auto,swdecode']);
  const inherited = { MAKO_EXPORT_FRAMES: '240', mako_video_hwdecode: '0', MAKO_EXPORT_BENCH_AUDIO: '1' };
  const env = runEnvironment(inherited, full, 'auto');
  assert.equal(env.MAKO_EXPORT_FRAMES, undefined);
  assert.equal(env.MAKO_EXPORT_BENCH_FULL, '1');
  assert.equal(env.MAKO_EXPORT_BENCH_AUDIO, '1');
  assert.equal(env.mako_video_hwdecode, undefined);
  assert.equal(env.MAKO_VIDEO_HWDECODE, undefined);
  assert.equal(runEnvironment(inherited, full, 'swdecode').MAKO_VIDEO_HWDECODE, '0');
  assert.equal(runEnvironment(inherited, defaults, 'auto').MAKO_EXPORT_BENCH_AUDIO, '0');
  assert.throws(() => parseOptions([...project, '--start-frame', '1', '--audio']));
  assert.throws(() => parseOptions([...project, '--start-frame', '1', '--frames', 'full']));
  const line = (updates) => 'EXPORT_BENCH ' + JSON.stringify({ first: 0, count: 120, steadyFps: 80, totalFps: 60,
    audio: true, audioCodec: 'aac', full: true, ZeroCopyOpened: true, asyncNv12Copies: 0, ...updates });
  assert.equal(parseMeasurement(line({}), full).count, 120);
  assert.throws(() => parseMeasurement(line({ full: false }), full));
  assert.throws(() => parseMeasurement(line({ audioCodec: null }), full));
  assert.throws(() => parseMeasurement(line({ audio: false }), full));
});
