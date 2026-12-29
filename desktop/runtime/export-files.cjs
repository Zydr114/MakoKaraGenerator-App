'use strict';

const fs = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { mkdir, realpath, rm, rename, stat } = require('node:fs/promises');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const safeName = /^[a-z0-9][a-z0-9+.-]*\.(?:mp4|mov|webm)$/i;

function folderName(value) {
  const name = String(value ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').trim()
    .slice(0, 80).replace(/^[. ]+|[. ]+$/g, '') || 'MakoKara';
  return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(name) ? '_' + name : name;
}

async function reserveFolder(parent, name) {
  for (let suffix = 1; ; suffix++) {
    const target = path.join(parent, suffix === 1 ? name : `${name} (${suffix})`);
    try { await mkdir(target); return target; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
}

function createDesktopExportFiles({ dialog, getWindow, getConfig, fetchImpl = fetch }) {
  // A grant is single-use and belongs to the directory selected in the native dialog.
  let grant;
  let writing = false;
  return {
    async pickDirectory() {
      const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
        title: '选择视频输出目录', properties: ['openDirectory', 'createDirectory'],
      });
      if (canceled || !filePaths[0]) return null;
      const directory = await realpath(filePaths[0]);
      const info = await stat(directory);
      grant = { id: randomUUID(), directory, dev: info.dev, ino: info.ino };
      return { id: grant.id, displayPath: directory };
    },
    async writeFiles({ directoryId, jobId, clientId, authorization, projectName }) {
      if (writing || !grant || grant.id !== directoryId || !/^job-[a-f0-9]{32}$/.test(jobId)
          || typeof clientId !== 'string' || typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
        throw new Error('请选择有效的输出目录。');
      }
      const selected = grant;
      grant = undefined;
      writing = true;
      let target;
      try {
        const config = getConfig();
        const url = new URL(`/api/v1/jobs/${jobId}/`, config.baseUrl);
        const headers = { Authorization: authorization, 'X-Mako-Client-Id': clientId, 'X-Mako-Host-Instance-Id': config.hostInstanceId };
        async function read(resource) {
          const response = await fetchImpl(new URL(resource, url), { headers, redirect: 'error', signal: AbortSignal.timeout(600_000) });
          if (!response.ok) {
            await response.body?.cancel();
            throw new Error(`读取导出产物失败（HTTP ${response.status}）。`);
          }
          return response;
        }
        const report = await (await read('export-result')).json();
        const matrix = report.audioMatrix;
        const files = matrix?.files;
        if (matrix?.outputMode !== 'separateFiles' || matrix.fileSet !== 'files-v1'
            || !Array.isArray(files) || files.length === 0 || files.length > 100
            || files.some(file => !safeName.test(file.fileName) || !Number.isSafeInteger(file.sizeBytes)
              || file.sizeBytes < 1 || !/^[a-f0-9]{64}$/.test(file.sha256))
            || new Set(files.map(file => file.fileName.toLowerCase())).size !== files.length) {
          throw new Error('任务未提供有效的独立视频清单。');
        }

        const info = await stat(selected.directory);
        if (!info.isDirectory() || await realpath(selected.directory) !== selected.directory
            || info.dev !== selected.dev || info.ino !== selected.ino) throw new Error('输出目录已变化，请重新选择。');
        target = await reserveFolder(selected.directory, folderName(projectName));
        for (const file of files) {
          const response = await read('export-files/' + encodeURIComponent(file.fileName));
          const hash = createHash('sha256');
          let size = 0;
          const verify = new Transform({ transform(chunk, _encoding, callback) {
            size += chunk.length;
            if (size > file.sizeBytes) { callback(new Error('导出视频长度超出清单。')); return; }
            hash.update(chunk);
            callback(null, chunk);
          } });
          const destination = path.join(target, file.fileName);
          const partial = destination + '.part';
          await pipeline(Readable.fromWeb(response.body), verify, fs.createWriteStream(partial, { flags: 'wx' }));
          if (size !== file.sizeBytes || hash.digest('hex') !== file.sha256) throw new Error('导出视频完整性校验失败。');
          await rename(partial, destination);
        }
        return { displayPath: target, fileCount: files.length };
      } catch (error) {
        if (target) await rm(target, { recursive: true, force: true });
        throw error;
      } finally { writing = false; }
    },
  };
}

module.exports = { createDesktopExportFiles };
