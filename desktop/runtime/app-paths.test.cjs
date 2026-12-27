'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { appRuntimePaths, standaloneDataDir } = require('./app-paths.cjs');

test('Windows runtime override isolates bootstrap and profile from repository builds', { skip: process.platform !== 'win32' }, () => {
  const repo = path.join(os.tmpdir(), 'app-repo');
  const isolated = path.join(os.tmpdir(), 'isolated-runtime');
  const paths = appRuntimePaths(repo, { MAKO_RUNTIME_HOME: isolated });
  assert.deepEqual(paths, {
    runtimeRoot: path.join(isolated, 'makokara-generator'),
    run: path.join(isolated, 'makokara-generator', 'run'),
    profile: path.join(isolated, 'makokara-generator', 'profile'),
  });
  assert.equal(path.join(paths.run, 'backend.json'), path.join(isolated, 'makokara-generator', 'run', 'backend.json'));
  assert.throws(() => appRuntimePaths(repo, { MAKO_RUNTIME_HOME: 'relative' }), /absolute/);
});

test('source launchers use repository .local on both platforms by default', () => {
  const repo = path.join(os.tmpdir(), 'app-repo');
  const paths = appRuntimePaths(repo, { LOCALAPPDATA: os.tmpdir(), XDG_DATA_HOME: os.tmpdir() });
  assert.equal(paths.runtimeRoot, path.join(repo, '.local'));
  assert.equal(paths.run, path.join(repo, '.local', 'run'));
  assert.equal(paths.profile, path.join(repo, '.local', 'profile'));
});

test('Windows portable data follows the executable, including renames and paths with spaces', () => {
  const env = { LOCALAPPDATA: 'C:/user', XDG_DATA_HOME: 'C:/user', APPIMAGE: '/tmp/other' };
  const options = { platform: 'win32', env, execPath: 'D:/程序 files/Custom.exe' };
  assert.equal(standaloneDataDir(options), 'D:\\程序 files\\MakoKaraGenerator.Data');
  assert.equal(standaloneDataDir({ ...options, env: { MAKO_RUNTIME_HOME: 'E:/portable' } }), 'E:\\portable\\makokara-generator');
  for (const home of ['relative', 'D:relative', '/root-relative']) {
    assert.throws(() => standaloneDataDir({ ...options, env: { MAKO_RUNTIME_HOME: home } }), /absolute/);
  }
});

test('AppImage data follows the outer image across version changes, never the mount or XDG profile', () => {
  const options = { platform: 'linux', execPath: '/tmp/.mount_Mako/usr/lib/mako/electron' };
  for (const file of ['Mako-v1.AppImage', 'Mako-v2.AppImage']) {
    const env = { APPIMAGE: '/opt/卡拉 OK/' + file, HOME: '/home/user', XDG_DATA_HOME: '/home/user/data' };
    assert.equal(standaloneDataDir({ ...options, env }), '/opt/卡拉 OK/MakoKaraGenerator.Data');
  }
  assert.throws(() => standaloneDataDir({ ...options, env: { APPIMAGE: 'relative' } }), /绝对路径/);
  assert.equal(standaloneDataDir({ ...options, env: {}, execPath: '/opt/unpacked/electron' }), '/opt/unpacked/MakoKaraGenerator.Data');
});
