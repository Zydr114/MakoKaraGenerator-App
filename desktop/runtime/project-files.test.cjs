'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createDesktopProjectFiles } = require('./project-files.cjs');

const documents = path.join(os.tmpdir(), 'Documents');
const clientId = 'client-1';

function fixture({ openResults = [], saveResults = [], response } = {}) {
  const window = {};
  const opens = [];
  const saves = [];
  const requests = [];
  const reveals = [];
  const files = createDesktopProjectFiles({
    dialog: {
      async showOpenDialog(parent, options) {
        assert.equal(parent, window);
        opens.push(options);
        return openResults.shift();
      },
      async showSaveDialog(parent, options) {
        assert.equal(parent, window);
        saves.push(options);
        return saveResults.shift();
      },
    },
    shell: { showItemInFolder: (target) => reveals.push(target) },
    getWindow: () => window,
    getConfig: () => ({ baseUrl: 'http://127.0.0.1:1234/base', consumerId: 'desktop-1', consumerSecret: 'test-secret' }),
    defaultDirectory: documents,
    fetchImpl: async (url, options) => {
      requests.push({ url: url.href, ...options });
      const { path: displayPath, access } = JSON.parse(options.body);
      return response ?? Response.json({
        handleId: 'handle-1', displayPath, ...(access === 'mcpImport' ? {} : { canWrite: access === 'readWrite' }),
      }, { status: 201 });
    },
  });
  return { files, opens, saves, requests, reveals };
}

test('missing or relative project roots never grant the home directory', () => {
  for (const defaultDirectory of [undefined, '', 'relative']) {
    assert.throws(() => createDesktopProjectFiles({ defaultDirectory }), /绝对路径/);
  }
});

test('opens a project file and then a folder using the last selected parent', async () => {
  const filePath = path.join(documents, 'albums', 'song.mkgproj');
  const directory = path.join(documents, 'legacy', 'project');
  const { files, opens, requests } = fixture({ openResults: [
    { canceled: false, filePaths: [filePath] },
    { canceled: false, filePaths: [directory] },
  ] });

  assert.deepEqual(await files.pickOpenProject({ clientId, access: 'read' }), {
    handleId: 'handle-1', displayPath: filePath, canWrite: false,
  });
  assert.equal((await files.pickOpenProjectDirectory({ clientId })).displayPath, directory);
  assert.deepEqual(opens, [
    {
      title: '打开工程', defaultPath: documents, properties: ['openFile'],
      filters: [{ name: 'MakoKara 工程文件', extensions: ['mkgproj'] }],
    },
    { title: '打开工程文件夹', defaultPath: path.dirname(filePath), properties: ['openDirectory'] },
  ]);
  assert.equal(files.suggestSaveLocation({ defaultName: '新工程' }).directory, path.dirname(directory));
  assert.equal(requests[0].url, 'http://127.0.0.1:1234/internal/desktop/project-grants');
  assert.equal(requests[0].method, 'POST');
  assert.deepEqual(requests[0].headers, {
    'Content-Type': 'application/json', 'X-Mako-Desktop-Secret': 'test-secret',
  });
  assert.deepEqual(requests.map(({ body }) => JSON.parse(body)), [
    { clientId, consumerId: 'desktop-1', path: filePath, access: 'read' },
    { clientId, consumerId: 'desktop-1', path: directory, access: 'readWrite' },
  ]);
});

test('save sanitizes the suggested name, appends the suffix, and preserves an existing suffix', async () => {
  const target = path.join(documents, 'albums', 'song');
  const currentPath = path.join(documents, 'existing.MKGPROJ');
  const { files, saves, requests } = fixture({ saveResults: [
    { canceled: false, filePath: target },
    { canceled: false, filePath: currentPath },
  ] });
  const defaultName = '  新/工程?.mkgproj  ';
  const filePath = path.join(documents, '新_工程_.mkgproj');

  assert.deepEqual(files.suggestSaveLocation({ defaultName }), { directory: documents, filePath });
  assert.equal((await files.pickSaveProject({ clientId, defaultName })).displayPath, `${target}.mkgproj`);
  assert.deepEqual(saves[0], {
    title: '保存工程', defaultPath: filePath,
    filters: [{ name: 'MakoKara 工程文件', extensions: ['mkgproj'] }],
  });
  assert.equal(files.suggestSaveLocation({ defaultName }).directory, path.dirname(target));
  assert.equal((await files.pickSaveProject({ clientId, currentPath, title: '另存工程' })).displayPath, currentPath);
  assert.equal(saves[1].defaultPath, currentPath);
  assert.equal(saves[1].title, '另存工程');
  assert.ok(requests.every(({ body }) => JSON.parse(body).access === 'readWrite'));
});

test('canceling any picker returns null without granting a path', async () => {
  const cancelledOpen = { canceled: true, filePaths: [] };
  const { files, requests } = fixture({
    openResults: [cancelledOpen, cancelledOpen, cancelledOpen],
    saveResults: [{ canceled: true }],
  });
  assert.equal(await files.pickOpenProject({ clientId }), null);
  assert.equal(await files.pickOpenProjectDirectory({ clientId }), null);
  assert.equal(await files.pickMcpImportDirectory({ clientId }), null);
  assert.equal(await files.pickSaveProject({ clientId, defaultName: '工程' }), null);
  assert.equal(requests.length, 0);
});

test('Agent import only grants the selected folder for import, without changing open or save targets', async () => {
  const selected = path.join(documents, 'shared', 'packages');
  const { files, requests, opens } = fixture({ openResults: [
    { canceled: false, filePaths: [selected] },
    { canceled: true, filePaths: [] },
  ] });
  assert.deepEqual(await files.pickMcpImportDirectory({ clientId, access: 'readWrite', path: documents }), {
    handleId: 'handle-1', displayPath: selected,
  });
  assert.deepEqual(JSON.parse(requests[0].body), {
    clientId, consumerId: 'desktop-1', path: selected, access: 'mcpImport',
  });
  assert.deepEqual(opens[0].properties, ['openDirectory']);
  assert.match(opens[0].title, /Agent.*素材目录/);
  await files.pickOpenProject({ clientId });
  assert.equal(opens[1].defaultPath, documents);
  assert.equal(files.suggestSaveLocation({ defaultName: '工程' }).directory, documents);
  for (const directory of [selected, path.dirname(selected)]) {
    await assert.rejects(files.grantInAuthorizedDirectory({ clientId, directory, fileName: 'song.mkgproj' }), /选择这个文件夹/);
  }
  assert.equal(requests.length, 1);
});

test('project open and drop cannot be used to request an Agent import grant', async () => {
  const { files, requests, opens } = fixture();
  const options = { clientId, access: 'mcpImport', droppedPath: documents };
  await assert.rejects(files.pickOpenProject(options), /工程访问模式/);
  await assert.rejects(files.pickOpenProjectDirectory(options), /工程访问模式/);
  await assert.rejects(files.grantDroppedPath(options), /工程访问模式/);
  assert.equal(opens.length, 0);
  assert.equal(requests.length, 0);
});

test('quick save grants only single project filenames in the default or dialog-selected directory', async () => {
  const directory = path.join(documents, 'albums');
  const fileName = 'song.mkgproj';
  const filePath = path.join(directory, fileName);
  const { files, requests } = fixture({ openResults: [{ canceled: false, filePaths: [filePath] }] });

  assert.equal((await files.grantInAuthorizedDirectory({ clientId, directory: documents, fileName })).displayPath,
    path.join(documents, fileName));
  await assert.rejects(files.grantInAuthorizedDirectory({ clientId, directory, fileName }), /选择这个文件夹/);
  for (const invalid of ['../song.mkgproj', '..\\song.mkgproj', 'sub/song.mkgproj', 'song.zip', '.mkgproj', 'CON.mkgproj']) {
    await assert.rejects(files.grantInAuthorizedDirectory({ clientId, directory: documents, fileName: invalid }), /文件名/);
  }
  assert.equal(requests.length, 1);
  await files.pickOpenProject({ clientId });
  assert.equal((await files.grantInAuthorizedDirectory({ clientId, directory, fileName })).displayPath, filePath);
});

test('drop grants the file path and updates the picker directory', async () => {
  const directory = path.join(documents, 'dragged');
  const droppedPath = path.join(directory, 'song.mkgproj');
  const { files, opens, requests } = fixture({ openResults: [{ canceled: true, filePaths: [] }] });

  for (const invalid of ['', 'song.mkgproj']) {
    await assert.rejects(files.grantDroppedPath({ clientId, droppedPath: invalid }), /拖入文件的路径/);
  }
  assert.equal((await files.grantDroppedPath({ clientId, droppedPath })).displayPath, droppedPath);
  assert.deepEqual(JSON.parse(requests[0].body), { clientId, consumerId: 'desktop-1', path: droppedPath, access: 'readWrite' });
  await files.pickOpenProject({ clientId });
  assert.equal(opens[0].defaultPath, directory);
  assert.equal(files.suggestSaveLocation({ defaultName: '新工程' }).directory, documents);
  await assert.rejects(files.grantInAuthorizedDirectory({ clientId, directory, fileName: 'new.mkgproj' }), /选择这个文件夹/);
});

test('grant errors carry the backend message', async () => {
  const { files } = fixture({ response: Response.json({ message: '这个工程路径不能用。' }, { status: 400 }) });
  await assert.rejects(files.grantDroppedPath({ clientId, droppedPath: path.join(documents, 'song.mkgproj') }), {
    message: '这个工程路径不能用。',
  });
});

test('reveals an existing recent project without a grant in this process', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-reveal-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const displayPath = path.join(directory, 'recent.mkgproj');
  fs.writeFileSync(displayPath, '');
  const { files, reveals } = fixture();

  assert.equal(files.revealInFolder({ displayPath }), true);
  assert.equal(files.revealInFolder({ displayPath: path.join(directory, 'missing.mkgproj') }), false);
  assert.equal(files.revealInFolder({ displayPath: '.' }), false);
  assert.deepEqual(reveals, [displayPath]);
});
