'use strict';

const fs = require('node:fs');
const path = require('node:path');

const projectExtension = /\.mkgproj$/i;
const projectFilters = [{ name: 'MakoKara 工程文件', extensions: ['mkgproj'] }];
const reservedName = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i;

function isAbsolutePath(value) {
  return typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0');
}

// 普通工程选择和拖入不能申请专供 Agent 导入的目录句柄。
function requireProjectAccess(access) {
  if (access !== 'read' && access !== 'readWrite') throw new Error('无效的工程访问模式。');
}

function projectFileName(defaultName) {
  const name = (typeof defaultName === 'string' ? defaultName.trim() : '')
    .replace(projectExtension, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/[. ]+$/, '') || '未命名工程';
  return `${reservedName.test(name) ? '_' : ''}${name}.mkgproj`;
}

function createDesktopProjectFiles({ dialog, shell, getWindow, getConfig, defaultDirectory, fetchImpl = fetch }) {
  if (!isAbsolutePath(defaultDirectory)) throw new Error('工程默认目录必须是绝对路径。');
  defaultDirectory = path.resolve(defaultDirectory);
  let lastUsedDirectory = defaultDirectory;
  let lastAuthorizedDirectory = defaultDirectory;
  const authorizedDirectories = new Set([defaultDirectory]);

  async function requestGrant(clientId, absolutePath, access) {
    const config = getConfig();
    let response;
    try {
      response = await fetchImpl(new URL('/internal/desktop/project-grants', config.baseUrl), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Mako-Desktop-Secret': config.consumerSecret,
        },
        body: JSON.stringify({ clientId, consumerId: config.consumerId, path: absolutePath, access }),
        redirect: 'error',
      });
    } catch {
      throw new Error('连不上桌面服务，请重试。');
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw new Error(result?.message || '无法访问这个工程路径。');
    return result;
  }

  function rememberDialogPath(selectedPath) {
    lastUsedDirectory = path.dirname(path.resolve(selectedPath));
    lastAuthorizedDirectory = lastUsedDirectory;
    authorizedDirectories.add(lastUsedDirectory);
  }

  async function pickProject({ clientId, access = 'readWrite' }, options) {
    requireProjectAccess(access);
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      defaultPath: lastUsedDirectory,
      ...options,
    });
    if (canceled || !filePaths[0]) return null;
    rememberDialogPath(filePaths[0]);
    return requestGrant(clientId, filePaths[0], access);
  }

  return {
    pickOpenProject: (options) => pickProject(options, {
      title: '打开工程',
      properties: ['openFile'],
      filters: projectFilters,
    }),

    pickOpenProjectDirectory: (options) => pickProject(options, {
      title: '打开工程文件夹',
      properties: ['openDirectory'],
    }),

    async pickMcpImportDirectory({ clientId }) {
      const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
        title: '选择允许 Agent 读取的素材目录',
        buttonLabel: '选择导入目录',
        properties: ['openDirectory'],
      });
      if (canceled || !filePaths[0]) return null;
      // 不调用 rememberDialogPath，避免连带授予工程快速保存权限。
      return requestGrant(clientId, filePaths[0], 'mcpImport');
    },

    async pickSaveProject({ clientId, defaultName, currentPath, title }) {
      const { canceled, filePath } = await dialog.showSaveDialog(getWindow(), {
        title: title || '保存工程',
        defaultPath: currentPath || path.join(lastUsedDirectory, projectFileName(defaultName)),
        filters: projectFilters,
      });
      if (canceled || !filePath) return null;
      const targetPath = projectExtension.test(filePath) ? filePath : `${filePath}.mkgproj`;
      rememberDialogPath(targetPath);
      return requestGrant(clientId, targetPath, 'readWrite');
    },

    suggestSaveLocation({ defaultName }) {
      const directory = lastAuthorizedDirectory;
      return { directory, filePath: path.join(directory, projectFileName(defaultName)) };
    },

    async grantInAuthorizedDirectory({ clientId, directory, fileName }) {
      if (!isAbsolutePath(directory) || !authorizedDirectories.has(path.resolve(directory))) {
        throw new Error('请先用保存对话框选择这个文件夹。');
      }
      if (typeof fileName !== 'string' || !projectExtension.test(fileName) ||
          !fileName.replace(projectExtension, '').trim() || reservedName.test(fileName) ||
          fileName.includes('..') || /[<>:"/\\|?*\x00-\x1f]/.test(fileName)) {
        throw new Error('请输入有效的 .mkgproj 文件名。');
      }
      return requestGrant(clientId, path.join(directory, fileName), 'readWrite');
    },

    async grantDroppedPath({ clientId, droppedPath, access = 'readWrite' }) {
      requireProjectAccess(access);
      if (!isAbsolutePath(droppedPath)) throw new Error('无法读取拖入文件的路径。');
      lastUsedDirectory = path.dirname(path.resolve(droppedPath));
      return requestGrant(clientId, droppedPath, access);
    },

    revealInFolder({ displayPath }) {
      if (!isAbsolutePath(displayPath)) return false;
      const targetPath = path.resolve(displayPath);
      if (!fs.existsSync(targetPath)) return false;
      shell.showItemInFolder(targetPath);
      return true;
    },
  };
}

module.exports = { createDesktopProjectFiles };
