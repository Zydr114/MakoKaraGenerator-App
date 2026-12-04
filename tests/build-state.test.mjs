import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { backendInputs } from '../scripts/build-state.mjs';

const bridge = 'native/media-envelope/mkg-envelope-bridge.c';

test('backend input hashes include the media envelope build definition and sources', async () => {
  const inputs = await backendInputs(resolve(import.meta.dirname, '..'));
  for (const file of [
    'build/MakoMediaEnvelope.Native.targets',
    'native/media-envelope/CMakeLists.txt',
    bridge,
    'native/media-envelope/mkg-envelope-bridge.h',
  ]) {
    assert.match(inputs[file] ?? '', /^[0-9a-f]{64}$/, file);
  }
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
