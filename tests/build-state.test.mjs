import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { backendInputs } from '../scripts/build-state.mjs';
import { nativeSources } from '../scripts/desktop-build.mjs';

const bridge = 'native/media-envelope/mkg-envelope-bridge.c';

test('backend input hashes include the embedded MCP catalog and media envelope sources', async () => {
  const inputs = await backendInputs(resolve(import.meta.dirname, '..'));
  for (const file of [
    'web/openapi.json',
    '../docs/style-reference/08-api-signature-index.md',
    'build/MakoMediaEnvelope.Native.targets',
    'native/media-envelope/CMakeLists.txt',
    bridge,
    'native/media-envelope/mkg-envelope-bridge.h',
  ]) {
    assert.match(inputs[file] ?? '', /^[0-9a-f]{64}$/, file);
  }
});

test('native source hashes include native/gpu-export sources and exclude build artifacts', async () => {
  const inputs = await nativeSources(resolve(import.meta.dirname, '..'));
  for (const file of [
    'native/gpu-export/build.sh',
    'native/gpu-export/exports.map',
    'native/gpu-export/gpu-export.cc',
    'native/gpu-export/gpu-export.h',
  ]) {
    assert.match(inputs[file] ?? '', /^[0-9a-f]{64}$/, file);
  }
  for (const key of Object.keys(inputs)) {
    assert.ok(!key.startsWith('native/gpu-export/build/'), `Unexpected build artifact in nativeSources: ${key}`);
  }
});

test('editing native/gpu-export invalidates the previous native source hashes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mako-native-state-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: root });

  const file = join(root, 'native/gpu-export/gpu-export.cc');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, 'int abi = 1;\n');
  const before = await nativeSources(root);
  assert.match(before['native/gpu-export/gpu-export.cc'] ?? '', /^[0-9a-f]{64}$/);

  await writeFile(file, 'int abi = 2;\n');
  const after = await nativeSources(root);
  assert.match(after['native/gpu-export/gpu-export.cc'] ?? '', /^[0-9a-f]{64}$/);
  assert.notEqual(after['native/gpu-export/gpu-export.cc'], before['native/gpu-export/gpu-export.cc']);
});

test('editing the media envelope bridge invalidates the previous backend input hashes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mako-build-state-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd: root });

  const file = join(root, 'backend', bridge);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, 'int version = 1;\n');
  const before = await backendInputs(root);
  assert.match(before[bridge] ?? '', /^[0-9a-f]{64}$/);

  await writeFile(file, 'int version = 2;\n');
  const after = await backendInputs(root);
  assert.match(after[bridge] ?? '', /^[0-9a-f]{64}$/);
  assert.notEqual(after[bridge], before[bridge]);
});
