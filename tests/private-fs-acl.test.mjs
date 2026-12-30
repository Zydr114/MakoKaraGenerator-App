import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const sourcePath = new URL('../desktop/runtime/private-fs.cjs', import.meta.url);
const source = fs.readFileSync(sourcePath, 'utf8');
const sid = 'S-1-5-21-123-456-789-1001';
const systemRoot = path.resolve('mock-windows');
const safeAcl = () => ({ protected: true, rules: [{ sid, type: 'Allow', rights: 2032127, inheritance: 3, propagation: 0 }] });

// Simulate foreign grants in memory only; never grant broad access on disk.
function fixture({ readback, response } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-acl-mock-'));
  const acls = new Map();
  const writes = [];
  const reads = [];
  const batches = [];
  const mockCp = {
    execFile(command, args, options, callback) {
      setImmediate(() => {
        try {
          options.signal?.throwIfAborted();
          callback(null, mockCp.execFileSync(command, args, options));
        } catch (error) {
          callback(error);
        }
      });
    },
    execFileSync(command, args, options) {
      if (command === path.join(systemRoot, 'System32', 'whoami.exe')) return `"user","${sid}"`;
      if (command === 'icacls.exe') {
        // Model /grant:r faithfully: it replaces this SID's grants only.
        const target = args[0];
        const prior = acls.get(target)?.rules ?? [];
        acls.set(target, { protected: true, rules: [...prior.filter(rule => rule.sid !== sid), ...safeAcl().rules] });
        return '';
      }
      assert.equal(command, path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
      const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
      if (options.env.MAKO_ACL_PLAN) {
        const plan = JSON.parse(options.env.MAKO_ACL_PLAN);
        batches.push(plan);
        assert.ok(args.at(-1).length < 30_000); // Windows command line limit incl. executable path
        assert.ok(!script.includes(root));
        assert.ok(script.includes('InspectVolume(CheckPath(path, true), true)'));
        assert.ok(script.includes('FileAttributes.ReparsePoint'));
        assert.ok(script.includes('D:P(A;OICI;FA;;;'));
        assert.ok(script.includes('if (!IsPrivate(dir, sid)) throw'));
        for (const { path: target, exclusive } of plan) {
          fs.mkdirSync(target, { recursive: !exclusive });
          if (!acls.has(target) || JSON.stringify(acls.get(target)) !== JSON.stringify(safeAcl())) {
            writes.push(target);
            acls.set(target, safeAcl());
          }
          reads.push(target);
          if (readback) readback(target, acls.get(target));
        }
        return response?.(plan) ?? `verified|${plan.length}|${sid}`;
      }
      const target = options.env.MAKO_ACL_TARGET;
      reads.push(target);
      return JSON.stringify(acls.get(target) ?? { protected: false, rules: [] });
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(source, {
    require(name) { return name === 'node:child_process' ? mockCp : require(name); },
    module, exports: module.exports, Buffer,
    process: { platform: 'win32', env: { ...process.env, SystemRoot: systemRoot } },
  }, { filename: sourcePath.pathname });
  const options = { getVolumeInfo: () => ({ fileSystemFlags: 8 }) };
  return { root, acls, writes, reads, batches, api: module.exports, options };
}

test('private directory replaces foreign explicit grants with the complete SID DACL', t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true }));
  f.acls.set(f.root, { protected: true, rules: [...safeAcl().rules, { sid: 'S-1-1-0', type: 'Allow' }] });
  f.api.ensurePrivateDir(f.root, f.options);
  assert.deepEqual(f.acls.get(f.root), safeAcl());
  assert.deepEqual(f.writes, [f.root]);
  assert.deepEqual(f.reads, [f.root]);
});

test('cached ancestor cannot admit an unverified existing child and exact cache avoids per-file shells', t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true }));
  const child = path.join(f.root, 'existing');
  fs.mkdirSync(child);
  f.api.ensurePrivateDir(f.root, f.options);
  f.acls.set(child, { protected: false, rules: [...safeAcl().rules, { sid: 'S-1-1-0', type: 'Allow' }] });
  assert.throws(() => f.api.assertPrivateDir(child, f.options), /current-user-only/);
  f.api.ensurePrivateDir(child, f.options);
  assert.deepEqual(f.writes, [f.root, child]);
  const calls = f.reads.length;
  f.api.ensurePrivateDir(child, f.options);
  f.api.assertPrivateDir(child, f.options);
  assert.equal(f.reads.length, calls);
});

test('in-memory malformed ACLs are rejected', t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true }));
  for (const acl of [
    { protected: false, rules: safeAcl().rules },
    { protected: true, rules: [] },
    { protected: true, rules: [{ ...safeAcl().rules[0], inheritance: 0 }] },
    { protected: true, rules: [{ ...safeAcl().rules[0], rights: 1 }] },
    { protected: true, rules: [...safeAcl().rules, { sid: 'S-1-5-18', type: 'Allow' }] },
  ]) {
    assert.throws(() => f.api.assertWindowsDirectoryAcl(acl, sid, 'test', f.root), /current-user-only/);
  }
});

test('Windows portable path setup admits the whole tree in one shell before Electron paths are set', t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true }));
  const file = new URL('../desktop/runtime/standalone-paths.cjs', import.meta.url);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require(name) {
      if (name === './private-fs.cjs') return f.api;
      return createRequire(file)(name);
    },
    module, process: { platform: 'win32' },
  });
  const execPath = path.join(f.root, "便携 '$ & [test]", 'Mako.exe');
  const paths = module.exports.prepareStandaloneSession({ execPath, env: {} });
  const installed = [];
  module.exports.configureDesktopPaths({
    setPath(_, dir) { installed.push(dir); },
    setAppLogsPath(dir) { installed.push(dir); },
  }, paths);
  assert.equal(f.batches.length, 1);
  assert.equal(f.batches[0].length, 8);
  assert.equal(installed.length, 6);
  for (const dir of [...installed, paths.base, paths.profile, path.join(paths.profile, 'projects')]) {
    assert.deepEqual(f.acls.get(dir), safeAcl());
  }
});

test('failed Windows ACL repair prevents creating children and does not admit the parent into cache', t => {
  let reject = true;
  const f = fixture({ readback(dir) {
    if (reject && path.basename(dir) === 'profile') throw new Error('current-user-only DACL required');
  } });
  t.after(() => fs.rmSync(f.root, { recursive: true }));
  const profile = path.join(f.root, 'profile');
  const projects = path.join(profile, 'projects');
  const paths = [f.root, profile, projects];
  assert.throws(() => f.api.ensurePrivateDirs(paths), /current-user-only/);
  assert.equal(fs.existsSync(projects), false);
  reject = false;
  f.api.ensurePrivateDirs(paths);
  assert.deepEqual(f.batches[1].map(p => p.path), paths);
  assert.deepEqual(f.writes, paths);
});

test('Windows private batch rejects partial completion, non-ACL volumes, links and run directory reuse', t => {
  let truncate = true;
  const f = fixture({ response: () => truncate ? `verified|1|${sid}` : undefined });
  t.after(() => fs.rmSync(f.root, { recursive: true }));
  const runs = path.join(f.root, 'runs');
  const fresh = path.join(runs, 'run-123');
  assert.throws(() => f.api.ensurePrivateDirs([f.root, runs]), /did not verify/);
  truncate = false;
  f.api.ensurePrivateDirs([f.root, runs, fresh], { exclusive: fresh });
  assert.equal(f.batches[1].length, 3);
  assert.throws(() => f.api.ensurePrivateDirs([fresh], { exclusive: fresh }), /EEXIST/);
  assert.throws(() => f.api.ensurePrivateDir(runs, { getVolumeInfo: () => ({ fileSystemFlags: 0 }) }), /FILE_PERSISTENT_ACLS/);
  const link = path.join(f.root, 'linked');
  fs.symlinkSync(runs, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => f.api.ensurePrivateDirs([path.join(link, 'child')]), /symlink/);
  assert.equal(fs.existsSync(path.join(runs, 'child')), false);
});

test('Windows backend ACL preparation yields, supports cancellation and only caches verified paths', async t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.root, { recursive: true }));
  const runs = path.join(f.root, 'runs');
  const run = path.join(runs, 'run-1');
  const signal = new AbortController();
  const pending = f.api.ensurePrivateDirsAsync([f.root, runs, run], { exclusive: run, signal: signal.signal });
  assert.equal(f.batches.length, 0);
  signal.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(fs.existsSync(runs), false);
  await f.api.ensurePrivateDirsAsync([f.root, runs, run], { exclusive: run });
  assert.equal(f.batches.length, 1);
  assert.equal(f.batches[0].length, 3);
  f.api.assertPrivateDir(run);
  assert.deepEqual(f.reads, [f.root, runs, run]);
});

test('Windows own temporary directory receives only the current SID inheritable DACL', { skip: process.platform !== 'win32' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-acl-real-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const api = require('../desktop/runtime/private-fs.cjs');
  const child = path.join(root, "子目录 '$ & [test]");
  const run = path.join(child, 'run-1');
  api.ensurePrivateDirs([root, child]);
  await api.ensurePrivateDirsAsync([root, child, run], { exclusive: run });
  assert.throws(() => api.ensurePrivateDirs([run], { exclusive: run }));
  api.clearCachesForTesting();
  api.assertPrivateDir(root);
  api.assertPrivateDir(child);
  api.assertPrivateDir(run);
});
