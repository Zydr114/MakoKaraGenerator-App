import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values: { only } } = parseArgs({
  options: { only: { type: 'string', default: 'all' } },
});
if (!['root', 'desktop', 'all'].includes(only)) {
  throw new Error('Expected --only=root, --only=desktop or --only=all');
}

const root = resolve(import.meta.dirname, '..');
const suites = [];
if (only !== 'desktop') suites.push(['tests', '.test.mjs']);
if (only !== 'root') {
  suites.push(
    ['desktop/gpu-preview', '.test.cjs'],
    ['desktop/runtime', '.test.cjs'],
    ['scripts', '.test.mjs'],
  );
}

const files = suites.flatMap(([directory, suffix]) =>
  readdirSync(join(root, directory), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => join(directory, entry.name))
    .sort(),
);
if (files.length === 0) throw new Error(`No Node tests found for --only=${only}`);

const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--test', ...files], {
  cwd: root,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
