import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '..');
const PYTHON = process.platform === 'win32' ? 'python' : 'python3';

test('sync-r2-releases Python unit suite passes', () => {
  const result = spawnSync(PYTHON, ['-m', 'unittest', 'scripts/test_sync_r2_releases.py'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(
    result.status,
    0,
    `Expected unittest to succeed.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
});
