'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtemp, mkdir, readFile, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createDesktopExportFiles } = require('./export-files.cjs');

const jobId = 'job-' + 'a'.repeat(32);
const sample = Buffer.from('video fixture');
const file = { fileName: '01-original-0.mp4', sizeBytes: sample.length,
  sha256: createHash('sha256').update(sample).digest('hex') };

async function fixture(context, files, body = sample) {
  const directory = await mkdtemp(path.join(tmpdir(), 'mako-output-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const requested = [];
  const service = createDesktopExportFiles({
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [directory] }) },
    getWindow: () => undefined,
    getConfig: () => ({ baseUrl: 'http://127.0.0.1:34000', hostInstanceId: 'host-test' }),
    fetchImpl: async (url, options) => {
      requested.push(url.pathname);
      assert.equal(url.origin, 'http://127.0.0.1:34000');
      assert.equal(options.headers.Authorization, 'Bearer fixture');
      if (url.pathname.endsWith('/export-result'))
        return Response.json({ audioMatrix: { outputMode: 'separateFiles', fileSet: 'files-v1', files } });
      return new Response(body);
    },
  });
  const selected = await service.pickDirectory();
  const options = { directoryId: selected.id, jobId, clientId: 'client-test', authorization: 'Bearer fixture', projectName: '歌曲' };
  return { service, directory: selected.displayPath, options, requested };
}

test('writes verified independent videos under the selected directory without overwriting', async context => {
  const { service, directory, options, requested } = await fixture(context, [file]);
  await mkdir(path.join(directory, '歌曲'));
  const result = await service.writeFiles(options);
  assert.deepEqual(result, { displayPath: path.join(directory, '歌曲 (2)'), fileCount: 1 });
  assert.deepEqual(await readFile(path.join(result.displayPath, file.fileName)), sample);
  assert.deepEqual(requested, [`/api/v1/jobs/${jobId}/export-result`, `/api/v1/jobs/${jobId}/export-files/${file.fileName}`]);
  await assert.rejects(service.writeFiles(options), /请选择有效的输出目录/);
});

test('rejects unsafe names and removes partial output after a verification failure', async context => {
  const invalid = await fixture(context, [{ ...file, fileName: '../escape.mp4' }]);
  await assert.rejects(invalid.service.writeFiles(invalid.options), /清单/);
  assert.deepEqual(await readdir(invalid.directory), []);
  const corrupt = await fixture(context, [file], Buffer.alloc(sample.length));
  await assert.rejects(corrupt.service.writeFiles(corrupt.options), /校验失败/);
  assert.deepEqual(await readdir(corrupt.directory), []);
});
